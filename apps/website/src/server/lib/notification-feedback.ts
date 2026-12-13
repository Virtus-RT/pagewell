import type {
  NotificationDeliveryDto,
  NotificationFeedbackCallbackPayload,
  NotificationFeedbackKind,
} from "@pagewell/contracts";
import { and, count, eq, inArray, lte } from "drizzle-orm";
import { db } from "../db";
import {
  agentNotification,
  device,
  event,
  notificationFeedbackTarget,
  notificationSignal,
  service,
} from "../db/schema";
import { newId } from "./id";
import { postCallback, RETRY_DELAYS_MS, UnsafeCallbackError } from "./interaction-callbacks";
import { decryptCallbackToken, encryptCallbackToken } from "./token";

/** A callback already stored encrypted, such as a service's default. */
export interface StoredFeedbackCallback {
  url: string;
  tokenCiphertext: string;
}

let running: Promise<void> | null = null;

/** Accepts the bare ID or the inbox composite (`event:evt_…`, `notification:anot_…`). */
function bareNotificationId(value: string): string {
  return value.replace(/^(?:event|notification):/, "");
}

interface SentNotification {
  userId: string;
  acceptedCount: number;
  createdAt: Date;
}

/**
 * The sender's own plain notification behind an ID. Notifications a teammate
 * sent to someone else live in the recipient's inbox and are never reported
 * to their sender, so they resolve to nothing.
 */
async function sentNotification(id: string): Promise<SentNotification | undefined> {
  if (id.startsWith("evt_")) {
    const [row] = await db
      .select({ userId: service.userId, acceptedCount: event.deliveredCount, at: event.createdAt })
      .from(event)
      .innerJoin(service, eq(event.serviceId, service.id))
      .where(eq(event.id, id))
      .limit(1);
    return row && { userId: row.userId, acceptedCount: row.acceptedCount, createdAt: row.at };
  }
  if (id.startsWith("anot_")) {
    const [row] = await db
      .select({
        userId: agentNotification.userId,
        acceptedCount: agentNotification.acceptedCount,
        at: agentNotification.createdAt,
        teamNotificationId: agentNotification.teamNotificationId,
      })
      .from(agentNotification)
      .where(eq(agentNotification.id, id))
      .limit(1);
    if (!row || row.teamNotificationId !== null) return undefined;
    return { userId: row.userId, acceptedCount: row.acceptedCount, createdAt: row.at };
  }
  return undefined;
}

/**
 * Remembers where `notificationId`'s signals go: the request's own callback,
 * else the service's default. Does nothing when neither exists.
 */
export async function registerFeedbackTarget(input: {
  notificationId: string;
  userId: string;
  callback?: { url: string; token: string };
  fallback?: StoredFeedbackCallback | null;
}): Promise<boolean> {
  const target: StoredFeedbackCallback | null = input.callback
    ? { url: input.callback.url, tokenCiphertext: encryptCallbackToken(input.callback.token) }
    : (input.fallback ?? null);
  if (!target) return false;
  // A re-driven delivery keeps its notification ID, so the target may already be there.
  await db
    .insert(notificationFeedbackTarget)
    .values({
      notificationId: input.notificationId,
      userId: input.userId,
      url: target.url,
      tokenCiphertext: target.tokenCiphertext,
      createdAt: new Date(),
    })
    .onConflictDoNothing();
  return true;
}

/** Stores a signal once and, when its notification has a callback target, queues the callback. */
async function recordSignal(input: {
  notificationId: string;
  kind: NotificationFeedbackKind;
  deviceId: string;
  at: Date;
}): Promise<boolean> {
  const [target] = await db
    .select({ id: notificationFeedbackTarget.notificationId })
    .from(notificationFeedbackTarget)
    .where(eq(notificationFeedbackTarget.notificationId, input.notificationId))
    .limit(1);
  const inserted = await db
    .insert(notificationSignal)
    .values({
      id: newId("nsig"),
      notificationId: input.notificationId,
      kind: input.kind,
      deviceId: input.deviceId,
      at: input.at,
      callbackStatus: target ? "pending" : null,
      callbackNextAttemptAt: target ? new Date() : null,
    })
    .onConflictDoNothing()
    .returning({ id: notificationSignal.id });
  if (inserted.length === 0) return false;
  if (target) void deliverFeedbackCallbacks();
  return true;
}

/**
 * Records that `deviceId` received notification `eventId` and queues the
 * sender's `notification.delivered` callback. Idempotent per device, and a
 * no-op for unknown notifications, teammate notifications, and devices that
 * are not the sender's. The Expo receipt poller calls it once per delivered
 * ticket. Returns whether a new fact was stored.
 */
export async function recordPushDelivered(input: {
  eventId: string;
  deviceId: string;
  at: Date;
}): Promise<boolean> {
  const sent = await sentNotification(input.eventId);
  if (!sent) return false;
  const [owned] = await db
    .select({ id: device.id })
    .from(device)
    .where(and(eq(device.id, input.deviceId), eq(device.userId, sent.userId)))
    .limit(1);
  if (!owned) return false;
  return recordSignal({
    notificationId: input.eventId,
    kind: "delivered",
    deviceId: input.deviceId,
    at: input.at,
  });
}

/**
 * Records that `userId` opened the notification in the app, once, and queues
 * `notification.opened`. Only the sender's own account can open it, so a
 * teammate's notification never reaches this signal.
 */
