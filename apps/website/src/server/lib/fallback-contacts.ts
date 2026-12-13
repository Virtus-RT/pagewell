import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import {
  FALLBACK_PHONE_CODE_MAX_ATTEMPTS,
  FALLBACK_PHONE_CODE_TTL_MINUTES,
  type FallbackPhoneStatus,
} from "@pagewell/contracts";
import { and, count, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "../db";
import { contactCodeSend, contactPhone } from "../db/schema";
import { env } from "../env";
import type { FallbackChannels } from "./fallback-channels";
import { newId } from "./id";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A person can ask for this many codes a day, and one number can be sent this many. */
export const CODE_SENDS_PER_USER_PER_DAY = 5;
export const CODE_SENDS_PER_NUMBER_PER_DAY = 3;
/** Wait between two codes for one person. */
export const CODE_RESEND_SECONDS = 30;

export type PhoneOutcome<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: 400 | 409 | 429 | 502 | 503;
      error: string;
      retryAfterSeconds?: number;
    };

export interface PhoneStatusView {
  status: FallbackPhoneStatus;
  masked: string | null;
  codeExpiresAt: Date | null;
}

/** `+•••• 0123`: recognisable to its owner, useless to anyone else. */
export function maskNumber(e164: string): string {
  return `+•••• ${e164.slice(-4)}`;
}

function hashNumber(e164: string): string {
  return createHash("sha256")
    .update("pagewell:phone:v1\0", "utf8")
    .update(e164, "utf8")
    .digest("hex");
}

function hashCode(userId: string, e164: string, code: string): string {
  return createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`pagewell:phone-code:v1\0${userId}\0${e164}\0${code}`)
    .digest("hex");
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function phoneStatus(userId: string, now = new Date()): Promise<PhoneStatusView> {
  const [row] = await db
    .select()
    .from(contactPhone)
    .where(eq(contactPhone.userId, userId))
    .limit(1);
  if (row?.e164) {
    return { status: "verified", masked: maskNumber(row.e164), codeExpiresAt: null };
  }
  if (row?.pendingE164 && row.codeExpiresAt && row.codeExpiresAt.getTime() > now.getTime()) {
    return {
      status: "pending",
      masked: maskNumber(row.pendingE164),
      codeExpiresAt: row.codeExpiresAt,
    };
  }
  return { status: "none", masked: null, codeExpiresAt: null };
}

/** The verified number for SMS and calls; never a number still waiting for its code. */
export async function verifiedPhone(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ e164: contactPhone.e164 })
    .from(contactPhone)
    .where(eq(contactPhone.userId, userId))
    .limit(1);
  return row?.e164 ?? null;
}

/** Which of these people have a verified number. */
export async function verifiedPhoneUserIds(userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .select({ userId: contactPhone.userId, e164: contactPhone.e164 })
    .from(contactPhone);
  const wanted = new Set(userIds);
  return new Set(rows.filter((row) => row.e164 && wanted.has(row.userId)).map((row) => row.userId));
}

/**
 * Texts a one-time code to `e164`. The number becomes the person's phone only
 * when they enter the code, so Pagewell never messages a number on a bare
 * request beyond this one code, which is capped per person and per number.
 */
