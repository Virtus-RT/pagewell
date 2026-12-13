import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const expo = vi.hoisted(() => ({
  sent: [] as Array<Record<string, unknown>>,
  failWith: null as null | { statusCode?: number; message: string },
  ticketFor: (_message: Record<string, unknown>): Record<string, unknown> => ({
    status: "ok",
    id: `ticket-${Math.random().toString(36).slice(2)}`,
  }),
  receipts: {} as Record<string, Record<string, unknown>>,
  receiptRequests: [] as string[][],
}));

vi.mock("expo-server-sdk", () => {
  class Expo {
    // biome-ignore lint/complexity/noUselessConstructor: mock parity with the SDK
    constructor(_options?: unknown) {}
    chunkPushNotifications(messages: Array<Record<string, unknown>>) {
      return [messages];
    }
    chunkPushNotificationReceiptIds(ids: string[]) {
      return [ids];
    }
    async sendPushNotificationsAsync(chunk: Array<Record<string, unknown>>) {
      if (expo.failWith) {
        throw Object.assign(new Error(expo.failWith.message), {
          statusCode: expo.failWith.statusCode,
        });
      }
      expo.sent.push(...chunk);
      return chunk.map((message) => expo.ticketFor(message));
    }
    async getPushNotificationReceiptsAsync(ids: string[]) {
      expo.receiptRequests.push(ids);
      return Object.fromEntries(
        ids.flatMap((id) => (expo.receipts[id] ? [[id, expo.receipts[id]]] : [])),
      );
    }
  }
  return { Expo, default: Expo };
});

let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let delivery: typeof import("./push-delivery");
let eq: typeof import("drizzle-orm")["eq"];

beforeAll(async () => {
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  delivery = await import("./push-delivery");
  ({ eq } = await import("drizzle-orm"));
  (await import("../db/migrate")).runMigrations();
});

beforeEach(async () => {
  expo.sent.length = 0;
  expo.failWith = null;
  expo.ticketFor = () => ({ status: "ok", id: `ticket-${Math.random().toString(36).slice(2)}` });
  await db.delete(schema.pushDelivery);
});

const message = (to: string, eventId = "evt_1") => ({
  to,
  title: "Build failed",
  body: "main is red",
  ttl: 3600,
  data: { v: 1, eventId },
});

async function rowsFor(token: string) {
  return db.select().from(schema.pushDelivery).where(eq(schema.pushDelivery.token, token));
}

