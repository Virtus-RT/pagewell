import {
  SCHEDULED_SEND_MAX_ACTIVE_PER_USER,
  type ScheduledSendCreateInput,
  type ScheduledSendCreateResult,
  type ScheduledSendDto,
  type ScheduledSendListFilter,
  type ScheduledSendStatus,
  type ScheduledSendUpdateInput,
  type ScheduleRecurrence,
  scheduleRecurrenceSchema,
} from "@pagewell/contracts";
import { and, asc, count, desc, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";
import { db } from "../db";
import { apiToken, scheduledSend } from "../db/schema";
import { newId } from "./id";
import { reportServerError } from "./ops";
import { nextSlotAfter } from "./recurrence";

export type ScheduledSendRow = typeof scheduledSend.$inferSelect;
type ApiTokenRow = typeof apiToken.$inferSelect;

export type ScheduledSendOutcome<T> =
  | { ok: true; status: 200 | 201; data: T }
  | { ok: false; status: 400 | 404 | 409; error: string };

const PAST_GRACE_MS = 10_000;
const MAX_FUTURE_MS = 365 * 24 * 60 * 60 * 1000;
const TERMINAL_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const WORKER_INTERVAL_MS = 10_000;
const WORKER_BATCH_LIMIT = 50;
/** How long a worker holds a due slot before another pass may retry it. */
const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 3;

const TERMINAL_STATUSES = ["completed", "canceled", "failed"] as const;

/** The notification fields a schedule stores, in the shape the agent notification route takes. */
const PAYLOAD_FIELDS = [
  "title",
  "body",
  "imageUrl",
  "url",
  "deviceIds",
  "project",
  "summary",
  "bodyFormat",
  "appId",
] as const;
type PayloadField = (typeof PAYLOAD_FIELDS)[number];
type Payload = Partial<Record<PayloadField, unknown>>;

function pickPayload(input: Record<string, unknown>, base: Payload = {}): Payload {
  const payload: Payload = { ...base };
  for (const field of PAYLOAD_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    if (value === null) delete payload[field];
    else payload[field] = value;
  }
  return payload;
}

function parseStatus(value: string): ScheduledSendStatus {
  return (
    (["scheduled", "completed", "canceled", "failed"] as const).find((s) => s === value) ??
    "scheduled"
  );
}

function parseRecurrence(value: unknown): ScheduleRecurrence | null {
  if (value == null) return null;
  const parsed = scheduleRecurrenceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

export function toScheduledSendDto(row: ScheduledSendRow): ScheduledSendDto {
  const payload = row.payload as Payload;
  return {
    id: row.id,
    key: row.key,
    title: String(payload.title ?? "Pagewell"),
    body: String(payload.body ?? ""),
    imageUrl: (payload.imageUrl as string | undefined) ?? null,
    url: (payload.url as string | undefined) ?? null,
    deviceIds: (payload.deviceIds as string[] | undefined) ?? null,
    project: (payload.project as string | undefined) ?? null,
    summary: (payload.summary as string | undefined) ?? null,
    bodyFormat: (payload.bodyFormat as "text" | "markdown" | undefined) ?? null,
    appId: (payload.appId as string | undefined) ?? null,
    sendAt: row.sendAt.toISOString(),
    nextRunAt: iso(row.nextRunAt),
    recurrence: parseRecurrence(row.recurrence),
    endsAt: iso(row.endsAt),
    maxRuns: row.maxRuns,
    runCount: row.runCount,
    status: parseStatus(row.status),
    lastRunAt: iso(row.lastRunAt),
    lastNotificationId: row.lastNotificationId,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function checkSendAt(
  iso: string,
  nowMs: number,
): { ok: true; at: Date } | { ok: false; error: string } {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return { ok: false, error: "Invalid sendAt timestamp" };
  if (ms < nowMs - PAST_GRACE_MS) return { ok: false, error: "sendAt must not be in the past" };
  if (ms > nowMs + MAX_FUTURE_MS) return { ok: false, error: "sendAt must be within 1 year" };
  return { ok: true, at: new Date(Math.max(ms, nowMs)) };
}

function checkEndsAt(endsAt: Date | null, firstSlot: Date): string | null {
  return endsAt && endsAt.getTime() < firstSlot.getTime()
    ? "endsAt must not be before the first send"
    : null;
}

export async function listScheduledSends(
  userId: string,
  options: { status?: ScheduledSendListFilter; limit?: number } = {},
): Promise<ScheduledSendDto[]> {
  const filter = options.status ?? "upcoming";
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)));
  const own = eq(scheduledSend.userId, userId);
  const rows =
    filter === "upcoming"
      ? await db
          .select()
          .from(scheduledSend)
          .where(and(own, eq(scheduledSend.status, "scheduled")))
          .orderBy(asc(scheduledSend.nextRunAt))
          .limit(limit)
      : filter === "history"
        ? await db
            .select()
            .from(scheduledSend)
            .where(and(own, inArray(scheduledSend.status, [...TERMINAL_STATUSES])))
            .orderBy(desc(scheduledSend.updatedAt))
            .limit(limit)
        : await db
            .select()
            .from(scheduledSend)
            .where(own)
            .orderBy(desc(scheduledSend.updatedAt))
            .limit(limit);
  return rows.map(toScheduledSendDto);
}

export async function getScheduledSend(
  userId: string,
  id: string,
): Promise<ScheduledSendDto | null> {
  const [row] = await db
    .select()
    .from(scheduledSend)
    .where(and(eq(scheduledSend.id, id), eq(scheduledSend.userId, userId)))
    .limit(1);
  return row ? toScheduledSendDto(row) : null;
}

export async function createScheduledSend(
  userId: string,
  tokenId: string,
  input: ScheduledSendCreateInput,
  nowMs = Date.now(),
): Promise<ScheduledSendOutcome<ScheduledSendCreateResult>> {
  const checked = checkSendAt(input.sendAt, nowMs);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  const endsError = checkEndsAt(endsAt, checked.at);
  if (endsError) return { ok: false, status: 400, error: endsError };

  const now = new Date(nowMs);
  const key = input.key?.trim() || null;
  const values = {
    tokenId,
    key,
    payload: pickPayload(input),
    sendAt: checked.at,
    nextRunAt: checked.at,
    recurrence: input.recurrence ?? null,
    endsAt,
    maxRuns: input.maxRuns ?? null,
    runCount: 0,
    status: "scheduled",
    leaseUntil: null,
    attempts: 0,
    lastError: null,
    updatedAt: now,
  } satisfies Partial<typeof scheduledSend.$inferInsert>;

  if (key) {
    const [updated] = await db
      .update(scheduledSend)
      .set(values)
      .where(
        and(
          eq(scheduledSend.userId, userId),
          eq(scheduledSend.key, key),
          eq(scheduledSend.status, "scheduled"),
        ),
      )
      .returning();
    if (updated) {
      return {
        ok: true,
        status: 200,
        data: { scheduledSend: toScheduledSendDto(updated), upserted: true },
      };
    }
  }

  const [active] = await db
    .select({ value: count() })
    .from(scheduledSend)
    .where(and(eq(scheduledSend.userId, userId), eq(scheduledSend.status, "scheduled")));
  if ((active?.value ?? 0) >= SCHEDULED_SEND_MAX_ACTIVE_PER_USER) {
    return {
      ok: false,
      status: 409,
      error: `Scheduled send limit reached (${SCHEDULED_SEND_MAX_ACTIVE_PER_USER} per account)`,
    };
  }

  const [created] = await db
    .insert(scheduledSend)
    .values({ id: newId("sch"), userId, ...values, createdAt: now })
    .returning();
  if (!created) return { ok: false, status: 409, error: "Could not schedule send" };
  return {
    ok: true,
    status: 201,
    data: { scheduledSend: toScheduledSendDto(created), upserted: false },
  };
}

export async function updateScheduledSend(
  userId: string,
  id: string,
  input: ScheduledSendUpdateInput,
  nowMs = Date.now(),
): Promise<ScheduledSendOutcome<{ scheduledSend: ScheduledSendDto }>> {
  if (Object.keys(input).length === 0) {
    return { ok: false, status: 400, error: "At least one scheduled send field is required" };
  }
  const [existing] = await db
    .select()
    .from(scheduledSend)
    .where(and(eq(scheduledSend.id, id), eq(scheduledSend.userId, userId)))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: "Scheduled send not found" };
  if (existing.status !== "scheduled") {
    return {
      ok: false,
      status: 409,
      error: `Cannot edit a scheduled send that is already ${existing.status}`,
    };
  }

  const restart = input.sendAt !== undefined;
  let sendAt = existing.sendAt;
  let nextRunAt = existing.nextRunAt as Date;
  if (restart) {
    const checked = checkSendAt(input.sendAt as string, nowMs);
    if (!checked.ok) return { ok: false, status: 400, error: checked.error };
    sendAt = checked.at;
    nextRunAt = checked.at;
  }
  const endsAt =
    input.endsAt !== undefined ? (input.endsAt ? new Date(input.endsAt) : null) : existing.endsAt;
  const endsError = checkEndsAt(endsAt, nextRunAt);
  if (endsError) return { ok: false, status: 400, error: endsError };

  const [updated] = await db
    .update(scheduledSend)
    .set({
      payload: pickPayload(input, existing.payload as Payload),
      sendAt,
      nextRunAt,
      ...(restart ? { runCount: 0, attempts: 0, leaseUntil: null } : {}),
      ...(input.recurrence !== undefined ? { recurrence: input.recurrence } : {}),
      endsAt,
      ...(input.maxRuns !== undefined ? { maxRuns: input.maxRuns } : {}),
      updatedAt: new Date(nowMs),
    })
    .where(
      and(
        eq(scheduledSend.id, id),
        eq(scheduledSend.userId, userId),
        eq(scheduledSend.status, "scheduled"),
      ),
    )
    .returning();
  if (!updated) {
    return {
      ok: false,
      status: 409,
      error: "Scheduled send changed state before it could be updated",
    };
  }
  return { ok: true, status: 200, data: { scheduledSend: toScheduledSendDto(updated) } };
}

