import { z } from "zod";
import type { OncallPersonDto } from "./index";

/**
 * Fallback channels reach an on-call person when the phone push did not get
 * an acknowledgement: email through the account address, SMS and voice
 * through a phone number the person verified.
 */
export const FALLBACK_CHANNELS = ["email", "sms", "voice"] as const;
export type FallbackChannel = (typeof FALLBACK_CHANNELS)[number];
export const fallbackChannelSchema = z.enum(FALLBACK_CHANNELS);

export const FALLBACK_DELAY_MIN_MINUTES = 1 as const;
export const FALLBACK_DELAY_MAX_MINUTES = 60 as const;

/** Minutes without an acknowledgement before each channel fires, until a person changes them. */
export const FALLBACK_DEFAULT_DELAYS: Readonly<Record<FallbackChannel, number>> = {
  email: 2,
  sms: 5,
  voice: 10,
};

const fallbackDelaySchema = z
  .number()
  .int()
  .min(FALLBACK_DELAY_MIN_MINUTES)
  .max(FALLBACK_DELAY_MAX_MINUTES);

/** Minutes per channel; `null` turns a channel off. */
export interface OncallFallbackRuleDto {
  email: number | null;
  sms: number | null;
  voice: number | null;
}

/** Changing the rule is a signed-in person's decision; there is no agent route for it. */
export const oncallFallbackUpdateSchema = z
  .strictObject({
    email: fallbackDelaySchema.nullable().optional(),
    sms: fallbackDelaySchema.nullable().optional(),
    voice: fallbackDelaySchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "Provide at least one channel");
export type OncallFallbackUpdateInput = z.infer<typeof oncallFallbackUpdateSchema>;

/** E.164 with the leading `+`; spaces, dots, dashes and brackets typed by a person are dropped. */
export const fallbackPhoneNumberSchema = z
  .string()
  .trim()
  .max(40)
  .transform((value) => value.replace(/[\s().-]/g, ""))
  .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, "Use the international format, like +14155550123"));

export const fallbackPhoneStartSchema = z.strictObject({ number: fallbackPhoneNumberSchema });
export const fallbackPhoneVerifySchema = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "The code is 6 digits"),
});

export const FALLBACK_PHONE_CODE_TTL_MINUTES = 10 as const;
export const FALLBACK_PHONE_CODE_MAX_ATTEMPTS = 5 as const;

export type FallbackPhoneStatus = "none" | "pending" | "verified";

/** The signed-in person's own fallback settings. Only they see their number. */
export interface OncallFallbackDto {
  rule: OncallFallbackRuleDto;
  /** `true` while the person has never saved a rule, so the defaults apply. */
  ruleIsDefault: boolean;
  /** Channels this server can send. Email is expected first; SMS and voice need a sending number. */
  serverChannels: Record<FallbackChannel, boolean>;
  email: { address: string };
  phone: {
    status: FallbackPhoneStatus;
    /** `+1 ••• ••• 0123` style: enough to recognise the number, never the whole of it. */
    masked: string | null;
    /** While `pending`, when the code stops working. */
    codeExpiresAt: string | null;
  };
  /** Channels that will fire: switched on, sendable by the server, and with a verified contact. */
  active: FallbackChannel[];
}

export interface OncallFallbackCoverageMemberDto {
  person: OncallPersonDto;
  /** Channels that will fire for this person. The number itself is never shown. */
  active: FallbackChannel[];
  phoneVerified: boolean;
}

/** What a team admin sees: whether each member can be reached another way. */
export interface OncallFallbackCoverageDto {
  members: OncallFallbackCoverageMemberDto[];
}

export const FALLBACK_OUTCOMES = ["sent", "failed", "skipped"] as const;
export type FallbackOutcome = (typeof FALLBACK_OUTCOMES)[number];

/** Attached to a page timeline entry of kind `fallback`. */
export interface OncallPageFallbackDto {
  channel: FallbackChannel;
  outcome: FallbackOutcome;
  /** Short machine reason for `failed` and `skipped`, such as `daily_cap`; never provider text. */
  reason: string | null;
}
