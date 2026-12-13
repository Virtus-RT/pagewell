import {
  DEVICE_PLATFORMS,
  PUSH_SCHEMA_VERSION,
  type PushData,
  QUIET_MAX_DIGESTS,
  QUIET_MAX_MUTES,
  QUIET_SNOOZE_MAX_MINUTES,
  type QuietMuteKind,
  type QuietPushOutcome,
  type QuietSettingsDto,
  type QuietSettingsUpdateInput,
} from "@pagewell/contracts";
import { and, asc, count, eq, inArray, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import type { ExpoPushMessage } from "expo-server-sdk";
import { db } from "../db";
import {
  device,
  event,
  project,
  quietDigest,
  quietHeld,
  quietMute,
  quietPreference,
  service,
} from "../db/schema";
import { newId } from "./id";
import { ANDROID_CHANNEL_MESSAGES_QUIET } from "./notification-options";
import { isValidTimeZone } from "./oncall-schedule";
import { reportServerError } from "./ops";
import { sendPushMessages } from "./push";
import {
  decideQuiet,
  EMPTY_QUIET_SETTINGS,
  type QuietContext,
  type QuietDecision,
  type QuietKind,
  type QuietPolicySettings,
} from "./quiet-policy";

/** Android channel for softened pushes; PagewellChannels.kt creates it with low importance. */
export const ANDROID_CHANNEL_QUIET = ANDROID_CHANNEL_MESSAGES_QUIET;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const WORKER_INTERVAL_MS = 5_000;
const WORKER_BATCH_LIMIT = 200;
const MUTED_RETENTION_MS = 30 * DAY_MS;
const STALE_CLAIM_MS = 60 * MINUTE_MS;
const SWEEP_EVERY_MS = 60 * MINUTE_MS;
const NAME_MAX_CHARS = 40;
const SUMMARY_NAMES_SHOWN = 3;

export type QuietNotificationKind = "event" | "agent_notification";

// ---------------------------------------------------------------------------
// Reading settings
// ---------------------------------------------------------------------------

export async function loadQuietSettings(userId: string): Promise<QuietPolicySettings> {
  const [preference] = await db
    .select()
    .from(quietPreference)
    .where(eq(quietPreference.userId, userId))
    .limit(1);
  const mutes = await db.select().from(quietMute).where(eq(quietMute.userId, userId));
  const digests = await db.select().from(quietDigest).where(eq(quietDigest.userId, userId));
  if (!preference && mutes.length === 0 && digests.length === 0) return EMPTY_QUIET_SETTINGS;
  return {
    mutes: mutes.map((row) => ({
      kind: row.kind as QuietMuteKind,
      targetId: row.targetId,
      until: row.until?.getTime() ?? null,
    })),
    snoozedUntil: preference?.snoozedUntil?.getTime() ?? null,
    quietHours:
      preference?.quietStart && preference.quietEnd && preference.quietTimezone
        ? {
            start: preference.quietStart,
            end: preference.quietEnd,
            timezone: preference.quietTimezone,
          }
        : null,
    digests: digests.map((row) => ({
      serviceId: row.serviceId,
      intervalMinutes: row.intervalMinutes,
      windowEndsAt: row.windowEndsAt?.getTime() ?? null,
    })),
  };
}

export async function quietSettingsDto(
  userId: string,
  now = Date.now(),
): Promise<QuietSettingsDto> {
  const [preference] = await db
    .select()
    .from(quietPreference)
    .where(eq(quietPreference.userId, userId))
    .limit(1);
  const mutes = await db
    .select({
      row: quietMute,
      serviceTitle: service.title,
      projectName: project.name,
    })
    .from(quietMute)
    .leftJoin(service, and(eq(quietMute.kind, "service"), eq(service.id, quietMute.targetId)))
    .leftJoin(project, and(eq(quietMute.kind, "project"), eq(project.id, quietMute.targetId)))
    .where(eq(quietMute.userId, userId))
    .orderBy(asc(quietMute.createdAt));
  const digests = await db
    .select({ row: quietDigest, serviceTitle: service.title })
    .from(quietDigest)
    .leftJoin(service, eq(service.id, quietDigest.serviceId))
    .where(eq(quietDigest.userId, userId))
    .orderBy(asc(quietDigest.createdAt));
  const snoozedUntil = preference?.snoozedUntil;
  return {
    snoozedUntil: snoozedUntil && snoozedUntil.getTime() > now ? snoozedUntil.toISOString() : null,
    quietHours:
      preference?.quietStart && preference.quietEnd && preference.quietTimezone
        ? {
            start: preference.quietStart,
            end: preference.quietEnd,
            timezone: preference.quietTimezone,
          }
        : null,
    mutes: mutes
      .filter(({ row }) => row.until === null || row.until.getTime() > now)
      .map(({ row, serviceTitle, projectName }) => ({
        id: row.id,
        kind: row.kind as QuietMuteKind,
        targetId: row.targetId,
        name: (row.kind === "service" ? serviceTitle : projectName) ?? null,
        until: row.until?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
    digests: digests.map(({ row, serviceTitle }) => ({
      serviceId: row.serviceId,
      serviceTitle: serviceTitle ?? null,
      intervalMinutes: row.intervalMinutes,
    })),
  };
}

// ---------------------------------------------------------------------------
// Changing settings
// ---------------------------------------------------------------------------

export type QuietUpdateOutcome =
  | { ok: true; settings: QuietSettingsDto }
  | { ok: false; status: 400 | 404; error: string };

const fail = (status: 400 | 404, error: string): QuietUpdateOutcome => ({
  ok: false,
  status,
  error,
});

async function ownsTarget(userId: string, kind: QuietMuteKind, targetId: string) {
  const table = kind === "service" ? service : project;
  const [row] = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, targetId), eq(table.userId, userId)))
    .limit(1);
  return Boolean(row);
}

/** Brings held rows of one reason forward so the next worker tick sends their summary. */
async function releaseHeldNow(
  userId: string,
  reason: "snooze" | "digest",
  now: Date,
  serviceId?: string,
) {
  await db
    .update(quietHeld)
    .set({ releaseAt: now })
    .where(
      and(
        eq(quietHeld.userId, userId),
        eq(quietHeld.reason, reason),
        isNull(quietHeld.claimedAt),
        ...(serviceId ? [eq(quietHeld.serviceId, serviceId)] : []),
      ),
    );
}

async function saveHours(userId: string, now: Date, hours: QuietSettingsUpdateInput["quietHours"]) {
  const values = {
    quietStart: hours?.start ?? null,
    quietEnd: hours?.end ?? null,
    quietTimezone: hours?.timezone ?? null,
    updatedAt: now,
  };
  await db
    .insert(quietPreference)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: quietPreference.userId, set: values });
}

