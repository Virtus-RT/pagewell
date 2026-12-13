import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const expo = vi.hoisted(() => ({
  sent: [] as Array<Record<string, unknown>>,
  accept: true,
  delayMs: 0,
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
      if (expo.delayMs) await new Promise((resolve) => setTimeout(resolve, expo.delayMs));
      expo.sent.push(...chunk);
      return chunk.map(() =>
        expo.accept
          ? { status: "ok", id: "ticket" }
          : {
              status: "error",
              message: "InvalidCredentials",
              details: { error: "InvalidCredentials" },
            },
      );
    }
  }
  return { Expo, default: Expo };
});

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let alarms: typeof import("./alarms");
let eq: typeof import("drizzle-orm")["eq"];

const AGENT = `pagewell_${"a".repeat(43)}`;

type Alarm = {
  id: string;
  status: string;
  ringCount: number;
  lastRing: { status: string; accepted: number; reason: string | null } | null;
};

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  alarms = await import("./alarms");
  ({ eq } = await import("drizzle-orm"));
  const { hashApiToken } = await import("./token");
  const { API_TOKEN_SCOPES } = await import("@pagewell/contracts");
  (await import("../db/migrate")).runMigrations();
  const now = new Date();
  await db.insert(schema.user).values({
    id: "user_alarm",
    name: "Alarm",
    email: "alarm@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.apiToken).values({
    id: "tok_alarm",
    userId: "user_alarm",
    name: "agent",
    tokenHash: hashApiToken(AGENT),
    prefix: AGENT.slice(0, 12),
    scopes: [...API_TOKEN_SCOPES],
    createdAt: now,
  });
});

beforeEach(async () => {
  expo.sent.length = 0;
  expo.accept = true;
  expo.delayMs = 0;
  await db.delete(schema.alarm);
  await db.delete(schema.device);
});

function call(method: string, path: string, body?: unknown) {
  return app.request(`/api/agent${path}`, {
    method,
    headers: {
      authorization: `Bearer ${AGENT}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function createAlarm(fireAt: number): Promise<string> {
  const res = await call("POST", "/alarms", {
    title: "Stand-up",
    fireAt: new Date(fireAt).toISOString(),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { alarm: { id: string } }).alarm.id;
}

async function getAlarm(id: string): Promise<Alarm> {
  return ((await (await call("GET", `/alarms/${id}`)).json()) as { alarm: Alarm }).alarm;
}

async function addPhone() {
  const now = new Date();
  await db.insert(schema.device).values({
    id: "dev_alarm",
    userId: "user_alarm",
    expoPushToken: "ExponentPushToken[alarm]",
    platform: "ios",
    active: true,
    criticalAlerts: "authorized",
    createdAt: now,
    lastSeenAt: now,
  });
}

const alarmPushes = (id: string) =>
  expo.sent.filter((message) => (message.data as { alarmId?: string }).alarmId === id);

describe("alarm delivery", () => {
  it("says an alarm with no phone has not rung, and rings it once a phone appears", async () => {
    const start = Date.now();
    const id = await createAlarm(start + 1_000);
    await alarms.processAlarmWork(start + 2_000);

    expect(await getAlarm(id)).toMatchObject({
      status: "ringing",
      ringCount: 0,
      lastRing: { status: "retrying", accepted: 0, reason: "no_devices" },
    });
    const listed = (await (await call("GET", "/alarms?status=all")).json()) as {
      alarms: Alarm[];
    };
    expect(listed.alarms.find((row) => row.id === id)?.lastRing?.status).toBe("retrying");

    await addPhone();
    await alarms.processAlarmWork(start + 20_000);
    expect(alarmPushes(id)).toHaveLength(1);
    expect(await getAlarm(id)).toMatchObject({
      status: "fired",
      ringCount: 1,
      lastRing: { status: "accepted", accepted: 1, reason: null },
    });
  });

  it("retries a ring no phone accepted for a few minutes, then records that it failed", async () => {
    await addPhone();
    expo.accept = false;
    let at = Date.now();
    const id = await createAlarm(at + 1_000);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      at += 6 * 60_000;
      await alarms.processAlarmWork(at);
    }
    expect(alarmPushes(id)).toHaveLength(6);
    expect(await getAlarm(id)).toMatchObject({
      status: "fired",
      ringCount: 1,
      lastRing: { status: "failed", accepted: 0, reason: "push_failed" },
    });
  });

  it("rings again after a crash between claiming a ring and sending it", async () => {
    await addPhone();
    const start = Date.now();
    const id = await createAlarm(start + 1_000);
    // What a crashed worker leaves behind: the ring claimed, nothing sent.
    await db
      .update(schema.alarm)
      .set({
        status: "ringing",
        ringAttempts: 1,
        lastRingStatus: "sending",
        nextRingAt: new Date(start + 16_000),
      })
      .where(eq(schema.alarm.id, id));
    await alarms.processAlarmWork(start + 17_000);
    expect(alarmPushes(id)).toHaveLength(1);
    expect((await getAlarm(id)).lastRing).toMatchObject({ status: "accepted", accepted: 1 });
  });

  it("stops retrying once the user dismisses the alarm", async () => {
    const start = Date.now();
    const id = await createAlarm(start + 1_000);
    await alarms.processAlarmWork(start + 2_000);
    const dismissed = await alarms.dismissAlarm("user_alarm", id, start + 3_000);
    expect(dismissed.ok).toBe(true);
    await addPhone();
    await alarms.processAlarmWork(start + 60_000);
    expect(alarmPushes(id)).toHaveLength(0);
    expect((await getAlarm(id)).status).toBe("dismissed");
  });

  it("lets a ring in flight finish when the worker stops for a shutdown", async () => {
    await addPhone();
    const id = await createAlarm(Date.now() + 20);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expo.delayMs = 100;
    const stop = alarms.startAlarmWorker();
    await stop();
    expect(alarmPushes(id)).toHaveLength(1);
    expect((await getAlarm(id)).lastRing?.status).toBe("accepted");
  });
});
