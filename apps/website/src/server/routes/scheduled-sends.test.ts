import type { ScheduledSendCreateResult, ScheduledSendDto } from "@pagewell/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const authState = vi.hoisted(() => ({ userId: "user_a" as string | null }));
const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    api: {
      getSession: async () =>
        authState.userId
          ? {
              user: {
                id: authState.userId,
                name: authState.userId,
                email: `${authState.userId}@example.com`,
                image: null,
              },
            }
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

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let scheduled: typeof import("../lib/scheduled-sends");
let realDispatch: import("../lib/scheduled-sends").ScheduledSendDispatch;

const WRITER = `pagewell_${"w".repeat(43)}`;
const READER = `pagewell_${"r".repeat(43)}`;
const FOREIGN = `pagewell_${"x".repeat(43)}`;
const BASE = Date.parse("2026-09-01T12:00:00.000Z");
const MIN = 60_000;
const at = (ms: number) => new Date(ms).toISOString();

function call(method: string, path: string, bearer?: string | null, body?: unknown) {
  const headers: Record<string, string> = {};
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function schedule(body: Record<string, unknown>, bearer = WRITER) {
  const response = await call("POST", "/api/agent/scheduled-sends", bearer, {
    body: "Time to stretch",
    title: "Reminder",
    ...body,
  });
  return {
    response,
    json: (await response.json()) as ScheduledSendCreateResult & { error?: string },
  };
}

async function stored(id: string): Promise<ScheduledSendDto> {
  const response = await call("GET", `/api/agent/scheduled-sends/${id}`, WRITER);
  return ((await response.json()) as { scheduledSend: ScheduledSendDto }).scheduledSend;
}

const notifications = () =>
  db.select().from(schema.agentNotification).where(eq(schema.agentNotification.userId, "user_a"));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE);
  await db.delete(schema.scheduledSend);
  await db.delete(schema.agentNotification);
  sent.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  authState.userId = "user_a";
});

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  scheduled = await import("../lib/scheduled-sends");
  const { scheduledSendDispatcher } = await import("./scheduled-sends");
  realDispatch = scheduledSendDispatcher((request, env) => app.fetch(request, env));
  const { runMigrations } = await import("../db/migrate");
  const { hashApiToken } = await import("../lib/token");
  runMigrations();
  const now = new Date(BASE);
  await db.insert(schema.user).values(
    ["user_a", "user_x"].map((id) => ({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })),
  );
  await db.insert(schema.device).values({
    id: "dev_a",
    userId: "user_a",
    expoPushToken: "ExponentPushToken[a]",
    createdAt: now,
    lastSeenAt: now,
  });
  const token = (id: string, userId: string, secret: string, scopes: string[]) => ({
    id,
    userId,
    name: id,
    tokenHash: hashApiToken(secret),
    prefix: secret.slice(0, 12),
    scopes,
    createdAt: now,
  });
  await db
    .insert(schema.apiToken)
    .values([
      token("tok_writer", "user_a", WRITER, ["notifications:send", "inbox:read"]),
      token("tok_reader", "user_a", READER, ["inbox:read"]),
      token("tok_foreign", "user_x", FOREIGN, ["notifications:send", "inbox:read"]),
    ]);
});

