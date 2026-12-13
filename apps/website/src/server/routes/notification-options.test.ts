import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const pushState = vi.hoisted(() => ({ accept: true }));

vi.mock("expo-server-sdk", () => {
  class Expo {
    chunkPushNotifications(messages: Array<Record<string, unknown>>) {
      return [messages];
    }
    async sendPushNotificationsAsync(messages: Array<Record<string, unknown>>) {
      sent.push(...messages);
      return messages.map(() =>
        pushState.accept ? { status: "ok", id: "ticket" } : { status: "error", message: "no" },
      );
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
    scopes: ["notifications:send", "inbox:read"],
    createdAt: now,
  });
});

beforeEach(() => {
  sent.length = 0;
  pushState.accept = true;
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
      error: "priority, key and pictureUrl apply to plain notifications, not pages or prompts",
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

async function inboxIds(): Promise<string[]> {
  const response = await app.request("/api/agent/inbox/notifications?limit=50", {
    headers: { authorization: `Bearer ${AGENT_SECRET}` },
  });
  const page = (await response.json()) as { items: Array<{ id: string; title: string }> };
  return page.items.map((item) => item.id);
}

describe("notification update key", () => {
  const collapseOf = (message: Record<string, unknown> | undefined) => message?.collapseId;
  const updateIdOf = (message: Record<string, unknown> | undefined) =>
    (message?.data as Record<string, unknown> | undefined)?.updateId;

  it("sends nothing extra without a key", async () => {
    await hook({ body: "plain" });
    expect(sent[0]).not.toHaveProperty("collapseId");
    expect(updateIdOf(sent[0])).toBeUndefined();
  });

  it("gives a repeated key the same collapse id and a different key another", async () => {
    await hook({ body: "Deploy running", title: "Deploys", key: "deploy-42" });
    await hook({ body: "Deploy finished", title: "Deploys", key: "deploy-42" });
    await hook({ body: "Other", title: "Deploys", key: "deploy-43" });
    expect(collapseOf(sent[0])).toMatch(/^pagewell-update-[0-9a-f]{32}$/);
    expect(String(collapseOf(sent[0])).length).toBeLessThanOrEqual(64);
    expect(collapseOf(sent[1])).toBe(collapseOf(sent[0]));
    expect(updateIdOf(sent[1])).toBe(collapseOf(sent[1]));
    expect(collapseOf(sent[2])).not.toBe(collapseOf(sent[0]));
    expect(JSON.stringify(sent[0])).not.toContain("deploy-42");
  });

  it("keeps the same key from a webhook and an agent token apart", async () => {
    await hook({ body: "from hook", key: "shared" });
    await notify({ body: "from agent", key: "shared" });
    expect(collapseOf(sent[0])).not.toBe(collapseOf(sent[1]));
  });

  it("shows only the latest of a key in the inbox and keeps the earlier row readable", async () => {
    const first = (await (
      await notify({ body: "Build running", title: "CI", key: "build-9" })
    ).json()) as {
      notification: { id: string; key: string };
    };
    expect(first.notification.key).toBe("build-9");
    expect(await inboxIds()).toContain(`notification:${first.notification.id}`);
    const second = (await (
      await notify({ body: "Build passed", title: "CI", key: "build-9" })
    ).json()) as {
      notification: { id: string };
    };
    const ids = await inboxIds();
    expect(ids).toContain(`notification:${second.notification.id}`);
    expect(ids).not.toContain(`notification:${first.notification.id}`);
    const detail = await app.request(
      `/api/agent/inbox/notifications/notification:${first.notification.id}`,
      { headers: { authorization: `Bearer ${AGENT_SECRET}` } },
    );
    expect(detail.status).toBe(200);
  });

  it("does the same for webhook events", async () => {
    const first = (await (await hook({ body: "Deploy running", key: "deploy-w1" })).json()) as {
      eventId: string;
    };
    const second = (await (await hook({ body: "Deploy finished", key: "deploy-w1" })).json()) as {
      eventId: string;
    };
    const ids = await inboxIds();
    expect(ids).toContain(`event:${second.eventId}`);
    expect(ids).not.toContain(`event:${first.eventId}`);
  });

  it("does not hide the earlier notification when the update was not delivered", async () => {
    const first = (await (await hook({ body: "Job running", key: "job-1" })).json()) as {
      eventId: string;
    };
    pushState.accept = false;
    expect((await hook({ body: "Job done", key: "job-1" })).status).toBe(502);
    expect(await inboxIds()).toContain(`event:${first.eventId}`);
  });

  it("is not the Idempotency-Key: a retry replays, an update supersedes", async () => {
    const send = (body: string, idempotencyKey: string) =>
      app.request(`/hooks/${HOOK_TOKEN}`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ body, key: "idem-demo" }),
      });
    const one = (await (await send("State one", "retry-a")).json()) as { eventId: string };
    const replay = (await (await send("State one", "retry-a")).json()) as {
      eventId: string;
      idempotent?: boolean;
    };
    expect(replay).toMatchObject({ eventId: one.eventId, idempotent: true });
    const two = (await (await send("State two", "retry-b")).json()) as { eventId: string };
    expect(two.eventId).not.toBe(one.eventId);
    const ids = await inboxIds();
    expect(ids).toContain(`event:${two.eventId}`);
    expect(ids).not.toContain(`event:${one.eventId}`);
  });

  it("rejects a key on pages and prompts", async () => {
    const prompt = await hook({ body: "ok?", key: "k", response: { type: "yes_no" } });
    expect(prompt.status).toBe(400);
    expect((await notify({ body: "x", key: "k", oncall: "ocg_abcdefgh" })).status).toBe(400);
    expect((await hook({ body: "x", key: "" })).status).toBe(400);
  });
});

