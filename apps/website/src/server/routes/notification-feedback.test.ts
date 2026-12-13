import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const session = vi.hoisted(() => ({ userId: "user_a" as string | null }));
const posts = vi.hoisted(
  () =>
    [] as Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }>,
);
const poster = vi.hoisted(() => ({ fail: null as null | "http" | "unsafe" }));

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    api: {
      getSession: async () =>
        session.userId
          ? { user: { id: session.userId, name: session.userId, email: "x@example.com" } }
          : null,
    },
  },
}));

vi.mock("expo-server-sdk", () => {
  class Expo {
    chunkPushNotifications(messages: Array<Record<string, unknown>>) {
      return [messages];
    }
    async sendPushNotificationsAsync(messages: Array<Record<string, unknown>>) {
      sent.push(...messages);
      return messages.map(() => ({ status: "ok", id: "ticket" }));
    }
  }
  return { Expo, default: Expo };
});

vi.mock("../lib/interaction-callbacks", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/interaction-callbacks")>();
  return {
    ...original,
    postCallback: async (url: string, headers: Record<string, string>, body: string) => {
      if (poster.fail === "unsafe") throw new original.UnsafeCallbackError("non-public");
      if (poster.fail === "http") return 500;
      posts.push({ url, headers, body: JSON.parse(body) });
      return 204;
    },
  };
});

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let feedback: typeof import("../lib/notification-feedback");
let tokens: typeof import("../lib/token");

const AGENT = `pagewell_${"a".repeat(43)}`;
const AGENT_NO_EVENTS = `pagewell_${"n".repeat(43)}`;
const AGENT_READER = `pagewell_${"r".repeat(43)}`;
const FOREIGN = `pagewell_${"f".repeat(43)}`;
const HOOK = "whk_feedback_service_token_0001";
const HOOK_DEFAULT = "whk_feedback_service_token_0002";
const CALLBACK_TOKEN = "callback-token-for-sender-0001";
const SERVICE_CALLBACK_TOKEN = "service-callback-token-000002";
const NOW = new Date("2026-09-01T12:00:00.000Z");

function agent(method: string, path: string, secret: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: {
      authorization: `Bearer ${secret}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function hook(token: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(`/hooks/${token}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function flushCallbacks() {
  await feedback.deliverFeedbackCallbacks();
  await feedback.deliverFeedbackCallbacks();
}

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  feedback = await import("../lib/notification-feedback");
  tokens = await import("../lib/token");
  const { runMigrations } = await import("../db/migrate");
  runMigrations();
  const { API_TOKEN_SCOPES } = await import("@pagewell/contracts");

  await db.insert(schema.user).values(
    ["user_a", "user_b"].map((id) => ({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: NOW,
      updatedAt: NOW,
    })),
  );
  const token = (id: string, userId: string, secret: string, scopes: string[]) => ({
    id,
    userId,
    name: id,
    tokenHash: tokens.hashApiToken(secret),
    prefix: secret.slice(0, 12),
    scopes,
    createdAt: NOW,
  });
  await db
    .insert(schema.apiToken)
    .values([
      token("tok_a", "user_a", AGENT, [...API_TOKEN_SCOPES]),
      token("tok_noev", "user_a", AGENT_NO_EVENTS, ["notifications:send"]),
      token("tok_reader", "user_a", AGENT_READER, ["inbox:read", "inbox:write", "events:read"]),
      token("tok_b", "user_b", FOREIGN, [...API_TOKEN_SCOPES]),
    ]);
  await db.insert(schema.device).values([
    {
      id: "dev_a1",
      userId: "user_a",
      expoPushToken: "ExponentPushToken[a1]",
      createdAt: NOW,
      lastSeenAt: NOW,
    },
    {
      id: "dev_a2",
      userId: "user_a",
      expoPushToken: "ExponentPushToken[a2]",
      createdAt: NOW,
      lastSeenAt: NOW,
    },
    {
      id: "dev_b1",
      userId: "user_b",
      expoPushToken: "ExponentPushToken[b1]",
      createdAt: NOW,
      lastSeenAt: NOW,
    },
  ]);
  await db.insert(schema.service).values([
    {
      id: "svc_plain",
      userId: "user_a",
      title: "Plain",
      tokenHash: tokens.hashWebhookToken(HOOK),
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: "svc_default",
      userId: "user_a",
      title: "With default callback",
      tokenHash: tokens.hashWebhookToken(HOOK_DEFAULT),
      feedbackCallbackUrl: "https://service.example.com/default",
      feedbackCallbackTokenCiphertext: tokens.encryptCallbackToken(SERVICE_CALLBACK_TOKEN),
      createdAt: NOW,
      updatedAt: NOW,
    },
  ]);
});