async function saveSnooze(userId: string, now: Date, until: Date | null) {
  const values = { snoozedUntil: until, updatedAt: now };
  await db
    .insert(quietPreference)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: quietPreference.userId, set: values });
  if (until) {
    await db
      .update(quietHeld)
      .set({ releaseAt: until })
      .where(
        and(
          eq(quietHeld.userId, userId),
          eq(quietHeld.reason, "snooze"),
          isNull(quietHeld.claimedAt),
        ),
      );
  } else {
    await releaseHeldNow(userId, "snooze", now);
  }
}

export async function updateQuietSettings(
  userId: string,
  input: QuietSettingsUpdateInput,
  nowMs = Date.now(),
): Promise<QuietUpdateOutcome> {
  const now = new Date(nowMs);

  let snoozeUntil: Date | null | undefined;
  if (input.snooze !== undefined) {
    if (input.snooze === null) snoozeUntil = null;
    else {
      const until =
        "minutes" in input.snooze
          ? nowMs + input.snooze.minutes * MINUTE_MS
          : Date.parse(input.snooze.until);
      if (until <= nowMs) return fail(400, "Snooze must end in the future");
      if (until > nowMs + QUIET_SNOOZE_MAX_MINUTES * MINUTE_MS) {
        return fail(400, "Snooze can last at most 7 days");
      }
      snoozeUntil = new Date(until);
    }
  }
  if (input.quietHours && !isValidTimeZone(input.quietHours.timezone)) {
    return fail(400, "Unknown time zone");
  }
  if (input.mute) {
    if (input.mute.until && Date.parse(input.mute.until) <= nowMs) {
      return fail(400, "Mute must end in the future");
    }
    if (!(await ownsTarget(userId, input.mute.kind, input.mute.targetId))) {
      return fail(404, input.mute.kind === "service" ? "Service not found" : "Project not found");
    }
    const [existing] = await db
      .select({ id: quietMute.id })
      .from(quietMute)
      .where(
        and(
          eq(quietMute.userId, userId),
          eq(quietMute.kind, input.mute.kind),
          eq(quietMute.targetId, input.mute.targetId),
        ),
      )
      .limit(1);
    if (!existing) {
      const [total] = await db
        .select({ value: count() })
        .from(quietMute)
        .where(eq(quietMute.userId, userId));
      if ((total?.value ?? 0) >= QUIET_MAX_MUTES) {
        return fail(400, `At most ${QUIET_MAX_MUTES} mutes`);
      }
    }
  }
  if (input.digest) {
    if (!(await ownsTarget(userId, "service", input.digest.serviceId))) {
      return fail(404, "Service not found");
    }
    if (typeof input.digest.intervalMinutes === "number") {
      const [existing] = await db
        .select({ id: quietDigest.id })
        .from(quietDigest)
        .where(
          and(eq(quietDigest.userId, userId), eq(quietDigest.serviceId, input.digest.serviceId)),
        )
        .limit(1);
      if (!existing) {
        const [total] = await db
          .select({ value: count() })
          .from(quietDigest)
          .where(eq(quietDigest.userId, userId));
        if ((total?.value ?? 0) >= QUIET_MAX_DIGESTS) {
          return fail(400, `At most ${QUIET_MAX_DIGESTS} digests`);
        }
      }
    }
  }

  if (snoozeUntil !== undefined) await saveSnooze(userId, now, snoozeUntil);
  if (input.quietHours !== undefined) await saveHours(userId, now, input.quietHours);
  if (input.mute) {
    const until = input.mute.until ? new Date(input.mute.until) : null;
    await db
      .insert(quietMute)
      .values({
        id: newId("qmt"),
        userId,
        kind: input.mute.kind,
        targetId: input.mute.targetId,
        until,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [quietMute.userId, quietMute.kind, quietMute.targetId],
        set: { until },
      });
  }
  if (input.unmute) {
    await db
      .delete(quietMute)
      .where(
        and(
          eq(quietMute.userId, userId),
          eq(quietMute.kind, input.unmute.kind),
          eq(quietMute.targetId, input.unmute.targetId),
        ),
      );
  }
  if (input.digest) {
    const { serviceId, intervalMinutes } = input.digest;
    if (typeof intervalMinutes === "number") {
      await db
        .insert(quietDigest)
        .values({ id: newId("qdg"), userId, serviceId, intervalMinutes, createdAt: now })
        .onConflictDoUpdate({
          target: [quietDigest.userId, quietDigest.serviceId],
          set: { intervalMinutes },
        });
    } else {
      await db
        .delete(quietDigest)
        .where(and(eq(quietDigest.userId, userId), eq(quietDigest.serviceId, serviceId)));
      await releaseHeldNow(userId, "digest", now, serviceId);
    }
  }
  return { ok: true, settings: await quietSettingsDto(userId, nowMs) };
}

