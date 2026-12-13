import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);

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

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");

const HOOK_TOKEN = "whk_options-token-abcdefghijklmnop";
const AGENT_SECRET = `pagewell_${"o".repeat(43)}`;

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  const { hashWebhookToken, hashApiToken } = await import("../lib/token");
  const { runMigrations } = await import("../db/migrate");
  runMigrations();
  const now = new Date();
  await db.insert(schema.user).values({
    id: "user_opt",
    name: "Options User",
    email: "options@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.service).values({
    id: "svc_opt",
    userId: "user_opt",
    title: "Deploys",
    imageUrl: null,
    url: null,
    tokenHash: hashWebhookToken(HOOK_TOKEN),
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.device).values({
    id: "dev_opt",
    userId: "user_opt",
    expoPushToken: "ExponentPushToken[opt]",
    platform: "ios",
    active: true,
    createdAt: now,
    lastSeenAt: now,
  });
  await db.insert(schema.apiToken).values({
    id: "tok_opt",
    userId: "user_opt",
    name: "Agent",
    tokenHash: hashApiToken(AGENT_SECRET),
    prefix: AGENT_SECRET.slice(0, 13),
    scopes: ["notifications:send"],
    createdAt: now,
  });
});

beforeEach(() => {
  sent.length = 0;
});

function hook(body: Record<string, unknown>) {
  return app.request(`/hooks/${HOOK_TOKEN}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function notify(body: Record<string, unknown>) {
  return app.request("/api/agent/notifications", {
    method: "POST",
    headers: { authorization: `Bearer ${AGENT_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("notification priority", () => {
  it("leaves the push untouched without a priority, and for soon", async () => {
    await hook({ body: "plain" });
    await hook({ body: "explicit", priority: "soon" });
    for (const message of sent) {
      expect(message).not.toHaveProperty("interruptionLevel");
      expect(message).not.toHaveProperty("sound");
      expect(message.channelId).toBe("pagewell-messages");
    }
  });

  it("maps now to time-sensitive with the urgent channel, and later to passive with the quiet one", async () => {
    expect((await hook({ body: "now", priority: "now" })).status).toBe(200);
    expect((await hook({ body: "later", priority: "later" })).status).toBe(200);
    expect(sent[0]).toMatchObject({
      interruptionLevel: "time-sensitive",
      sound: "default",
      channelId: "pagewell-messages-urgent",
    });
    expect(sent[1]).toMatchObject({
      interruptionLevel: "passive",
      channelId: "pagewell-messages-quiet",
    });
    expect(sent[1]).not.toHaveProperty("sound");
  });

  it("matches what an ask sends for the same priority", async () => {
    const { buildAskPushMessages } = await import("../lib/push");
    for (const priority of ["now", "soon", "later"] as const) {
      sent.length = 0;
      await hook({ body: "x", priority });
      const [ask] = buildAskPushMessages({
        to: ["ExponentPushToken[opt]"],
        interactionId: "int_1",
        kind: "yes_no",
        title: "T",
        prompt: "x",
        actionDigest: "digest",
        priority,
        primaryLabel: null,
        secondaryLabel: null,
        sessionId: null,
        repo: null,
        branch: null,
        hasDetails: false,
      });
      expect(sent[0]?.interruptionLevel).toBe(ask?.interruptionLevel);
      expect(sent[0]?.sound).toBe(ask?.sound);
    }
  });

  it("rejects critical, other words, pages and prompts", async () => {
    const critical = await hook({ body: "x", priority: "critical" });
    expect(critical.status).toBe(400);
    expect(JSON.stringify(await critical.json())).toContain("on-call pages and alarms");
    expect((await hook({ body: "x", priority: "high" })).status).toBe(400);
    const prompt = await hook({ body: "ok?", priority: "now", response: { type: "yes_no" } });
    expect(prompt.status).toBe(400);
    expect(await prompt.json()).toMatchObject({
      error: "priority applies to plain notifications, not pages or prompts",
    });
    expect(sent).toHaveLength(0);
  });

  it("keeps urgency without oncall rejected", async () => {
    const response = await hook({ body: "x", urgency: "low" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "urgency needs oncall" });
  });

  it("applies to agent notifications too", async () => {
    const response = await notify({ body: "agent", priority: "later" });
    expect(response.status).toBe(201);
    expect(sent[0]).toMatchObject({
      interruptionLevel: "passive",
      channelId: "pagewell-messages-quiet",
    });
    expect((await notify({ body: "x", priority: "critical" })).status).toBe(400);
    expect((await notify({ body: "x", priority: "now", oncall: "ocg_abcdefgh" })).status).toBe(400);
  });
});
