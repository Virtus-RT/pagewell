import type { OncallGroupDto, OncallPageCreateResponse } from "@pagewell/contracts";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const expo = vi.hoisted(() => ({
  sent: [] as Array<Record<string, unknown>>,
  crash: false,
}));

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    api: {
      getSession: async () => ({
        user: { id: "user_a", name: "Ana", email: "user_a@example.com", image: null },
      }),
    },
  },
}));

vi.mock("expo-server-sdk", () => {
  class Expo {
    // biome-ignore lint/complexity/noUselessConstructor: mock parity with the SDK
    constructor(_options?: unknown) {}
    chunkPushNotifications(messages: Array<Record<string, unknown>>) {
      if (expo.crash) throw new Error("process died mid-send");
      return [messages];
    }
    async sendPushNotificationsAsync(chunk: Array<Record<string, unknown>>) {
      expo.sent.push(...chunk);
      return chunk.map(() => ({ status: "ok", id: "ticket" }));
    }
  }
  return { Expo, default: Expo };
});

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let oncall: typeof import("../lib/oncall");
let eq: typeof import("drizzle-orm")["eq"];

const TEAM = "team_reach000001";
const WEBHOOK = "whk_reach_webhook_token_0000000000000";

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  oncall = await import("../lib/oncall");
  ({ eq } = await import("drizzle-orm"));
  const { hashWebhookToken } = await import("../lib/token");
  (await import("../db/migrate")).runMigrations();
  const now = new Date();
  await db.insert(schema.user).values(
    ["user_a", "user_b", "user_c"].map((id) => ({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })),
  );
  // Ana, who is on call, has no phone; Ben and Cal do.
  await db.insert(schema.device).values(
    ["user_b", "user_c"].map((id) => ({
      id: `dev_${id}`,
      userId: id,
      expoPushToken: `ExponentPushToken[${id}]`,
      createdAt: now,
      lastSeenAt: now,
    })),
  );
  await db.insert(schema.team).values({ id: TEAM, name: "Infra", createdAt: now, updatedAt: now });
  await db.insert(schema.teamMember).values([
    { teamId: TEAM, userId: "user_a", role: "owner", joinedAt: now },
    { teamId: TEAM, userId: "user_b", role: "member", joinedAt: now },
    { teamId: TEAM, userId: "user_c", role: "member", joinedAt: now },
  ]);
  await db.insert(schema.service).values({
    id: "svc_reach",
    userId: "user_a",
    title: "Uptime",
    tokenHash: hashWebhookToken(WEBHOOK),
    createdAt: now,
    updatedAt: now,
  });
});

beforeEach(() => {
  expo.sent.length = 0;
  expo.crash = false;
});

async function createGroup(name: string, escalation?: unknown): Promise<OncallGroupDto> {
  const response = await app.request(`/api/teams/${TEAM}/oncall`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name,
      rotation: { memberIds: ["user_a"], period: "daily", handoffAt: "09:00", timezone: "UTC" },
      ...(escalation ? { escalation } : {}),
    }),
  });
  expect(response.status).toBe(201);
  expo.sent.length = 0;
  return ((await response.json()) as { group: OncallGroupDto }).group;
}

function hook(body: unknown) {
  return app.request(`/hooks/${WEBHOOK}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function pageDto(pageId: string) {
  const [row] = await db.select().from(schema.oncallPage).where(eq(schema.oncallPage.id, pageId));
  return oncall.toPageDto(row as NonNullable<typeof row>);
}

const pushedTo = (userId: string) =>
  expo.sent.filter((message) => message.to === `ExponentPushToken[${userId}]`);

describe("pages that reach nobody", () => {
  it("says nobody was reached and escalates to the next level at once", async () => {
    const group = await createGroup("Primary", [
      { afterMinutes: 30, target: "people", userIds: ["user_b"] },
    ]);
    const res = await hook({ body: "API down", oncall: group.id });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { delivered: number; pageId: string; message?: string };
    expect(json.delivered).toBe(0);
    expect(json.message).toMatch(/nobody was reached/);
    expect(await pageDto(json.pageId)).toMatchObject({ reached: 0 });

    // The next worker tick, not thirty minutes from now, pages Ben.
    await oncall.processDueEscalations(new Date(Date.now() + 1_000));
    expect(pushedTo("user_b")).toHaveLength(1);
    expect(await pageDto(json.pageId)).toMatchObject({ reached: 1 });
  });

  it("says so plainly when the policy has nobody else to page", async () => {
    const group = await createGroup("Solo", []);
    const res = await app.request(`/api/oncall/${group.id}/pages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Disk full" }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as OncallPageCreateResponse;
    expect(json.accepted).toBe(0);
    expect(json.page.reached).toBe(0);
    expect(json.message).toMatch(/nobody was reached, and no further escalation is scheduled/);
  });

  it("keeps the configured delay when the first level was reached", async () => {
    const group = await createGroup("Reached", [
      { afterMinutes: 30, target: "people", userIds: ["user_c"] },
    ]);
    // Ben, who has a phone, is on call for this one.
    await db
      .update(schema.oncallGroup)
      .set({ memberIds: ["user_b"] })
      .where(eq(schema.oncallGroup.id, group.id));
    const res = await hook({ body: "Latency", oncall: group.id });
    const json = (await res.json()) as { delivered: number; pageId: string; message?: string };
    expect(json.delivered).toBe(1);
    expect(json.message).toBeUndefined();
    await oncall.processDueEscalations(new Date(Date.now() + 1_000));
    expect(pushedTo("user_c")).toHaveLength(0);
  });

  it("moves on soon after a process dies while sending a level's alerts", async () => {
    const group = await createGroup("Crashy", [
      { afterMinutes: 30, target: "people", userIds: ["user_b"] },
      { afterMinutes: 30, target: "people", userIds: ["user_c"] },
    ]);
    const res = await hook({ body: "DB down", oncall: group.id });
    const { pageId } = (await res.json()) as { pageId: string };

    expo.crash = true;
    await oncall.processDueEscalations(new Date(Date.now() + 1_000));
    expo.crash = false;
    expect(pushedTo("user_b")).toHaveLength(0);

    await oncall.processDueEscalations(new Date(Date.now() + 121_000));
    expect(pushedTo("user_c")).toHaveLength(1);
    expect((await pageDto(pageId)).escalationStep).toBe(2);
  });
});
