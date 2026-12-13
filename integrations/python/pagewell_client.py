"""Zero-dependency Pagewell client for Python OCR, embedding, and ETL batches.

Auto-activation:
    Enabled automatically whenever ``PAGEWELL_AGENT_TOKEN``, ``PAGEWELL_BATCH_WEBHOOK_URL``,
    or ``PAGEWELL_WEBHOOK_URL`` is present in the environment.
    Set ``PAGEWELL_BATCH_ALERTS=0`` (or ``false`` / ``off``) to mute, or ``1`` to force-enable.

Environment variables:
    PAGEWELL_BATCH_ALERTS           Optional explicit toggle ("1"/"0"; default: auto)
    PAGEWELL_API_URL                Base URL (default: https://pagewell.xyz)
    PAGEWELL_AGENT_TOKEN            Scoped agent token for Live Activities & circuit-breaker Asks
    PAGEWELL_BATCH_WEBHOOK_URL      Webhook URL for completion/failure notifications
    PAGEWELL_WEBHOOK_URL            Fallback webhook URL
    PAGEWELL_CIRCUIT_BREAKER        "0" to disable mid-batch Ask circuit breaker (default: on)
    PAGEWELL_MAX_ERROR_RATE         Error ratio threshold (default: 0.15)
    PAGEWELL_MIN_BREAKER_SAMPLES    Minimum processed items before rate check (default: 10)
    PAGEWELL_MAX_CONSECUTIVE_FAILS  Consecutive failure threshold (default: 5)
"""

from __future__ import annotations

import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any

_TRUTHY = {"1", "true", "yes", "on"}
_FALSY = {"0", "false", "no", "off"}


class BatchAbortedError(RuntimeError):
    """Raised when the operator aborts a batch via a Pagewell circuit-breaker Ask."""


def is_batch_alerts_enabled(
    override: bool | None = None,
    *,
    agent_token: str | None = None,
    webhook_url: str | None = None,
) -> bool:
    if override is not None:
        return override
    raw = os.environ.get("PAGEWELL_BATCH_ALERTS", "").strip().lower()
    if raw in _FALSY:
        return False
    if raw in _TRUTHY:
        return True
    tok = agent_token if agent_token is not None else os.environ.get("PAGEWELL_AGENT_TOKEN", "").strip()
    hook = (
        webhook_url
        if webhook_url is not None
        else (
            os.environ.get("PAGEWELL_BATCH_WEBHOOK_URL", "").strip()
            or os.environ.get("PAGEWELL_WEBHOOK_URL", "").strip()
        )
    )
    return bool(tok or hook)


def is_circuit_breaker_enabled(override: bool | None = None) -> bool:
    if override is not None:
        return override
    raw = os.environ.get("PAGEWELL_CIRCUIT_BREAKER", "").strip().lower()
    return raw not in _FALSY