// ---------------------------------------------------------------------------
// Applying the policy to one notification
// ---------------------------------------------------------------------------

export interface QuietNotification {
  kind: QuietNotificationKind;
  id: string;
  /** Sender name used in the summary push. */
  sourceName: string;
}

export interface QuietApplication {
  /** The push must not be sent; the notification is stored and in the inbox. */
  skipPush: boolean;
  /** Why the push was muted, held or softened; absent when it goes out normally. */
  outcome?: QuietPushOutcome;
  /** Sender-facing explanation to add to the response when `skipPush`. */
  message?: string;
  /** Applies the decision to the messages about to be sent. */
  shape(messages: ExpoPushMessage[]): ExpoPushMessage[];
}

const UNCHANGED: QuietApplication = { skipPush: false, shape: (messages) => messages };

const HELD_MESSAGES: Record<"muted" | "snoozed" | "digest", string> = {
  muted: "Muted by the recipient: no push was sent. The notification is in their inbox.",
  snoozed:
    "The recipient snoozed notifications: no push was sent now. The notification is in their inbox and a summary follows when the snooze ends.",
  digest:
    "The recipient limits this service to one push per interval: no push was sent now. The notification is in their inbox and a summary follows when the interval ends.",
};

/** iOS: passive interruption level and no sound. Android: the low-importance channel. */
export function softenPushMessages(messages: ExpoPushMessage[]): ExpoPushMessage[] {
  return messages.map((message) => ({
    ...message,
    sound: null,
    interruptionLevel: "passive" as const,
    channelId: ANDROID_CHANNEL_QUIET,
  }));
}

