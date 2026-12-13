import { and, eq, inArray, lt, lte } from "drizzle-orm";
import {
  Expo,
  type ExpoPushMessage,
  type ExpoPushReceipt,
  type ExpoPushTicket,
} from "expo-server-sdk";
import { Agent } from "undici";
import { db } from "../db";
import { device, pushDelivery } from "../db/schema";
import { env } from "../env";
import { syncEventDelivery } from "./event-delivery";
import { newId } from "./id";
import { recordPushDelivered } from "./notification-feedback";
import { reportServerError } from "./ops";

/** Longest wait for Expo to connect, answer, or send the next body chunk. */
export const PUSH_SEND_TIMEOUT_MS = 10_000;
/** A `sending` row older than this belongs to a process that died mid-send. */
const SEND_LEASE_MS = 120_000;
/** Wait before send attempt n (index); past the end, or past the message TTL, the push fails. */
const RETRY_DELAYS_MS = [0, 15_000, 60_000, 300_000, 900_000] as const;
const DEFAULT_TTL_SECONDS = 3_600;
const RECEIPT_FIRST_CHECK_MS = 60_000;
const RECEIPT_RECHECK_MS = 300_000;
/** Expo keeps receipts for about a day. */
const RECEIPT_WINDOW_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const RECEIPT_BATCH = 1_000;
const WORKER_INTERVAL_MS = 10_000;
const WORKER_BATCH = 100;

export interface SendResult {
  /**
   * Messages the push service (Expo) accepted. This is not a device-delivery
   * receipt: APNs or FCM can still reject a message; receipts settle that later.
   */
  accepted: number;
  errors: string[];
  /** Expo push tokens that Expo reported as no longer registered. */
  staleTokens: string[];
  /** Messages that failed for a transient reason and will be resent in the background. */
  retrying?: number;
}

export interface SendOptions {
  /**
   * Resend after a transient failure (network, timeout, 5xx, rate limit).
   * Default true. Pass false where the caller retries with fresh state itself
   * (alarm rings, on-call pages), so a stale alert is never replayed.
   */
  retry?: boolean;
}

type DeliveryRow = typeof pushDelivery.$inferSelect;
type Attempt = { row: DeliveryRow; message: ExpoPushMessage };

let expoClient: Expo | undefined;
function getExpo(): Expo {
  if (!expoClient) {
    expoClient = new Expo({
      ...(env.EXPO_ACCESS_TOKEN ? { accessToken: env.EXPO_ACCESS_TOKEN } : {}),
      // The SDK sets no timeout of its own, so a hung request would stall every sequential worker.
      httpAgent: new Agent({
        connect: { timeout: PUSH_SEND_TIMEOUT_MS },
        headersTimeout: PUSH_SEND_TIMEOUT_MS,
        bodyTimeout: PUSH_SEND_TIMEOUT_MS,
      }),
    });
  }
  return expoClient;
}

const SOURCE_KEYS = [
  ["eventId", "event"],
  ["pageId", "page"],
  ["alarmId", "alarm"],
  ["interactionId", "interaction"],
  ["activityId", "activity"],
] as const;

/** What a push is about, from its own data: a silent command keeps its command name. */
function sourceOf(message: ExpoPushMessage): {
  sourceKind: string | null;
  sourceId: string | null;
} {
  const data = (message.data ?? {}) as Record<string, unknown>;
  for (const [key, kind] of SOURCE_KEYS) {
    const id = data[key];
    if (typeof id === "string") {
      return { sourceKind: typeof data.command === "string" ? data.command : kind, sourceId: id };
    }
  }
  return { sourceKind: null, sourceId: null };
}

/** Network errors, timeouts, 429 and 5xx are worth another try; other HTTP errors are not. */
function isTransient(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status !== "number" || status === 429 || status >= 500;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Expo push request failed";
}

export type PushOutcome =
  | { status: "delivered" }
  | { status: "failed"; error: string; deviceNotRegistered?: boolean };

/**
 * The one place a push message reaches its final outcome: delivered (Expo
 * receipt ok) or failed (ticket error, receipt error, retries exhausted, or
 * expired). The update is conditional on `from`, so each message settles
 * once even with several workers. A token Expo reports as unregistered is
 * deactivated. Returns the settled row, or null when it was already settled.
 */
export async function settlePushDelivery(
  id: string,
  outcome: PushOutcome,
  from: DeliveryRow["status"][],
  now = new Date(),
): Promise<DeliveryRow | null> {
  const [settled] = await db
    .update(pushDelivery)
    .set({
      status: outcome.status,
      message: null,
      nextAttemptAt: null,
      error: outcome.status === "failed" ? outcome.error.slice(0, 500) : null,
      updatedAt: now,
    })
    .where(and(eq(pushDelivery.id, id), inArray(pushDelivery.status, from)))
    .returning();
  if (!settled) return null;
  if (outcome.status === "failed" && outcome.deviceNotRegistered) {
    await db.update(device).set({ active: false }).where(eq(device.expoPushToken, settled.token));
  }
  if (outcome.status === "delivered" && settled.sourceKind === "event" && settled.sourceId) {
    // The sender's delivered callback; a failure here must not unsettle the push.
    try {
      const [target] = await db
        .select({ id: device.id })
        .from(device)
        .where(eq(device.expoPushToken, settled.token))
        .limit(1);
      if (target) {
        await recordPushDelivered({ eventId: settled.sourceId, deviceId: target.id, at: now });
      }
    } catch (error) {
      reportServerError("Delivered callback", error);
    }
  }
  return settled;
}

