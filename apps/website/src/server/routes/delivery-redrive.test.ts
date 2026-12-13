import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const expo = vi.hoisted(() => ({
  sent: [] as Array<Record<string, unknown>>,
  mode: "ok" as "ok" | "down" | "reject",
}));

vi.mock("../auth", () => ({
  auth: { handler: () => new Response("not used"), api: { getSession: async () => null } },
}));

vi.mock("expo-server-sdk", () => {
  class Expo {
    // biome-ignore lint/complexity/noUselessConstructor: mock parity with the SDK
    constructor(_options?: unknown) {}
    chunkPushNotifications(messages: Array<Record<string, unknown>>) {
      return [messages];
    }
    async sendPushNotificationsAsync(chunk: Array<Record<string, unknown>>) {
      if (expo.mode === "down") {
        throw Object.assign(new Error("Service Unavailable"), { statusCode: 503 });
      }
      expo.sent.push(...chunk);
      return chunk.map(() =>
        expo.mode === "reject"
          ? {
              status: "error",
              message: "InvalidCredentials",
              details: { error: "InvalidCredentials" },
            }
          : { status: "ok", id: "ticket" },
      );
    }
  }
  return { Expo, default: Expo };
});

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let delivery: typeof import("../lib/push-delivery");
let eq: typeof import("drizzle-orm")["eq"];

const HOOK = "whk_redrive-token-abcdefghijklmnopqrstu";
const AGENT = `pagewell_${"d".repeat(43)}`;

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  delivery = await import("../lib/push-delivery");
  ({ eq } = await import("drizzle-orm"));
  const { hashWebhookToken, hashApiToken } = await import("../lib/token");
  const { API_TOKEN_SCOPES } = await import("@pagewell/contracts");
  (await import("../db/migrate")).runMigrations();
  const now = new Date();
  await db.insert(schema.user).values({
    id: "user_r",
    name: "Redrive",
    email: "redrive@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.service).values({
    id: "svc_r",
    userId: "user_r",
    title: "CI",
    imageUrl: null,
    url: null,
    tokenHash: hashWebhookToken(HOOK),
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.apiToken).values({
    id: "tok_r",
    userId: "user_r",
    name: "agent",
    tokenHash: hashApiToken(AGENT),
    prefix: AGENT.slice(0, 12),
    scopes: [...API_TOKEN_SCOPES],
    createdAt: now,
  });
  await db.insert(schema.device).values({
    id: "dev_r",
    userId: "user_r",
    expoPushToken: "ExponentPushToken[redrive]",
    platform: "ios",
    active: true,
    interactionSchemaVersion: 1,
    createdAt: now,
    lastSeenAt: now,
  });
});

beforeEach(() => {
  expo.sent.length = 0;
  expo.mode = "ok";
});

function hook(body: unknown, key: string) {
  return app.request(`/hooks/${HOOK}`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  });
}