async function claimDigestWindow(
  userId: string,
  serviceId: string,
  endsAt: number,
  now: number,
): Promise<boolean> {
  const claimed = await db
    .update(quietDigest)
    .set({ windowEndsAt: new Date(endsAt) })
    .where(
      and(
        eq(quietDigest.userId, userId),
        eq(quietDigest.serviceId, serviceId),
        or(isNull(quietDigest.windowEndsAt), lte(quietDigest.windowEndsAt, new Date(now))),
      ),
    )
    .returning({ id: quietDigest.id });
  return claimed.length > 0;
}

async function decide(userId: string, context: QuietContext, now: number): Promise<QuietDecision> {
  const settings = await loadQuietSettings(userId);
  const decision = decideQuiet(settings, context, now);
  if (decision.action === "hold" || decision.action === "suppress") return decision;
  const window = "opensDigestWindow" in decision ? decision.opensDigestWindow : undefined;
  if (window && !(await claimDigestWindow(userId, window.serviceId, window.endsAt, now))) {
    // A concurrent notification opened the window first, so this one is inside it.
    return decideQuiet(await loadQuietSettings(userId), context, now);
  }
  return decision;
}

/**
 * Applies the recipient's quiet controls to one ordinary notification that is
 * already stored. This is the single entry point for send paths: call it with
 * the recipient's user ID before sending the push, skip the push when
 * `skipPush`, and pass the messages through `shape`. Pages, alarms and prompts
 * never need it, and any `kind` other than `notification` or `summary` passes
 * through untouched. Fails open: an error here delivers the push normally.
 */
export async function applyQuiet(
  input: {
    userId: string;
    serviceId: string | null;
    projectId: string | null;
    notification: QuietNotification;
    kind?: QuietKind;
  },
  now = Date.now(),
): Promise<QuietApplication> {
  try {
    const kind = input.kind ?? "notification";
    const decision = await decide(
      input.userId,
      { kind, serviceId: input.serviceId, projectId: input.projectId },
      now,
    );
    if (decision.action === "deliver") return UNCHANGED;
    if (decision.action === "soften") {
      return { skipPush: false, outcome: "quiet_hours", shape: softenPushMessages };
    }
    const outcome: "muted" | "snoozed" | "digest" =
      decision.action === "suppress"
        ? "muted"
        : decision.reason === "snooze"
          ? "snoozed"
          : "digest";
    await db
      .insert(quietHeld)
      .values({
        id: newId("qhd"),
        userId: input.userId,
        reason: decision.action === "suppress" ? "muted" : decision.reason,
        notificationKind: input.notification.kind,
        notificationId: input.notification.id,
        serviceId: input.serviceId,
        sourceName: input.notification.sourceName.slice(0, 100),
        releaseAt: decision.action === "hold" ? new Date(decision.releaseAt) : null,
        createdAt: new Date(now),
      })
      .onConflictDoNothing();
    if (input.notification.kind === "event") {
      await db.update(event).set({ status: outcome }).where(eq(event.id, input.notification.id));
    }
    return {
      skipPush: true,
      outcome,
      message: HELD_MESSAGES[outcome],
      shape: (messages) => messages,
    };
  } catch (error) {
    console.error("[quiet] Policy failed; delivering normally", error);
    reportServerError("Quiet policy", error);
    return UNCHANGED;
  }
}