export async function cancelScheduledSend(
  userId: string,
  id: string,
  nowMs = Date.now(),
): Promise<ScheduledSendOutcome<{ scheduledSend: ScheduledSendDto }>> {
  const [existing] = await db
    .select()
    .from(scheduledSend)
    .where(and(eq(scheduledSend.id, id), eq(scheduledSend.userId, userId)))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: "Scheduled send not found" };
  const now = new Date(nowMs);
  const [updated] = await db
    .update(scheduledSend)
    .set({ status: "canceled", nextRunAt: null, leaseUntil: null, updatedAt: now })
    .where(
      and(
        eq(scheduledSend.id, id),
        eq(scheduledSend.userId, userId),
        eq(scheduledSend.status, "scheduled"),
      ),
    )
    .returning();
  if (!updated) {
    return { ok: false, status: 409, error: `Scheduled send is already ${existing.status}` };
  }
  return { ok: true, status: 200, data: { scheduledSend: toScheduledSendDto(updated) } };
}

/** What the delivery path answered; `status` is the HTTP status of `POST /api/agent/notifications`. */
export interface DispatchResult {
  status: number;
  notificationId?: string;
}
export type ScheduledSendDispatch = (
  token: ApiTokenRow,
  payload: Payload,
  idempotencyKey: string,
) => Promise<DispatchResult>;