/** Sends claimed rows (status `sending`) and records each result on its row. */
async function attempt(rows: Attempt[], result: SendResult): Promise<void> {
  const expo = getExpo();
  let offset = 0;
  for (const chunk of expo.chunkPushNotifications(rows.map((entry) => entry.message))) {
    const entries = rows.slice(offset, offset + chunk.length);
    offset += chunk.length;
    let tickets: ExpoPushTicket[];
    try {
      tickets = await expo.sendPushNotificationsAsync(chunk);
    } catch (error) {
      result.errors.push(errorText(error));
      for (const { row } of entries) {
        await recordFailure(row, errorText(error), isTransient(error), result);
      }
      continue;
    }
    for (const [index, ticket] of tickets.entries()) {
      const entry = entries[index];
      if (!entry) continue;
      if (ticket.status === "ok") {
        result.accepted += 1;
        await db
          .update(pushDelivery)
          .set({
            status: "accepted",
            ticketId: ticket.id,
            attempts: entry.row.attempts + 1,
            message: null,
            error: null,
            nextAttemptAt: new Date(Date.now() + RECEIPT_FIRST_CHECK_MS),
            updatedAt: new Date(),
          })
          .where(and(eq(pushDelivery.id, entry.row.id), eq(pushDelivery.status, "sending")));
        continue;
      }
      const message = ticket.message ?? "Unknown push error";
      result.errors.push(message);
      const notRegistered = ticket.details?.error === "DeviceNotRegistered";
      if (notRegistered) result.staleTokens.push(entry.row.token);
      await recordFailure(
        entry.row,
        message,
        ticket.details?.error === "MessageRateExceeded",
        result,
        notRegistered,
      );
    }
  }
}

async function recordFailure(
  row: DeliveryRow,
  error: string,
  transient: boolean,
  result: SendResult,
  deviceNotRegistered = false,
): Promise<void> {
  const attempts = row.attempts + 1;
  const delay = transient && row.message ? RETRY_DELAYS_MS[attempts] : undefined;
  const now = Date.now();
  if (delay !== undefined && now + delay < row.expiresAt.getTime()) {
    result.retrying = (result.retrying ?? 0) + 1;
    await db
      .update(pushDelivery)
      .set({
        status: "retrying",
        attempts,
        error: error.slice(0, 500),
        nextAttemptAt: new Date(now + delay),
        updatedAt: new Date(now),
      })
      .where(and(eq(pushDelivery.id, row.id), eq(pushDelivery.status, "sending")));
    return;
  }
  await db
    .update(pushDelivery)
    .set({ attempts })
    .where(and(eq(pushDelivery.id, row.id), eq(pushDelivery.status, "sending")));
  await settlePushDelivery(row.id, { status: "failed", error, deviceNotRegistered }, ["sending"]);
}

/**
 * Sends push messages through Expo. Each message is recorded before it is
 * sent, so a transient failure (or a crash mid-send) is resent by the
 * delivery worker, and its ticket is kept for the receipt check.
 */
export async function sendPushMessages(
  input: ExpoPushMessage[],
  options: SendOptions = {},
): Promise<SendResult> {
  const result: SendResult = { accepted: 0, errors: [], staleTokens: [] };
  const messages = input.flatMap((message) =>
    Array.isArray(message.to) ? message.to.map((to) => ({ ...message, to })) : [message],
  );
  if (messages.length === 0) return result;
  const retry = options.retry ?? true;
  const now = new Date();
  const rows = messages.map(
    (message): DeliveryRow => ({
      id: newId("pd"),
      token: String(message.to),
      message: retry ? (message as unknown as Record<string, unknown>) : null,
      ...sourceOf(message),
      status: "sending",
      attempts: 0,
      nextAttemptAt: new Date(now.getTime() + SEND_LEASE_MS),
      ticketId: null,
      error: null,
      expiresAt: new Date(now.getTime() + (message.ttl ?? DEFAULT_TTL_SECONDS) * 1000),
      createdAt: now,
      updatedAt: now,
    }),
  );
  for (let start = 0; start < rows.length; start += 500) {
    await db.insert(pushDelivery).values(rows.slice(start, start + 500));
  }
  await attempt(
    rows.map((row, index) => ({ row, message: messages[index] as ExpoPushMessage })),
    result,
  );
  return result;
}

