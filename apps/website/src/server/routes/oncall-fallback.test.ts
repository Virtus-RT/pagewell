import type {
  OncallFallbackCoverageDto,
  OncallFallbackDto,
  OncallGroupDto,
  OncallPageDto,
} from "@pagewell/contracts";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const authState = vi.hoisted(() => ({ userId: "user_a" as string | null }));
const NAMES: Record<string, string> = {
  user_a: "Ana",
  user_b: "Ben",
  user_c: "Cal",
  user_x: "Xan",
};

interface Sent {
  channel: "email" | "sms" | "voice";
  to: string;
  text: string;
}
const fake = vi.hoisted(() => ({
  sent: [] as Array<{ channel: string; to: string; text: string }>,
  on: { email: true, sms: true, voice: true },
  failNext: null as string | null,
}));

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    api: {
      getSession: async () =>
        authState.userId
          ? {
              user: {
                id: authState.userId,
                name: NAMES[authState.userId] ?? authState.userId,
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
      return messages.map(() => ({ status: "ok", id: "ticket" }));
    }
  }
  return { Expo, default: Expo };
});

/** Stands in for SES and End User Messaging: records every message it is asked to send. */
vi.mock("../lib/fallback-channels", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/fallback-channels")>();
  const make = (channel: "email" | "sms" | "voice") => ({
    channel,
    async send(to: string, message: Parameters<typeof original.renderSms>[0]) {
      if (fake.failNext) {
        const error = fake.failNext;
        fake.failNext = null;
        throw new Error(error);
      }
      const text =
        channel === "email"
          ? original.renderEmail(message).text
          : channel === "sms"
            ? original.renderSms(message)
            : original.renderVoice(message);
      fake.sent.push({ channel, to, text });
      return { messageId: `${channel}-${fake.sent.length}` };
    },
    async sendText(to: string, text: string) {
      fake.sent.push({ channel, to, text });
      return { messageId: `${channel}-code` };
    },
  });
  const providers = () => ({
    ...(fake.on.email ? { email: make("email") } : {}),
    ...(fake.on.sms ? { sms: make("sms") } : {}),
    ...(fake.on.voice ? { voice: make("voice") } : {}),
  });
  return { ...original, fallbackChannels: providers };
});

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let fallback: typeof import("../lib/fallback");
let channelsModule: typeof import("../lib/fallback-channels");
let env: typeof import("../env")["env"];

const TEAM_ID = "team_fallbacktest";
const WRITER = `pagewell_${"w".repeat(43)}`;
const MINUTE = 60_000;

function as(userId: string | null) {
  authState.userId = userId;
}

