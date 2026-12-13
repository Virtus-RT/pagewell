import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";
process.env.SERVICE_RATE_LIMIT_PER_MINUTE = "3";
process.env.ACCOUNT_RATE_LIMIT_PER_MINUTE = "2";

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const session = vi.hoisted(() => ({ userId: "user_alice" as string | null }));
const policy = vi.hoisted(() => ({
  calls: [] as Array<{ recipient: string; context: unknown }>,
  deny: new Set<string>(),
}));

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

vi.mock("../lib/recipient-policy", () => ({
  recipientAcceptsTeamNotification: async (recipient: string, context: unknown) => {
    policy.calls.push({ recipient, context });
    return !policy.deny.has(recipient);
  },
}));

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");

const NOW = new Date("2026-09-01T12:00:00.000Z");
const ALICE = `pagewell_${"a".repeat(43)}`;
const ALICE_NO_TEAMS = `pagewell_${"n".repeat(43)}`;
const DAVE = `pagewell_${"d".repeat(43)}`;
const HOOK_ALICE = "whk_team_notify_service_a001";
const HOOK_DAVE = "whk_team_notify_service_d001";
const HOOK_TEAM_OWNED = "whk_team_notify_service_t001";
const HOOK_PAGING = "whk_team_notify_service_p001";
const TEAM = "team_platform_0001";
const OTHER_TEAM = "team_elsewhere_0001";