describe("notification picture", () => {
  const PICTURE = "https://cdn.example.com/charts/latency.png";
  const dataOf = (message: Record<string, unknown> | undefined) =>
    (message?.data ?? {}) as Record<string, unknown>;

  it("keeps imageUrl as the avatar and sends the picture separately", async () => {
    const response = await hook({
      body: "p99 latency doubled",
      imageUrl: "https://example.com/avatar.png",
      pictureUrl: PICTURE,
    });
    expect(response.status).toBe(200);
    expect(dataOf(sent[0])).toMatchObject({
      avatarUrl: "https://example.com/avatar.png",
      pictureUrl: PICTURE,
    });
    expect(sent[0]).toMatchObject({ richContent: { image: "https://example.com/avatar.png" } });
  });

  it("adds nothing to the push without a picture", async () => {
    await hook({ body: "plain", imageUrl: "https://example.com/avatar.png" });
    expect(dataOf(sent[0])).not.toHaveProperty("pictureUrl");
  });

  it("requires a public HTTPS URL", async () => {
    for (const pictureUrl of [
      "http://cdn.example.com/a.png",
      "https://localhost/a.png",
      "https://192.168.1.4/a.png",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expect((await hook({ body: "x", pictureUrl })).status).toBe(400);
      expect((await notify({ body: "x", pictureUrl })).status).toBe(400);
    }
    expect(sent).toHaveLength(0);
  });

  it("never fetches the picture from the server", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      await hook({ body: "with picture", pictureUrl: PICTURE });
      await notify({ body: "with picture", pictureUrl: PICTURE });
      const fetched = fetchSpy.mock.calls.map(([input]) => String(input));
      expect(fetched.filter((url) => url.includes("cdn.example.com"))).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects it on pages and prompts", async () => {
    const prompt = await hook({ body: "ok?", pictureUrl: PICTURE, response: { type: "yes_no" } });
    expect(prompt.status).toBe(400);
    expect((await notify({ body: "x", pictureUrl: PICTURE, oncall: "ocg_abcdefgh" })).status).toBe(
      400,
    );
  });

  it("is stored, echoed, and returned by the inbox detail", async () => {
    const created = (await (
      await notify({ body: "Chart", title: "Metrics", pictureUrl: PICTURE })
    ).json()) as {
      notification: { id: string; pictureUrl?: string };
    };
    expect(created.notification.pictureUrl).toBe(PICTURE);
    const detail = await app.request(
      `/api/agent/inbox/notifications/notification:${created.notification.id}`,
      { headers: { authorization: `Bearer ${AGENT_SECRET}` } },
    );
    expect(
      ((await detail.json()) as { notification: { pictureUrl?: string } }).notification.pictureUrl,
    ).toBe(PICTURE);
    const hooked = (await (await hook({ body: "Chart", pictureUrl: PICTURE })).json()) as {
      eventId: string;
    };
    const eventDetail = await app.request(
      `/api/agent/inbox/notifications/event:${hooked.eventId}`,
      {
        headers: { authorization: `Bearer ${AGENT_SECRET}` },
      },
    );
    expect(
      ((await eventDetail.json()) as { notification: { pictureUrl?: string } }).notification
        .pictureUrl,
    ).toBe(PICTURE);
  });

  it("is the first optional field a byte-tight push gives up, before the avatar", async () => {
    const { fitPushMessage } = await import("../lib/push-preview");
    const message = fitPushMessage(
      {
        to: "ExponentPushToken[opt]",
        title: "T",
        body: "x".repeat(6_000),
        richContent: { image: "https://example.com/a.png" },
        data: {
          avatarUrl: "https://example.com/a.png",
          pictureUrl: `https://cdn.example.com/${"p".repeat(1_900)}`,
          sourceName: "S",
        },
      },
      1_700,
    );
    const data = message.data as Record<string, unknown>;
    expect(data.pictureUrl).toBeUndefined();
    expect(data.sourceName).toBe("S");
  });
});
