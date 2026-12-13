import { heartbeatCreateSchema, heartbeatUpdateSchema } from "@pagewell/contracts";
import { type Context, Hono } from "hono";
import {
  cleanPingMessage,
  createHeartbeat,
  deleteHeartbeat,
  getHeartbeat,
  type HeartbeatOutcome,
  listHeartbeats,
  recordPing,
  rotateHeartbeat,
  updateHeartbeat,
} from "../lib/heartbeats";
import {
  type AgentEnv,
  type AuthedEnv,
  requireApiToken,
  requireAuth,
  requireScopes,
} from "../middleware";
import { readJson } from "./teams";

function sendOutcome<T>(c: Context, outcome: HeartbeatOutcome<T>) {
  if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status);
  return c.json(outcome.data as object, outcome.status);
}

/** Paging reaches other people, so a token that sets `oncall` needs the on-call scope too. */
function lacksOncallScope(c: Context<AgentEnv>, oncall: string | null | undefined): boolean {
  return Boolean(oncall) && !c.get("apiToken").scopes.includes("oncall:write");
}

const insufficientOncall = (c: Context) =>
  c.json({ error: "Insufficient scope", required: ["oncall:write"] }, 403);

/** Agent-token routes mounted at `/api/agent/heartbeats`. */
export const heartbeatsAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .get("/", requireScopes("inbox:read"), async (c) =>
    c.json({ heartbeats: await listHeartbeats(c.get("apiToken").userId) }),
  )
  .post("/", requireScopes("notifications:send"), async (c) => {
    const parsed = heartbeatCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid heartbeat", issues: parsed.error.issues }, 400);
    }
    if (lacksOncallScope(c, parsed.data.oncall)) return insufficientOncall(c);
    return sendOutcome(c, await createHeartbeat(c.get("apiToken").userId, parsed.data));
  })
  .get("/:id", requireScopes("inbox:read"), async (c) => {
    const found = await getHeartbeat(c.get("apiToken").userId, c.req.param("id"));
    if (!found) return c.json({ error: "Heartbeat not found" }, 404);
    return c.json({ heartbeat: found });
  })
  .patch("/:id", requireScopes("notifications:send"), async (c) => {
    const parsed = heartbeatUpdateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid heartbeat update", issues: parsed.error.issues }, 400);
    }
    if (lacksOncallScope(c, parsed.data.oncall)) return insufficientOncall(c);
    return sendOutcome(
      c,
      await updateHeartbeat(c.get("apiToken").userId, c.req.param("id"), parsed.data),
    );
  })
  .post("/:id/rotate", requireScopes("notifications:send"), async (c) =>
    sendOutcome(c, await rotateHeartbeat(c.get("apiToken").userId, c.req.param("id"))),
  )
  .delete("/:id", requireScopes("notifications:send"), async (c) =>
    sendOutcome(c, await deleteHeartbeat(c.get("apiToken").userId, c.req.param("id"))),
  );

/** Signed-in user routes mounted at `/api/heartbeats`. */
export const heartbeatsSessionRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/", async (c) => c.json({ heartbeats: await listHeartbeats(c.get("user").id) }))
  .post("/", async (c) => {
    const parsed = heartbeatCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid heartbeat", issues: parsed.error.issues }, 400);
    }
    return sendOutcome(c, await createHeartbeat(c.get("user").id, parsed.data));
  })
  .get("/:id", async (c) => {
    const found = await getHeartbeat(c.get("user").id, c.req.param("id"));
    if (!found) return c.json({ error: "Heartbeat not found" }, 404);
    return c.json({ heartbeat: found });
  })
  .patch("/:id", async (c) => {
    const parsed = heartbeatUpdateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid heartbeat update", issues: parsed.error.issues }, 400);
    }
    return sendOutcome(c, await updateHeartbeat(c.get("user").id, c.req.param("id"), parsed.data));
  })
  .post("/:id/rotate", async (c) =>
    sendOutcome(c, await rotateHeartbeat(c.get("user").id, c.req.param("id"))),
  )
  .delete("/:id", async (c) =>
    sendOutcome(c, await deleteHeartbeat(c.get("user").id, c.req.param("id"))),
  );

/** A short status text from `?msg=` or, for a POST, the first bytes of the body. */
async function pingMessage(c: Context): Promise<string | null> {
  const fromQuery = c.req.query("msg");
  if (fromQuery) return cleanPingMessage(fromQuery);
  if (c.req.method !== "POST") return null;
  const body = await c.req.text().catch(() => "");
  return cleanPingMessage(body.slice(0, 1000));
}

async function ping(c: Context, kind: "ok" | "fail") {
  const result = await recordPing(c.req.param("token") ?? "", kind, await pingMessage(c));
  if (result === "unknown") return c.json({ ok: false, error: "Unknown heartbeat" }, 404);
  if (result === "limited") {
    c.header("Retry-After", "60");
    return c.json(
      { ok: false, error: "Heartbeat ping rate limit exceeded", retryAfterSeconds: 60 },
      429,
    );
  }
  return c.json(result === "paused" ? { ok: true, paused: true } : { ok: true });
}

/**
 * Secret ping URLs mounted at `/hooks/ping`. Like webhook URLs, the token in
 * the path is the credential, so there is no other auth and no CSRF concern:
 * a ping changes nothing a holder of the URL could not.
 */
export const heartbeatPingRoute = new Hono()
  .on(["GET", "POST"], "/:token", (c) => ping(c, "ok"))
  .on(["GET", "POST"], "/:token/fail", (c) => ping(c, "fail"));
