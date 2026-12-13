import type { HeartbeatDto, HeartbeatSecretResult, OncallGroupDto } from "@pagewell/contracts";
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
let heartbeats: typeof import("../lib/heartbeats");

const WRITER = `pagewell_${"w".repeat(43)}`;
const NOTIFIER = `pagewell_${"n".repeat(43)}`;
const READER = `pagewell_${"r".repeat(43)}`;
const FOREIGN = `pagewell_${"x".repeat(43)}`;
const FOREIGN_PAGER = `pagewell_${"p".repeat(43)}`;
const TEAM_ID = "team_heartbeat01";
const T0 = Date.parse("2026-09-01T12:00:00.000Z");
const MIN = 60_000;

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

async function create(body: Record<string, unknown>, bearer = WRITER) {
  const response = await call("POST", "/api/agent/heartbeats", bearer, body);
  return { response, json: (await response.json()) as HeartbeatSecretResult & { error?: string } };
}

const tokenOf = (result: HeartbeatSecretResult) =>
  result.pingUrl.split("/hooks/ping/")[1] as string;
const pathOf = (url: string) => new URL(url).pathname;

async function rowOf(id: string) {
  const [row] = await db.select().from(schema.heartbeat).where(eq(schema.heartbeat.id, id));
  return row;
}

async function noticesFor(userId: string) {
  return db
    .select({ title: schema.agentNotification.title, body: schema.agentNotification.body })
    .from(schema.agentNotification)
    .where(eq(schema.agentNotification.userId, userId));
}

async function clearNotices() {
  await db.delete(schema.agentNotification);
  sent.length = 0;
}

beforeEach(async () => {
  await db.delete(schema.heartbeat);
  await clearNotices();
});

afterEach(() => {
  vi.useRealTimers();
  authState.userId = "user_a";
});

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  heartbeats = await import("../lib/heartbeats");
  const { runMigrations } = await import("../db/migrate");
  const { hashApiToken } = await import("../lib/token");
  runMigrations();
  const now = new Date(T0);
  await db.insert(schema.user).values(
    ["user_a", "user_b", "user_x"].map((id) => ({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })),
  );
  await db.insert(schema.device).values(
    ["user_a", "user_b"].map((id) => ({
      id: `dev_${id}`,
      userId: id,
      expoPushToken: `ExponentPushToken[${id}]`,
      createdAt: now,
      lastSeenAt: now,
    })),
  );
  await db
    .insert(schema.team)
    .values({ id: TEAM_ID, name: "Infra", createdAt: now, updatedAt: now });
  await db.insert(schema.teamMember).values([
    { teamId: TEAM_ID, userId: "user_a", role: "owner", joinedAt: now },
    { teamId: TEAM_ID, userId: "user_b", role: "member", joinedAt: now },
  ]);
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
      token("tok_writer", "user_a", WRITER, [
        "notifications:send",
        "services:write",
        "inbox:read",
        "oncall:read",
        "oncall:write",
      ]),
      token("tok_notifier", "user_a", NOTIFIER, ["notifications:send", "inbox:read"]),
      token("tok_reader", "user_a", READER, ["inbox:read"]),
      token("tok_foreign", "user_x", FOREIGN, [
        "notifications:send",
        "services:write",
        "inbox:read",
      ]),
      token("tok_foreign_pager", "user_x", FOREIGN_PAGER, ["notifications:send", "oncall:write"]),
    ]);
});

