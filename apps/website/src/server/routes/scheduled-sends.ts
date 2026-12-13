import {
  SCHEDULED_SEND_LIST_FILTERS,
  type ScheduledSendListFilter,
  scheduledSendCreateSchema,
  scheduledSendUpdateSchema,
} from "@pagewell/contracts";
import { type Context, Hono } from "hono";
import {
  cancelScheduledSend,
  createScheduledSend,
  getScheduledSend,
  listScheduledSends,
  type ScheduledSendDispatch,
  type ScheduledSendOutcome,
  updateScheduledSend,
} from "../lib/scheduled-sends";
import {
  type AgentEnv,
  type AuthedEnv,
  INTERNAL_AGENT_TOKEN,
  requireApiToken,
  requireAuth,
  requireScopes,
} from "../middleware";
import { readJson } from "./teams";

function parseListQuery(
  c: Context,
): { status: ScheduledSendListFilter; limit: number } | { error: string } {
  const rawStatus = c.req.query("status");
  let status: ScheduledSendListFilter = "upcoming";
  if (rawStatus !== undefined && rawStatus !== "") {
    if (!(SCHEDULED_SEND_LIST_FILTERS as readonly string[]).includes(rawStatus)) {
      return { error: `status must be one of: ${SCHEDULED_SEND_LIST_FILTERS.join(", ")}` };
    }
    status = rawStatus as ScheduledSendListFilter;
  }
  const rawLimit = c.req.query("limit");
  let limit = 50;
  if (rawLimit !== undefined && rawLimit !== "") {
    limit = /^\d+$/.test(rawLimit) ? Number(rawLimit) : 0;
    if (limit < 1 || limit > 100) return { error: "limit must be an integer from 1 to 100" };
  }
  return { status, limit };
}

function sendOutcome<T>(c: Context, outcome: ScheduledSendOutcome<T>) {
  if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status);
  return c.json(outcome.data as object, outcome.status);
}

/**
 * Agent-token routes mounted at `/api/agent/scheduled-sends`. A scheduled
 * send goes out later as the token that created it.
 */
export const scheduledSendsAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .get("/", requireScopes("inbox:read"), async (c) => {
    const query = parseListQuery(c);
    if ("error" in query) return c.json({ error: query.error }, 400);
    return c.json({ scheduledSends: await listScheduledSends(c.get("apiToken").userId, query) });
  })
  .post("/", requireScopes("notifications:send"), async (c) => {
    const parsed = scheduledSendCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid scheduled send", issues: parsed.error.issues }, 400);
    }
    const token = c.get("apiToken");
    return sendOutcome(c, await createScheduledSend(token.userId, token.id, parsed.data));
  })
  .get("/:id", requireScopes("inbox:read"), async (c) => {
    const found = await getScheduledSend(c.get("apiToken").userId, c.req.param("id"));
    if (!found) return c.json({ error: "Scheduled send not found" }, 404);
    return c.json({ scheduledSend: found });
  })
  .patch("/:id", requireScopes("notifications:send"), async (c) => {
    const parsed = scheduledSendUpdateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid scheduled send update", issues: parsed.error.issues }, 400);
    }
    return sendOutcome(
      c,
      await updateScheduledSend(c.get("apiToken").userId, c.req.param("id"), parsed.data),
    );
  })
  .delete("/:id", requireScopes("notifications:send"), async (c) =>
    sendOutcome(c, await cancelScheduledSend(c.get("apiToken").userId, c.req.param("id"))),
  );

/**
 * Signed-in user routes mounted at `/api/scheduled-sends`: read and cancel.
 * Creating one needs a token to send as, so it stays on the agent API.
 */
export const scheduledSendsSessionRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/", async (c) => {
    const query = parseListQuery(c);
    if ("error" in query) return c.json({ error: query.error }, 400);
    return c.json({ scheduledSends: await listScheduledSends(c.get("user").id, query) });
  })
  .get("/:id", async (c) => {
    const found = await getScheduledSend(c.get("user").id, c.req.param("id"));
    if (!found) return c.json({ error: "Scheduled send not found" }, 404);
    return c.json({ scheduledSend: found });
  })
  .delete("/:id", async (c) =>
    sendOutcome(c, await cancelScheduledSend(c.get("user").id, c.req.param("id"))),
  );

/**
 * Delivers a scheduled send through `POST /api/agent/notifications` as the
 * token that scheduled it, so it takes the same path as an immediate send:
 * validation, rate limits, the inbox row and the push.
 */
export function scheduledSendDispatcher(
  fetchApp: (request: Request, env: object) => Response | Promise<Response>,
): ScheduledSendDispatch {
  return async (token, payload, idempotencyKey) => {
    const response = await fetchApp(
      new Request("http://pagewell.internal/api/agent/notifications", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        body: JSON.stringify(payload),
      }),
      { [INTERNAL_AGENT_TOKEN]: token },
    );
    const body = (await response.json().catch(() => null)) as {
      notification?: { id?: string };
    } | null;
    return {
      status: response.status,
      ...(body?.notification?.id ? { notificationId: body.notification.id } : {}),
    };
  };
}
