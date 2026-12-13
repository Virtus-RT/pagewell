import { z } from "zod";

/**
 * Recipient-side noise controls. They quiet only ordinary notifications: the
 * notification is always stored and appears in the inbox, and only its push is
 * dropped, softened, or batched. On-call pages, alarms, and prompts that wait
 * for an answer (approvals, yes/no, replies, asks) are never touched.
 */

/** What a quieted notification's push did, reported next to `delivered`. */
export const QUIET_PUSH_OUTCOMES = ["muted", "snoozed", "digest", "quiet_hours"] as const;
export type QuietPushOutcome = (typeof QUIET_PUSH_OUTCOMES)[number];

const QUIET_HELD_STATUS_LABELS: Record<string, string> = {
  muted: "Muted, in your inbox",
  snoozed: "Held by snooze, in your inbox",
  digest: "Held for a digest, in your inbox",
};

/** Label for a webhook event whose push the recipient's quiet controls held back; null for any other status. */
export function quietHeldStatusLabel(status: string): string | null {
  return Object.hasOwn(QUIET_HELD_STATUS_LABELS, status)
    ? (QUIET_HELD_STATUS_LABELS[status] ?? null)
    : null;
}

export const QUIET_MUTE_KINDS = ["service", "project"] as const;
export const quietMuteKindSchema = z.enum(QUIET_MUTE_KINDS);
export type QuietMuteKind = z.infer<typeof quietMuteKindSchema>;

export const QUIET_SNOOZE_MAX_MINUTES = 10_080 as const;
export const QUIET_DIGEST_MIN_MINUTES = 5 as const;
export const QUIET_DIGEST_MAX_MINUTES = 1_440 as const;
export const QUIET_MAX_MUTES = 200 as const;
export const QUIET_MAX_DIGESTS = 100 as const;

const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");

export interface QuietMuteDto {
  id: string;
  kind: QuietMuteKind;
  /** Service ID or project ID. */
  targetId: string;
  /** Display name of the service or project; null once it was deleted. */
  name: string | null;
  /** When the mute ends; null mutes until it is removed. */
  until: string | null;
  createdAt: string;
}

export interface QuietDigestDto {
  serviceId: string;
  serviceTitle: string | null;
  /** At most one push per this many minutes. */
  intervalMinutes: number;
}

export interface QuietHoursDto {
  /** `HH:MM`, local to `timezone`. The window may cross midnight. */
  start: string;
  end: string;
  /** IANA time zone; daylight saving changes are followed. */
  timezone: string;
}

export interface QuietSettingsDto {
  /** All ordinary pushes are held until this time, then summarised; null when not snoozed. */
  snoozedUntil: string | null;
  quietHours: QuietHoursDto | null;
  mutes: QuietMuteDto[];
  digests: QuietDigestDto[];
}

export const quietSnoozeSchema = z.union([
  z.strictObject({ minutes: z.number().int().min(1).max(QUIET_SNOOZE_MAX_MINUTES) }),
  z.strictObject({ until: z.iso.datetime({ offset: true }) }),
]);

export const quietHoursSchema = z
  .strictObject({
    start: clockTimeSchema,
    end: clockTimeSchema,
    timezone: z.string().trim().min(1).max(64),
  })
  .refine((value) => value.start !== value.end, {
    path: ["end"],
    message: "Start and end must differ",
  });

export const quietMuteSchema = z.strictObject({
  kind: quietMuteKindSchema,
  targetId: z.string().trim().min(1).max(100),
  /** ISO timestamp with offset; omit or null to mute until removed. */
  until: z.iso.datetime({ offset: true }).nullable().optional(),
});

export const quietUnmuteSchema = z.strictObject({
  kind: quietMuteKindSchema,
  targetId: z.string().trim().min(1).max(100),
});

export const quietDigestSchema = z.strictObject({
  serviceId: z.string().trim().min(1).max(100),
  /** Omit or null to turn the digest off for the service. */
  intervalMinutes: z
    .number()
    .int()
    .min(QUIET_DIGEST_MIN_MINUTES)
    .max(QUIET_DIGEST_MAX_MINUTES)
    .nullable()
    .optional(),
});

/** One PATCH changes any of the controls; `null` clears snooze or quiet hours. */
export const quietSettingsUpdateSchema = z
  .strictObject({
    snooze: quietSnoozeSchema.nullable().optional(),
    quietHours: quietHoursSchema.nullable().optional(),
    mute: quietMuteSchema.optional(),
    unmute: quietUnmuteSchema.optional(),
    digest: quietDigestSchema.optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required");
export type QuietSettingsUpdateInput = z.infer<typeof quietSettingsUpdateSchema>;