function agent(secret: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request("/api/agent/notifications", {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function hook(token: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(`/hooks/${token}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const toTeam = { teamId: TEAM };

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  const { runMigrations } = await import("../db/migrate");
  runMigrations();
  const { hashApiToken, hashWebhookToken } = await import("../lib/token");
  const { API_TOKEN_SCOPES } = await import("@pagewell/contracts");

  const people = ["alice", "bob", "carol", "dave", "zed"];
  await db.insert(schema.user).values(
    people.map((name) => ({
      id: `user_${name}`,
      name: name[0]?.toUpperCase() + name.slice(1),
      email: `${name}@example.com`,
      emailVerified: true,
      createdAt: NOW,
      updatedAt: NOW,
    })),
  );
  await db.insert(schema.device).values(
    ["alice", "bob", "carol", "dave"].flatMap((name) => [
      {
        id: `dev_${name}`,
        userId: `user_${name}`,
        expoPushToken: `ExponentPushToken[${name}]`,
        createdAt: NOW,
        lastSeenAt: NOW,
      },
    ]),
  );
  await db.insert(schema.team).values([
    { id: TEAM, name: "Platform", createdAt: NOW, updatedAt: NOW },
    { id: OTHER_TEAM, name: "Elsewhere", createdAt: NOW, updatedAt: NOW },
  ]);
  await db.insert(schema.teamMember).values([
    { teamId: TEAM, userId: "user_alice", role: "owner", joinedAt: NOW },
    { teamId: TEAM, userId: "user_bob", role: "member", joinedAt: NOW },
    { teamId: TEAM, userId: "user_carol", role: "member", joinedAt: NOW },
    { teamId: OTHER_TEAM, userId: "user_dave", role: "owner", joinedAt: NOW },
  ]);
  await db.insert(schema.oncallGroup).values({
    id: "ocg_platform_0001",
    teamId: TEAM,
    name: "Platform primary",
    memberIds: ["user_alice", "user_bob"],
    period: "week",
    handoffAt: "09:00",
    timezone: "UTC",
    startsAt: NOW,
    escalation: [],
    createdAt: NOW,
    updatedAt: NOW,
  });
  const token = (id: string, userId: string, secret: string, scopes: string[]) => ({
    id,
    userId,
    name: id,
    tokenHash: hashApiToken(secret),
    prefix: secret.slice(0, 12),
    scopes,
    createdAt: NOW,
  });
  await db
    .insert(schema.apiToken)
    .values([
      token("tok_alice", "user_alice", ALICE, [...API_TOKEN_SCOPES]),
      token("tok_alice_no_teams", "user_alice", ALICE_NO_TEAMS, ["notifications:send"]),
      token("tok_dave", "user_dave", DAVE, [...API_TOKEN_SCOPES]),
    ]);
  const service = (id: string, userId: string, hookToken: string, extra = {}) => ({
    id,
    userId,
    title: id,
    tokenHash: hashWebhookToken(hookToken),
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
  });
  await db.insert(schema.service).values([
    service("Deploy bot", "user_alice", HOOK_ALICE),
    service("Dave bot", "user_dave", HOOK_DAVE),
    // Owned by someone who left the team, but attached to its on-call group.
    service("Team monitor", "user_zed", HOOK_TEAM_OWNED, { oncallGroupId: "ocg_platform_0001" }),
    service("Paging bot", "user_alice", HOOK_PAGING, { oncallGroupId: "ocg_platform_0001" }),
  ]);
});

beforeEach(async () => {
  session.userId = "user_alice";
  await db.delete(schema.agentNotification);
  await db.delete(schema.teamNotification);
});

afterEach(() => {
  sent.length = 0;
  policy.calls.length = 0;
  policy.deny.clear();
});

async function inboxRows(userId: string) {
  return db
    .select()
    .from(schema.agentNotification)
    .where(eq(schema.agentNotification.userId, userId));
}

describe("recipient on the agent API", () => {
  it("notifies every other member, attributed to the sender and team, and reports who was reached", async () => {
    const response = await agent(ALICE, {
      title: "Deploy",
      body: "v2.4 is live",
      recipient: toTeam,
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      team: { id: TEAM, name: "Platform" },
      reached: 2,
      accepted: 2,
    });

    expect(sent.map((message) => message.to).sort()).toEqual([
      "ExponentPushToken[bob]",
      "ExponentPushToken[carol]",
    ]);
    for (const message of sent) {
      expect(message.title).toBe("Alice in Platform");
      expect(message.body).toBe("Deploy: v2.4 is live");
    }

    const [bobRow] = await inboxRows("user_bob");
    expect(bobRow).toMatchObject({
      sourceName: "Alice in Platform",
      title: "Deploy",
      body: "v2.4 is live",
      requesterTokenId: null,
      acceptedCount: 1,
    });
    expect(bobRow?.teamNotificationId).toBeTruthy();
    expect(await inboxRows("user_carol")).toHaveLength(1);
    expect(await inboxRows("user_alice")).toHaveLength(0);
  });

  it("shows the notification in the recipient's inbox under the sender and team", async () => {
    await agent(ALICE, { body: "Heads up", recipient: { teamId: TEAM, userId: "user_bob" } });
    session.userId = "user_bob";
    const inbox = await app.request("/api/inbox/notifications");
    const page = (await inbox.json()) as {
      items: Array<{ sourceName: string; title: string }>;
    };
    expect(page.items.map((item) => item.sourceName)).toEqual(["Alice in Platform"]);
  });

  it("notifies one named member only", async () => {
    const response = await agent(ALICE, {
      body: "Just you",
      recipient: { teamId: TEAM, userId: "user_carol" },
    });
    expect(((await response.json()) as { reached: number }).reached).toBe(1);
    expect(sent.map((message) => message.to)).toEqual(["ExponentPushToken[carol]"]);
    expect(await inboxRows("user_bob")).toHaveLength(0);
  });

  it("is an ordinary alert: no page, alarm or interruption level reaches the recipient", async () => {
    await agent(ALICE, { body: "Quiet", recipient: toTeam });
    expect(sent).toHaveLength(2);
    for (const message of sent) {
      expect(message).not.toHaveProperty("interruptionLevel");
      expect(message).not.toHaveProperty("categoryId");
      expect(message).not.toHaveProperty("sound");
      expect(message.channelId).toBe("pagewell-messages");
    }
    expect(await db.select().from(schema.oncallPage)).toHaveLength(0);
    // The request has no field that could raise the level.
    const raised = await agent(ALICE, { body: "Loud", recipient: toTeam, urgency: "high" });
    expect(raised.status).toBe(400);
  });

  it("refuses a sender who is not a current member", async () => {
    const response = await agent(DAVE, { body: "Hi", recipient: toTeam });
    expect(response.status).toBe(404);
    expect(sent).toHaveLength(0);
    expect(await db.select().from(schema.teamNotification)).toHaveLength(0);
  });

  it("refuses a named user who is not a current member", async () => {
    const outsider = await agent(ALICE, {
      body: "Hi",
      recipient: { teamId: TEAM, userId: "user_dave" },
    });
    expect(outsider.status).toBe(404);

    await db
      .delete(schema.teamMember)
      .where(and(eq(schema.teamMember.teamId, TEAM), eq(schema.teamMember.userId, "user_carol")));
    const removed = await agent(ALICE, {
      body: "Hi",
      recipient: { teamId: TEAM, userId: "user_carol" },
    });
    expect(removed.status).toBe(404);
    await db
      .insert(schema.teamMember)
      .values({ teamId: TEAM, userId: "user_carol", role: "member", joinedAt: NOW });
    expect(sent).toHaveLength(0);
  });

  it("refuses to name the sender and answers 404 for an unknown team", async () => {
    expect(
      (await agent(ALICE, { body: "Hi", recipient: { teamId: TEAM, userId: "user_alice" } }))
        .status,
    ).toBe(400);
    expect(
      (await agent(ALICE, { body: "Hi", recipient: { teamId: "team_does_not_exist" } })).status,
    ).toBe(404);
  });

  it("needs the teams:write scope on top of notifications:send", async () => {
    const response = await agent(ALICE_NO_TEAMS, { body: "Hi", recipient: toTeam });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ required: ["teams:write"] });
  });

  it("takes no prompts, pages, callbacks, devices or other people's apps and projects", async () => {
    for (const extra of [
      { deviceIds: ["dev_alice"] },
      { oncall: "ocg_platform_0001" },
      { callback: { url: "https://hooks.example.com/x", token: "t".repeat(20) } },
      { appId: "app_abcdefghij" },
      { project: "Releases" },
      { imageUrl: "https://example.com/logo.png" },
    ]) {
      const response = await agent(ALICE, { body: "Hi", recipient: toTeam, ...extra });
      expect(response.status).toBe(400);
    }
    expect(sent).toHaveLength(0);
  });

  it("asks the recipient-side policy about each recipient and skips those it refuses", async () => {
    policy.deny.add("user_bob");
    const response = await agent(ALICE, { body: "Muted for Bob", recipient: toTeam });
    expect(((await response.json()) as { reached: number }).reached).toBe(1);
    expect(policy.calls.map((call) => call.recipient).sort()).toEqual(["user_bob", "user_carol"]);
    expect(policy.calls[0]?.context).toEqual({ teamId: TEAM, senderUserId: "user_alice" });
    expect(await inboxRows("user_bob")).toHaveLength(0);
    expect(sent.map((message) => message.to)).toEqual(["ExponentPushToken[carol]"]);
  });

  it("stores it for a recipient who snoozed notifications but sends them no push", async () => {
    await db.insert(schema.quietPreference).values({
      userId: "user_bob",
      snoozedUntil: new Date(Date.now() + 60 * 60 * 1000),
      updatedAt: new Date(),
    });
    try {
      const response = await agent(ALICE, { body: "While Bob is snoozed", recipient: toTeam });
      expect(await response.json()).toMatchObject({ reached: 2, accepted: 1 });
      expect(await inboxRows("user_bob")).toHaveLength(1);
      expect(sent.map((message) => message.to)).toEqual(["ExponentPushToken[carol]"]);
    } finally {
      await db.delete(schema.quietHeld);
      await db.delete(schema.quietPreference);
    }
  });

  it("replays an Idempotency-Key and rejects it with another payload", async () => {
    const headers = { "Idempotency-Key": "send-1" };
    const first = await agent(ALICE, { body: "Once", recipient: toTeam }, headers);
    expect(first.status).toBe(201);
    const again = await agent(ALICE, { body: "Once", recipient: toTeam }, headers);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ idempotent: true, reached: 2, accepted: 2 });
    expect(sent).toHaveLength(2);
    const changed = await agent(ALICE, { body: "Twice", recipient: toTeam }, headers);
    expect(changed.status).toBe(409);
    expect(await inboxRows("user_bob")).toHaveLength(1);
  });

  it("rate limits per sender and per team", async () => {
    const send = (secret = ALICE) => agent(secret, { body: "Ping", recipient: toTeam });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    const bySender = await send();
    expect(bySender.status).toBe(429);
    expect(bySender.headers.get("retry-after")).toBe("60");
    expect(await bySender.json()).toMatchObject({ error: "Account rate limit exceeded" });

    // A third send from another member trips the team window instead.
    await db.insert(schema.teamMember).values({
      teamId: TEAM,
      userId: "user_dave",
      role: "member",
      joinedAt: NOW,
    });
    const byTeam = await send(DAVE);
    expect(byTeam.status).toBe(201);
    const next = await send(DAVE);
    expect(next.status).toBe(429);
    expect(await next.json()).toMatchObject({ error: "Team rate limit exceeded" });
    await db
      .delete(schema.teamMember)
      .where(and(eq(schema.teamMember.teamId, TEAM), eq(schema.teamMember.userId, "user_dave")));
  });

  it("tells the sender nothing about delivery or opens of a teammate's copy", async () => {
    await agent(ALICE, { body: "Private", recipient: { teamId: TEAM, userId: "user_bob" } });
    const [row] = await inboxRows("user_bob");
    const { recordNotificationOpened, recordPushDelivered } = await import(
      "../lib/notification-feedback"
    );
    expect(
      await recordPushDelivered({ eventId: row?.id ?? "", deviceId: "dev_bob", at: NOW }),
    ).toBe(false);
    expect(await recordNotificationOpened("user_bob", row?.id ?? "")).toBe(false);
    const poll = await app.request(`/api/agent/notifications/${row?.id}/delivery`, {
      headers: { authorization: `Bearer ${ALICE}` },
    });
    expect(poll.status).toBe(404);
    expect(await db.select().from(schema.notificationSignal)).toHaveLength(0);
  });
});

describe("recipient on a webhook", () => {
  it("lets a service whose owner is a member notify the team, named for the service", async () => {
    const response = await hook(HOOK_ALICE, { body: "Build green", recipient: toTeam });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      ok: true,
      reached: 2,
      delivered: 2,
      team: { id: TEAM, name: "Platform" },
    });
    const [row] = await inboxRows("user_bob");
    expect(row?.sourceName).toBe("Deploy bot in Platform");
  });

  it("refuses a service whose owner is not a member", async () => {
    const response = await hook(HOOK_DAVE, { body: "Hi", recipient: toTeam });
    expect(response.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it("lets a service that belongs to the team through its on-call group send for it", async () => {
    const response = await hook(HOOK_TEAM_OWNED, { body: "Monitor says hi", recipient: toTeam });
    expect(response.status).toBe(201);
    expect(((await response.json()) as { reached: number }).reached).toBe(3);
    // The owner is not a member, so every member is a recipient.
    expect(await inboxRows("user_alice")).toHaveLength(1);
  });

  it("notifies instead of paging when a paging service names a recipient", async () => {
    const response = await hook(HOOK_PAGING, { body: "FYI", recipient: toTeam });
    expect(response.status).toBe(201);
    expect(await db.select().from(schema.oncallPage)).toHaveLength(0);
  });

  it("refuses prompts and pages to other people", async () => {
    const prompt = await hook(HOOK_ALICE, {
      body: "Approve?",
      recipient: toTeam,
      response: { type: "approval" },
    });
    expect(prompt.status).toBe(400);
    const page = await hook(HOOK_ALICE, {
      body: "Down",
      recipient: toTeam,
      oncall: "ocg_platform_0001",
    });
    expect(page.status).toBe(400);
    expect(sent).toHaveLength(0);
  });
});