export async function recordNotificationOpened(
  userId: string,
  notificationId: string,
  at = new Date(),
): Promise<boolean> {
  const id = bareNotificationId(notificationId);
  const sent = await sentNotification(id);
  if (!sent || sent.userId !== userId) return false;
  return recordSignal({ notificationId: id, kind: "opened", deviceId: "", at });
}

/** How far the sender's notification got, or undefined when `userId` did not send it. */
export async function notificationDelivery(
  userId: string,
  notificationId: string,
): Promise<NotificationDeliveryDto | undefined> {
  const id = bareNotificationId(notificationId);
  const sent = await sentNotification(id);
  if (!sent || sent.userId !== userId) return undefined;
  const [signals, [target]] = await Promise.all([
    db.select().from(notificationSignal).where(eq(notificationSignal.notificationId, id)),
    db
      .select({ id: notificationFeedbackTarget.notificationId })
      .from(notificationFeedbackTarget)
      .where(eq(notificationFeedbackTarget.notificationId, id))
      .limit(1),
  ]);
  const delivered = signals
    .filter((signal) => signal.kind === "delivered")
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const opened = signals.find((signal) => signal.kind === "opened");
  const state = opened
    ? "opened"
    : delivered.length > 0
      ? "delivered"
      : sent.acceptedCount > 0
        ? "accepted"
        : "not_accepted";
  return {
    id,
    state,
    acceptedAt: sent.createdAt.toISOString(),
    acceptedCount: sent.acceptedCount,
    deliveredCount: delivered.length,
    firstDeliveredAt: delivered[0]?.at.toISOString() ?? null,
    lastDeliveredAt: delivered.at(-1)?.at.toISOString() ?? null,
    openedAt: opened?.at.toISOString() ?? null,
    callback: Boolean(target),
  };
}

async function deliveredDeviceCount(notificationId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(notificationSignal)
    .where(
      and(
        eq(notificationSignal.notificationId, notificationId),
        eq(notificationSignal.kind, "delivered"),
      ),
    );
  return row?.value ?? 0;
}

async function payloadFor(
  signal: typeof notificationSignal.$inferSelect,
  senderUserId: string,
): Promise<NotificationFeedbackCallbackPayload> {
  const kind = signal.kind as NotificationFeedbackKind;
  let deviceId: string | undefined;
  if (kind === "delivered" && signal.deviceId) {
    // Device identifiers go only to the account that owns the device.
    const [owned] = await db
      .select({ id: device.id })
      .from(device)
      .where(and(eq(device.id, signal.deviceId), eq(device.userId, senderUserId)))
      .limit(1);
    deviceId = owned?.id;
  }
  return {
    type: `notification.${kind}`,
    eventId: signal.notificationId,
    at: signal.at.toISOString(),
    deliveredDevices: await deliveredDeviceCount(signal.notificationId),
    ...(deviceId ? { deviceId } : {}),
  };
}

/** Sends due `notification.delivered` and `notification.opened` callbacks, with the prompt-callback retry schedule and request safety. */
export function deliverFeedbackCallbacks(): Promise<void> {
  if (running) return running;
  running = (async () => {
    const rows = await db
      .select({ signal: notificationSignal, target: notificationFeedbackTarget })
      .from(notificationSignal)
      .leftJoin(
        notificationFeedbackTarget,
        eq(notificationFeedbackTarget.notificationId, notificationSignal.notificationId),
      )
      .where(
        and(
          inArray(notificationSignal.callbackStatus, ["pending", "retrying"]),
          lte(notificationSignal.callbackNextAttemptAt, new Date()),
        ),
      )
      .limit(20);

    for (const { signal, target } of rows) {
      const attempt = signal.callbackAttempts + 1;
      try {
        if (!target) throw new UnsafeCallbackError("Callback target is gone");
        const status = await postCallback(
          target.url,
          {
            authorization: `Bearer ${decryptCallbackToken(target.tokenCiphertext)}`,
            "content-type": "application/json",
            "user-agent": "Pagewell-Callbacks/1",
          },
          JSON.stringify(await payloadFor(signal, target.userId)),
        );
        if (status >= 200 && status < 300) {
          await db
            .update(notificationSignal)
            .set({
              callbackStatus: "delivered",
              callbackAttempts: attempt,
              callbackDeliveredAt: new Date(),
              callbackLastError: null,
              callbackNextAttemptAt: null,
            })
            .where(eq(notificationSignal.id, signal.id));
          continue;
        }
        throw new Error(`HTTP ${status}`);
      } catch (error) {
        const delay = error instanceof UnsafeCallbackError ? undefined : RETRY_DELAYS_MS[attempt];
        await db
          .update(notificationSignal)
          .set({
            callbackStatus: delay === undefined ? "failed" : "retrying",
            callbackAttempts: attempt,
            callbackLastError: error instanceof Error ? error.message.slice(0, 200) : "Failed",
            callbackNextAttemptAt: delay === undefined ? null : new Date(Date.now() + delay),
          })
          .where(eq(notificationSignal.id, signal.id));
      }
    }
  })().finally(() => {
    running = null;
  });
  return running;
}

export function startFeedbackCallbackWorker(): () => void {
  void deliverFeedbackCallbacks();
  const timer = setInterval(() => void deliverFeedbackCallbacks(), 30_000);
  timer.unref();
  return () => clearInterval(timer);
}