/**
 * Where a series goes after delivering (or skipping) the slot `row.nextRunAt`.
 * The next slot is the first one after `nowMs`, so slots missed while the
 * server was down collapse into the one delivery that just happened.
 */
function advance(row: ScheduledSendRow, nowMs: number, delivered: boolean) {
  const runCount = row.runCount + (delivered ? 1 : 0);
  const recurrence = parseRecurrence(row.recurrence);
  const next = recurrence ? new Date(nextSlotAfter(recurrence, row.sendAt.getTime(), nowMs)) : null;
  const finished =
    !next ||
    (row.endsAt !== null && next.getTime() > row.endsAt.getTime()) ||
    (row.maxRuns !== null && runCount >= row.maxRuns);
  const status: ScheduledSendStatus = !finished
    ? "scheduled"
    : delivered || recurrence
      ? "completed"
      : "failed";
  return { runCount, nextRunAt: finished ? null : next, status };
}

function tokenUsable(token: ApiTokenRow | undefined, nowMs: number): token is ApiTokenRow {
  return Boolean(
    token &&
      !token.revokedAt &&
      (!token.expiresAt || token.expiresAt.getTime() > nowMs) &&
      token.scopes.includes("notifications:send"),
  );
}

/**
 * Delivers every due scheduled send once. A worker first takes a lease on the
 * slot with a conditional UPDATE, so concurrent passes and processes cannot
 * both deliver it; the delivery then carries an idempotency key naming the
 * slot, so a crash between sending and recording retries into a replay, not a
 * second notification.
 */