describe("push delivery retries", () => {
  it("resends a push that failed while Expo was unavailable", async () => {
    expo.failWith = { statusCode: 503, message: "Service Unavailable" };
    const result = await delivery.sendPushMessages([message("ExponentPushToken[retry]")]);
    expect(result).toMatchObject({ accepted: 0, retrying: 1 });
    expect(expo.sent).toHaveLength(0);

    expo.failWith = null;
    // Not due yet: nothing is resent before the backoff.
    await delivery.retryDuePushes(new Date());
    expect(expo.sent).toHaveLength(0);

    const later = await delivery.retryDuePushes(new Date(Date.now() + 16_000));
    expect(later.accepted).toBe(1);
    expect(expo.sent).toEqual([expect.objectContaining({ to: "ExponentPushToken[retry]" })]);
    const [row] = await rowsFor("ExponentPushToken[retry]");
    expect(row).toMatchObject({ status: "accepted", sourceKind: "event", sourceId: "evt_1" });
    expect(row?.ticketId).toMatch(/^ticket-/);
    expect(row?.message).toBeNull();
  });

  it("retries a network error and a timeout, which carry no HTTP status", async () => {
    expo.failWith = { message: "Headers Timeout Error" };
    const result = await delivery.sendPushMessages([message("ExponentPushToken[net]")]);
    expect(result.retrying).toBe(1);
  });

  it("never sends one retry twice when two workers run at once", async () => {
    expo.failWith = { statusCode: 502, message: "Bad Gateway" };
    await delivery.sendPushMessages([message("ExponentPushToken[race]")]);
    expo.failWith = null;
    const due = new Date(Date.now() + 16_000);
    await Promise.all([delivery.retryDuePushes(due), delivery.retryDuePushes(due)]);
    expect(expo.sent).toHaveLength(1);
  });

  it("resends a push whose sender died mid-send once its lease runs out", async () => {
    // A process recorded this push and died before Expo answered.
    await db.insert(schema.pushDelivery).values({
      id: "pd_orphan",
      token: "ExponentPushToken[orphan]",
      message: message("ExponentPushToken[orphan]"),
      sourceKind: "event",
      sourceId: "evt_1",
      status: "sending",
      attempts: 0,
      nextAttemptAt: new Date(Date.now() + 120_000),
      expiresAt: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await delivery.retryDuePushes(new Date());
    expect(expo.sent).toHaveLength(0);
    await delivery.retryDuePushes(new Date(Date.now() + 121_000));
    expect(expo.sent).toEqual([expect.objectContaining({ to: "ExponentPushToken[orphan]" })]);
  });

  it("fails at once on a permanent error and keeps no message", async () => {
    expo.failWith = { statusCode: 400, message: "Bad request" };
    const result = await delivery.sendPushMessages([message("ExponentPushToken[bad]")]);
    expect(result).toMatchObject({ accepted: 0, errors: ["Bad request"] });
    expect(result.retrying ?? 0).toBe(0);
    const [row] = await rowsFor("ExponentPushToken[bad]");
    expect(row).toMatchObject({ status: "failed", message: null, error: "Bad request" });
  });

  it("does not keep or resend a push whose caller retries itself", async () => {
    expo.failWith = { statusCode: 503, message: "Service Unavailable" };
    const result = await delivery.sendPushMessages([message("ExponentPushToken[self]")], {
      retry: false,
    });
    expect(result.retrying ?? 0).toBe(0);
    expo.failWith = null;
    await delivery.retryDuePushes(new Date(Date.now() + 3_600_000));
    expect(expo.sent).toHaveLength(0);
    const [row] = await rowsFor("ExponentPushToken[self]");
    expect(row).toMatchObject({ status: "failed", message: null });
  });

  it("gives up once the backoff would pass the message's TTL", async () => {
    expo.failWith = { statusCode: 503, message: "Service Unavailable" };
    const result = await delivery.sendPushMessages([
      { ...message("ExponentPushToken[short]"), ttl: 10 },
    ]);
    expect(result.retrying ?? 0).toBe(0);
    const [row] = await rowsFor("ExponentPushToken[short]");
    expect(row?.status).toBe("failed");
  });
});

describe("push receipts", () => {
  const tokens = {
    ok: "ExponentPushToken[receipt-ok]",
    gone: "ExponentPushToken[receipt-gone]",
    late: "ExponentPushToken[receipt-late]",
  };

  beforeAll(async () => {
    const now = new Date();
    await db.insert(schema.user).values({
      id: "user_receipts",
      name: "Receipts",
      email: "receipts@example.com",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.device).values(
      Object.values(tokens).map((token, index) => ({
        id: `dev_receipt_${index}`,
        userId: "user_receipts",
        expoPushToken: token,
        platform: "ios",
        active: true,
        createdAt: now,
        lastSeenAt: now,
      })),
    );
  });

  it("records the sender's delivered signal when a receipt confirms the push", async () => {
    const now = new Date();
    await db.insert(schema.service).values({
      id: "svc_receipts",
      userId: "user_receipts",
      title: "Receipts",
      tokenHash: "hash-receipts",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.event).values({
      id: "evt_signal",
      serviceId: "svc_receipts",
      title: "Receipts",
      body: "delivered?",
      status: "delivered",
      deliveredCount: 1,
      createdAt: now,
    });
    expo.ticketFor = (sent) => ({ status: "ok", id: `s-${sent.to}` });
    expo.receipts = { [`s-${tokens.ok}`]: { status: "ok" } };
    await delivery.sendPushMessages([message(tokens.ok, "evt_signal")]);
    await delivery.checkPushReceipts(new Date(Date.now() + 60 * 60 * 1000));

    const signals = await db
      .select()
      .from(schema.notificationSignal)
      .where(eq(schema.notificationSignal.notificationId, "evt_signal"));
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "delivered", deviceId: "dev_receipt_0" });
  });

  it("settles accepted pushes from their receipts and deactivates unregistered phones", async () => {
    expo.ticketFor = (sent) => ({ status: "ok", id: `t-${sent.to}` });
    expo.receipts = {
      [`t-${tokens.ok}`]: { status: "ok" },
      [`t-${tokens.gone}`]: {
        status: "error",
        message: "The device cannot receive push notifications anymore",
        details: { error: "DeviceNotRegistered" },
      },
    };
    const sent = await delivery.sendPushMessages(Object.values(tokens).map((to) => message(to)));
    expect(sent.accepted).toBe(3);

    // Receipts are not asked for before Expo has had time to hand them to APNs.
    expo.receiptRequests.length = 0;
    await delivery.checkPushReceipts(new Date());
    expect(expo.receiptRequests).toEqual([]);

    await delivery.checkPushReceipts(new Date(Date.now() + 61_000));
    expect((await rowsFor(tokens.ok))[0]?.status).toBe("delivered");
    expect((await rowsFor(tokens.gone))[0]).toMatchObject({
      status: "failed",
      error: "DeviceNotRegistered",
    });
    expect((await rowsFor(tokens.late))[0]?.status).toBe("accepted");

    const devices = await db.select().from(schema.device);
    const active = Object.fromEntries(devices.map((row) => [row.expoPushToken, row.active]));
    expect(active).toMatchObject({ [tokens.ok]: true, [tokens.gone]: false, [tokens.late]: true });

    // A receipt that never arrives leaves the push unknown after a day.
    await delivery.checkPushReceipts(new Date(Date.now() + 25 * 60 * 60 * 1000));
    expect((await rowsFor(tokens.late))[0]?.status).toBe("unknown");
  });

  it("hands each final outcome to settlePushDelivery exactly once", async () => {
    await delivery.sendPushMessages([message("ExponentPushToken[twice]", "evt_twice")]);
    const [row] = await rowsFor("ExponentPushToken[twice]");
    const first = await delivery.settlePushDelivery(row?.id as string, { status: "delivered" }, [
      "accepted",
    ]);
    const second = await delivery.settlePushDelivery(row?.id as string, { status: "delivered" }, [
      "accepted",
    ]);
    expect(first).toMatchObject({
      status: "delivered",
      sourceKind: "event",
      sourceId: "evt_twice",
    });
    expect(second).toBeNull();
  });

  it("prunes delivery history after a week", async () => {
    await delivery.sendPushMessages([message("ExponentPushToken[old]")]);
    await delivery.prunePushDeliveries(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000));
    expect(await rowsFor("ExponentPushToken[old]")).toEqual([]);
  });
});
