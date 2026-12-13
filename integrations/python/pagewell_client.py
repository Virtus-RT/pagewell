"""Zero-dependency Pagewell client for long-running Python OCR, embedding, and eval batches.

Kill-switch / opt-in toggle:
    Set `PAGEWELL_BATCH_ALERTS=1` (or pass `enabled=True`) to enable.
    When unset, `0`, `false`, or `off`, every method is a fast no-op so batch jobs
    never slow down or fail when alerts are muted.

Environment variables:
    PAGEWELL_BATCH_ALERTS  "1" / "true" to enable batch alerts (default: off)
    PAGEWELL_API_URL       Base URL (default: https://pagewell.xyz)
    PAGEWELL_AGENT_TOKEN   Scoped agent token (pagewell_...) for Live Activities
    PAGEWELL_WEBHOOK_URL   Optional webhook URL for start/finish/failure notifications
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any

_TRUTHY = {"1", "true", "yes", "on"}


def is_batch_alerts_enabled(override: bool | None = None) -> bool:
    if override is not None:
        return override
    raw = os.environ.get("PAGEWELL_BATCH_ALERTS", "").strip().lower()
    return raw in _TRUTHY


@dataclass
class BatchActivityTracker:
    """Context manager that tracks a multi-hour OCR / embedding / eval batch on iOS Live Activities.

    Safe to wrap around any batch loop: network errors are logged and swallowed so
    notification issues never abort a long-running AWS Batch or training job.
    """

    title: str
    total: int | None = None
    project: str = "corpus-etl"
    url: str | None = None
    enabled: bool | None = None
    min_update_interval_s: float = 30.0
    api_url: str = field(default_factory=lambda: os.environ.get("PAGEWELL_API_URL", "https://pagewell.xyz").rstrip("/"))
    agent_token: str = field(default_factory=lambda: os.environ.get("PAGEWELL_AGENT_TOKEN", "").strip())
    webhook_url: str = field(default_factory=lambda: os.environ.get("PAGEWELL_WEBHOOK_URL", "").strip())

    _active: bool = field(default=False, init=False, repr=False)
    _activity_id: str | None = field(default=None, init=False, repr=False)
    _started_at: float = field(default=0.0, init=False, repr=False)
    _last_sent_at: float = field(default=0.0, init=False, repr=False)
    _completed: int = field(default=0, init=False, repr=False)
    _failed: int = field(default=0, init=False, repr=False)

    def __enter__(self) -> "BatchActivityTracker":
        self._active = is_batch_alerts_enabled(self.enabled)
        self._started_at = time.monotonic()
        if not self._active:
            return self
        if self.agent_token:
            subtitle = f"0 / {self.total:,}" if self.total else "Starting batch..."
            res = self._request(
                "POST",
                f"{self.api_url}/api/agent/activities",
                {
                    "title": self.title,
                    "subtitle": subtitle,
                    "state": "running",
                    **({"progress": 0.0} if self.total else {}),
                    **({"url": self.url} if self.url else {}),
                },
                auth=True,
            )
            if isinstance(res, dict):
                self._activity_id = res.get("id") or (res.get("activity") or {}).get("id")
        return self

    def update(self, completed: int, *, failed: int = 0, note: str | None = None, force: bool = False) -> None:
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
        if self.total and self.total > 0:
            progress = max(0.0, min(1.0, completed / self.total))
            if completed > 0:
                rem = max(0.0, (elapsed / completed) * (self.total - completed))
                eta_str = f" · ETA {self._fmt_duration(rem)}"
        parts = [f"{completed:,}/{self.total:,}" if self.total else f"{completed:,} done"]
        if failed:
            parts.append(f"{failed:,} failed")
        if note:
            parts.append(note)
        subtitle = " · ".join(parts) + eta_str
        self._request(
            "PATCH",
            f"{self.api_url}/api/agent/activities/{self._activity_id}",
            {
                "title": self.title,
                "subtitle": subtitle,
                "state": "running",
                **({"progress": progress} if progress is not None else {}),
            },
            auth=True,
        )

    def __exit__(self, exc_type: Any, exc: Any, _tb: Any) -> None:
        if not self._active:
            return
        elapsed = self._fmt_duration(time.monotonic() - self._started_at)
        failed_exc = exc is not None
        state = "failed" if failed_exc else "done"
        summary = (
            f"Failed after {elapsed}: {exc}"
            if failed_exc
            else f"Finished {self._completed:,} items ({self._failed:,} failed) in {elapsed}"
        )
        if self._activity_id and self.agent_token:
            self._request(
                "DELETE",
                f"{self.api_url}/api/agent/activities/{self._activity_id}",
                {"subtitle": summary, "state": state},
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

    def _request(self, method: str, url: str, payload: dict[str, Any], *, auth: bool) -> dict[str, Any] | None:
        headers = {"Content-Type": "application/json"}
        if auth and self.agent_token:
            headers["Authorization"] = f"Bearer {self.agent_token}"
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method=method,
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return json.loads(raw) if raw else {}
        except (urllib.error.URLError, TimeoutError, ValueError):
            return None

    @staticmethod
    def _fmt_duration(seconds: float) -> str:
        secs = int(max(0, seconds))
        h, rem = divmod(secs, 3600)
        m, s = divmod(rem, 60)
        if h:
            return f"{h}h {m}m"
        if m:
            return f"{m}m {s}s"
        return f"{s}s"
