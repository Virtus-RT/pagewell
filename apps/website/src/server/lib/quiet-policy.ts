import type { QuietMuteKind } from "@pagewell/contracts";
import { localDate, zonedTimeToUtc } from "./oncall-schedule";

/**
 * What a push is, for recipient noise controls. Only `notification` is ever
 * quieted. Pages, alarms and prompts that wait for an answer are never muted,
 * snoozed, held or softened, because a person or an agent is waiting on them.
 * `summary` is the push Pagewell itself sends when a snooze or digest ends: it
 * is never held again, but quiet hours may soften it.
 */
export type QuietKind = "notification" | "page" | "alarm" | "prompt" | "summary";

export interface QuietMuteRule {
  kind: QuietMuteKind;
  targetId: string;
  /** Epoch ms the mute ends; null mutes until removed. */
  until: number | null;
}

export interface QuietHoursRule {
  start: string;
  end: string;
  timezone: string;
}

export interface QuietDigestRule {
  serviceId: string;
  intervalMinutes: number;
  /** Epoch ms the open window closes; null or past means no window is open. */
  windowEndsAt: number | null;
}

/** A recipient's quiet settings as the policy reads them. */
export interface QuietPolicySettings {
  mutes: readonly QuietMuteRule[];
  snoozedUntil: number | null;
  quietHours: QuietHoursRule | null;
  digests: readonly QuietDigestRule[];
}

export interface QuietContext {
  kind: QuietKind;
  serviceId: string | null;
  projectId: string | null;
}

export type QuietDecision =
  /** Push now. `opensDigestWindow` asks the caller to start the service's digest window. */
  | { action: "deliver"; opensDigestWindow?: { serviceId: string; endsAt: number } }
  /** Push now without sound or banner. */
  | {
      action: "soften";
      reason: "quiet_hours";
      opensDigestWindow?: { serviceId: string; endsAt: number };
    }
  /** Store the notification and push a summary at `releaseAt`. */
  | { action: "hold"; reason: "snooze" | "digest"; releaseAt: number }
  /** Store the notification and send no push. */
  | { action: "suppress"; reason: "muted" };

export const EMPTY_QUIET_SETTINGS: QuietPolicySettings = {
  mutes: [],
  snoozedUntil: null,
  quietHours: null,
  digests: [],
};

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

function addDays(date: { year: number; month: number; day: number }, days: number) {
  const moved = new Date(Date.UTC(date.year, date.month - 1, date.day) + days * DAY_MS);
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

/**
 * Whether `now` falls in the daily window. The window opens at `start` local
 * time and closes at `end`, which is the next day when `end <= start`. Both
 * edges are resolved per calendar day, so a window is 23 or 25 hours of wall
 * clock across a daylight saving change rather than a fixed length.
 */
export function inQuietHours(rule: QuietHoursRule, now: number): boolean {
  const today = localDate(now, rule.timezone);
  const crossesMidnight = rule.end <= rule.start;
  for (const offset of [-1, 0]) {
    const day = addDays(today, offset);
    const opens = zonedTimeToUtc(day, rule.start, rule.timezone);
    const closes = zonedTimeToUtc(crossesMidnight ? addDays(day, 1) : day, rule.end, rule.timezone);
    if (now >= opens && now < closes) return true;
  }
  return false;
}

function isMuted(settings: QuietPolicySettings, context: QuietContext, now: number): boolean {
  return settings.mutes.some((rule) => {
    if (rule.until !== null && rule.until <= now) return false;
    return rule.kind === "service"
      ? context.serviceId !== null && rule.targetId === context.serviceId
      : context.projectId !== null && rule.targetId === context.projectId;
  });
}

/**
 * The one place that decides what a recipient's quiet settings do to a push.
 * Pure: the same settings, context and instant always give the same answer.
 *
 * Precedence for an ordinary notification: mute, then snooze, then the
 * service's digest window, then quiet hours. A muted notification is never
 * counted in a summary. A snoozed one is held for the snooze summary and is
 * not also counted against the digest.
 */
export function decideQuiet(
  settings: QuietPolicySettings,
  context: QuietContext,
  now: number,
): QuietDecision {
  if (context.kind === "summary") {
    return settings.quietHours && inQuietHours(settings.quietHours, now)
      ? { action: "soften", reason: "quiet_hours" }
      : { action: "deliver" };
  }
  if (context.kind !== "notification") return { action: "deliver" };

  if (isMuted(settings, context, now)) return { action: "suppress", reason: "muted" };
  if (settings.snoozedUntil !== null && settings.snoozedUntil > now) {
    return { action: "hold", reason: "snooze", releaseAt: settings.snoozedUntil };
  }

  let opensDigestWindow: { serviceId: string; endsAt: number } | undefined;
  const digest = context.serviceId
    ? settings.digests.find((rule) => rule.serviceId === context.serviceId)
    : undefined;
  if (digest) {
    if (digest.windowEndsAt !== null && digest.windowEndsAt > now) {
      return { action: "hold", reason: "digest", releaseAt: digest.windowEndsAt };
    }
    opensDigestWindow = {
      serviceId: digest.serviceId,
      endsAt: now + digest.intervalMinutes * MINUTE_MS,
    };
  }

  if (settings.quietHours && inQuietHours(settings.quietHours, now)) {
    return {
      action: "soften",
      reason: "quiet_hours",
      ...(opensDigestWindow ? { opensDigestWindow } : {}),
    };
  }
  return { action: "deliver", ...(opensDigestWindow ? { opensDigestWindow } : {}) };
}