beforeEach(() => {
  session.userId = "user_a";
});

afterEach(() => {
  sent.length = 0;
  posts.length = 0;
  poster.fail = null;
});

async function sendHook(token = HOOK, extra: Record<string, unknown> = {}) {
  const response = await hook(token, { body: "Build finished", ...extra });
  expect(response.status).toBe(200);
  return ((await response.json()) as { eventId: string }).eventId;
}

describe("delivered signal", () => {
  it("stores one fact per device and posts the callback with the sender's bearer token", async () => {
    const eventId = await sendHook(HOOK, {
      callback: { url: "https://hooks.example.com/pagewell", token: CALLBACK_TOKEN },
    });

    const [target] = await db
      .select()
      .from(schema.notificationFeedbackTarget)
      .where(eq(schema.notificationFeedbackTarget.notificationId, eventId));
    expect(target?.url).toBe("https://hooks.example.com/pagewell");
    expect(target?.tokenCiphertext).not.toContain(CALLBACK_TOKEN);

    const at = new Date("2026-09-01T12:00:05.000Z");
    expect(await feedback.recordPushDelivered({ eventId, deviceId: "dev_a1", at })).toBe(true);
    expect(await feedback.recordPushDelivered({ eventId, deviceId: "dev_a1", at })).toBe(false);
    await flushCallbacks();

    expect(posts).toHaveLength(1);
    expect(posts[0]?.url).toBe("https://hooks.example.com/pagewell");
    expect(posts[0]?.headers.authorization).toBe(`Bearer ${CALLBACK_TOKEN}`);
    expect(posts[0]?.body).toEqual({
      type: "notification.delivered",
      eventId,
      at: at.toISOString(),
      deliveredDevices: 1,
      deviceId: "dev_a1",
    });

    expect(await feedback.recordPushDelivered({ eventId, deviceId: "dev_a2", at })).toBe(true);
    await flushCallbacks();
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body.deliveredDevices).toBe(2);
  });

  it("ignores unknown notifications and devices the sender does not own", async () => {
    const eventId = await sendHook(HOOK, {
      callback: { url: "https://hooks.example.com/pagewell", token: CALLBACK_TOKEN },
    });
    const at = new Date();
    expect(await feedback.recordPushDelivered({ eventId, deviceId: "dev_b1", at })).toBe(false);
    expect(await feedback.recordPushDelivered({ eventId, deviceId: "dev_missing", at })).toBe(
      false,
    );
    expect(
      await feedback.recordPushDelivered({ eventId: "evt_missing", deviceId: "dev_a1", at }),
    ).toBe(false);
    await flushCallbacks();
    expect(posts).toHaveLength(0);
  });

  it("names no device in a callback when the sender does not own it", async () => {
    const eventId = await sendHook(HOOK, {
      callback: { url: "https://hooks.example.com/pagewell", token: CALLBACK_TOKEN },
    });
    await db.insert(schema.notificationSignal).values({
      id: "nsig_foreign",
      notificationId: eventId,
      kind: "delivered",
      deviceId: "dev_b1",
      at: NOW,
      callbackStatus: "pending",
      callbackNextAttemptAt: NOW,
    });
    await flushCallbacks();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({
      type: "notification.delivered",
      eventId,
      at: NOW.toISOString(),
      deliveredDevices: 1,
    });
  });

  it("retries a failing callback on the prompt-callback schedule and gives up on unsafe hosts", async () => {
    const eventId = await sendHook(HOOK, {
      callback: { url: "https://hooks.example.com/pagewell", token: CALLBACK_TOKEN },
    });
    poster.fail = "http";
    await feedback.recordPushDelivered({ eventId, deviceId: "dev_a1", at: NOW });
    await flushCallbacks();
    const [retrying] = await db
      .select()
      .from(schema.notificationSignal)
      .where(eq(schema.notificationSignal.notificationId, eventId));
    expect(retrying?.callbackStatus).toBe("retrying");
    expect(retrying?.callbackAttempts).toBe(1);
    expect(retrying?.callbackLastError).toBe("HTTP 500");
    expect(retrying?.callbackNextAttemptAt?.getTime()).toBeGreaterThan(Date.now());

    await db
      .update(schema.notificationSignal)
      .set({ callbackNextAttemptAt: new Date(Date.now() - 1) })
      .where(eq(schema.notificationSignal.notificationId, eventId));
    poster.fail = "unsafe";
    await flushCallbacks();
    const [failed] = await db
      .select()
      .from(schema.notificationSignal)
      .where(eq(schema.notificationSignal.notificationId, eventId));
    expect(failed?.callbackStatus).toBe("failed");
    expect(failed?.callbackNextAttemptAt).toBeNull();
  });

  it("stores the fact without queuing a callback when the sender asked for none", async () => {
    const eventId = await sendHook();
    expect(await feedback.recordPushDelivered({ eventId, deviceId: "dev_a1", at: NOW })).toBe(true);
    await flushCallbacks();
    const [signal] = await db
      .select()
      .from(schema.notificationSignal)
      .where(eq(schema.notificationSignal.notificationId, eventId));
    expect(signal?.callbackStatus).toBeNull();
    expect(posts).toHaveLength(0);
  });
});