@dataclass
class BatchActivityTracker:
    """Context manager tracking a batch via Pagewell Live Activities + Ask circuit breaker.

    Network errors are swallowed so notification hiccups never abort a batch.
    Only an explicit operator ``Abort`` (or ``abort_on_timeout=True`` expiry) on a
    triggered circuit-breaker Ask raises :class:`BatchAbortedError`.
    """

    title: str
    total: int | None = None
    project: str = "corpus-etl"
    key: str | None = None
    url: str | None = None
    enabled: bool | None = None
    min_update_interval_s: float = 30.0
    circuit_breaker: bool | None = None
    max_error_rate: float = field(
        default_factory=lambda: float(os.environ.get("PAGEWELL_MAX_ERROR_RATE", "0.15"))
    )
    min_breaker_samples: int = field(
        default_factory=lambda: int(os.environ.get("PAGEWELL_MIN_BREAKER_SAMPLES", "10"))
    )
    max_consecutive_failures: int = field(
        default_factory=lambda: int(os.environ.get("PAGEWELL_MAX_CONSECUTIVE_FAILS", "5"))
    )
    breaker_wait_seconds: int = 300
    abort_on_timeout: bool = True
    api_url: str = field(
        default_factory=lambda: os.environ.get("PAGEWELL_API_URL", "https://pagewell.xyz").rstrip("/")
    )
    agent_token: str = field(default_factory=lambda: os.environ.get("PAGEWELL_AGENT_TOKEN", "").strip())
    webhook_url: str = field(
        default_factory=lambda: (
            os.environ.get("PAGEWELL_BATCH_WEBHOOK_URL", "").strip()
            or os.environ.get("PAGEWELL_WEBHOOK_URL", "").strip()
        )
    )

    _active: bool = field(default=False, init=False, repr=False)
    _activity_id: str | None = field(default=None, init=False, repr=False)
    _started_at: float = field(default=0.0, init=False, repr=False)
    _last_sent_at: float = field(default=0.0, init=False, repr=False)
    _completed: int = field(default=0, init=False, repr=False)
    _failed: int = field(default=0, init=False, repr=False)
    _consecutive_failures: int = field(default=0, init=False, repr=False)
    _breaker_tripped: bool = field(default=False, init=False, repr=False)

    def __enter__(self) -> "BatchActivityTracker":
        self._active = is_batch_alerts_enabled(
            self.enabled,
            agent_token=self.agent_token,
            webhook_url=self.webhook_url,
        )
        self._started_at = time.monotonic()
        if not self._active:
            return self
        if self.agent_token:
            status = f"0 / {self.total:,}" if self.total else "Starting batch"
            payload: dict[str, Any] = {
                "title": self.title[:80],
                "status": status[:60],
                "style": "ring",
                "symbol": "build",
                "accentColor": "#EB5E42",
                "replace": True,
            }
            if self.total:
                payload["progress"] = 0.0
            if self.key:
                payload["key"] = self.key[:100]
            res = self._request("POST", f"{self.api_url}/api/agent/activities", payload, auth=True)
            if isinstance(res, dict):
                self._activity_id = res.get("id") or (res.get("activity") or {}).get("id")
        return self

    def record_success(self, note: str | None = None) -> None:
        self._completed += 1
        self._consecutive_failures = 0
        self.update(self._completed, failed=self._failed, note=note)

    def record_failure(self, error: str | Exception | None = None, *, note: str | None = None) -> None:
        self._failed += 1
        self._consecutive_failures += 1
        self.update(self._completed, failed=self._failed, note=note, force=self._consecutive_failures >= self.max_consecutive_failures)
        self.check_circuit_breaker(last_error=str(error) if error is not None else None)

    def update(
        self,
        completed: int,
        *,
        failed: int = 0,
        note: str | None = None,
        force: bool = False,
        symbol: str = "build",
    ) -> None:
        self._completed = completed
        self._failed = failed
        if not self._active or not self._activity_id or not self.agent_token:
            return
        now = time.monotonic()
        if not force and (now - self._last_sent_at) < self.min_update_interval_s:
            return
        self._last_sent_at = now
        elapsed = max(1.0, now - self._started_at)
        progress: float | None = None
        eta_str = ""
        processed = completed + failed
        if self.total and self.total > 0:
            progress = max(0.0, min(1.0, processed / self.total))
            if processed > 0:
                rem = max(0.0, (elapsed / processed) * max(0, self.total - processed))
                eta_str = f" · ETA {self._fmt_duration(rem)}"
        status = f"{processed:,}/{self.total:,}{eta_str}" if self.total else f"{processed:,} done"
        detail_parts = []
        if failed:
            detail_parts.append(f"{failed:,} failed")
        if note:
            detail_parts.append(note)
        payload: dict[str, Any] = {
            "status": status[:60],
            "symbol": symbol,
        }
        if detail_parts:
            payload["detail"] = " · ".join(detail_parts)[:240]
        if progress is not None:
            payload["progress"] = progress
        self._request(
            "PATCH",
            f"{self.api_url}/api/agent/activities/{self._activity_id}",
            payload,
            auth=True,
        )

    def check_circuit_breaker(self, *, last_error: str | None = None) -> None:
        """Pause and ask the operator (Continue / Abort) on their phone if error rate spikes."""
        if not self._active or not self.agent_token or self._breaker_tripped:
            return
        if not is_circuit_breaker_enabled(self.circuit_breaker):
            return
        processed = self._completed + self._failed
        rate_tripped = (
            processed >= self.min_breaker_samples
            and (self._failed / max(1, processed)) >= self.max_error_rate
        )
        streak_tripped = self._consecutive_failures >= self.max_consecutive_failures
        if not (rate_tripped or streak_tripped):
            return

        self._breaker_tripped = True
        pct = (self._failed / max(1, processed)) * 100.0
        reason = (
            f"{self._consecutive_failures} consecutive failures"
            if streak_tripped
            else f"{pct:.1f}% error rate ({self._failed}/{processed})"
        )
        self.update(
            self._completed,
            failed=self._failed,
            note=f"Paused: {reason}",
            force=True,
            symbol="warning",
        )
        prompt = f"{self.title} hit {reason}."
        if last_error:
            prompt += f" Last error: {last_error[:180]}"
        prompt += " Continue running or abort?"
        created = self._request(
            "POST",
            f"{self.api_url}/api/agent/asks",
            {
                "title": f"Pause {self.title[:55]}?"[:80],
                "prompt": prompt[:500],
                "kind": "yes_no",
                "primaryLabel": "Continue",
                "secondaryLabel": "Abort",
                "priority": "now",
                "project": self.project,
                "expiresInSeconds": max(120, self.breaker_wait_seconds + 60),
            },
            auth=True,
        )
        ask_id = None
        if isinstance(created, dict):
            ask_id = created.get("id") or (created.get("ask") or {}).get("id")
        if not ask_id:
            return

        # The server holds one wait for at most 25 seconds, so wait in slices
        # until this client's own deadline.
        deadline = time.monotonic() + max(1, self.breaker_wait_seconds)
        status = "pending"
        while status == "pending":
            remaining = math.ceil(deadline - time.monotonic())
            if remaining <= 0:
                break
            wait_qs = urllib.parse.urlencode({"timeout": min(25, remaining)})
            waited = self._request(
                "GET",
                f"{self.api_url}/api/agent/asks/{ask_id}/wait?{wait_qs}",
                None,
                auth=True,
                timeout=min(25, remaining) + 15,
            )
            if not isinstance(waited, dict) or not isinstance(waited.get("ask"), dict):
                return
            status = waited["ask"].get("status")
        # A yes/no ask closes as `yes` (Continue) or `no` (Abort).
        if status == "yes":
            self._consecutive_failures = 0
            self.update(self._completed, failed=self._failed, note="Resumed by operator", force=True)
            return
        if status == "no":
            raise BatchAbortedError(f"Operator aborted {self.title} after {reason}")
        if self.abort_on_timeout:
            raise BatchAbortedError(
                f"Circuit breaker timed out/dismissed ({status}) for {self.title} after {reason}"
            )

    def __exit__(self, exc_type: Any, exc: Any, _tb: Any) -> None:
        if not self._active:
            return
        elapsed = self._fmt_duration(time.monotonic() - self._started_at)
        failed_exc = exc is not None
        summary = (
            f"Stopped after {elapsed}: {exc}"
            if failed_exc
            else f"Finished {self._completed:,} items ({self._failed:,} failed) in {elapsed}"
        )
        if self._activity_id and self.agent_token:
            self._request(
                "POST",
                f"{self.api_url}/api/agent/activities/{self._activity_id}/end",
                {
                    "status": "Failed" if failed_exc else "Complete",
                    "detail": summary[:240],
                    "progress": 1.0 if not failed_exc else None,
                    "symbol": "warning" if failed_exc else "success",
                    "dismissAfterSeconds": 300,
                },
                auth=True,
            )
        if self.webhook_url:
            self._request(
                "POST",
                self.webhook_url,
                {
                    "title": f"{self.title} — {'Failed' if failed_exc else 'Complete'}",
                    "body": summary,
                    "project": self.project,
                    **({"url": self.url} if self.url else {}),
                },
                auth=False,
            )

    def _request(
        self,
        method: str,
        url: str,
        payload: dict[str, Any] | None,
        *,
        auth: bool,
        timeout: float = 10.0,
    ) -> dict[str, Any] | None:
        headers: dict[str, str] = {}
        data: bytes | None = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode("utf-8")
        if auth and self.agent_token:
            headers["Authorization"] = f"Bearer {self.agent_token}"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return json.loads(raw) if raw else {}
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
            return None

    @staticmethod
    def _fmt_duration(seconds: float) -> str:
        s = int(max(0, seconds))
        h, rem = divmod(s, 3600)
        m, sec = divmod(rem, 60)
        if h:
            return f"{h}h {m}m"
        if m:
            return f"{m}m {sec}s"
        return f"{sec}s"