function notify(body: unknown, key: string) {
  return app.request("/api/agent/notifications", {
    method: "POST",
    headers: {
      authorization: `Bearer ${AGENT}`,
      "content-type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
}

async function eventRow(id: string) {
  const [row] = await db.select().from(schema.event).where(eq(schema.event.id, id));
  return row;
}

describe("webhook delivery reliability", () => {
  it("answers 202 while Expo is down and settles the event once a retry lands", async () => {
    expo.mode = "down";
    const res = await hook({ body: "deploy finished" }, "down-1");
    expect(res.status).toBe(202);
    const json = (await res.json()) as { ok: boolean; eventId: string; delivered: number };
    expect(json).toMatchObject({ ok: true, delivered: 0 });
    expect((await eventRow(json.eventId))?.status).toBe("processing");

    // A replay while the retry is pending does not send a second copy.
    expo.mode = "ok";
    const replay = await hook({ body: "deploy finished" }, "down-1");
    expect(replay.status).toBe(202);
    expect(expo.sent).toHaveLength(0);

    await delivery.retryDuePushes(new Date(Date.now() + 16_000));
    expect(expo.sent).toHaveLength(1);
    expect(await eventRow(json.eventId)).toMatchObject({ status: "accepted", deliveredCount: 1 });
  });

  it("delivers a failed event again when the sender retries with the same key", async () => {
    expo.mode = "reject";
    const first = await hook({ body: "nightly build red" }, "failed-1");
    expect(first.status).toBe(502);

    expo.mode = "ok";
    const second = await hook({ body: "nightly build red" }, "failed-1");
    expect(second.status).toBe(200);
    const json = (await second.json()) as { eventId: string; delivered: number };
    expect(json.delivered).toBe(1);
    expect(expo.sent).toHaveLength(2);
    expect(await eventRow(json.eventId)).toMatchObject({ status: "accepted", deliveredCount: 1 });
    const events = await db
      .select()
      .from(schema.event)
      .where(eq(schema.event.idempotencyKey, "failed-1"));
    expect(events).toHaveLength(1);

    // Delivered now: a further replay sends nothing.
    const third = await hook({ body: "nightly build red" }, "failed-1");
    expect(third.status).toBe(200);
    expect(expo.sent).toHaveLength(2);
  });

  it("resends the same prompt when a failed interactive event is retried", async () => {
    expo.mode = "reject";
    const body = { body: "Ship it?", response: { type: "yes_no", expiresInSeconds: 600 } };
    expect((await hook(body, "ask-1")).status).toBe(502);
    expo.mode = "ok";
    const res = await hook(body, "ask-1");
    expect(res.status).toBe(200);
    const { eventId } = (await res.json()) as { eventId: string };
    const interactions = await db
      .select()
      .from(schema.interaction)
      .where(eq(schema.interaction.eventId, eventId));
    expect(interactions).toHaveLength(1);
    const pushed = expo.sent.map(
      (message) => (message.data as { interactionId: string }).interactionId,
    );
    expect(new Set(pushed).size).toBe(1);
  });

  it("re-drives an event left processing by a crash before anything was sent", async () => {
    const created = new Date(Date.now() - 10 * 60_000);
    const { createHash } = await import("node:crypto");
    const body = { body: "crashed mid-way" };
    await db.insert(schema.event).values({
      id: "evt_crashed",
      serviceId: "svc_r",
      title: "CI",
      body: body.body,
      status: "processing",
      idempotencyKey: "crash-1",
      requestHash: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
      createdAt: created,
    });
    const res = await hook(body, "crash-1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ eventId: "evt_crashed", delivered: 1 });
    expect(expo.sent).toHaveLength(1);
    expect((await eventRow("evt_crashed"))?.status).toBe("accepted");
  });

  it("keeps answering 'still processing' for a recent in-flight event", async () => {
    const { createHash } = await import("node:crypto");
    const body = { body: "in flight" };
    await db.insert(schema.event).values({
      id: "evt_inflight",
      serviceId: "svc_r",
      title: "CI",
      body: body.body,
      status: "processing",
      idempotencyKey: "inflight-1",
      requestHash: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
      createdAt: new Date(),
    });
    const res = await hook(body, "inflight-1");
    expect(res.status).toBe(202);
    expect(expo.sent).toHaveLength(0);
  });
});

describe("agent notification delivery reliability", () => {
  it("delivers a notification no device accepted when the agent retries with the same key", async () => {
    expo.mode = "reject";
    const first = await notify({ title: "agent", body: "tests pass" }, "agent-1");
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ accepted: 0 });

    expo.mode = "ok";
    const second = await notify({ title: "agent", body: "tests pass" }, "agent-1");
    expect(second.status).toBe(201);
    const json = (await second.json()) as { accepted: number; notification: { id: string } };
    expect(json.accepted).toBe(1);
    expect(expo.sent).toHaveLength(2);

    const third = await notify({ title: "agent", body: "tests pass" }, "agent-1");
    expect(await third.json()).toMatchObject({ accepted: 1, idempotent: true });
    expect(expo.sent).toHaveLength(2);
  });

  it("settles the accepted count once a background retry lands", async () => {
    expo.mode = "down";
    const res = await notify({ title: "agent", body: "queued" }, "agent-2");
    const json = (await res.json()) as { accepted: number; notification: { id: string } };
    expect(json.accepted).toBe(0);
    expo.mode = "ok";
    await delivery.retryDuePushes(new Date(Date.now() + 16_000));
    const replay = await notify({ title: "agent", body: "queued" }, "agent-2");
    expect(await replay.json()).toMatchObject({ accepted: 1, idempotent: true });
    expect(expo.sent).toHaveLength(1);
  });
});