describe("callback targets", () => {
  it("falls back to the service's default callback and lets a request override it", async () => {
    const inherited = await sendHook(HOOK_DEFAULT);
    await feedback.recordPushDelivered({ eventId: inherited, deviceId: "dev_a1", at: NOW });
    await flushCallbacks();
    expect(posts[0]?.url).toBe("https://service.example.com/default");
    expect(posts[0]?.headers.authorization).toBe(`Bearer ${SERVICE_CALLBACK_TOKEN}`);

    const overridden = await sendHook(HOOK_DEFAULT, {
      callback: { url: "https://hooks.example.com/own", token: CALLBACK_TOKEN },
    });
    await feedback.recordPushDelivered({ eventId: overridden, deviceId: "dev_a1", at: NOW });
    await flushCallbacks();
    expect(posts[1]?.url).toBe("https://hooks.example.com/own");
    expect(posts[1]?.headers.authorization).toBe(`Bearer ${CALLBACK_TOKEN}`);
  });

  it("registers a callback sent through the agent API", async () => {
    const response = await agent("POST", "/api/agent/notifications", AGENT, {
      body: "Agent says hi",
      callback: { url: "https://hooks.example.com/agent", token: CALLBACK_TOKEN },
    });
    expect(response.status).toBe(201);
    const { notification } = (await response.json()) as { notification: { id: string } };
    await feedback.recordPushDelivered({ eventId: notification.id, deviceId: "dev_a1", at: NOW });
    await flushCallbacks();
    expect(posts[0]?.url).toBe("https://hooks.example.com/agent");
    expect(posts[0]?.body.eventId).toBe(notification.id);
  });

  it("stores a service callback through the services API without returning its token", async () => {
    const created = await agent("POST", "/api/agent/services", AGENT, {
      title: "Callback service",
      feedbackCallback: { url: "https://service.example.com/signals", token: CALLBACK_TOKEN },
    });
    expect(created.status).toBe(201);
    const { service } = (await created.json()) as {
      service: { id: string; feedbackCallbackUrl: string };
    };
    expect(service.feedbackCallbackUrl).toBe("https://service.example.com/signals");
    const text = JSON.stringify(service);
    expect(text).not.toContain(CALLBACK_TOKEN);

    const cleared = await agent("PATCH", `/api/agent/services/${service.id}`, AGENT, {
      feedbackCallback: null,
    });
    expect(cleared.status).toBe(200);
    const [row] = await db.select().from(schema.service).where(eq(schema.service.id, service.id));
    expect(row?.feedbackCallbackUrl).toBeNull();
    expect(row?.feedbackCallbackTokenCiphertext).toBeNull();
  });

  it("refuses a callback on a prompt or a page", async () => {
    const callback = { url: "https://hooks.example.com/x", token: CALLBACK_TOKEN };
    const prompt = await hook(HOOK, { body: "Ship it?", response: { type: "approval" }, callback });
    expect(prompt.status).toBe(400);
    const page = await agent("POST", "/api/agent/notifications", AGENT, {
      body: "Down",
      oncall: "ocg_doesnotmatter1",
      callback,
    });
    expect(page.status).toBe(400);
  });

  it("rejects a callback that is not a public https URL", async () => {
    const response = await hook(HOOK, {
      body: "x",
      callback: { url: "http://hooks.example.com/x", token: CALLBACK_TOKEN },
    });
    expect(response.status).toBe(400);
  });
});

