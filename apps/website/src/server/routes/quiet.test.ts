import { sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    api: {
      getSession: async () => ({
        user: { id: "user_q", name: "Quiet User", email: "q@example.com", image: null },
      }),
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

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let quiet: typeof import("../lib/quiet");
let eq: typeof import("drizzle-orm")["eq"];

const HOOK_1 = "whk_quiet-service-one-abcdefghijklmnop";
const HOOK_2 = "whk_quiet-service-two-abcdefghijklmnop";
const WRITER = `pagewell_${"w".repeat(43)}`;
const READER = `pagewell_${"r".repeat(43)}`;
const SENDER = `pagewell_${"s".repeat(43)}`;

const T0 = Date.parse("2026-06-10T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function at(ms: number) {
  vi.setSystemTime(ms);
}

async function json(method: string, path: string, body?: unknown, bearer?: string) {
  return app.request(path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const hook = async (token: string, body: unknown, idempotencyKey?: string) =>
  app.request(`/hooks/${token}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
  });

const patch = (body: unknown, bearer?: string) =>
  json("PATCH", bearer ? "/api/agent/quiet" : "/api/quiet", body, bearer);

async function reset() {
  sent.length = 0;
  await db.delete(schema.quietHeld);
  await db.delete(schema.quietMute);
  await db.delete(schema.quietDigest);
  await db.delete(schema.quietPreference);
  await db.delete(schema.event);
  await db.delete(schema.agentNotification);
  await db.delete(schema.interaction);
}

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  quiet = await import("../lib/quiet");
  ({ eq } = await import("drizzle-orm"));
  const { hashWebhookToken, hashApiToken } = await import("../lib/token");
  const { runMigrations } = await import("../db/migrate");
  runMigrations();

  const now = new Date(T0);
  await db.insert(schema.user).values(
    ["user_q", "user_other"].map((id) => ({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })),
  );
  await db.insert(schema.service).values([
    {
      id: "svc_1",
      userId: "user_q",
      title: "Acme CRM",
      tokenHash: hashWebhookToken(HOOK_1),
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "svc_2",
      userId: "user_q",
      title: "Deploy Bot",
      tokenHash: hashWebhookToken(HOOK_2),
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "svc_foreign",
      userId: "user_other",
      title: "Not yours",
      tokenHash: "foreign-hash",
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await db.insert(schema.project).values({
    id: "prj_ops",
    userId: "user_q",
    name: "Ops",
    normalizedName: "ops",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.device).values({
    id: "dev_q",
    userId: "user_q",
    expoPushToken: "ExponentPushToken[q]",
    platform: "ios",
    interactionSchemaVersion: 1,
    createdAt: now,
    lastSeenAt: now,
  });
  const token = (id: string, secret: string, scopes: string[]) => ({
    id,
    userId: "user_q",
    name: id,
    tokenHash: hashApiToken(secret),
    prefix: secret.slice(0, 12),
    scopes,
    createdAt: now,
  });
  await db
    .insert(schema.apiToken)
    .values([
      token("tok_writer", WRITER, ["quiet:read", "quiet:write"]),
      token("tok_reader", READER, ["quiet:read"]),
      token("tok_sender", SENDER, ["notifications:send", "interactions:create", "inbox:read"]),
    ]);
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(T0);
  await reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("mute", () => {
  it("stores a muted service's notification, sends no push, and tells the sender", async () => {
    await patch({ mute: { kind: "service", targetId: "svc_1" } });

    const res = await hook(HOOK_1, { body: "Deploy failed" });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, delivered: 0, quiet: "muted" });
    expect(String(body.message)).toContain("inbox");
    expect(sent).toHaveLength(0);

    const [row] = await db.select().from(schema.event);
    expect(row?.body).toBe("Deploy failed");

    const inbox = await json("GET", "/api/inbox/notifications");
    const page = (await inbox.json()) as { items: Array<{ id: string }> };
    expect(page.items.map((item) => item.id)).toContain(`event:${body.eventId}`);
  });

  it("answers an idempotent replay with the same quiet outcome", async () => {
    await patch({ mute: { kind: "service", targetId: "svc_1" } });
    await hook(HOOK_1, { body: "Once" }, "key-1");

    const replay = await hook(HOOK_1, { body: "Once" }, "key-1");

    expect(await replay.json()).toMatchObject({
      ok: true,
      delivered: 0,
      idempotent: true,
      quiet: "muted",
    });
    expect(sent).toHaveLength(0);
  });

  it("mutes a project across webhook services and agent notifications", async () => {
    await patch({ mute: { kind: "project", targetId: "prj_ops" } });

    const viaHook = await hook(HOOK_2, { body: "In project", project: "Ops" });
    const unrelated = await hook(HOOK_2, { body: "No project" });
    const viaAgent = await json(
      "POST",
      "/api/agent/notifications",
      { title: "Agent", body: "In project", project: "Ops" },
      SENDER,
    );

    expect(await viaHook.json()).toMatchObject({ delivered: 0, quiet: "muted" });
    expect(await unrelated.json()).toMatchObject({ delivered: 1 });
    expect(viaAgent.status).toBe(201);
    expect(await viaAgent.json()).toMatchObject({ accepted: 0, quiet: "muted" });
    expect(sent).toHaveLength(1);
    expect(await db.select().from(schema.agentNotification)).toHaveLength(1);
  });

  it("ends a timed mute by the clock and honours unmute", async () => {
    await patch({
      mute: { kind: "service", targetId: "svc_1", until: new Date(T0 + HOUR).toISOString() },
    });
    expect(await (await hook(HOOK_1, { body: "a" })).json()).toMatchObject({ quiet: "muted" });

    at(T0 + HOUR);
    expect(await (await hook(HOOK_1, { body: "b" })).json()).toMatchObject({ delivered: 1 });

    at(T0 + 2 * HOUR);
    await patch({ mute: { kind: "service", targetId: "svc_1" } });
    expect(await (await hook(HOOK_1, { body: "c" })).json()).toMatchObject({ quiet: "muted" });
    await patch({ unmute: { kind: "service", targetId: "svc_1" } });
    expect(await (await hook(HOOK_1, { body: "d" })).json()).toMatchObject({ delivered: 1 });
  });

  it("never mutes a prompt that waits for an answer", async () => {
    await patch({ mute: { kind: "service", targetId: "svc_1" } });

    const res = await hook(HOOK_1, { body: "Deploy to prod?", response: { type: "approval" } });

    expect(await res.json()).toMatchObject({ ok: true, delivered: 1 });
    expect(sent).toHaveLength(1);
    expect(await db.select().from(schema.quietHeld)).toHaveLength(0);
  });
});

describe("snooze", () => {
  it("holds ordinary pushes, then sends one summary naming the services", async () => {
    await patch({ snooze: { minutes: 60 } });

    const first = await hook(HOOK_1, { body: "one" });
    const second = await hook(HOOK_1, { body: "two" });
    const third = await hook(HOOK_2, { body: "three" });
    const agent = await json(
      "POST",
      "/api/agent/notifications",
      { title: "Agent", body: "four" },
      SENDER,
    );
    for (const res of [first, second, third]) {
      expect(await res.json()).toMatchObject({ delivered: 0, quiet: "snoozed" });
    }
    expect(await agent.json()).toMatchObject({ accepted: 0, quiet: "snoozed" });
    expect(sent).toHaveLength(0);
    expect(await db.select().from(schema.event)).toHaveLength(3);

    expect(await quiet.processQuietWork(T0 + HOUR - 1)).toBe(0);
    expect(sent).toHaveLength(0);

    expect(await quiet.processQuietWork(T0 + HOUR)).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: "ExponentPushToken[q]",
      title: "Snooze ended",
      body: "4 notifications arrived while snoozed: Acme CRM (2), Agent (1), Deploy Bot (1).",
    });

    expect(await quiet.processQuietWork(T0 + 2 * HOUR)).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("does not push a held notification when its sender replays it after the summary", async () => {
    await patch({ snooze: { minutes: 60 } });
    const notify = () =>
      app.request("/api/agent/notifications", {
        method: "POST",
        headers: {
          authorization: `Bearer ${SENDER}`,
          "content-type": "application/json",
          "idempotency-key": "held-then-replayed",
        },
        body: JSON.stringify({ title: "Agent", body: "held" }),
      });
    expect(await (await notify()).json()).toMatchObject({ accepted: 0, quiet: "snoozed" });
    expect(await quiet.processQuietWork(T0 + HOUR)).toBe(1);
    expect(sent).toHaveLength(1);

    at(T0 + HOUR + 10 * 60 * 1000);
    expect(await (await notify()).json()).toMatchObject({ idempotent: true, quiet: "snoozed" });
    expect(sent).toHaveLength(1);
  });

  it("sends the summary once when two workers race", async () => {
    await patch({ snooze: { minutes: 10 } });
    await hook(HOOK_1, { body: "one" });

    const results = await Promise.all([
      quiet.processQuietWork(T0 + 10 * MINUTE),
      quiet.processQuietWork(T0 + 10 * MINUTE),
    ]);

    expect(results.reduce((a, b) => a + b, 0)).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("delivers normally once the snooze has ended", async () => {
    await patch({ snooze: { minutes: 10 } });
    at(T0 + 10 * MINUTE);

    expect(await (await hook(HOOK_1, { body: "after" })).json()).toMatchObject({ delivered: 1 });
    expect(await db.select().from(schema.quietHeld)).toHaveLength(0);
  });

  it("ending a snooze early sends the summary on the next tick", async () => {
    await patch({ snooze: { minutes: 120 } });
    await hook(HOOK_1, { body: "one" });
    at(T0 + 5 * MINUTE);

    const res = await patch({ snooze: null });
    expect(((await res.json()) as { settings: { snoozedUntil: null } }).settings.snoozedUntil).toBe(
      null,
    );
    expect(await quiet.processQuietWork(T0 + 5 * MINUTE)).toBe(1);
    expect(sent[0]).toMatchObject({ body: "1 notification arrived while snoozed: Acme CRM (1)." });
  });

  it("extending a snooze moves the summary with it", async () => {
    await patch({ snooze: { minutes: 10 } });
    await hook(HOOK_1, { body: "one" });
    await patch({ snooze: { minutes: 60 } });

    expect(await quiet.processQuietWork(T0 + 10 * MINUTE)).toBe(0);
    expect(await quiet.processQuietWork(T0 + HOUR)).toBe(1);
  });

  it("does not summarise muted notifications", async () => {
    await patch({ mute: { kind: "service", targetId: "svc_2" } });
    await patch({ snooze: { minutes: 10 } });
    await hook(HOOK_2, { body: "muted one" });
    await hook(HOOK_1, { body: "snoozed one" });

    await quiet.processQuietWork(T0 + 10 * MINUTE);

    expect(sent).toHaveLength(1);
    expect(String(sent[0]?.body)).toBe("1 notification arrived while snoozed: Acme CRM (1).");
  });

  it("never snoozes a prompt", async () => {
    await patch({ snooze: { minutes: 60 } });

    const res = await hook(HOOK_1, { body: "Proceed?", response: { type: "yes_no" } });

    expect(await res.json()).toMatchObject({ delivered: 1 });
  });
});

describe("quiet hours", () => {
  const hours = { start: "22:00", end: "07:00", timezone: "America/New_York" };

  it("delivers without sound or banner inside the window, normally outside", async () => {
    await patch({ quietHours: hours });

    at(Date.parse("2026-06-11T03:00:00Z"));
    const inside = await hook(HOOK_1, { body: "late" });
    expect(await inside.json()).toMatchObject({ ok: true, delivered: 1, quiet: "quiet_hours" });
    expect(sent[0]).toMatchObject({
      sound: null,
      interruptionLevel: "passive",
      channelId: "pagewell-messages-quiet",
    });

    sent.length = 0;
    at(Date.parse("2026-06-11T16:00:00Z"));
    const outside = await hook(HOOK_1, { body: "day" });
    expect(await outside.json()).not.toHaveProperty("quiet");
    expect(sent[0]).not.toHaveProperty("interruptionLevel");
    expect(sent[0]).toMatchObject({ channelId: "pagewell-messages" });
  });

  it("follows daylight saving: 06:30 EST on 1 November is still inside, 07:00 is not", async () => {
    await patch({ quietHours: hours });

    at(Date.parse("2026-11-01T11:30:00Z"));
    expect(await (await hook(HOOK_1, { body: "a" })).json()).toMatchObject({
      quiet: "quiet_hours",
    });
    at(Date.parse("2026-11-01T12:00:00Z"));
    expect(await (await hook(HOOK_1, { body: "b" })).json()).not.toHaveProperty("quiet");
  });

  it("leaves prompts at full strength", async () => {
    await patch({ quietHours: hours });
    at(Date.parse("2026-06-11T03:00:00Z"));

    await hook(HOOK_1, { body: "Approve?", response: { type: "approval" } });

    expect(sent[0]).not.toHaveProperty("interruptionLevel", "passive");
    expect(sent[0]).toMatchObject({ channelId: "pagewell-messages" });
  });

  it("softens an agent notification too", async () => {
    await patch({ quietHours: hours });
    at(Date.parse("2026-06-11T03:00:00Z"));

    const res = await json(
      "POST",
      "/api/agent/notifications",
      { title: "Agent", body: "late" },
      SENDER,
    );

    expect(await res.json()).toMatchObject({ accepted: 1, quiet: "quiet_hours" });
    expect(sent[0]).toMatchObject({ interruptionLevel: "passive" });
  });

  it("softens the summary of a snooze that ends in the window", async () => {
    await patch({ quietHours: hours });
    await patch({ snooze: { minutes: 10 } });
    await hook(HOOK_1, { body: "one" });
    at(Date.parse("2026-06-11T03:00:00Z"));

    await quiet.processQuietWork(Date.parse("2026-06-11T03:00:00Z"));

    expect(sent[0]).toMatchObject({
      interruptionLevel: "passive",
      channelId: "pagewell-messages-quiet",
    });
  });
});

describe("digest", () => {
  beforeEach(async () => {
    await patch({ digest: { serviceId: "svc_1", intervalMinutes: 30 } });
  });

  it("delivers the first, holds the rest, and sends one summary when the window closes", async () => {
    const first = await hook(HOOK_1, { body: "first" });
    expect(await first.json()).toMatchObject({ delivered: 1 });
    expect(sent).toHaveLength(1);

    at(T0 + 10 * MINUTE);
    expect(await (await hook(HOOK_1, { body: "second" })).json()).toMatchObject({
      delivered: 0,
      quiet: "digest",
    });
    at(T0 + 20 * MINUTE);
    expect(await (await hook(HOOK_1, { body: "third" })).json()).toMatchObject({ quiet: "digest" });
    expect(sent).toHaveLength(1);

    expect(await quiet.processQuietWork(T0 + 30 * MINUTE - 1)).toBe(0);
    expect(await quiet.processQuietWork(T0 + 30 * MINUTE)).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      title: "Acme CRM",
      body: "2 more notifications since the last one. Open the inbox to read them.",
    });
    expect(await quiet.processQuietWork(T0 + 31 * MINUTE)).toBe(0);
    expect(sent).toHaveLength(2);
    expect(await db.select().from(schema.event)).toHaveLength(3);
  });

  it("opens a new window with the first notification after the old one closes", async () => {
    await hook(HOOK_1, { body: "first" });
    at(T0 + 31 * MINUTE);

    expect(await (await hook(HOOK_1, { body: "next window" })).json()).toMatchObject({
      delivered: 1,
    });
    at(T0 + 32 * MINUTE);
    expect(await (await hook(HOOK_1, { body: "held again" })).json()).toMatchObject({
      quiet: "digest",
    });
  });

  it("still sends the old window's summary when a new window opened before the worker ran", async () => {
    await hook(HOOK_1, { body: "first" });
    at(T0 + 10 * MINUTE);
    await hook(HOOK_1, { body: "held" });
    at(T0 + 31 * MINUTE);
    await hook(HOOK_1, { body: "new window" });

    expect(await quiet.processQuietWork(T0 + 31 * MINUTE)).toBe(1);
    expect(sent.at(-1)).toMatchObject({
      body: "1 more notification since the last one. Open the inbox to read them.",
    });
  });

  it("limits only the configured service", async () => {
    await hook(HOOK_1, { body: "one" });
    await hook(HOOK_2, { body: "two" });
    at(T0 + MINUTE);

    expect(await (await hook(HOOK_2, { body: "three" })).json()).toMatchObject({ delivered: 1 });
  });

  it("lets only one of two simultaneous notifications open the window", async () => {
    const [a, b] = await Promise.all([
      hook(HOOK_1, { body: "a" }).then((res) => res.json()),
      hook(HOOK_1, { body: "b" }).then((res) => res.json()),
    ]);

    const delivered = [a, b].filter((body) => (body as { delivered: number }).delivered === 1);
    expect(delivered).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("lets a snooze hold win and sends no digest summary for it", async () => {
    await patch({ snooze: { minutes: 5 } });
    await hook(HOOK_1, { body: "snoozed" });

    await quiet.processQuietWork(T0 + 31 * MINUTE);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: "Snooze ended" });
  });

  it("turning the digest off releases what it held", async () => {
    await hook(HOOK_1, { body: "first" });
    at(T0 + MINUTE);
    await hook(HOOK_1, { body: "held" });
    await patch({ digest: { serviceId: "svc_1", intervalMinutes: null } });

    expect(await quiet.processQuietWork(T0 + MINUTE)).toBe(1);
    expect(await (await hook(HOOK_1, { body: "free" })).json()).toMatchObject({ delivered: 1 });
  });

  it("does not hold prompts", async () => {
    await hook(HOOK_1, { body: "first" });

    const res = await hook(HOOK_1, { body: "Proceed?", response: { type: "yes_no" } });

    expect(await res.json()).toMatchObject({ delivered: 1 });
  });
});

describe("controls", () => {
  it("reads and writes settings with names", async () => {
    await patch({ mute: { kind: "project", targetId: "prj_ops" } });
    await patch({ digest: { serviceId: "svc_2", intervalMinutes: 15 } });
    const res = await patch({
      quietHours: { start: "22:00", end: "07:00", timezone: "Europe/London" },
    });

    expect(res.status).toBe(200);
    const read = await json("GET", "/api/quiet");
    expect(await read.json()).toMatchObject({
      settings: {
        snoozedUntil: null,
        quietHours: { start: "22:00", end: "07:00", timezone: "Europe/London" },
        mutes: [{ kind: "project", targetId: "prj_ops", name: "Ops", until: null }],
        digests: [{ serviceId: "svc_2", serviceTitle: "Deploy Bot", intervalMinutes: 15 }],
      },
    });
  });

  it.each([
    ["an empty change", {}, 400],
    ["a service that is not yours", { mute: { kind: "service", targetId: "svc_foreign" } }, 404],
    ["a project that does not exist", { mute: { kind: "project", targetId: "nope" } }, 404],
    [
      "a digest on another person's service",
      { digest: { serviceId: "svc_foreign", intervalMinutes: 30 } },
      404,
    ],
    ["a snooze over seven days", { snooze: { minutes: 10_081 } }, 400],
    ["a snooze in the past", { snooze: { until: new Date(T0 - HOUR).toISOString() } }, 400],
    [
      "an unknown time zone",
      { quietHours: { start: "22:00", end: "07:00", timezone: "Mars/Base" } },
      400,
    ],
    ["equal quiet hours", { quietHours: { start: "07:00", end: "07:00", timezone: "UTC" } }, 400],
    ["a digest under five minutes", { digest: { serviceId: "svc_1", intervalMinutes: 1 } }, 400],
    [
      "a mute that already ended",
      { mute: { kind: "service", targetId: "svc_1", until: new Date(T0 - MINUTE).toISOString() } },
      400,
    ],
  ])("rejects %s", async (_name, body, status) => {
    expect((await patch(body)).status).toBe(status);
  });

  it("changes nothing when part of an update is rejected", async () => {
    const res = await patch({
      snooze: { minutes: 30 },
      mute: { kind: "service", targetId: "svc_foreign" },
    });

    expect(res.status).toBe(404);
    const [pref] = await db.select().from(schema.quietPreference);
    expect(pref).toBeUndefined();
  });

  it("limits agent tokens by scope: read to read, write to write", async () => {
    expect((await json("GET", "/api/agent/quiet", undefined, READER)).status).toBe(200);
    expect((await patch({ snooze: { minutes: 5 } }, READER)).status).toBe(403);
    expect((await json("GET", "/api/agent/quiet", undefined, SENDER)).status).toBe(403);
    expect((await patch({ snooze: { minutes: 5 } }, SENDER)).status).toBe(403);

    const res = await patch({ mute: { kind: "service", targetId: "svc_1" } }, WRITER);
    expect(res.status).toBe(200);
    expect(await (await json("GET", "/api/agent/quiet", undefined, READER)).json()).toMatchObject({
      settings: { mutes: [{ targetId: "svc_1" }] },
    });
  });

  it("offers no way to quiet pages, alarms or prompts", async () => {
    expect((await patch({ mute: { kind: "page", targetId: "x" } })).status).toBe(400);
    expect((await patch({ mute: { kind: "alarm", targetId: "x" } })).status).toBe(400);
    expect((await patch({ pages: false })).status).toBe(400);
  });

  it("fails open: a broken policy lookup still delivers the push", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await db.run(sql`ALTER TABLE quiet_mute RENAME TO quiet_mute_off`);
    try {
      const res = await hook(HOOK_1, { body: "still arrives" });
      expect(await res.json()).toMatchObject({ ok: true, delivered: 1 });
    } finally {
      spy.mockRestore();
      await db.run(sql`ALTER TABLE quiet_mute_off RENAME TO quiet_mute`);
    }
  });

  it("marks the held event's status so the dashboard and replays can show it", async () => {
    await patch({ mute: { kind: "service", targetId: "svc_1" } });
    const res = await hook(HOOK_1, { body: "x" });
    const { eventId } = (await res.json()) as { eventId: string };

    const [row] = await db.select().from(schema.event).where(eq(schema.event.id, eventId));

    expect(row?.status).toBe("muted");
  });
});