export async function processScheduledSends(
  dispatch: ScheduledSendDispatch,
  nowMs = Date.now(),
): Promise<number> {
  const now = new Date(nowMs);
  const due = await db
    .select()
    .from(scheduledSend)
    .where(
      and(
        eq(scheduledSend.status, "scheduled"),
        lte(scheduledSend.nextRunAt, now),
        or(isNull(scheduledSend.leaseUntil), lte(scheduledSend.leaseUntil, now)),
      ),
    )
    .orderBy(asc(scheduledSend.nextRunAt))
    .limit(WORKER_BATCH_LIMIT);

  let delivered = 0;
  for (const row of due) {
    const slot = row.nextRunAt as Date;
    const [claimed] = await db
      .update(scheduledSend)
      .set({ leaseUntil: new Date(nowMs + LEASE_MS), attempts: row.attempts + 1, updatedAt: now })
      .where(
        and(
          eq(scheduledSend.id, row.id),
          eq(scheduledSend.status, "scheduled"),
          eq(scheduledSend.nextRunAt, slot),
          eq(scheduledSend.attempts, row.attempts),
        ),
      )
      .returning();
    if (!claimed) continue;

    const settle = (outcome: { delivered: boolean; notificationId?: string; error?: string }) =>
      db
        .update(scheduledSend)
        .set({
          ...advance(claimed, nowMs, outcome.delivered),
          leaseUntil: null,
          attempts: 0,
          lastError: outcome.error ?? null,
          ...(outcome.delivered
            ? { lastRunAt: now, lastNotificationId: outcome.notificationId ?? null }
            : {}),
          updatedAt: now,
        })
        .where(
          and(
            eq(scheduledSend.id, claimed.id),
            eq(scheduledSend.status, "scheduled"),
            eq(scheduledSend.nextRunAt, slot),
          ),
        );

    const [token] = await db
      .select()
      .from(apiToken)
      .where(eq(apiToken.id, claimed.tokenId))
      .limit(1);
    if (!tokenUsable(token, nowMs)) {
      await settle({
        delivered: false,
        error: "The token that scheduled this send was revoked or expired",
      });
      // A series cannot continue without its token.
      await db
        .update(scheduledSend)
        .set({ status: "failed", nextRunAt: null })
        .where(and(eq(scheduledSend.id, claimed.id), eq(scheduledSend.status, "scheduled")));
      continue;
    }

    let result: DispatchResult | null = null;
    let failure = "";
    try {
      result = await dispatch(
        token,
        claimed.payload as Payload,
        `sched_${claimed.id}_${slot.getTime()}`,
      );
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      reportServerError("Scheduled send delivery", error);
    }

    if (result && (result.status === 200 || result.status === 201)) {
      await settle({
        delivered: true,
        ...(result.notificationId ? { notificationId: result.notificationId } : {}),
      });
      delivered += 1;
      continue;
    }

    const transient = !result || result.status === 429 || result.status >= 500;
    const error = failure || `Delivery was refused with status ${result?.status}`;
    if (transient && claimed.attempts < MAX_ATTEMPTS) {
      // Keep the lease: the slot is retried once it expires.
      await db
        .update(scheduledSend)
        .set({ lastError: error })
        .where(and(eq(scheduledSend.id, claimed.id), eq(scheduledSend.nextRunAt, slot)));
      continue;
    }
    await settle({ delivered: false, error });
  }
  return delivered;
}

/** Deletes terminal scheduled sends older than 90 days. */
export function sweepExpiredScheduledSends(nowMs = Date.now()): void {
  db.delete(scheduledSend)
    .where(
      and(
        inArray(scheduledSend.status, [...TERMINAL_STATUSES]),
        lt(scheduledSend.updatedAt, new Date(nowMs - TERMINAL_RETENTION_MS)),
      ),
    )
    .run();
}

let inFlight: Promise<void> | null = null;

function runWorkerTick(dispatch: ScheduledSendDispatch): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = processScheduledSends(dispatch)
    .then(() => undefined)
    .catch((error: unknown) => {
      console.error("[scheduled-sends] Worker tick failed", error);
      reportServerError("Scheduled send worker", error);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Polls every 10 s with a re-entrancy guard; schedules live in SQLite so restarts resume. */
export function startScheduledSendWorker(dispatch: ScheduledSendDispatch): () => void {
  void runWorkerTick(dispatch);
  const timer = setInterval(() => void runWorkerTick(dispatch), WORKER_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