const REASON_OUTCOME: Record<string, QuietPushOutcome> = {
  muted: "muted",
  snooze: "snoozed",
  digest: "digest",
};

/** What a stored notification's push did, for idempotent replays; undefined when it went out normally. */
export async function quietOutcomeFor(
  kind: QuietNotificationKind,
  id: string,
): Promise<QuietPushOutcome | undefined> {
  const [row] = await db
    .select({ reason: quietHeld.reason })
    .from(quietHeld)
    .where(and(eq(quietHeld.notificationKind, kind), eq(quietHeld.notificationId, id)))
    .limit(1);
  return row ? REASON_OUTCOME[row.reason] : undefined;
}

/** `{ quiet }` for an idempotent replay of an agent notification whose push was quieted, else `{}`. */
export async function quietReplayField(
  id: string,
): Promise<{ quiet: QuietPushOutcome } | Record<string, never>> {
  const quiet = await quietOutcomeFor("agent_notification", id);
  return quiet ? { quiet } : {};
}

// ---------------------------------------------------------------------------
// Summary pushes
// ---------------------------------------------------------------------------

function clip(name: string): string {
  const trimmed = name.trim() || "Unknown";
  return trimmed.length > NAME_MAX_CHARS ? `${trimmed.slice(0, NAME_MAX_CHARS - 1)}…` : trimmed;
}