export async function startPhoneVerification(input: {
  userId: string;
  e164: string;
  channels: FallbackChannels;
  now?: Date;
  /** Tests pin the code. */
  makeCode?: () => string;
}): Promise<PhoneOutcome<PhoneStatusView>> {
  const { userId, e164, channels } = input;
  const now = input.now ?? new Date();
  const sms = channels.sms;
  if (!sms) {
    return { ok: false, status: 503, error: "Phone verification is not available on this server" };
  }

  const [existing] = await db
    .select()
    .from(contactPhone)
    .where(eq(contactPhone.userId, userId))
    .limit(1);
  if (existing?.e164 === e164) {
    return { ok: false, status: 409, error: "This number is already verified" };
  }
  const [owner] = await db
    .select({ userId: contactPhone.userId })
    .from(contactPhone)
    .where(eq(contactPhone.e164, e164))
    .limit(1);
  if (owner && owner.userId !== userId) {
    return { ok: false, status: 409, error: "This number is already used by another account" };
  }

  const since = new Date(now.getTime() - DAY_MS);
  const numberHash = hashNumber(e164);
  const [mine] = await db
    .select({ n: count() })
    .from(contactCodeSend)
    .where(and(eq(contactCodeSend.userId, userId), gt(contactCodeSend.sentAt, since)));
  const [toNumber] = await db
    .select({ n: count() })
    .from(contactCodeSend)
    .where(and(eq(contactCodeSend.numberHash, numberHash), gt(contactCodeSend.sentAt, since)));
  if (
    (mine?.n ?? 0) >= CODE_SENDS_PER_USER_PER_DAY ||
    (toNumber?.n ?? 0) >= CODE_SENDS_PER_NUMBER_PER_DAY
  ) {
    return {
      ok: false,
      status: 429,
      error: "Too many verification codes. Try again tomorrow.",
      retryAfterSeconds: 3600,
    };
  }
  const [latest] = await db
    .select({ sentAt: contactCodeSend.sentAt })
    .from(contactCodeSend)
    .where(eq(contactCodeSend.userId, userId))
    .orderBy(sql`${contactCodeSend.sentAt} desc`)
    .limit(1);
  if (latest && now.getTime() - latest.sentAt.getTime() < CODE_RESEND_SECONDS * 1000) {
    const wait = Math.ceil(
      (CODE_RESEND_SECONDS * 1000 - (now.getTime() - latest.sentAt.getTime())) / 1000,
    );
    return {
      ok: false,
      status: 429,
      error: "Wait a moment before asking for another code",
      retryAfterSeconds: wait,
    };
  }

  const code = (input.makeCode ?? (() => String(randomInt(0, 1_000_000)).padStart(6, "0")))();
  const expiresAt = new Date(now.getTime() + FALLBACK_PHONE_CODE_TTL_MINUTES * 60_000);
  // Counted before sending: a send that fails after the provider accepted it still costs money.
  await db.insert(contactCodeSend).values({ id: newId("ccs"), userId, numberHash, sentAt: now });
  await db
    .insert(contactPhone)
    .values({
      userId,
      pendingE164: e164,
      codeHash: hashCode(userId, e164, code),
      codeExpiresAt: expiresAt,
      codeAttempts: 0,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: contactPhone.userId,
      set: {
        pendingE164: e164,
        codeHash: hashCode(userId, e164, code),
        codeExpiresAt: expiresAt,
        codeAttempts: 0,
        updatedAt: now,
      },
    });

  try {
    await sms.sendText(
      e164,
      `Your Pagewell code is ${code}. It expires in ${FALLBACK_PHONE_CODE_TTL_MINUTES} minutes. Ignore this if you did not ask for it.`,
    );
  } catch (error) {
    console.error("[fallback] verification code not sent", error);
    await clearPending(userId, now);
    return { ok: false, status: 502, error: "Could not send the code. Try again later." };
  }
  return { ok: true, data: await phoneStatus(userId, now) };
}

async function clearPending(userId: string, now: Date): Promise<void> {
  await db
    .update(contactPhone)
    .set({
      pendingE164: null,
      codeHash: null,
      codeExpiresAt: null,
      codeAttempts: 0,
      updatedAt: now,
    })
    .where(eq(contactPhone.userId, userId));
}

/** Checks a code against the pending number. Wrong codes use up a limited number of attempts. */
export async function verifyPhoneCode(input: {
  userId: string;
  code: string;
  now?: Date;
}): Promise<PhoneOutcome<PhoneStatusView>> {
  const { userId, code } = input;
  const now = input.now ?? new Date();
  const [row] = await db
    .select()
    .from(contactPhone)
    .where(eq(contactPhone.userId, userId))
    .limit(1);
  if (!row?.pendingE164 || !row.codeHash || !row.codeExpiresAt) {
    return { ok: false, status: 400, error: "No code is waiting. Ask for a new one." };
  }
  if (row.codeExpiresAt.getTime() <= now.getTime()) {
    await clearPending(userId, now);
    return { ok: false, status: 400, error: "That code expired. Ask for a new one." };
  }
  // The attempt is counted before the comparison, so concurrent guesses cannot exceed the limit.
  const [claimed] = await db
    .update(contactPhone)
    .set({ codeAttempts: sql`${contactPhone.codeAttempts} + 1`, updatedAt: now })
    .where(
      and(
        eq(contactPhone.userId, userId),
        lt(contactPhone.codeAttempts, FALLBACK_PHONE_CODE_MAX_ATTEMPTS),
        eq(contactPhone.codeHash, row.codeHash),
      ),
    )
    .returning();
  if (!claimed) {
    await clearPending(userId, now);
    return { ok: false, status: 429, error: "Too many wrong codes. Ask for a new one." };
  }
  if (!sameHash(row.codeHash, hashCode(userId, row.pendingE164, code))) {
    if (claimed.codeAttempts >= FALLBACK_PHONE_CODE_MAX_ATTEMPTS) {
      await clearPending(userId, now);
      return { ok: false, status: 429, error: "Too many wrong codes. Ask for a new one." };
    }
    return { ok: false, status: 400, error: "That code is not right" };
  }
  try {
    await db
      .update(contactPhone)
      .set({
        e164: row.pendingE164,
        verifiedAt: now,
        pendingE164: null,
        codeHash: null,
        codeExpiresAt: null,
        codeAttempts: 0,
        updatedAt: now,
      })
      .where(eq(contactPhone.userId, userId));
  } catch {
    await clearPending(userId, now);
    return { ok: false, status: 409, error: "This number is already used by another account" };
  }
  return { ok: true, data: await phoneStatus(userId, now) };
}

export async function removePhone(userId: string): Promise<void> {
  await db.delete(contactPhone).where(eq(contactPhone.userId, userId));
}