describe("scheduled send API", () => {
  it("validates input, requires scopes, and keeps accounts apart", async () => {
    expect((await call("POST", "/api/agent/scheduled-sends", null, {})).status).toBe(401);
    expect((await schedule({ sendAt: at(BASE + 10 * MIN) }, READER)).response.status).toBe(403);
    const sendAt = at(BASE + 10 * MIN);
    const bad: Array<Record<string, unknown>> = [
      { sendAt: "2026-09-01T13:00:00" },
      { sendAt: at(BASE - 5 * MIN) },
      { sendAt: at(BASE + 400 * 86_400_000) },
      { sendAt, recurrence: { kind: "interval", everyMinutes: 5 } },
      { sendAt, recurrence: { kind: "daily", at: "9am", timezone: "UTC" } },
      { sendAt, recurrence: { kind: "daily", at: "09:00", timezone: "Mars/Olympus" } },
      { sendAt, recurrence: { kind: "weekly", at: "09:00", timezone: "UTC", days: [] } },
      { sendAt, endsAt: at(BASE + 5 * MIN) },
      { sendAt, maxRuns: 0 },
      { sendAt, oncall: "ocg_abcdefgh" },
      { sendAt, urgency: "high" },
    ];
    for (const body of bad) expect((await schedule(body)).response.status).toBe(400);

    const created = await schedule({ sendAt });
    expect(created.response.status).toBe(201);
    const id = created.json.scheduledSend.id;
    expect(id).toMatch(/^sch_/);
    expect(created.json.scheduledSend).toMatchObject({
      title: "Reminder",
      status: "scheduled",
      nextRunAt: sendAt,
      runCount: 0,
      recurrence: null,
    });
    expect((await call("GET", `/api/agent/scheduled-sends/${id}`, FOREIGN)).status).toBe(404);
    expect(
      (await call("PATCH", `/api/agent/scheduled-sends/${id}`, FOREIGN, { title: "x" })).status,
    ).toBe(404);
    expect((await call("DELETE", `/api/agent/scheduled-sends/${id}`, FOREIGN)).status).toBe(404);
    expect((await call("GET", `/api/agent/scheduled-sends/${id}`, READER)).status).toBe(200);
  });

  it("upserts on key, lists, updates, and cancels", async () => {
    const first = await schedule({ sendAt: at(BASE + 10 * MIN), key: "standup", title: "Standup" });
    expect(first.response.status).toBe(201);
    const again = await schedule({
      sendAt: at(BASE + 20 * MIN),
      key: "standup",
      title: "Standup 2",
    });
    expect(again.response.status).toBe(200);
    expect(again.json.upserted).toBe(true);
    expect(again.json.scheduledSend.id).toBe(first.json.scheduledSend.id);
    expect(again.json.scheduledSend).toMatchObject({
      title: "Standup 2",
      nextRunAt: at(BASE + 20 * MIN),
    });
    expect(await db.select().from(schema.scheduledSend)).toHaveLength(1);

    const id = first.json.scheduledSend.id;
    const patched = await call("PATCH", `/api/agent/scheduled-sends/${id}`, WRITER, {
      body: "New body",
      url: "https://example.com/standup",
      recurrence: { kind: "daily", at: "09:30", timezone: "Europe/Paris" },
      maxRuns: 3,
    });
    expect(patched.status).toBe(200);
    expect(
      ((await patched.json()) as { scheduledSend: ScheduledSendDto }).scheduledSend,
    ).toMatchObject({
      body: "New body",
      url: "https://example.com/standup",
      title: "Standup 2",
      maxRuns: 3,
      recurrence: { kind: "daily", at: "09:30", timezone: "Europe/Paris" },
    });
    expect((await call("PATCH", `/api/agent/scheduled-sends/${id}`, WRITER, {})).status).toBe(400);
    expect(
      (await call("PATCH", `/api/agent/scheduled-sends/${id}`, WRITER, { endsAt: at(BASE) }))
        .status,
    ).toBe(400);

    const listed = (await (await call("GET", "/api/agent/scheduled-sends", READER)).json()) as {
      scheduledSends: ScheduledSendDto[];
    };
    expect(listed.scheduledSends.map((s) => s.id)).toEqual([id]);
    expect((await call("GET", "/api/agent/scheduled-sends?status=nope", READER)).status).toBe(400);

    const canceled = await call("DELETE", `/api/agent/scheduled-sends/${id}`, WRITER);
    expect(
      ((await canceled.json()) as { scheduledSend: ScheduledSendDto }).scheduledSend,
    ).toMatchObject({
      status: "canceled",
      nextRunAt: null,
    });
    expect((await call("DELETE", `/api/agent/scheduled-sends/${id}`, WRITER)).status).toBe(409);
    expect(
      (await call("PATCH", `/api/agent/scheduled-sends/${id}`, WRITER, { title: "x" })).status,
    ).toBe(409);
    expect(
      (
        (await (await call("GET", "/api/agent/scheduled-sends", READER)).json()) as {
          scheduledSends: unknown[];
        }
      ).scheduledSends,
    ).toHaveLength(0);
    expect(
      (
        (await (await call("GET", "/api/agent/scheduled-sends?status=history", READER)).json()) as {
          scheduledSends: unknown[];
        }
      ).scheduledSends,
    ).toHaveLength(1);

    await processAt(BASE + 3_600_000);
    expect(await notifications()).toHaveLength(0);
  });

  it("caps the scheduled sends per account", async () => {
    const now = new Date(BASE);
    await db.insert(schema.scheduledSend).values(
      Array.from({ length: 100 }, (_, i) => ({
        id: `sch_fill${i}`,
        userId: "user_a",
        tokenId: "tok_writer",
        payload: { title: "t", body: "b" },
        sendAt: new Date(BASE + 3_600_000),
        nextRunAt: new Date(BASE + 3_600_000),
        createdAt: now,
        updatedAt: now,
      })),
    );
    const refused = await schedule({ sendAt: at(BASE + 10 * MIN) });
    expect(refused.response.status).toBe(409);
    expect(refused.json.error).toMatch(/limit/);
    const viaKey = await schedule({ sendAt: at(BASE + 10 * MIN), key: "k" });
    expect(viaKey.response.status).toBe(409);
  });
});