/** Title and body of the summary for held notifications of one snooze or digest window. */
export function summarizeHeld(
  reason: "snooze" | "digest",
  rows: ReadonlyArray<{ sourceName: string }>,
): { title: string; body: string } {
  const total = rows.length;
  const noun = total === 1 ? "notification" : "notifications";
  if (reason === "digest") {
    return {
      title: clip(rows[0]?.sourceName ?? "Pagewell"),
      body: `${total} more ${noun} since the last one. Open the inbox to read them.`,
    };
  }
  const counts = new Map<string, number>();
  for (const row of rows) {
    const name = clip(row.sourceName);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shown = ranked.slice(0, SUMMARY_NAMES_SHOWN).map(([name, n]) => `${name} (${n})`);
  const more = ranked.length - shown.length;
  return {
    title: "Snooze ended",
    body: `${total} ${noun} arrived while snoozed: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`,
  };
}

const SUMMARY_SERVICE_ID = "pagewell-quiet";

export function buildQuietSummaryPushMessages(
  to: string[],
  summaryId: string,
  summary: { title: string; body: string },
): ExpoPushMessage[] {
  const data: PushData = {
    v: PUSH_SCHEMA_VERSION,
    eventId: `pagewell-quiet-${summaryId}`,
    serviceId: SUMMARY_SERVICE_ID,
    sourceId: "pagewell",
    sourceName: "Pagewell",
    conversationId: SUMMARY_SERVICE_ID,
  };
  return to.map((token) => ({
    to: token,
    title: summary.title,
    body: summary.body,
    priority: "high",
    channelId: "pagewell-messages",
    ttl: 3_600,
    mutableContent: true,
    data,
  }));
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

type HeldRow = typeof quietHeld.$inferSelect;

async function activeTokens(userId: string): Promise<string[]> {
  const rows = await db
    .select({ token: device.expoPushToken })
    .from(device)
    .where(
      and(
        eq(device.userId, userId),
        eq(device.active, true),
        inArray(device.platform, DEVICE_PLATFORMS),
      ),
    );
  return rows.map((row) => row.token);
}

async function sendSummary(
  userId: string,
  reason: "snooze" | "digest",
  rows: HeldRow[],
  now: number,
): Promise<void> {
  const tokens = await activeTokens(userId);
  if (tokens.length === 0) return;
  const settings = await loadQuietSettings(userId);
  const decision = decideQuiet(
    settings,
    { kind: "summary", serviceId: null, projectId: null },
    now,
  );
  const messages = buildQuietSummaryPushMessages(
    tokens,
    rows[0]?.id ?? newId("qhd"),
    summarizeHeld(reason, rows),
  );
  const result = await sendPushMessages(
    decision.action === "soften" ? softenPushMessages(messages) : messages,
  );
  if (result.staleTokens.length > 0) {
    await db
      .update(device)
      .set({ active: false })
      .where(inArray(device.expoPushToken, result.staleTokens));
  }
}

/**
 * Sends the summaries that are due. A summary is claimed by marking its rows
 * with a conditional update, so two workers (or two ticks) never send the same
 * one; the rows are deleted afterwards. A crash between claim and send loses
 * that one summary rather than sending it twice.
 */
export async function processQuietWork(nowMs = Date.now()): Promise<number> {
  const now = new Date(nowMs);
  const due = await db
    .select()
    .from(quietHeld)
    .where(
      and(
        inArray(quietHeld.reason, ["snooze", "digest"]),
        isNull(quietHeld.claimedAt),
        isNotNull(quietHeld.releaseAt),
        lte(quietHeld.releaseAt, now),
      ),
    )
    .orderBy(asc(quietHeld.releaseAt))
    .limit(WORKER_BATCH_LIMIT);

  const groups = new Map<
    string,
    { userId: string; reason: "snooze" | "digest"; serviceId: string | null }
  >();
  for (const row of due) {
    const reason = row.reason === "digest" ? "digest" : "snooze";
    const serviceId = reason === "digest" ? row.serviceId : null;
    groups.set(`${row.userId}:${reason}:${serviceId ?? ""}`, {
      userId: row.userId,
      reason,
      serviceId,
    });
  }

  let sent = 0;
  for (const group of groups.values()) {
    const claimed = await db
      .update(quietHeld)
      .set({ claimedAt: now })
      .where(
        and(
          eq(quietHeld.userId, group.userId),
          eq(quietHeld.reason, group.reason),
          ...(group.serviceId ? [eq(quietHeld.serviceId, group.serviceId)] : []),
          isNull(quietHeld.claimedAt),
          lte(quietHeld.releaseAt, now),
        ),
      )
      .returning();
    if (claimed.length === 0) continue;
    // A snooze that was extended after these rows were queued moved their release time forward.
    try {
      await sendSummary(group.userId, group.reason, claimed, nowMs);
      sent += 1;
    } catch (error) {
      console.error(`[quiet] Summary failed for ${group.userId}`, error);
      reportServerError("Quiet summary", error);
    }
    // The claimed rows stay as the record that these pushes were held, so a
    // sender's replay is not mistaken for a failed delivery; sweepQuiet drops
    // them after STALE_CLAIM_MS.
  }
  return sent;
}

/** Drops old muted records, leftover claims from a crashed worker, and expired mutes. */
export async function sweepQuiet(nowMs = Date.now()): Promise<void> {
  await db
    .delete(quietHeld)
    .where(
      or(
        and(
          eq(quietHeld.reason, "muted"),
          lt(quietHeld.createdAt, new Date(nowMs - MUTED_RETENTION_MS)),
        ),
        and(
          isNotNull(quietHeld.claimedAt),
          lt(quietHeld.claimedAt, new Date(nowMs - STALE_CLAIM_MS)),
        ),
      ),
    );
  await db
    .delete(quietMute)
    .where(and(isNotNull(quietMute.until), lt(quietMute.until, new Date(nowMs - DAY_MS))));
}

let inFlight: Promise<void> | null = null;
let lastSweepAt = 0;

function runWorkerTick(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    await processQuietWork();
    if (Date.now() - lastSweepAt >= SWEEP_EVERY_MS) {
      lastSweepAt = Date.now();
      await sweepQuiet();
    }
  })()
    .catch((error: unknown) => {
      console.error("[quiet] Worker tick failed", error);
      reportServerError("Quiet worker", error);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Polls every 5 s; the queue lives in SQLite so a restart resumes it. */
export function startQuietWorker(): () => void {
  void runWorkerTick();
  const timer = setInterval(() => void runWorkerTick(), WORKER_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