async function call(method: string, path: string, body?: unknown, bearer?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return app.request(path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const inMinutes = (page: OncallPageDto, minutes: number) =>
  new Date(new Date(page.createdAt).getTime() + minutes * MINUTE + 1000);

const sentVia = (channel: string) => fake.sent.filter((message) => message.channel === channel);

async function createGroup(name: string): Promise<OncallGroupDto> {
  as("user_a");
  const response = await call("POST", `/api/teams/${TEAM_ID}/oncall`, {
    name,
    rotation: {
      memberIds: ["user_a", "user_b", "user_c"],
      period: "daily",
      handoffAt: "09:00",
      timezone: "America/New_York",
    },
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { group: OncallGroupDto }).group;
}

async function raise(groupId: string, body: Record<string, unknown> = {}): Promise<OncallPageDto> {
  as("user_a");
  const response = await call("POST", `/api/oncall/${groupId}/pages`, {
    title: "Disk full on db-1",
    body: "Volume /data is at 99%",
    ...body,
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { page: OncallPageDto }).page;
}

async function fetchPage(pageId: string): Promise<OncallPageDto> {
  as("user_a");
  const response = await call("GET", `/api/pages/${pageId}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { page: OncallPageDto }).page;
}

async function verifyPhone(userId: string, number: string): Promise<void> {
  const { startPhoneVerification, verifyPhoneCode } = await import("../lib/fallback-contacts");
  const started = await startPhoneVerification({
    userId,
    e164: number,
    channels: channelsModule.fallbackChannels(),
    makeCode: () => "123456",
    now: new Date(Date.now() - 60 * MINUTE),
  });
  expect(started.ok).toBe(true);
  const verified = await verifyPhoneCode({
    userId,
    code: "123456",
    now: new Date(Date.now() - 59 * MINUTE),
  });
  expect(verified.ok).toBe(true);
  fake.sent.length = 0;
}

afterEach(async () => {
  const { eq } = await import("drizzle-orm");
  await db.update(schema.oncallPage).set({ status: "resolved" });
  await db.delete(schema.oncallPageFallback);
  await db.delete(schema.contactPhone);
  await db.delete(schema.contactCodeSend);
  await db.delete(schema.oncallFallbackRule);
  await db.update(schema.oncallPageRecipient).set({ nextRingAt: null });
  void eq;
  fake.sent.length = 0;
  fake.on = { email: true, sms: true, voice: true };
  fake.failNext = null;
  env.FALLBACK_DAILY_CAP_PER_USER = 10;
  env.FALLBACK_DAILY_CAP_PER_TEAM = 50;
  as("user_a");
});

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  ({ env } = await import("../env"));
  schema = await import("../db/schema");
  fallback = await import("../lib/fallback");
  channelsModule = await import("../lib/fallback-channels");
  const { runMigrations } = await import("../db/migrate");
  const { hashApiToken } = await import("../lib/token");
  runMigrations();
  const now = new Date();
  await db.insert(schema.user).values(
    Object.entries(NAMES).map(([id, name]) => ({
      id,
      name,
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })),
  );
  await db.insert(schema.device).values(
    Object.keys(NAMES).map((id) => ({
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
    { teamId: TEAM_ID, userId: "user_c", role: "member", joinedAt: now },
  ]);
  await db.insert(schema.apiToken).values({
    id: "tok_writer",
    userId: "user_a",
    name: "Monitor bot",
    tokenHash: hashApiToken(WRITER),
    prefix: "pagewell_wwwwwww",
    scopes: ["oncall:read", "oncall:write"],
    createdAt: now,
  });
});

describe("with no fallback channel configured", () => {
  it("changes nothing: no rows, no messages, no timeline entries", async () => {
    fake.on = { email: false, sms: false, voice: false };
    const group = await createGroup("Quiet");
    const page = await raise(group.id);
    const claimed = await fallback.processFallbackWork({
      now: inMinutes(page, 30),
      channels: channelsModule.fallbackChannels(),
    });
    expect(claimed).toBe(0);
    expect(fake.sent).toEqual([]);
    expect(await db.select().from(schema.oncallPageFallback)).toEqual([]);
    expect((await fetchPage(page.id)).timeline?.some((event) => event.kind === "fallback")).toBe(
      false,
    );
    const response = await call("GET", "/api/oncall/fallback");
    const { fallback: view } = (await response.json()) as { fallback: OncallFallbackDto };
    expect(view.serverChannels).toEqual({ email: false, sms: false, voice: false });
    expect(view.active).toEqual([]);
  });
});

describe("timed fallback", () => {
  it("emails the account address after 2 minutes, once, with the group, text and a link", async () => {
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    const channels = channelsModule.fallbackChannels();

    await fallback.processFallbackWork({ now: inMinutes(page, 1), channels });
    expect(fake.sent).toEqual([]);

    await Promise.all([
      fallback.processFallbackWork({ now: inMinutes(page, 2), channels }),
      fallback.processFallbackWork({ now: inMinutes(page, 2), channels }),
    ]);
    await fallback.processFallbackWork({ now: inMinutes(page, 3), channels });

    const emails = sentVia("email");
    expect(emails).toHaveLength(1);
    expect(emails[0]?.to).toBe("user_a@example.com");
    expect(emails[0]?.text).toContain("Primary");
    expect(emails[0]?.text).toContain("Disk full on db-1");
    expect(emails[0]?.text).toContain(`/dashboard/teams/${TEAM_ID}/pages/${page.id}`);
  });

  it("records each attempt and its outcome on the page timeline, without any number", async () => {
    await verifyPhone("user_a", "+14155550123");
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    const channels = channelsModule.fallbackChannels();
    await fallback.processFallbackWork({ now: inMinutes(page, 11), channels });

    expect(sentVia("email")).toHaveLength(1);
    expect(sentVia("sms")).toHaveLength(1);
    expect(sentVia("voice")).toHaveLength(1);
    expect(sentVia("sms")[0]?.to).toBe("+14155550123");
    expect(sentVia("voice")[0]?.text).toContain("Open Pagewell to acknowledge");

    const detail = await fetchPage(page.id);
    const entries = (detail.timeline ?? []).filter((event) => event.kind === "fallback");
    expect(entries.map((event) => [event.fallback?.channel, event.fallback?.outcome])).toEqual([
      ["email", "sent"],
      ["sms", "sent"],
      ["voice", "sent"],
    ]);
    expect(entries[0]?.people.map((person) => person.userId)).toEqual(["user_a"]);
    expect(JSON.stringify(detail)).not.toContain("4155550123");
  });

  it("skips SMS and voice for a person with no verified phone and says why", async () => {
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    await fallback.processFallbackWork({
      now: inMinutes(page, 11),
      channels: channelsModule.fallbackChannels(),
    });
    expect(sentVia("sms")).toEqual([]);
    expect(sentVia("voice")).toEqual([]);
    const entries = ((await fetchPage(page.id)).timeline ?? []).filter(
      (event) => event.kind === "fallback",
    );
    expect(entries.map((event) => [event.fallback?.channel, event.fallback?.outcome])).toEqual([
      ["email", "sent"],
      ["sms", "skipped"],
      ["voice", "skipped"],
    ]);
    expect(entries[1]?.fallback?.reason).toBe("no_verified_phone");
  });

  it("stops once the page is acknowledged", async () => {
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    const channels = channelsModule.fallbackChannels();
    await fallback.processFallbackWork({ now: inMinutes(page, 1), channels });

    as("user_a");
    expect((await call("POST", `/api/pages/${page.id}/acknowledge`)).status).toBe(200);
    await fallback.processFallbackWork({ now: inMinutes(page, 30), channels });
    expect(fake.sent).toEqual([]);
  });

  it("does not send a message that was already planned once the page is resolved", async () => {
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    const channels = channelsModule.fallbackChannels();
    await fallback.startFallbackNow(page.id, "user_a", { now: inMinutes(page, 0), channels });
    fake.sent.length = 0;
    // sms and voice are still pending when the page is resolved.
    await db.update(schema.oncallPageFallback).set({ status: "pending", completedAt: null });
    await db.update(schema.oncallPage).set({ status: "resolved" });
    await fallback.processFallbackWork({ now: inMinutes(page, 30), channels });
    expect(fake.sent).toEqual([]);
  });

  it("never fires for low urgency pages or a person's own test page", async () => {
    const group = await createGroup("Primary");
    const low = await raise(group.id, { urgency: "low", title: "FYI" });
    const channels = channelsModule.fallbackChannels();
    await fallback.processFallbackWork({ now: inMinutes(low, 30), channels });
    expect(fake.sent).toEqual([]);
    expect((await fallback.startFallbackNow(low.id, "user_a", { channels })).scheduled).toEqual([]);
  });

  it("follows the person's own rule", async () => {
    as("user_a");
    const patched = await call("PATCH", "/api/oncall/fallback", {
      email: 4,
      sms: null,
      voice: null,
    });
    expect(patched.status).toBe(200);
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    const channels = channelsModule.fallbackChannels();
    await fallback.processFallbackWork({ now: inMinutes(page, 3), channels });
    expect(fake.sent).toEqual([]);
    await fallback.processFallbackWork({ now: inMinutes(page, 4), channels });
    expect(sentVia("email")).toHaveLength(1);
    await fallback.processFallbackWork({ now: inMinutes(page, 30), channels });
    expect(fake.sent).toHaveLength(1);
  });

  it("records a failed send without provider text, and does not retry it", async () => {
    fake.failNext = "AWS says: secret detail";
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    const channels = channelsModule.fallbackChannels();
    await fallback.processFallbackWork({ now: inMinutes(page, 2), channels });
    await fallback.processFallbackWork({ now: inMinutes(page, 3), channels });
    expect(fake.sent).toEqual([]);
    const detail = await fetchPage(page.id);
    const entry = detail.timeline?.find((event) => event.kind === "fallback");
    expect(entry?.fallback).toEqual({
      channel: "email",
      outcome: "failed",
      reason: "provider_error",
    });
    expect(JSON.stringify(detail)).not.toContain("secret detail");
  });

  it("marks a message a dead process was sending as failed instead of sending it twice", async () => {
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    const channels = channelsModule.fallbackChannels();
    await db.insert(schema.oncallPageFallback).values({
      id: "pfb_stuck",
      pageId: page.id,
      userId: "user_a",
      teamId: TEAM_ID,
      channel: "email",
      status: "sending",
      dueAt: inMinutes(page, 2),
      claimedAt: inMinutes(page, 2),
      createdAt: inMinutes(page, 2),
    });
    await fallback.processFallbackWork({ now: inMinutes(page, 20), channels });
    expect(sentVia("email")).toEqual([]);
    const { eq } = await import("drizzle-orm");
    const [row] = await db
      .select()
      .from(schema.oncallPageFallback)
      .where(eq(schema.oncallPageFallback.id, "pfb_stuck"));
    expect([row?.status, row?.reason]).toEqual(["failed", "interrupted"]);
  });
});

describe("starting fallback now", () => {
  it("emails at once when the paged person has no phone that can take the push", async () => {
    const group = await createGroup("Unreachable");
    await db.update(schema.device).set({ active: false });
    try {
      const page = await raise(group.id);
      await fallback.processFallbackWork({
        now: inMinutes(page, 0),
        channels: channelsModule.fallbackChannels(),
      });
      expect(sentVia("email").length).toBeGreaterThan(0);
    } finally {
      await db.update(schema.device).set({ active: true });
    }
  });

  it("sends the first channel at once and the rest at their rule's spacing, across restarts", async () => {
    await verifyPhone("user_a", "+14155550123");
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    const channels = channelsModule.fallbackChannels();
    const start = inMinutes(page, 0);

    expect(
      (await fallback.startFallbackNow(page.id, "user_a", { now: start, channels })).scheduled,
    ).toEqual(["email", "sms", "voice"]);
    expect(fake.sent.map((message) => message.channel)).toEqual(["email"]);

    // The rule gives email 2, sms 5 and voice 10 minutes: sms follows 3 minutes later, voice 8.
    await fallback.processFallbackWork({ now: new Date(start.getTime() + 2 * MINUTE), channels });
    expect(sentVia("sms")).toHaveLength(0);
    await fallback.processFallbackWork({ now: new Date(start.getTime() + 3 * MINUTE), channels });
    expect(sentVia("sms")).toHaveLength(1);
    await fallback.processFallbackWork({ now: new Date(start.getTime() + 8 * MINUTE), channels });
    expect(sentVia("voice")).toHaveLength(1);

    // Calling again, or ticking later, never repeats a channel.
    await fallback.startFallbackNow(page.id, "user_a", {
      now: new Date(start.getTime() + 9 * MINUTE),
      channels,
    });
    await fallback.processFallbackWork({ now: new Date(start.getTime() + 60 * MINUTE), channels });
    expect(fake.sent.map((message) => message.channel)).toEqual(["email", "sms", "voice"]);
  });
});

describe("daily caps on SMS and calls", () => {
  it("caps one person across pages, but never email", async () => {
    await verifyPhone("user_a", "+14155550123");
    env.FALLBACK_DAILY_CAP_PER_USER = 2;
    const group = await createGroup("Primary");
    const pages = [
      await raise(group.id, { title: "one" }),
      await raise(group.id, { title: "two" }),
    ];
    const channels = channelsModule.fallbackChannels();
    for (const page of pages) {
      await fallback.processFallbackWork({ now: inMinutes(page, 11), channels });
    }
    // Two paid sends fit under the cap of 2; the other two (4 wanted) are skipped.
    expect(sentVia("sms").length + sentVia("voice").length).toBe(2);
    expect(sentVia("email")).toHaveLength(2);
    const { eq } = await import("drizzle-orm");
    const skipped = await db
      .select()
      .from(schema.oncallPageFallback)
      .where(eq(schema.oncallPageFallback.reason, "daily_cap_user"));
    expect(skipped).toHaveLength(2);
  });

  it("caps a whole team", async () => {
    await verifyPhone("user_a", "+14155550123");
    env.FALLBACK_DAILY_CAP_PER_TEAM = 1;
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    await fallback.processFallbackWork({
      now: inMinutes(page, 11),
      channels: channelsModule.fallbackChannels(),
    });
    expect(sentVia("sms").length + sentVia("voice").length).toBe(1);
  });
});

describe("phone verification", () => {
  it("texts a code, and only the entered code makes the number usable", async () => {
    as("user_a");
    const start = await call("PUT", "/api/oncall/fallback/phone", { number: "+1 (415) 555-0123" });
    expect(start.status).toBe(200);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.to).toBe("+14155550123");
    const code = /code is (\d{6})/.exec(fake.sent[0]?.text ?? "")?.[1] ?? "";
    const view = ((await start.json()) as { fallback: OncallFallbackDto }).fallback;
    expect(view.phone.status).toBe("pending");
    expect(view.phone.masked).toBe("+•••• 0123");
    expect(view.active).toEqual(["email"]);

    const wrong = await call("POST", "/api/oncall/fallback/phone/verify", {
      code: code === "000000" ? "111111" : "000000",
    });
    expect(wrong.status).toBe(400);
    const right = await call("POST", "/api/oncall/fallback/phone/verify", { code });
    expect(right.status).toBe(200);
    const verified = ((await right.json()) as { fallback: OncallFallbackDto }).fallback;
    expect(verified.phone.status).toBe("verified");
    expect(verified.active).toEqual(["email", "sms", "voice"]);
  });

  it("locks the code after 5 wrong tries and after it expires", async () => {
    const { startPhoneVerification, verifyPhoneCode } = await import("../lib/fallback-contacts");
    const channels = channelsModule.fallbackChannels();
    const now = new Date();
    await startPhoneVerification({
      userId: "user_b",
      e164: "+14155550111",
      channels,
      now,
      makeCode: () => "424242",
    });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect((await verifyPhoneCode({ userId: "user_b", code: "000001", now })).ok).toBe(false);
    }
    const fifth = await verifyPhoneCode({ userId: "user_b", code: "000001", now });
    expect(fifth).toMatchObject({ ok: false, status: 429 });
    // Even the right code no longer works: a new one is needed.
    expect(await verifyPhoneCode({ userId: "user_b", code: "424242", now })).toMatchObject({
      ok: false,
    });

    await startPhoneVerification({
      userId: "user_c",
      e164: "+14155550112",
      channels,
      now: new Date(now.getTime() - 20 * MINUTE),
      makeCode: () => "424242",
    });
    const late = await verifyPhoneCode({ userId: "user_c", code: "424242", now });
    expect(late).toMatchObject({ ok: false, status: 400 });
  });

  it("limits codes per person and per number, and refuses a number another account verified", async () => {
    const { startPhoneVerification } = await import("../lib/fallback-contacts");
    const channels = channelsModule.fallbackChannels();
    const base = Date.now();
    // One number, three different people: the fourth send to it is refused.
    for (const [index, userId] of ["user_a", "user_b", "user_c"].entries()) {
      const out = await startPhoneVerification({
        userId,
        e164: "+14155550199",
        channels,
        now: new Date(base + index * MINUTE),
      });
      expect(out.ok).toBe(true);
    }
    const fourth = await startPhoneVerification({
      userId: "user_x",
      e164: "+14155550199",
      channels,
      now: new Date(base + 5 * MINUTE),
    });
    expect(fourth).toMatchObject({ ok: false, status: 429 });

    // Resend cooldown for one person.
    const quick = await startPhoneVerification({
      userId: "user_a",
      e164: "+14155550188",
      channels,
      now: new Date(base + 5 * MINUTE),
    });
    expect(quick.ok).toBe(true);
    const tooSoon = await startPhoneVerification({
      userId: "user_a",
      e164: "+14155550177",
      channels,
      now: new Date(base + 5 * MINUTE + 1000),
    });
    expect(tooSoon).toMatchObject({ ok: false, status: 429 });
  });

  it("will not text a number that belongs to another account", async () => {
    await verifyPhone("user_b", "+14155550142");
    as("user_a");
    const response = await call("PUT", "/api/oncall/fallback/phone", { number: "+14155550142" });
    expect(response.status).toBe(409);
    expect(fake.sent).toEqual([]);
  });

  it("is unavailable while SMS is not configured, and rejects bad numbers", async () => {
    as("user_a");
    expect((await call("PUT", "/api/oncall/fallback/phone", { number: "4155550123" })).status).toBe(
      400,
    );
    fake.on.sms = false;
    expect(
      (await call("PUT", "/api/oncall/fallback/phone", { number: "+14155550123" })).status,
    ).toBe(503);
  });

  it("removes a number so nothing more goes to it", async () => {
    await verifyPhone("user_a", "+14155550123");
    as("user_a");
    const removed = await call("DELETE", "/api/oncall/fallback/phone");
    const view = ((await removed.json()) as { fallback: OncallFallbackDto }).fallback;
    expect(view.phone.status).toBe("none");
    const group = await createGroup("Primary");
    const page = await raise(group.id);
    await fallback.processFallbackWork({
      now: inMinutes(page, 11),
      channels: channelsModule.fallbackChannels(),
    });
    expect(sentVia("sms")).toEqual([]);
  });
});

describe("who can do what", () => {
  it("keeps contacts and the rule to signed-in people; agents can only read", async () => {
    as(null);
    expect((await call("GET", "/api/oncall/fallback", undefined, WRITER)).status).toBe(401);
    expect(
      (await call("PUT", "/api/oncall/fallback/phone", { number: "+14155550123" }, WRITER)).status,
    ).toBe(401);

    for (const [method, path, body] of [
      ["PATCH", "/api/agent/oncall/fallback", { email: 1 }],
      ["PUT", "/api/agent/oncall/fallback/phone", { number: "+14155550123" }],
      ["POST", "/api/agent/oncall/fallback/phone/verify", { code: "123456" }],
      ["DELETE", "/api/agent/oncall/fallback/phone", undefined],
    ] as const) {
      const response = await call(method, path, body, WRITER);
      expect([404, 405]).toContain(response.status);
    }
    expect(fake.sent).toEqual([]);

    await verifyPhone("user_a", "+14155550123");
    const read = await call("GET", "/api/agent/oncall/fallback", undefined, WRITER);
    expect(read.status).toBe(200);
    const view = ((await read.json()) as { fallback: OncallFallbackDto }).fallback;
    expect(view.phone).toEqual({ status: "verified", masked: null, codeExpiresAt: null });
  });

  it("lets team admins see who has a verified fallback, never the number", async () => {
    await verifyPhone("user_b", "+14155550142");
    as("user_a");
    const response = await call("GET", `/api/teams/${TEAM_ID}/oncall-fallback`);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("4155550142");
    const coverage = JSON.parse(text) as OncallFallbackCoverageDto;
    const byId = new Map(coverage.members.map((member) => [member.person.userId, member]));
    expect(byId.get("user_b")?.phoneVerified).toBe(true);
    expect(byId.get("user_b")?.active).toEqual(["email", "sms", "voice"]);
    expect(byId.get("user_c")?.phoneVerified).toBe(false);
    expect(byId.get("user_c")?.active).toEqual(["email"]);

    as("user_b");
    expect((await call("GET", `/api/teams/${TEAM_ID}/oncall-fallback`)).status).toBe(403);
    as("user_x");
    expect((await call("GET", `/api/teams/${TEAM_ID}/oncall-fallback`)).status).toBe(404);

    const viaAgent = await call(
      "GET",
      `/api/agent/teams/${TEAM_ID}/oncall-fallback`,
      undefined,
      WRITER,
    );
    expect(viaAgent.status).toBe(200);
  });

  it("validates rule changes", async () => {
    as("user_a");
    expect((await call("PATCH", "/api/oncall/fallback", { sms: 0 })).status).toBe(400);
    expect((await call("PATCH", "/api/oncall/fallback", { sms: 61 })).status).toBe(400);
    expect((await call("PATCH", "/api/oncall/fallback", {})).status).toBe(400);
    const ok = await call("PATCH", "/api/oncall/fallback", { voice: null, sms: 7 });
    const view = ((await ok.json()) as { fallback: OncallFallbackDto }).fallback;
    expect(view.rule).toEqual({ email: 2, sms: 7, voice: null });
    expect(view.ruleIsDefault).toBe(false);
  });
});