function processAt(nowMs: number, dispatch = realDispatch) {
  return scheduled.processScheduledSends(dispatch, nowMs);
}

describe("scheduled send worker", () => {
  it("delivers a one-shot send once, through the notification path, into the inbox", async () => {
    const { json } = await schedule({
      sendAt: at(BASE + 10 * MIN),
      title: "Stretch",
      body: "Stand up",
      project: "Health",
      summary: "Stand",
    });
    const id = json.scheduledSend.id;

    expect(await processAt(BASE + 10 * MIN - 1000)).toBe(0);
    expect(await notifications()).toHaveLength(0);

    const results = await Promise.all([processAt(BASE + 10 * MIN), processAt(BASE + 10 * MIN)]);
    expect(results.reduce((a, b) => a + b, 0)).toBe(1);
    const rows = await notifications();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: "Stretch",
      body: "Stand up",
      summary: "Stand",
      requesterTokenId: "tok_writer",
      idempotencyKey: `sched_${id}_${BASE + 10 * MIN}`,
      acceptedCount: 1,
    });
    expect(rows[0]?.projectId).not.toBeNull();
    expect(sent.filter((m) => m.to === "ExponentPushToken[a]")).toHaveLength(1);

    const inbox = await call("GET", "/api/agent/inbox/notifications", WRITER);
    expect(await inbox.text()).toContain("Stretch");

    expect(await stored(id)).toMatchObject({
      status: "completed",
      runCount: 1,
      nextRunAt: null,
      lastNotificationId: rows[0]?.id,
      lastError: null,
    });
    expect(await processAt(BASE + 3_600_000)).toBe(0);
    expect(await notifications()).toHaveLength(1);
  });

  it("delivers a send that was due while the server was down once, not once per missed slot", async () => {
    const first = BASE + 10 * MIN;
    const { json } = await schedule({
      sendAt: at(first),
      recurrence: { kind: "interval", everyMinutes: 30 },
    });
    const downUntil = first + 5 * 30 * MIN + 7 * MIN;
    expect(await processAt(downUntil)).toBe(1);
    expect(await processAt(downUntil)).toBe(0);
    expect(await notifications()).toHaveLength(1);
    expect(await stored(json.scheduledSend.id)).toMatchObject({
      status: "scheduled",
      runCount: 1,
      nextRunAt: at(first + 6 * 30 * MIN),
    });
    expect(await processAt(first + 6 * 30 * MIN)).toBe(1);
    expect(await notifications()).toHaveLength(2);
  });

  it("repeats daily at a local time that follows daylight saving, and stops at maxRuns", async () => {
    vi.setSystemTime(Date.parse("2026-03-06T12:00:00Z"));
    const sendAt = "2026-03-07T09:00:00-05:00";
    const { json } = await schedule({
      sendAt,
      recurrence: { kind: "daily", at: "09:00", timezone: "America/New_York" },
      maxRuns: 3,
    });
    const id = json.scheduledSend.id;
    const slots = [
      "2026-03-07T14:00:00.000Z",
      "2026-03-08T13:00:00.000Z",
      "2026-03-09T13:00:00.000Z",
    ];
    for (const [index, slot] of slots.entries()) {
      expect((await stored(id)).nextRunAt).toBe(slot);
      expect(await processAt(Date.parse(slot))).toBe(1);
      expect((await stored(id)).runCount).toBe(index + 1);
    }
    expect(await stored(id)).toMatchObject({ status: "completed", nextRunAt: null, runCount: 3 });
    expect(await processAt(Date.parse("2026-03-12T00:00:00Z"))).toBe(0);
    expect(await notifications()).toHaveLength(3);
  });

  it("stops a recurrence at its end time", async () => {
    const first = BASE + 10 * MIN;
    const { json } = await schedule({
      sendAt: at(first),
      recurrence: { kind: "interval", everyMinutes: 60 },
      endsAt: at(first + 90 * MIN),
    });
    expect(await processAt(first)).toBe(1);
    expect(await processAt(first + 60 * MIN)).toBe(1);
    expect(await stored(json.scheduledSend.id)).toMatchObject({ status: "completed", runCount: 2 });
    expect(await processAt(first + 10 * 60 * MIN)).toBe(0);
    expect(await notifications()).toHaveLength(2);
  });

  it("repeats weekly on the chosen weekdays", async () => {
    const { json } = await schedule({
      sendAt: "2026-09-02T18:00:00+01:00",
      recurrence: { kind: "weekly", at: "18:00", timezone: "Europe/London", days: ["thu", "mon"] },
    });
    expect(json.scheduledSend.recurrence).toMatchObject({ days: ["mon", "thu"] });
    expect(await processAt(Date.parse("2026-09-02T17:00:00Z"))).toBe(1);
    expect((await stored(json.scheduledSend.id)).nextRunAt).toBe("2026-09-03T17:00:00.000Z");
    expect(await processAt(Date.parse("2026-09-03T17:00:00Z"))).toBe(1);
    expect((await stored(json.scheduledSend.id)).nextRunAt).toBe("2026-09-07T17:00:00.000Z");
  });

  it("retries a transient refusal after the lease and delivers once", async () => {
    const first = BASE + 10 * MIN;
    const { json } = await schedule({ sendAt: at(first) });
    const id = json.scheduledSend.id;
    const refuse = vi.fn(async () => ({ status: 429 }));
    expect(await processAt(first, refuse)).toBe(0);
    expect(await stored(id)).toMatchObject({ status: "scheduled", runCount: 0 });
    expect((await stored(id)).lastError).toMatch(/429/);
    // The lease still holds the slot.
    expect(await processAt(first + 30_000, refuse)).toBe(0);
    expect(refuse).toHaveBeenCalledTimes(1);
    expect(await processAt(first + 61_000)).toBe(1);
    expect(await notifications()).toHaveLength(1);
    expect(await stored(id)).toMatchObject({ status: "completed", runCount: 1, lastError: null });
  });

  it("does not send twice when the process dies between sending and recording", async () => {
    const first = BASE + 10 * MIN;
    const { json } = await schedule({ sendAt: at(first) });
    const dies: import("../lib/scheduled-sends").ScheduledSendDispatch = async (...args) => {
      await realDispatch(...args);
      throw new Error("process died");
    };
    expect(await processAt(first, dies)).toBe(0);
    expect(await notifications()).toHaveLength(1);
    expect(await processAt(first + 61_000)).toBe(1);
    expect(await notifications()).toHaveLength(1);
    expect(await stored(json.scheduledSend.id)).toMatchObject({ status: "completed", runCount: 1 });
  });

  it("gives up on a refused send and moves a recurring series on", async () => {
    const first = BASE + 10 * MIN;
    const one = await schedule({ sendAt: at(first) });
    const series = await schedule({
      sendAt: at(first),
      recurrence: { kind: "interval", everyMinutes: 60 },
    });
    const refuse = vi.fn(async () => ({ status: 400 }));
    expect(await processAt(first, refuse)).toBe(0);
    expect(await stored(one.json.scheduledSend.id)).toMatchObject({
      status: "failed",
      runCount: 0,
      nextRunAt: null,
    });
    expect(await stored(series.json.scheduledSend.id)).toMatchObject({
      status: "scheduled",
      runCount: 0,
      nextRunAt: at(first + 60 * MIN),
    });
    expect(refuse).toHaveBeenCalledTimes(2);
  });

  it("fails a schedule whose token was revoked", async () => {
    const { json } = await schedule({ sendAt: at(BASE + 10 * MIN) });
    await db
      .update(schema.apiToken)
      .set({ revokedAt: new Date(BASE) })
      .where(eq(schema.apiToken.id, "tok_writer"));
    try {
      expect(await processAt(BASE + 10 * MIN)).toBe(0);
      const [row] = await db.select().from(schema.scheduledSend);
      expect(row).toMatchObject({ status: "failed", nextRunAt: null });
      expect(row?.lastError).toMatch(/revoked/);
      expect(await notifications()).toHaveLength(0);
    } finally {
      await db
        .update(schema.apiToken)
        .set({ revokedAt: null })
        .where(eq(schema.apiToken.id, "tok_writer"));
    }
  });
});

describe("scheduled send session API", () => {
  it("lets the signed-in owner list and cancel, and nobody else", async () => {
    const { json } = await schedule({ sendAt: at(BASE + 10 * MIN) });
    const id = json.scheduledSend.id;
    authState.userId = null;
    expect((await call("GET", "/api/scheduled-sends")).status).toBe(401);
    authState.userId = "user_x";
    expect((await call("GET", `/api/scheduled-sends/${id}`)).status).toBe(404);
    expect((await call("DELETE", `/api/scheduled-sends/${id}`)).status).toBe(404);
    authState.userId = "user_a";
    const listed = (await (await call("GET", "/api/scheduled-sends")).json()) as {
      scheduledSends: ScheduledSendDto[];
    };
    expect(listed.scheduledSends.map((s) => s.id)).toEqual([id]);
    expect((await call("DELETE", `/api/scheduled-sends/${id}`)).status).toBe(200);
  });
});
