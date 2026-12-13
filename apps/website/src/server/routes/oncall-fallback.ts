import {
  fallbackPhoneStartSchema,
  fallbackPhoneVerifySchema,
  type OncallFallbackCoverageDto,
  type OncallFallbackDto,
  oncallFallbackUpdateSchema,
} from "@pagewell/contracts";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db";
import { teamMember, user as userTable } from "../db/schema";
import { activeChannels, fallbackRule, fallbackView, updateFallbackRule } from "../lib/fallback";
import { fallbackChannels } from "../lib/fallback-channels";
import {
  removePhone,
  startPhoneVerification,
  verifiedPhoneUserIds,
  verifyPhoneCode,
} from "../lib/fallback-contacts";
import { hasRole, membership } from "../lib/teams";
import {
  type AgentEnv,
  type AuthedEnv,
  requireApiToken,
  requireAuth,
  requireScopes,
} from "../middleware";
import { type Actor, type Outcome, readJson, send, TEAM_NOT_FOUND, withAgent } from "./teams";

const result = (body: unknown): Outcome => ({ status: 200, body });
const failure = (status: Outcome["status"], error: string, extra: object = {}): Outcome => ({
  status,
  body: { error, ...extra },
});

function sessionActor(c: { get(key: "user"): { id: string; name: string; email: string } }): Actor {
  const user = c.get("user");
  return { id: user.id, name: user.name, email: user.email };
}

/** An agent may learn whether a number is verified, never which number it is. */
function withoutNumber(view: OncallFallbackDto): OncallFallbackDto {
  return { ...view, phone: { ...view.phone, masked: null } };
}

async function myFallback(actor: Actor, forAgent: boolean): Promise<Outcome> {
  const view = await fallbackView(actor);
  return result({ fallback: forAgent ? withoutNumber(view) : view });
}

/** Whether each member of a team can be reached another way, for the team's admins. */
export async function teamCoverage(actor: Actor, teamId: string): Promise<Outcome> {
  const found = await membership(teamId, actor.id);
  if (!found) return TEAM_NOT_FOUND;
  if (!hasRole(found.role, "admin")) {
    return failure(403, "Only team owners and admins can see fallback coverage");
  }
  const members = await db
    .select({ userId: teamMember.userId })
    .from(teamMember)
    .where(eq(teamMember.teamId, teamId));
  const ids = members.map((member) => member.userId);
  const [accounts, phones] = await Promise.all([
    ids.length
      ? db
          .select({ id: userTable.id, name: userTable.name, image: userTable.image })
          .from(userTable)
          .where(inArray(userTable.id, ids))
      : [],
    verifiedPhoneUserIds(ids),
  ]);
  const channels = fallbackChannels();
  const coverage: OncallFallbackCoverageDto = {
    members: await Promise.all(
      accounts.map(async (account) => {
        const { rule } = await fallbackRule(account.id);
        const phoneVerified = phones.has(account.id);
        return {
          person: { userId: account.id, name: account.name, image: account.image },
          active: activeChannels({ rule, channels, phoneVerified }),
          phoneVerified,
        };
      }),
    ),
  };
  return result(coverage);
}

// ---------------------------------------------------------------------------
// Session routes: the signed-in person edits their own contacts and rule.
// ---------------------------------------------------------------------------

export const fallbackSessionRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/", async (c) => send(c, await myFallback(sessionActor(c), false)))
  .patch("/", async (c) => {
    const actor = sessionActor(c);
    const parsed = oncallFallbackUpdateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return send(c, failure(400, "Invalid fallback settings", { issues: parsed.error.issues }));
    }
    await updateFallbackRule(actor.id, parsed.data);
    return send(c, await myFallback(actor, false));
  })
  .put("/phone", async (c) => {
    const actor = sessionActor(c);
    const parsed = fallbackPhoneStartSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return send(c, failure(400, "Invalid phone number", { issues: parsed.error.issues }));
    }
    const outcome = await startPhoneVerification({
      userId: actor.id,
      e164: parsed.data.number,
      channels: fallbackChannels(),
    });
    if (!outcome.ok) {
      if (outcome.retryAfterSeconds) c.header("Retry-After", String(outcome.retryAfterSeconds));
      return send(c, failure(outcome.status, outcome.error));
    }
    return send(c, await myFallback(actor, false));
  })
  .post("/phone/verify", async (c) => {
    const actor = sessionActor(c);
    const parsed = fallbackPhoneVerifySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return send(c, failure(400, "Invalid code", { issues: parsed.error.issues }));
    }
    const outcome = await verifyPhoneCode({ userId: actor.id, code: parsed.data.code });
    if (!outcome.ok) return send(c, failure(outcome.status, outcome.error));
    return send(c, await myFallback(actor, false));
  })
  .delete("/phone", async (c) => {
    const actor = sessionActor(c);
    await removePhone(actor.id);
    return send(c, await myFallback(actor, false));
  });

/** Admins' view of a team's coverage; mounted next to the team routes. */
export const teamFallbackSessionRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/:teamId/oncall-fallback", async (c) =>
    send(c, await teamCoverage(sessionActor(c), c.req.param("teamId"))),
  );

// ---------------------------------------------------------------------------
// Agent routes: read only. Contacts and the rule are a person's own choice.
// ---------------------------------------------------------------------------

export const fallbackAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .get("/", requireScopes("oncall:read"), async (c) =>
    withAgent(c, (actor) => myFallback(actor, true)),
  );

export const teamFallbackAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .get("/:teamId/oncall-fallback", requireScopes("oncall:read"), async (c) =>
    withAgent(c, (actor) => teamCoverage(actor, c.req.param("teamId"))),
  );