describe("heartbeat API", () => {
  it("creates a heartbeat, shows its secret URL once, and enforces scopes and ownership", async () => {
    expect((await call("POST", "/api/agent/heartbeats", null, {})).status).toBe(401);
    expect(
      (await call("POST", "/api/agent/heartbeats", READER, { name: "x", periodSeconds: 60 }))
        .status,
    ).toBe(403);

    const { response, json } = await create({ name: "Nightly backup", periodSeconds: 86_400 });
    expect(response.status).toBe(201);
    expect(json.pingUrl).toMatch(/\/hooks\/ping\/hbt_[A-Za-z0-9_-]{32}$/);
    expect(json.failUrl).toBe(`${json.pingUrl}/fail`);
    expect(json.heartbeat).toMatchObject({
      name: "Nightly backup",
      periodSeconds: 86_400,
      graceSeconds: 300,
      status: "waiting",
      deadlineAt: null,
      alertIfNeverPinged: false,
    });

    const stored = await rowOf(json.heartbeat.id);
    expect(stored?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(tokenOf(json));

    const fetched = await call("GET", `/api/agent/heartbeats/${json.heartbeat.id}`, READER);
    expect(fetched.status).toBe(200);
    expect(JSON.stringify(await fetched.json())).not.toContain(tokenOf(json));
    const listed = (await (await call("GET", "/api/agent/heartbeats", READER)).json()) as {
      heartbeats: HeartbeatDto[];
    };
    expect(listed.heartbeats.map((h) => h.id)).toContain(json.heartbeat.id);

    expect((await call("GET", `/api/agent/heartbeats/${json.heartbeat.id}`, FOREIGN)).status).toBe(
      404,
    );
    expect(
      (await call("PATCH", `/api/agent/heartbeats/${json.heartbeat.id}`, FOREIGN, { name: "x" }))
        .status,
    ).toBe(404);
    expect(
      (await call("DELETE", `/api/agent/heartbeats/${json.heartbeat.id}`, FOREIGN)).status,
    ).toBe(404);

    const dup = await create({ name: "nightly BACKUP", periodSeconds: 60 });
    expect(dup.response.status).toBe(409);
  });

  it("rejects bad input and unknown fields", async () => {
    for (const body of [
      { name: "", periodSeconds: 3600 },
      { name: "x", periodSeconds: 30 },
      { name: "x", periodSeconds: 3600, graceSeconds: -1 },
      { name: "x", periodSeconds: 3600, bogus: true },
      { name: "x", periodSeconds: 3600, oncall: "not-a-group" },
    ]) {
      expect((await create(body)).response.status).toBe(400);
    }
    const noGroup = await create({ name: "u", periodSeconds: 3600, urgency: "low" });
    expect(noGroup.response.status).toBe(400);
  });

  it("needs oncall:write and team membership to page a group", async () => {
    const group = await createGroup("Heartbeat group");
    const denied = await create(
      { name: "paged-a", periodSeconds: 3600, oncall: group.id },
      NOTIFIER,
    );
    expect(denied.response.status).toBe(403);
    const ok = await create({ name: "paged-b", periodSeconds: 3600, oncall: group.id });
    expect(ok.response.status).toBe(201);
    expect(ok.json.heartbeat.oncallGroupId).toBe(group.id);
    const outsider = await create(
      { name: "paged-c", periodSeconds: 3600, oncall: group.id },
      FOREIGN_PAGER,
    );
    expect(outsider.response.status).toBe(404);
  });

  it("rotates the secret so the old URL stops working", async () => {
    const { json } = await create({ name: "rotating", periodSeconds: 3600 });
    const rotated = await call("POST", `/api/agent/heartbeats/${json.heartbeat.id}/rotate`, WRITER);
    expect(rotated.status).toBe(200);
    const next = (await rotated.json()) as HeartbeatSecretResult;
    expect(next.pingUrl).not.toBe(json.pingUrl);
    expect((await call("GET", pathOf(json.pingUrl))).status).toBe(404);
    expect((await call("GET", pathOf(next.pingUrl))).status).toBe(200);
  });
});

describe("silencing a heartbeat", () => {
  it("needs services:write: a send-only token cannot pause, rotate or delete one", async () => {
    const created = await create({ name: "Nightly backup", periodSeconds: 3600 }, NOTIFIER);
    const id = created.json.heartbeat.id;
    const attempts = [
      await call("PATCH", `/api/agent/heartbeats/${id}`, NOTIFIER, { paused: true }),
      await call("POST", `/api/agent/heartbeats/${id}/rotate`, NOTIFIER),
      await call("DELETE", `/api/agent/heartbeats/${id}`, NOTIFIER),
    ];
    expect(attempts.map((response) => response.status)).toEqual([403, 403, 403]);
    expect((await rowOf(id))?.pausedAt ?? null).toBeNull();
    expect(
      (await call("PATCH", `/api/agent/heartbeats/${id}`, WRITER, { paused: true })).status,
    ).toBe(200);
  });
});

describe("heartbeat pings", () => {
  it("accepts GET and POST with a short status text, and records a failure ping", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const { json } = await create({ name: "ping-modes", periodSeconds: 3600 });
    const path = pathOf(json.pingUrl);

    expect((await call("GET", path)).status).toBe(200);
    let row = await rowOf(json.heartbeat.id);
    expect(row).toMatchObject({ lastPingStatus: "ok", pingCount: 1 });
    expect(row?.deadlineAt?.getTime()).toBe(T0 + (3600 + 300) * 1000);

    const post = await app.request(`${path}?msg=${encodeURIComponent("2.4 GB copied")}`, {
      method: "POST",
    });
    expect(post.status).toBe(200);
    row = await rowOf(json.heartbeat.id);
    expect(row?.lastPingMessage).toBe("2.4 GB copied");

    const body = await app.request(path, { method: "POST", body: "x".repeat(900) });
    expect(body.status).toBe(200);
    row = await rowOf(json.heartbeat.id);
    expect(row?.lastPingMessage).toHaveLength(200);

    const fail = await call("POST", `${path}/fail`);
    expect(fail.status).toBe(200);
    row = await rowOf(json.heartbeat.id);
    expect(row).toMatchObject({ lastPingStatus: "fail" });
    expect(row?.downSince?.getTime()).toBe(T0);
    expect(row?.nextAlertAt?.getTime()).toBe(T0);
  });

  it("answers 404 for unknown or malformed tokens without touching a heartbeat", async () => {
    expect((await call("GET", "/hooks/ping/hbt_unknown")).status).toBe(404);
    expect((await call("GET", `/hooks/ping/hbt_${"a".repeat(32)}`)).status).toBe(404);
  });

  it("rate limits pings per heartbeat and recovers after the window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const { json } = await create({ name: "limited", periodSeconds: 3600 });
    const other = await create({ name: "not-limited", periodSeconds: 3600 });
    const path = pathOf(json.pingUrl);
    for (let i = 0; i < 12; i += 1) expect((await call("GET", path)).status).toBe(200);
    const limited = await call("GET", path);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await call("GET", pathOf(other.json.pingUrl))).status).toBe(200);
    vi.setSystemTime(T0 + 61_000);
    expect((await call("GET", path)).status).toBe(200);
  });

  it("keeps the ping URL secret out of access logs", async () => {
    const { redactLogPath } = await import("../app");
    const token = `hbt_${"S".repeat(32)}`;
    for (const path of [
      `/hooks/ping/${token}`,
      `/hooks/ping/${token}/fail`,
      `//hooks/ping/${token}`,
    ]) {
      expect(redactLogPath(path)).not.toContain(token);
    }
  });
});

