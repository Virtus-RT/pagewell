import type {
  HeartbeatDto,
  HeartbeatSecretResult,
  ScheduledSendDto,
  ScheduleRecurrence,
} from "@pagewell/contracts";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { ErrorText, LIST_PANEL, SectionHeading } from "../../components/DashboardKit";
import { AlarmsIcon } from "../../components/dashboard/AppFrame";
import { api } from "../../lib/api";
import { errorMessage, relativeTime } from "../../lib/format";
import {
  Badge,
  Button,
  ConfirmDialog,
  CopyField,
  Dialog,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  type Tone,
} from "../../ui";

const REFRESH_MS = 15_000;
const CLI_HEARTBEAT = 'pagewell heartbeats create "Nightly backup" --period 1d --grace 15m';
const CLI_SCHEDULED = 'pagewell scheduled create "Stand up" --in 2h --every 6h';

const PERIOD_OPTIONS = [
  { value: "300", label: "Every 5 minutes" },
  { value: "900", label: "Every 15 minutes" },
  { value: "3600", label: "Hourly" },
  { value: "21600", label: "Every 6 hours" },
  { value: "86400", label: "Daily" },
  { value: "604800", label: "Weekly" },
];
const GRACE_OPTIONS = [
  { value: "0", label: "No grace" },
  { value: "60", label: "1 minute" },
  { value: "300", label: "5 minutes" },
  { value: "900", label: "15 minutes" },
  { value: "3600", label: "1 hour" },
];

const STATUS: Record<HeartbeatDto["status"], { label: string; tone: Tone }> = {
  waiting: { label: "Waiting for first ping", tone: "neutral" },
  up: { label: "Up", tone: "ok" },
  down: { label: "Down", tone: "critical" },
  paused: { label: "Paused", tone: "warning" },
};

function every(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  return `${Math.max(1, Math.round(seconds / 60))}m`;
}

function describeRecurrence(recurrence: ScheduleRecurrence | null): string {
  if (!recurrence) return "Once";
  if (recurrence.kind === "interval") return `Every ${every(recurrence.everyMinutes * 60)}`;
  if (recurrence.kind === "daily") return `Daily ${recurrence.at} · ${recurrence.timezone}`;
  return `${recurrence.days.join(", ")} ${recurrence.at} · ${recurrence.timezone}`;
}

const when = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const META_CHIP =
  "inline-flex h-[22px] max-w-full shrink-0 items-center gap-1 truncate rounded-badge border border-edge px-2 text-micro whitespace-nowrap text-fg-muted tabular-nums";