def schedule_alarm(
    title: str,
    fire_at_iso: str,
    *,
    body: str | None = None,
    key: str | None = None,
    urgency: str = "time_sensitive",
    source: str = "virtus-ops",
    api_url: str | None = None,
    agent_token: str | None = None,
) -> str | None:
    """Schedule (or upsert by ``key``) a Pagewell alarm via ``POST /api/agent/alarms``."""
    token = (agent_token if agent_token is not None else os.environ.get("PAGEWELL_AGENT_TOKEN", "")).strip()
    if not token:
        return None
    base = (api_url or os.environ.get("PAGEWELL_API_URL", "https://pagewell.xyz")).rstrip("/")
    payload: dict[str, Any] = {
        "title": title[:160],
        "fireAt": fire_at_iso,
        "urgency": urgency,
        "source": source[:60],
    }
    if body:
        payload["body"] = body[:500]
    if key:
        payload["key"] = key[:120]
    req = urllib.request.Request(
        f"{base}/api/agent/alarms",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace") or "{}")
            return data.get("id") or (data.get("alarm") or {}).get("id")
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
        return None


def cancel_alarm(
    alarm_id_or_key: str,
    *,
    api_url: str | None = None,
    agent_token: str | None = None,
) -> bool:
    """Cancel a scheduled Pagewell alarm via ``POST /api/agent/alarms/{id}/cancel``."""
    token = (agent_token if agent_token is not None else os.environ.get("PAGEWELL_AGENT_TOKEN", "")).strip()
    if not token or not alarm_id_or_key:
        return False
    base = (api_url or os.environ.get("PAGEWELL_API_URL", "https://pagewell.xyz")).rstrip("/")
    req = urllib.request.Request(
        f"{base}/api/agent/alarms/{urllib.parse.quote(alarm_id_or_key, safe='')}/cancel",
        data=b"{}",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10):
            return True
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def ping_heartbeat(
    ping_url: str | None = None,
    *,
    failed: bool = False,
    message: str | None = None,
) -> bool:
    """Ping a Pagewell heartbeat (dead man's switch); ``failed=True`` alerts at once.

    ``ping_url`` defaults to ``PAGEWELL_HEARTBEAT_URL``, the secret ``pingUrl`` that
    ``POST /api/agent/heartbeats`` returned. Never raises: a missed ping only makes
    Pagewell alert later, and a job must not fail because the ping did.
    """
    url = (ping_url if ping_url is not None else os.environ.get("PAGEWELL_HEARTBEAT_URL", "")).strip()
    if not url:
        return False
    if failed:
        url = url.rstrip("/") + "/fail"
    data = (message or "")[:200].encode("utf-8") or None
    req = urllib.request.Request(url, data=data or b"", method="POST")
    try:
        with urllib.request.urlopen(req, timeout=10):
            return True
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def schedule_notification(
    body: str,
    send_at_iso: str,
    *,
    title: str = "Pagewell",
    key: str | None = None,
    recurrence: dict[str, Any] | None = None,
    ends_at_iso: str | None = None,
    max_runs: int | None = None,
    api_url: str | None = None,
    agent_token: str | None = None,
) -> str | None:
    """Schedule (or upsert by ``key``) a plain notification via ``POST /api/agent/scheduled-sends``.

    ``recurrence`` is ``{"kind": "interval", "everyMinutes": 60}``, ``{"kind": "daily", "at":
    "09:00", "timezone": "Europe/Paris"}`` or the weekly form with ``"days": ["mon", "thu"]``.
    """
    token = (agent_token if agent_token is not None else os.environ.get("PAGEWELL_AGENT_TOKEN", "")).strip()
    if not token:
        return None
    base = (api_url or os.environ.get("PAGEWELL_API_URL", "https://pagewell.xyz")).rstrip("/")
    payload: dict[str, Any] = {"body": body, "title": title[:80], "sendAt": send_at_iso}
    if key:
        payload["key"] = key[:120]
    if recurrence:
        payload["recurrence"] = recurrence
    if ends_at_iso:
        payload["endsAt"] = ends_at_iso
    if max_runs:
        payload["maxRuns"] = max_runs
    req = urllib.request.Request(
        f"{base}/api/agent/scheduled-sends",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace") or "{}")
            return (data.get("scheduledSend") or {}).get("id")
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
        return None


def cancel_scheduled_notification(
    scheduled_id: str,
    *,
    api_url: str | None = None,
    agent_token: str | None = None,
) -> bool:
    """Cancel an upcoming scheduled notification via ``DELETE /api/agent/scheduled-sends/{id}``."""
    token = (agent_token if agent_token is not None else os.environ.get("PAGEWELL_AGENT_TOKEN", "")).strip()
    if not token or not scheduled_id:
        return False
    base = (api_url or os.environ.get("PAGEWELL_API_URL", "https://pagewell.xyz")).rstrip("/")
    req = urllib.request.Request(
        f"{base}/api/agent/scheduled-sends/{urllib.parse.quote(scheduled_id, safe='')}",
        headers={"Authorization": f"Bearer {token}"},
        method="DELETE",
    )
    try:
        with urllib.request.urlopen(req, timeout=10):
            return True
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def schedule_lock_expiry_alarm(
    lock_name: str,
    *,
    ttl_hours: float = 72.0,
    warn_before_hours: float = 4.0,
    api_url: str | None = None,
    agent_token: str | None = None,
) -> str | None:
    """Schedule a Pagewell reminder alarm ``warn_before_hours`` before a long-lived lock expires."""
    import datetime

    delay_hours = max(0.05, ttl_hours - warn_before_hours)
    fire_at = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=delay_hours)
    return schedule_alarm(
        f"Lock {lock_name} expires in {warn_before_hours:g}h",
        fire_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
        body=f"{lock_name} ({ttl_hours:g}h TTL) will expire soon. Renew or release before jobs stall.",
        key=f"lock-expiry-{lock_name}",
        urgency="time_sensitive",
        source="corpus-lock",
        api_url=api_url,
        agent_token=agent_token,
    )