/**
 * Resends due `retrying` rows and `sending` rows whose sender died. Each row
 * is claimed by a conditional update, so two processes never send it twice.
 */
export async function retryDuePushes(now = new Date()): Promise<SendResult> {
  const result: SendResult = { accepted: 0, errors: [], staleTokens: [] };
  const due = await db
    .select()
    .from(pushDelivery)
    .where(
      and(
        inArray(pushDelivery.status, ["retrying", "sending"]),
        lte(pushDelivery.nextAttemptAt, now),
      ),
    )
    .limit(WORKER_BATCH);
  const claimed: Attempt[] = [];
  for (const row of due) {
    if (!row.message || row.expiresAt <= now) {
      await settlePushDelivery(
        row.id,
        {
          status: "failed",
          error: row.message
            ? "Expired before the push service accepted it"
            : (row.error ?? "Interrupted before the push service answered"),
        },
        [row.status],
        now,
      );
      continue;
    }
    const [owned] = await db
      .update(pushDelivery)
      .set({
        status: "sending",
        nextAttemptAt: new Date(now.getTime() + SEND_LEASE_MS),
        updatedAt: now,
      })
      .where(
        and(
          eq(pushDelivery.id, row.id),
          eq(pushDelivery.status, row.status),
          eq(pushDelivery.attempts, row.attempts),
          lte(pushDelivery.nextAttemptAt, now),
        ),
      )
      .returning();
    if (owned) claimed.push({ row: owned, message: row.message as unknown as ExpoPushMessage });
  }
  if (claimed.length > 0) await attempt(claimed, result);
  const events = new Set(
    due.flatMap((row) => (row.sourceKind === "event" && row.sourceId ? [row.sourceId] : [])),
  );
  for (const id of events) await syncEventDelivery(id);
  return result;
}

/**
 * Fetches Expo receipts for accepted pushes and settles each one through
 * settlePushDelivery: delivered, or failed with the APNs/FCM error (an
 * unregistered device is deactivated). A receipt not ready yet is checked
 * again later; after a day without one the push is `unknown`.
 */
export async function checkPushReceipts(now = new Date()): Promise<void> {
  const due = await db
    .select()
    .from(pushDelivery)
    .where(and(eq(pushDelivery.status, "accepted"), lte(pushDelivery.nextAttemptAt, now)))
    .limit(RECEIPT_BATCH);
  const pending: DeliveryRow[] = [];
  for (const row of due) {
    if (!row.ticketId || now.getTime() - row.createdAt.getTime() > RECEIPT_WINDOW_MS) {
      await db
        .update(pushDelivery)
        .set({ status: "unknown", nextAttemptAt: null, updatedAt: now })
        .where(and(eq(pushDelivery.id, row.id), eq(pushDelivery.status, "accepted")));
    } else {
      pending.push(row);
    }
  }
  if (pending.length === 0) return;
  const expo = getExpo();
  const receipts: Record<string, ExpoPushReceipt> = {};
  for (const ids of expo.chunkPushNotificationReceiptIds([
    ...new Set(pending.map((row) => row.ticketId as string)),
  ])) {
    try {
      Object.assign(receipts, await expo.getPushNotificationReceiptsAsync(ids));
    } catch (error) {
      console.error("[push] Receipt request failed", error);
    }
  }
  for (const row of pending) {
    const receipt = receipts[row.ticketId as string];
    if (!receipt) {
      await db
        .update(pushDelivery)
        .set({ nextAttemptAt: new Date(now.getTime() + RECEIPT_RECHECK_MS), updatedAt: now })
        .where(and(eq(pushDelivery.id, row.id), eq(pushDelivery.status, "accepted")));
      continue;
    }
    await settlePushDelivery(
      row.id,
      receipt.status === "ok"
        ? { status: "delivered" }
        : {
            status: "failed",
            error: receipt.details?.error ?? receipt.message,
            deviceNotRegistered: receipt.details?.error === "DeviceNotRegistered",
          },
      ["accepted"],
      now,
    );
  }
}

/** Every row is settled within a day, so a week of history is plenty. */
export async function prunePushDeliveries(now = new Date()): Promise<void> {
  await db
    .delete(pushDelivery)
    .where(lt(pushDelivery.createdAt, new Date(now.getTime() - RETENTION_MS)));
}

let inFlight: Promise<void> | null = null;

function runWorkerTick(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    await retryDuePushes();
    await checkPushReceipts();
    await prunePushDeliveries();
  })()
    .catch((error: unknown) => {
      console.error("[push] Delivery worker tick failed", error);
      reportServerError("Push delivery worker", error);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Polls every 10 s; delivery state lives in SQLite, so restarts resume. The stop function waits for the tick in flight. */
export function startPushDeliveryWorker(): () => Promise<void> {
  void runWorkerTick();
  const timer = setInterval(() => void runWorkerTick(), WORKER_INTERVAL_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    return inFlight ?? Promise.resolve();
  };
}