describe("heartbeat worker", () => {
  it("stays quiet before the first ping, then alerts once the first window is missed on request", async () => {
    await clearNotices();
    const quiet = await create({ name: "never-pinged", periodSeconds: 600 });
    const asked = await create({
      name: "asked-to-alert",
      periodSeconds: 600,
      graceSeconds: 60,
      alertIfNeverPinged: true,
    });
    expect(quiet.json.heartbeat.status).toBe("waiting");
    expect(asked.json.heartbeat.deadlineAt).not.toBeNull();

    const created = Date.now();
    await heartbeats.processHeartbeatWork(created + 3 * 86_400_000);
    const titles = (await noticesFor("user_a")).map((n) => n.title);
    expect(titles).toEqual(["Heartbeat missed: asked-to-alert"]);
    expect((await rowOf(quiet.json.heartbeat.id))?.downSince).toBeNull();
  });

  it("alerts after period plus grace, repeats on a bounded schedule, and sends one recovery", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    await clearNotices();
    const { json } = await create({ name: "nightly", periodSeconds: 3600, graceSeconds: 600 });
    const id = json.heartbeat.id;
    await call("GET", pathOf(json.pingUrl));
    const due = T0 + 4200 * 1000;

    expect(await heartbeats.processHeartbeatWork(due - 1000)).toBe(0);
    expect(await noticesFor("user_a")).toHaveLength(0);

    // Overlapping passes at the same instant send a single alert.
    const results = await Promise.all([
      heartbeats.processHeartbeatWork(due),
      heartbeats.processHeartbeatWork(due),
    ]);
    expect(results.reduce((a, b) => a + b, 0)).toBe(1);
    let notices = await noticesFor("user_a");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toBe("Heartbeat missed: nightly");
    expect(sent.filter((m) => m.to === "ExponentPushToken[user_a]")).toHaveLength(1);
    expect(
      (await (await call("GET", `/api/agent/heartbeats/${id}`, WRITER)).json()) as {
        heartbeat: HeartbeatDto;
      },
    ).toMatchObject({
      heartbeat: { status: "down", alertCount: 1 },
    });

    // Nothing more until the first repeat gap (30 min).
    await heartbeats.processHeartbeatWork(due + 29 * MIN);
    expect(await noticesFor("user_a")).toHaveLength(1);
    await heartbeats.processHeartbeatWork(due + 30 * MIN);
    expect(await noticesFor("user_a")).toHaveLength(2);

    // A server that was down for days sends one repeat per pass, never a burst.
    const late = due + 10 * 86_400_000;
    await heartbeats.processHeartbeatWork(late);
    await heartbeats.processHeartbeatWork(late);
    expect(await noticesFor("user_a")).toHaveLength(3);

    // The schedule is bounded: five alerts in total, however long it stays down.
    let clock = late;
    for (let i = 0; i < 10; i += 1) {
      clock += 30 * 3_600_000;
      await heartbeats.processHeartbeatWork(clock);
    }
    notices = await noticesFor("user_a");
    expect(notices).toHaveLength(5);
    expect((await rowOf(id))?.nextAlertAt).toBeNull();

    // A returning ping sends one recovery and ends the incident.
    vi.setSystemTime(clock + MIN);
    await call("GET", pathOf(json.pingUrl));
    await heartbeats.processHeartbeatWork(clock + MIN);
    await heartbeats.processHeartbeatWork(clock + 2 * MIN);
    notices = await noticesFor("user_a");
    expect(notices).toHaveLength(6);
    expect(notices.at(-1)?.title).toBe("Heartbeat recovered: nightly");
    expect(await rowOf(id)).toMatchObject({ downSince: null, alertCount: 0, nextAlertAt: null });
    await heartbeats.processHeartbeatWork(clock + 10 * 86_400_000);
    expect((await noticesFor("user_a")).length).toBe(7);
  });

  it("alerts at once on a failure ping with its message, and a quick recovery stays quiet", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    await clearNotices();
    const failing = await create({ name: "failing-job", periodSeconds: 3600 });
    await call("POST", `${pathOf(failing.json.pingUrl)}/fail?msg=disk%20full`);
    await heartbeats.processHeartbeatWork(T0 + 1000);
    const notices = await noticesFor("user_a");
    expect(notices).toEqual([
      { title: "Heartbeat failed: failing-job", body: "The job reported a failure: disk full" },
    ]);

    await clearNotices();
    const blip = await create({ name: "blip-job", periodSeconds: 3600 });
    await call("GET", `${pathOf(blip.json.pingUrl)}/fail`);
    await call("GET", pathOf(blip.json.pingUrl));
    await heartbeats.processHeartbeatWork(T0 + 1000);
    expect(await noticesFor("user_a")).toHaveLength(0);
    expect(await rowOf(blip.json.heartbeat.id)).toMatchObject({
      downSince: null,
      recoveredAt: null,
    });
  });

  it("pauses without alerting, ignores pings while paused, and resumes with a fresh window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    await clearNotices();
    const { json } = await create({ name: "pausable", periodSeconds: 600, graceSeconds: 60 });
    const id = json.heartbeat.id;
    await call("GET", pathOf(json.pingUrl));

    const paused = await call("PATCH", `/api/agent/heartbeats/${id}`, WRITER, { paused: true });
    expect(((await paused.json()) as { heartbeat: HeartbeatDto }).heartbeat.status).toBe("paused");
    await heartbeats.processHeartbeatWork(T0 + 5 * 86_400_000);
    expect(await noticesFor("user_a")).toHaveLength(0);

    vi.setSystemTime(T0 + 5 * 86_400_000);
    const ignored = await call("GET", pathOf(json.pingUrl));
    expect(await ignored.json()).toEqual({ ok: true, paused: true });

    const resumeAt = T0 + 6 * 86_400_000;
    vi.setSystemTime(resumeAt);
    const resumed = (await (
      await call("PATCH", `/api/agent/heartbeats/${id}`, WRITER, { paused: false })
    ).json()) as { heartbeat: HeartbeatDto };
    expect(resumed.heartbeat.status).toBe("up");
    expect(Date.parse(resumed.heartbeat.deadlineAt as string)).toBe(resumeAt + 660_000);
    await heartbeats.processHeartbeatWork(resumeAt + 10 * MIN);
    expect(await noticesFor("user_a")).toHaveLength(0);
    await heartbeats.processHeartbeatWork(resumeAt + 11 * MIN);
    expect(await noticesFor("user_a")).toHaveLength(1);
  });

  it("pages an on-call group once and resolves the page on recovery", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    await clearNotices();
    const group = await createGroup("Heartbeat pages");
    sent.length = 0;
    const { json } = await create({
      name: "paged-job",
      periodSeconds: 600,
      graceSeconds: 0,
      oncall: group.id,
    });
    await call("GET", pathOf(json.pingUrl));
    const due = T0 + 600_000;
    await heartbeats.processHeartbeatWork(due);
    await heartbeats.processHeartbeatWork(due + 40 * MIN);
    await heartbeats.processHeartbeatWork(due + 3 * 3_600_000);

    const pages = await db
      .select()
      .from(schema.oncallPage)
      .where(eq(schema.oncallPage.groupId, group.id));
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({
      title: "Heartbeat missed: paged-job",
      dedupKey: `heartbeat:${json.heartbeat.id}`,
      status: "triggered",
      sourceName: "Pagewell heartbeat",
    });
    expect((await rowOf(json.heartbeat.id))?.alertCount).toBe(1);

    vi.setSystemTime(due + 4 * 3_600_000);
    await call("GET", pathOf(json.pingUrl));
    await heartbeats.processHeartbeatWork(due + 4 * 3_600_000);
    const [resolved] = await db
      .select()
      .from(schema.oncallPage)
      .where(eq(schema.oncallPage.groupId, group.id));
    expect(resolved).toMatchObject({ status: "resolved", resolvedVia: "Pagewell heartbeat" });
    const dto = (await (
      await call("GET", `/api/agent/heartbeats/${json.heartbeat.id}`, WRITER)
    ).json()) as { heartbeat: HeartbeatDto };
    expect(dto.heartbeat.status).toBe("up");
  });

  it("deleting a heartbeat resolves its open page", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const group = await createGroup("Heartbeat delete");
    const { json } = await create({
      name: "doomed",
      periodSeconds: 600,
      graceSeconds: 0,
      oncall: group.id,
    });
    await call("GET", pathOf(json.pingUrl));
    await heartbeats.processHeartbeatWork(T0 + 600_000);
    const del = await call("DELETE", `/api/agent/heartbeats/${json.heartbeat.id}`, WRITER);
    expect(del.status).toBe(200);
    const [page] = await db
      .select()
      .from(schema.oncallPage)
      .where(eq(schema.oncallPage.groupId, group.id));
    expect(page?.status).toBe("resolved");
    expect((await call("GET", pathOf(json.pingUrl))).status).toBe(404);
  });

  it("changing the period moves the deadline from the last ping", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const { json } = await create({ name: "retimed", periodSeconds: 600, graceSeconds: 0 });
    await call("GET", pathOf(json.pingUrl));
    const patched = (await (
      await call("PATCH", `/api/agent/heartbeats/${json.heartbeat.id}`, WRITER, {
        periodSeconds: 7200,
      })
    ).json()) as { heartbeat: HeartbeatDto };
    expect(Date.parse(patched.heartbeat.deadlineAt as string)).toBe(T0 + 7_200_000);
    expect(
      (await call("PATCH", `/api/agent/heartbeats/${json.heartbeat.id}`, WRITER, {})).status,
    ).toBe(400);
  });
});

describe("heartbeat session API", () => {
  it("lets the signed-in owner manage heartbeats", async () => {
    authState.userId = "user_a";
    const created = await call("POST", "/api/heartbeats", null, {
      name: "dash",
      periodSeconds: 900,
    });
    expect(created.status).toBe(201);
    const { heartbeat } = (await created.json()) as HeartbeatSecretResult;
    authState.userId = "user_x";
    expect((await call("GET", `/api/heartbeats/${heartbeat.id}`)).status).toBe(404);
    authState.userId = "user_a";
    expect((await call("DELETE", `/api/heartbeats/${heartbeat.id}`)).status).toBe(200);
    authState.userId = null;
    expect((await call("GET", "/api/heartbeats")).status).toBe(401);
  });
});

async function createGroup(name: string): Promise<OncallGroupDto> {
  authState.userId = "user_a";
  const response = await call("POST", `/api/teams/${TEAM_ID}/oncall`, null, {
    name,
    rotation: {
      memberIds: ["user_a", "user_b"],
      period: "daily",
      handoffAt: "09:00",
      timezone: "America/New_York",
    },
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { group: OncallGroupDto }).group;
}
