import { createHash, randomBytes } from "node:crypto";
import {
  HEARTBEAT_MAX_PER_USER,
  HEARTBEAT_PING_MESSAGE_MAX_CHARS,
  HEARTBEAT_PINGS_PER_MINUTE,
  type HeartbeatCreateInput,
  type HeartbeatDto,
  type HeartbeatSecretResult,
  type HeartbeatStatus,
  type HeartbeatUpdateInput,
  type OncallPageUrgency,
  sanitizeDisplayText,
} from "@pagewell/contracts";
import { and, asc, count, eq, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { db } from "../db";
import { heartbeat } from "../db/schema";
import { env } from "../env";
import { newId } from "./id";
import { memberGroup, raisePage, resolvePageByKey } from "./oncall";
import { reportServerError } from "./ops";
import { sendNotice } from "./teams";

export type HeartbeatRow = typeof heartbeat.$inferSelect;

export type HeartbeatOutcome<T> =
  | { ok: true; status: 200 | 201; data: T }
  | { ok: false; status: 400 | 404 | 409; error: string };

const WORKER_INTERVAL_MS = 10_000;
const WORKER_BATCH_LIMIT = 100;
const PAGE_RETRY_MS = 60_000;
/**
 * Gaps between repeat alerts while a heartbeat stays down: alerts go out at
 * 0, 30 min, 2 h, 6 h and 24 h after the first, then stop. Gaps run from the
 * previous alert, not from when the heartbeat went down, so a restart after
 * a long outage does not release a burst.
 */
export const HEARTBEAT_ALERT_GAPS_MS = [30 * 60_000, 90 * 60_000, 4 * 3_600_000, 18 * 3_600_000];
const RATE_WINDOW_MS = 60_000;
const PAGE_SOURCE_NAME = "Pagewell heartbeat";

const TOKEN_PATTERN = /^hbt_[A-Za-z0-9_-]{32}$/;

/** A ping secret with 192 bits of entropy. Only its hash is stored. */
export function generateHeartbeatToken(): string {
  return `hbt_${randomBytes(24).toString("base64url")}`;
}

export function hashHeartbeatToken(token: string): string {
  return createHash("sha256")
    .update("pagewell:heartbeat-token:v1\0", "utf8")
    .update(token, "utf8")
    .digest("hex");
}

export function pingUrlFor(token: string): string {
  return `${env.APP_URL.replace(/\/$/, "")}/hooks/ping/${token}`;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

function parseUrgency(value: string | null): OncallPageUrgency | null {
  return value === "high" || value === "low" ? value : null;
}

function statusOf(row: HeartbeatRow, nowMs: number): HeartbeatStatus {
  if (row.paused) return "paused";
  if (
    (row.downSince && !row.recoveredAt) ||
    (row.deadlineAt && row.deadlineAt.getTime() <= nowMs && !row.recoveredAt)
  ) {
    return "down";
  }
  return row.lastPingAt ? "up" : "waiting";
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

export function toHeartbeatDto(row: HeartbeatRow, nowMs = Date.now()): HeartbeatDto {
  return {
    id: row.id,
    name: row.name,
    periodSeconds: row.periodSeconds,
    graceSeconds: row.graceSeconds,
    oncallGroupId: row.oncallGroupId,
    urgency: parseUrgency(row.urgency),
    alertIfNeverPinged: row.alertIfNeverPinged,
    status: statusOf(row, nowMs),
    lastPingAt: iso(row.lastPingAt),
    lastPingStatus:
      row.lastPingStatus === "ok" || row.lastPingStatus === "fail" ? row.lastPingStatus : null,
    lastPingMessage: row.lastPingMessage,
    pingCount: row.pingCount,
    deadlineAt: row.paused ? null : iso(row.deadlineAt),
    downSince: row.paused ? null : iso(row.downSince),
    alertCount: row.alertCount,
    lastAlertAt: iso(row.lastAlertAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function secretResult(row: HeartbeatRow, token: string, nowMs: number): HeartbeatSecretResult {
  const pingUrl = pingUrlFor(token);
  return { heartbeat: toHeartbeatDto(row, nowMs), pingUrl, failUrl: `${pingUrl}/fail` };
}

function windowMs(row: Pick<HeartbeatRow, "periodSeconds" | "graceSeconds">): number {
  return (row.periodSeconds + row.graceSeconds) * 1000;
}

export async function listHeartbeats(userId: string, nowMs = Date.now()): Promise<HeartbeatDto[]> {
  const rows = await db
    .select()
    .from(heartbeat)
    .where(eq(heartbeat.userId, userId))
    .orderBy(asc(heartbeat.normalizedName))
    .limit(HEARTBEAT_MAX_PER_USER);
  return rows.map((row) => toHeartbeatDto(row, nowMs));
}

export async function getHeartbeat(
  userId: string,
  id: string,
  nowMs = Date.now(),
): Promise<HeartbeatDto | null> {
  const [row] = await db
    .select()
    .from(heartbeat)
    .where(and(eq(heartbeat.id, id), eq(heartbeat.userId, userId)))
    .limit(1);
  return row ? toHeartbeatDto(row, nowMs) : null;
}

async function checkGroup(
  userId: string,
  groupId: string | null | undefined,
): Promise<string | null> {
  if (!groupId) return null;
  return (await memberGroup(groupId, userId)) ? null : "On-call group not found";
}

export async function createHeartbeat(
  userId: string,
  input: HeartbeatCreateInput,
  nowMs = Date.now(),
): Promise<HeartbeatOutcome<HeartbeatSecretResult>> {
  const groupError = await checkGroup(userId, input.oncall);
  if (groupError) return { ok: false, status: 404, error: groupError };
  if (input.urgency && !input.oncall) {
    return { ok: false, status: 400, error: "urgency needs oncall" };
  }

  const [existingCount] = await db
    .select({ value: count() })
    .from(heartbeat)
    .where(eq(heartbeat.userId, userId));
  if ((existingCount?.value ?? 0) >= HEARTBEAT_MAX_PER_USER) {
    return {
      ok: false,
      status: 409,
      error: `Heartbeat limit reached (${HEARTBEAT_MAX_PER_USER} per account)`,
    };
  }

  const token = generateHeartbeatToken();
  const now = new Date(nowMs);
  const values: typeof heartbeat.$inferInsert = {
    id: newId("hb"),
    userId,
    name: input.name,
    normalizedName: normalizeName(input.name),
    tokenHash: hashHeartbeatToken(token),
    periodSeconds: input.periodSeconds,
    graceSeconds: input.graceSeconds,
    oncallGroupId: input.oncall ?? null,
    urgency: input.urgency ?? null,
    alertIfNeverPinged: input.alertIfNeverPinged ?? false,
    paused: input.paused ?? false,
    // A heartbeat that was not asked to alert before its first ping has no deadline yet.
    deadlineAt:
      input.alertIfNeverPinged && !input.paused ? new Date(nowMs + windowMs(input)) : null,
    createdAt: now,
    updatedAt: now,
  };
  try {
    const [created] = await db.insert(heartbeat).values(values).returning();
    if (!created) return { ok: false, status: 409, error: "Could not create heartbeat" };
    return { ok: true, status: 201, data: secretResult(created, token, nowMs) };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, status: 409, error: "A heartbeat with that name already exists" };
    }
    throw error;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

export async function updateHeartbeat(
  userId: string,
  id: string,
  input: HeartbeatUpdateInput,
  nowMs = Date.now(),
): Promise<HeartbeatOutcome<{ heartbeat: HeartbeatDto }>> {
  if (Object.keys(input).length === 0) {
    return { ok: false, status: 400, error: "At least one heartbeat field is required" };
  }
  const [existing] = await db
    .select()
    .from(heartbeat)
    .where(and(eq(heartbeat.id, id), eq(heartbeat.userId, userId)))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: "Heartbeat not found" };

  const groupError = await checkGroup(userId, input.oncall);
  if (groupError) return { ok: false, status: 404, error: groupError };
  const oncallGroupId = input.oncall !== undefined ? input.oncall : existing.oncallGroupId;
  const urgency = input.urgency !== undefined ? input.urgency : parseUrgency(existing.urgency);
  if (urgency && !oncallGroupId) {
    return { ok: false, status: 400, error: "urgency needs oncall" };
  }

  const next = {
    periodSeconds: input.periodSeconds ?? existing.periodSeconds,
    graceSeconds: input.graceSeconds ?? existing.graceSeconds,
    alertIfNeverPinged: input.alertIfNeverPinged ?? existing.alertIfNeverPinged,
    paused: input.paused ?? existing.paused,
  };
  const now = new Date(nowMs);
  const resuming = existing.paused && !next.paused;
  const pausing = !existing.paused && next.paused;
  const windowChanged =
    next.periodSeconds !== existing.periodSeconds ||
    next.graceSeconds !== existing.graceSeconds ||
    next.alertIfNeverPinged !== existing.alertIfNeverPinged;

  let state: Partial<typeof heartbeat.$inferInsert> = {};
  if (pausing) {
    state = { nextAlertAt: null, recoveredAt: null };
  } else if (resuming) {
    // A fresh window: the time spent paused must not read as a missed ping.
    state = {
      deadlineAt:
        existing.lastPingAt || next.alertIfNeverPinged ? new Date(nowMs + windowMs(next)) : null,
      downSince: null,
      nextAlertAt: null,
      recoveredAt: null,
      alertCount: 0,
    };
  } else if (windowChanged && !next.paused) {
    if (existing.lastPingAt) {
      state = { deadlineAt: new Date(existing.lastPingAt.getTime() + windowMs(next)) };
    } else {
      state = { deadlineAt: next.alertIfNeverPinged ? new Date(nowMs + windowMs(next)) : null };
    }
  }

  try {
    const [updated] = await db
      .update(heartbeat)
      .set({
        ...(input.name !== undefined
          ? { name: input.name, normalizedName: normalizeName(input.name) }
          : {}),
        periodSeconds: next.periodSeconds,
        graceSeconds: next.graceSeconds,
        alertIfNeverPinged: next.alertIfNeverPinged,
        paused: next.paused,
        oncallGroupId,
        urgency,
        ...state,
        updatedAt: now,
      })
      .where(and(eq(heartbeat.id, id), eq(heartbeat.userId, userId)))
      .returning();
    if (!updated) return { ok: false, status: 404, error: "Heartbeat not found" };
    return { ok: true, status: 200, data: { heartbeat: toHeartbeatDto(updated, nowMs) } };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, status: 409, error: "A heartbeat with that name already exists" };
    }
    throw error;
  }
}

/** Replaces the ping secret; the old URL stops working at once. */
export async function rotateHeartbeat(
  userId: string,
  id: string,
  nowMs = Date.now(),
): Promise<HeartbeatOutcome<HeartbeatSecretResult>> {
  const token = generateHeartbeatToken();
  const [updated] = await db
    .update(heartbeat)
    .set({ tokenHash: hashHeartbeatToken(token), updatedAt: new Date(nowMs) })
    .where(and(eq(heartbeat.id, id), eq(heartbeat.userId, userId)))
    .returning();
  if (!updated) return { ok: false, status: 404, error: "Heartbeat not found" };
  return { ok: true, status: 200, data: secretResult(updated, token, nowMs) };
}

export async function deleteHeartbeat(
  userId: string,
  id: string,
): Promise<HeartbeatOutcome<{ deleted: true }>> {
  const [removed] = await db
    .delete(heartbeat)
    .where(and(eq(heartbeat.id, id), eq(heartbeat.userId, userId)))
    .returning();
  if (!removed) return { ok: false, status: 404, error: "Heartbeat not found" };
  await resolveOpenPage(removed);
  return { ok: true, status: 200, data: { deleted: true } };
}

export type PingResult = "recorded" | "paused" | "limited" | "unknown";

export function cleanPingMessage(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = sanitizeDisplayText(raw).replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, HEARTBEAT_PING_MESSAGE_MAX_CHARS) : null;
}

/**
 * Records a ping with a single conditional UPDATE on the unique token hash.
 * The same statement enforces the per-heartbeat rate limit (a rolling-minute
 * counter), pushes the deadline out, and marks an open incident as
 * recovered; a failure ping opens an incident for the worker to alert on.
 * Only a miss reads again, to tell unknown, paused and rate-limited apart.
 */
export async function recordPing(
  token: string,
  kind: "ok" | "fail",
  message: string | null,
  nowMs = Date.now(),
): Promise<PingResult> {
  if (!TOKEN_PATTERN.test(token)) return "unknown";
  const tokenHash = hashHeartbeatToken(token);
  const windowStart = nowMs - RATE_WINDOW_MS;
  const inWindow = sql`${heartbeat.windowStartedAt} is not null and ${heartbeat.windowStartedAt} > ${windowStart}`;
  const deadline = sql`${nowMs} + (${heartbeat.periodSeconds} + ${heartbeat.graceSeconds}) * 1000`;

  const [hit] = await db
    .update(heartbeat)
    .set({
      lastPingAt: new Date(nowMs),
      lastPingStatus: kind,
      lastPingMessage: message,
      pingCount: sql`${heartbeat.pingCount} + 1`,
      deadlineAt: deadline,
      windowStartedAt: sql`case when ${inWindow} then ${heartbeat.windowStartedAt} else ${nowMs} end`,
      windowCount: sql`case when ${inWindow} then ${heartbeat.windowCount} + 1 else 1 end`,
      ...(kind === "ok"
        ? {
            recoveredAt: sql`case when ${heartbeat.downSince} is not null then ${nowMs} else null end`,
          }
        : {
            downSince: sql`coalesce(${heartbeat.downSince}, ${nowMs})`,
            nextAlertAt: sql`case when ${heartbeat.downSince} is null then ${nowMs} else ${heartbeat.nextAlertAt} end`,
            recoveredAt: null,
          }),
    })
    .where(
      and(
        eq(heartbeat.tokenHash, tokenHash),
        eq(heartbeat.paused, false),
        or(
          isNull(heartbeat.windowStartedAt),
          lte(heartbeat.windowStartedAt, new Date(windowStart)),
          lt(heartbeat.windowCount, HEARTBEAT_PINGS_PER_MINUTE),
        ),
      ),
    )
    .returning({ id: heartbeat.id });
  if (hit) return "recorded";

  const [row] = await db
    .select({ paused: heartbeat.paused })
    .from(heartbeat)
    .where(eq(heartbeat.tokenHash, tokenHash))
    .limit(1);
  if (!row) return "unknown";
  return row.paused ? "paused" : "limited";
}

function humanDuration(seconds: number): string {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86_400) return `${Math.round(seconds / 360) / 10} h`;
  return `${Math.round(seconds / 8640) / 10} days`;
}

function alertText(row: HeartbeatRow, nowMs: number): { title: string; body: string } {
  const repeat = row.alertCount > 1;
  if (row.lastPingStatus === "fail") {
    return {
      title: `Heartbeat failed: ${row.name}`,
      body: row.lastPingMessage
        ? `The job reported a failure: ${row.lastPingMessage}`
        : "The job reported a failure.",
    };
  }
  const since = row.lastPingAt
    ? `Last ping ${humanDuration((nowMs - row.lastPingAt.getTime()) / 1000)} ago.`
    : "It has not pinged yet.";
  return {
    title: `${repeat ? "Still down" : "Heartbeat missed"}: ${row.name}`,
    body: `Expected every ${humanDuration(row.periodSeconds)} (+${humanDuration(row.graceSeconds)} grace). ${since}`,
  };
}

function dedupKeyOf(row: Pick<HeartbeatRow, "id">): string {
  return `heartbeat:${row.id}`;
}

async function resolveOpenPage(row: HeartbeatRow): Promise<void> {
  if (!row.oncallGroupId) return;
  try {
    await resolvePageByKey({
      groupId: row.oncallGroupId,
      dedupKey: dedupKeyOf(row),
      actorUserId: row.userId,
      via: PAGE_SOURCE_NAME,
    });
  } catch (error) {
    console.error("[heartbeats] Could not resolve page", error);
  }
}

/** Returns `retry` when the page was refused by a rate limit and should be raised again soon. */
async function deliverAlert(row: HeartbeatRow, nowMs: number): Promise<"sent" | "retry"> {
  const { title, body } = alertText(row, nowMs);
  const group = row.oncallGroupId ? await memberGroup(row.oncallGroupId, row.userId) : undefined;
  if (group) {
    const outcome = await raisePage({
      group: group.group,
      input: {
        title,
        body,
        dedupKey: dedupKeyOf(row),
        ...(parseUrgency(row.urgency)
          ? { urgency: parseUrgency(row.urgency) as OncallPageUrgency }
          : {}),
      },
      creatorUserId: row.userId,
      sourceName: PAGE_SOURCE_NAME,
    });
    if (!outcome.ok && outcome.status === 429) return "retry";
    return "sent";
  }
  await sendNotice([row.userId], {
    title,
    body,
    sourceName: PAGE_SOURCE_NAME,
    conversationKey: `heartbeat-${row.id}`,
  });
  return "sent";
}

async function deliverRecovery(row: HeartbeatRow, nowMs: number): Promise<void> {
  const group = row.oncallGroupId ? await memberGroup(row.oncallGroupId, row.userId) : undefined;
  if (group) {
    await resolveOpenPage(row);
    return;
  }
  const downFor = row.downSince ? humanDuration((nowMs - row.downSince.getTime()) / 1000) : null;
  await sendNotice([row.userId], {
    title: `Heartbeat recovered: ${row.name}`,
    body: downFor ? `Pinged again after about ${downFor} down.` : "Pinged again.",
    sourceName: PAGE_SOURCE_NAME,
    conversationKey: `heartbeat-${row.id}`,
  });
}

/**
 * One worker pass, in this order: clear recovered incidents (sending the
 * recovery), open incidents for overdue heartbeats, then send due alerts.
 * Each step claims its rows with a conditional UPDATE, so overlapping passes
 * or processes cannot send the same alert twice, and every instant lives in
 * the table, so a restart resumes where it stopped.
 */
export async function processHeartbeatWork(nowMs = Date.now()): Promise<number> {
  const now = new Date(nowMs);
  let sent = 0;

  const recovered = await db
    .select()
    .from(heartbeat)
    .where(isNotNull(heartbeat.recoveredAt))
    .limit(WORKER_BATCH_LIMIT);
  for (const row of recovered) {
    const [claimed] = await db
      .update(heartbeat)
      .set({ recoveredAt: null, downSince: null, nextAlertAt: null, alertCount: 0, updatedAt: now })
      .where(and(eq(heartbeat.id, row.id), eq(heartbeat.recoveredAt, row.recoveredAt as Date)))
      .returning({ id: heartbeat.id });
    if (!claimed || row.alertCount === 0) continue;
    try {
      await deliverRecovery(row, nowMs);
      sent += 1;
    } catch (error) {
      console.error(`[heartbeats] Recovery failed for ${row.id}`, error);
      reportServerError("Heartbeat recovery", error);
    }
  }

  await db
    .update(heartbeat)
    .set({ downSince: sql`${heartbeat.deadlineAt}`, nextAlertAt: now, updatedAt: now })
    .where(
      and(
        eq(heartbeat.paused, false),
        isNull(heartbeat.downSince),
        isNotNull(heartbeat.deadlineAt),
        lte(heartbeat.deadlineAt, now),
      ),
    );

  const due = await db
    .select()
    .from(heartbeat)
    .where(
      and(
        eq(heartbeat.paused, false),
        isNotNull(heartbeat.downSince),
        isNull(heartbeat.recoveredAt),
        isNotNull(heartbeat.nextAlertAt),
        lte(heartbeat.nextAlertAt, now),
      ),
    )
    .orderBy(asc(heartbeat.nextAlertAt))
    .limit(WORKER_BATCH_LIMIT);
  for (const row of due) {
    const pages = Boolean(row.oncallGroupId);
    // A page escalates on its own schedule, so it is raised once; a notification repeats.
    const gap = pages ? undefined : HEARTBEAT_ALERT_GAPS_MS[row.alertCount];
    const [claimed] = await db
      .update(heartbeat)
      .set({
        alertCount: row.alertCount + 1,
        lastAlertAt: now,
        nextAlertAt: gap === undefined ? null : new Date(nowMs + gap),
        updatedAt: now,
      })
      .where(
        and(
          eq(heartbeat.id, row.id),
          eq(heartbeat.alertCount, row.alertCount),
          eq(heartbeat.nextAlertAt, row.nextAlertAt as Date),
          isNull(heartbeat.recoveredAt),
          eq(heartbeat.paused, false),
        ),
      )
      .returning();
    if (!claimed) continue;
    try {
      const outcome = await deliverAlert(claimed, nowMs);
      if (outcome === "retry") {
        await db
          .update(heartbeat)
          .set({ alertCount: row.alertCount, nextAlertAt: new Date(nowMs + PAGE_RETRY_MS) })
          .where(and(eq(heartbeat.id, row.id), eq(heartbeat.alertCount, claimed.alertCount)));
        continue;
      }
      sent += 1;
    } catch (error) {
      console.error(`[heartbeats] Alert failed for ${row.id}`, error);
      reportServerError("Heartbeat alert", error);
    }
  }
  return sent;
}

let inFlight: Promise<void> | null = null;

function runWorkerTick(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = processHeartbeatWork()
    .then(() => undefined)
    .catch((error: unknown) => {
      console.error("[heartbeats] Worker tick failed", error);
      reportServerError("Heartbeat worker", error);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Polls every 10 s with a re-entrancy guard; all timers live in SQLite, so restarts resume. */
export function startHeartbeatWorker(): () => void {
  void runWorkerTick();
  const timer = setInterval(() => void runWorkerTick(), WORKER_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