export function TimersPage() {
  const [heartbeats, setHeartbeats] = useState<HeartbeatDto[] | null>(null);
  const [scheduled, setScheduled] = useState<ScheduledSendDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<HeartbeatSecretResult | null>(null);
  const [deleting, setDeleting] = useState<HeartbeatDto | null>(null);
  const [canceling, setCanceling] = useState<ScheduledSendDto | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [beats, sends] = await Promise.all([api.listHeartbeats(), api.listScheduledSends()]);
      setHeartbeats(beats.heartbeats);
      setScheduled(sends.scheduledSends);
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error, "Couldn't load your timers."));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const act = async (id: string, run: () => Promise<unknown>, failure: string) => {
    setBusyId(id);
    setActionError(null);
    try {
      await run();
      await load();
    } catch (error) {
      setActionError(errorMessage(error, failure));
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusyId(deleting.id);
    setConfirmError(null);
    try {
      await api.deleteHeartbeat(deleting.id);
      setDeleting(null);
      await load();
    } catch (error) {
      setConfirmError(errorMessage(error, "Couldn't delete this heartbeat."));
    } finally {
      setBusyId(null);
    }
  };

  const confirmCancel = async () => {
    if (!canceling) return;
    setBusyId(canceling.id);
    setConfirmError(null);
    try {
      await api.cancelScheduledSend(canceling.id);
      setCanceling(null);
      await load();
    } catch (error) {
      setConfirmError(errorMessage(error, "Couldn't cancel this notification."));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="max-w-[56rem] min-w-0">
      <PageHeader
        actions={
          <Button onClick={() => setCreating(true)} variant="primary">
            New heartbeat
          </Button>
        }
        description="Heartbeats alert you when a job stops pinging. Scheduled notifications arrive later, once or on a recurrence."
        title="Timers"
      />
      {loadError && !heartbeats ? <ErrorText>{loadError}</ErrorText> : null}
      {actionError ? <ErrorText>{actionError}</ErrorText> : null}

      <section aria-labelledby="heartbeats-heading" className="mt-3">
        <SectionHeading id="heartbeats-heading" title="Heartbeats" />
        {heartbeats === null ? (
          loadError ? null : (
            <Skeleton className="h-20 w-full" />
          )
        ) : heartbeats.length === 0 ? (
          <EmptyState
            action={<CopyField className="w-full max-w-md text-left" value={CLI_HEARTBEAT} />}
            description="Register one, give your job its secret ping URL, and Pagewell tells you when the pings stop."
            icon={<AlarmsIcon />}
            title="No heartbeats yet"
          />
        ) : (
          <ul className={LIST_PANEL}>
            {heartbeats.map((heartbeat) => {
              const status = STATUS[heartbeat.status];
              const busy = busyId === heartbeat.id;
              return (
                <li
                  className="flex min-w-0 flex-col gap-3 py-4 sm:flex-row sm:items-start sm:gap-5"
                  key={heartbeat.id}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="max-w-full min-w-0 truncate text-body leading-6 font-medium text-fg">
                        {heartbeat.name}
                      </p>
                      <Badge tone={status.tone}>{status.label}</Badge>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <span className={META_CHIP}>
                        Every {every(heartbeat.periodSeconds)}, grace{" "}
                        {heartbeat.graceSeconds === 0 ? "none" : every(heartbeat.graceSeconds)}
                      </span>
                      <span className={META_CHIP}>
                        {heartbeat.lastPingAt
                          ? `Last ping ${relativeTime(heartbeat.lastPingAt)}${
                              heartbeat.lastPingStatus === "fail" ? " (failed)" : ""
                            }`
                          : "No ping yet"}
                      </span>
                      {heartbeat.oncallGroupId ? (
                        <span className={META_CHIP}>Pages on-call</span>
                      ) : null}
                      {heartbeat.alertCount > 0 ? (
                        <span className={META_CHIP}>{heartbeat.alertCount} alerts sent</span>
                      ) : null}
                    </div>
                    {heartbeat.lastPingMessage ? (
                      <p className="mt-1 truncate text-small text-fg-muted">
                        {heartbeat.lastPingMessage}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void act(
                          heartbeat.id,
                          () =>
                            api.updateHeartbeat(heartbeat.id, {
                              paused: heartbeat.status !== "paused",
                            }),
                          "Couldn't update this heartbeat.",
                        )
                      }
                      size="sm"
                      variant="ghost"
                    >
                      {heartbeat.status === "paused" ? "Resume" : "Pause"}
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void act(
                          heartbeat.id,
                          async () => setSecret(await api.rotateHeartbeat(heartbeat.id)),
                          "Couldn't rotate this heartbeat.",
                        )
                      }
                      size="sm"
                      variant="ghost"
                    >
                      New URL
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setConfirmError(null);
                        setDeleting(heartbeat);
                      }}
                      size="sm"
                      variant="ghost"
                    >
                      Delete
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="scheduled-heading" className="mt-10">
        <SectionHeading id="scheduled-heading" title="Scheduled notifications" />
        {scheduled === null ? (
          loadError ? null : (
            <Skeleton className="h-20 w-full" />
          )
        ) : scheduled.length === 0 ? (
          <EmptyState
            action={<CopyField className="w-full max-w-md text-left" value={CLI_SCHEDULED} />}
            description="Agents and the CLI can send a notification later, or on a schedule that follows your time zone."
            icon={<AlarmsIcon />}
            title="Nothing scheduled"
          />
        ) : (
          <ul className={LIST_PANEL}>
            {scheduled.map((item) => (
              <li
                className="flex min-w-0 flex-col gap-3 py-4 sm:flex-row sm:items-start sm:gap-5"
                key={item.id}
              >
                <div className="min-w-0 flex-1">
                  <p className="max-w-full min-w-0 truncate text-body leading-6 font-medium text-fg">
                    {item.title}
                  </p>
                  <p className="mt-0.5 truncate text-small text-fg-muted">{item.body}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <span className={META_CHIP}>{describeRecurrence(item.recurrence)}</span>
                    {item.maxRuns ? (
                      <span className={META_CHIP}>
                        {item.runCount} of {item.maxRuns} sent
                      </span>
                    ) : null}
                    {item.lastError ? <span className={META_CHIP}>Last send failed</span> : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-3 sm:flex-col sm:items-end">
                  <p className="text-small font-medium whitespace-nowrap text-fg tabular-nums">
                    {item.nextRunAt ? when.format(Date.parse(item.nextRunAt)) : "Done"}
                  </p>
                  <Button
                    disabled={busyId === item.id}
                    onClick={() => {
                      setConfirmError(null);
                      setCanceling(item);
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    Cancel
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {creating ? (
        <CreateHeartbeatDialog
          onClose={() => setCreating(false)}
          onCreated={(result) => {
            setCreating(false);
            setSecret(result);
            void load();
          }}
        />
      ) : null}

      <Dialog
        footer={<Button onClick={() => setSecret(null)}>I've saved it</Button>}
        onClose={() => setSecret(null)}
        open={secret !== null}
        size="md"
        title="Ping URL"
      >
        {secret ? (
          <div className="flex flex-col gap-4">
            <p className="text-small text-fg-muted">
              These URLs are secrets and are shown only now. Put them in the job's environment: call
              the first when the job succeeds, the second when it fails.
            </p>
            <CopyField label="Ping (success)" secret value={secret.pingUrl} />
            <CopyField label="Ping (failure, alerts at once)" secret value={secret.failUrl} />
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        busy={busyId === deleting?.id}
        confirmLabel="Delete heartbeat"
        danger
        description={
          deleting ? `“${deleting.name}” stops alerting and its ping URL stops working.` : undefined
        }
        error={confirmError}
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
        open={deleting !== null}
        title="Delete this heartbeat?"
      />
      <ConfirmDialog
        busy={busyId === canceling?.id}
        cancelLabel="Keep"
        confirmLabel="Cancel notification"
        danger
        description={canceling ? `“${canceling.title}” won't be sent.` : undefined}
        error={confirmError}
        onClose={() => setCanceling(null)}
        onConfirm={confirmCancel}
        open={canceling !== null}
        title="Cancel this scheduled notification?"
      />
    </div>
  );
}

function CreateHeartbeatDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (result: HeartbeatSecretResult) => void;
}) {
  const formId = useId();
  const [name, setName] = useState("");
  const [period, setPeriod] = useState("86400");
  const [grace, setGrace] = useState("300");
  const [alertFirst, setAlertFirst] = useState("no");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError("Give the heartbeat a name.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onCreated(
        await api.createHeartbeat({
          name: name.trim(),
          periodSeconds: Number(period),
          graceSeconds: Number(grace),
          ...(alertFirst === "yes" ? { alertIfNeverPinged: true } : {}),
        }),
      );
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't create the heartbeat."));
      setSaving(false);
    }
  };

  return (
    <Dialog
      busy={saving}
      footer={
        <>
          <Button disabled={saving} onClick={onClose} variant="secondary">
            Cancel
          </Button>
          <Button form={formId} loading={saving} type="submit" variant="primary">
            Create heartbeat
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="md"
      title="New heartbeat"
    >
      <form className="flex flex-col gap-4" id={formId} noValidate onSubmit={submit}>
        <Field label="Name">
          <Input
            data-autofocus
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            placeholder="Nightly backup"
            value={name}
          />
        </Field>
        <Field label="Expected every">
          <Select onValueChange={setPeriod} options={PERIOD_OPTIONS} value={period} />
        </Field>
        <Field hint="Extra time before Pagewell alerts." label="Grace">
          <Select onValueChange={setGrace} options={GRACE_OPTIONS} value={grace} />
        </Field>
        <Field hint="Off keeps it quiet until the job pings once." label="Alert if it never pings">
          <Select
            onValueChange={setAlertFirst}
            options={[
              { value: "no", label: "No" },
              { value: "yes", label: "Yes" },
            ]}
            value={alertFirst}
          />
        </Field>
        {error ? <ErrorText>{error}</ErrorText> : null}
      </form>
    </Dialog>
  );
}