describe("a delivery that is sent again", () => {
  it("keeps its callback target instead of failing on the second registration", async () => {
    const target = { url: "https://sender.example.com/again", token: "t".repeat(24) };
    const first = await feedback.registerFeedbackTarget({
      notificationId: "evt_redriven",
      userId: "user_a",
      callback: target,
    });
    const second = await feedback.registerFeedbackTarget({
      notificationId: "evt_redriven",
      userId: "user_a",
      callback: target,
    });
    expect([first, second]).toEqual([true, true]);
  });
});

describe("opened signal", () => {
  it("fires once when the app reads a notification, not when an agent token does", async () => {
    const eventId = await sendHook(HOOK, {
      callback: { url: "https://hooks.example.com/pagewell", token: CALLBACK_TOKEN },
    });
    const agentRead = await agent(
      "POST",
      `/api/agent/inbox/notifications/event:${eventId}/read`,
      AGENT_READER,
      {},
    );
    expect(agentRead.status).toBe(200);
    await flushCallbacks();
    expect(posts).toHaveLength(0);

    const read = () =>
      app.request(`/api/inbox/notifications/event:${eventId}/read`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
    expect((await read()).status).toBe(200);
    await flushCallbacks();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toMatchObject({
      type: "notification.opened",
      eventId,
      deliveredDevices: 0,
    });
    expect(posts[0]?.body).not.toHaveProperty("deviceId");

    await app.request(`/api/inbox/notifications/event:${eventId}/unread`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect((await read()).status).toBe(200);
    await flushCallbacks();
    expect(posts).toHaveLength(1);
  });

  it("does not fire when another account reads the id", async () => {
    const eventId = await sendHook();
    session.userId = "user_b";
    const read = await app.request(`/api/inbox/notifications/event:${eventId}/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(read.status).toBe(404);
    const signals = await db
      .select()
      .from(schema.notificationSignal)
      .where(eq(schema.notificationSignal.notificationId, eventId));
    expect(signals).toHaveLength(0);
  });
});

describe("polling", () => {
  it("reports accepted, delivered and opened with times on the agent API and the webhook", async () => {
    const response = await agent("POST", "/api/agent/notifications", AGENT, { body: "Poll me" });
    const { notification, accepted } = (await response.json()) as {
      notification: { id: string };
      accepted: number;
    };
    expect(accepted).toBe(2);
    const path = `/api/agent/notifications/${notification.id}/delivery`;
    const poll = async () =>
      (
        (await (await agent("GET", path, AGENT)).json()) as {
          delivery: Record<string, unknown>;
        }
      ).delivery;

    expect(await poll()).toMatchObject({
      id: notification.id,
      state: "accepted",
      acceptedCount: 2,
      deliveredCount: 0,
      firstDeliveredAt: null,
      openedAt: null,
      callback: false,
    });

    const first = new Date("2026-09-01T12:00:05.000Z");
    const second = new Date("2026-09-01T12:00:09.000Z");
    await feedback.recordPushDelivered({
      eventId: notification.id,
      deviceId: "dev_a2",
      at: second,
    });
    await feedback.recordPushDelivered({ eventId: notification.id, deviceId: "dev_a1", at: first });
    expect(await poll()).toMatchObject({
      state: "delivered",
      deliveredCount: 2,
      firstDeliveredAt: first.toISOString(),
      lastDeliveredAt: second.toISOString(),
    });

    await app.request(`/api/inbox/notifications/notification:${notification.id}/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const opened = await poll();
    expect(opened.state).toBe("opened");
    expect(typeof opened.openedAt).toBe("string");

    const eventId = await sendHook();
    await feedback.recordPushDelivered({ eventId, deviceId: "dev_a1", at: first });
    const viaWebhook = await app.request(`/hooks/${HOOK}/events/${eventId}/delivery`);
    expect(viaWebhook.status).toBe(200);
    expect(((await viaWebhook.json()) as { delivery: { state: string } }).delivery.state).toBe(
      "delivered",
    );
  });

  it("answers 404 across accounts and wrong webhook tokens, and 403 without the scope", async () => {
    const created = await agent("POST", "/api/agent/notifications", AGENT, { body: "Mine" });
    const { notification } = (await created.json()) as { notification: { id: string } };
    const path = `/api/agent/notifications/${notification.id}/delivery`;
    expect((await agent("GET", path, FOREIGN)).status).toBe(404);
    expect((await agent("GET", path, AGENT_NO_EVENTS)).status).toBe(403);

    const eventId = await sendHook();
    expect((await app.request(`/hooks/${HOOK_DEFAULT}/events/${eventId}/delivery`)).status).toBe(
      404,
    );
  });
});
