import { quietSettingsUpdateSchema } from "@pagewell/contracts";
import { type Context, Hono } from "hono";
import { quietSettingsDto, updateQuietSettings } from "../lib/quiet";
import {
  type AgentEnv,
  type AuthedEnv,
  requireApiToken,
  requireAuth,
  requireScopes,
} from "../middleware";
import { readJson } from "./teams";

async function update(c: Context, userId: string) {
  const parsed = quietSettingsUpdateSchema.safeParse(await readJson(c));
  if (!parsed.success) {
    return c.json({ error: "Invalid quiet settings", issues: parsed.error.issues }, 400);
  }
  const outcome = await updateQuietSettings(userId, parsed.data);
  if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status);
  return c.json({ settings: outcome.settings });
}

/** The signed-in person's own noise controls, used by the app and the dashboard. */
export const quietSessionRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/", async (c) => c.json({ settings: await quietSettingsDto(c.get("user").id) }))
  .patch("/", (c) => update(c, c.get("user").id));

/**
 * Agent-token twin at `/api/agent/quiet`. It only reaches controls for
 * ordinary notifications: pages, alarms and prompts are never quieted, so
 * there is nothing here that can mute or unmute them.
 */
export const quietAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .get("/", requireScopes("quiet:read"), async (c) =>
    c.json({ settings: await quietSettingsDto(c.get("apiToken").userId) }),
  )
  .patch("/", requireScopes("quiet:write"), (c) => update(c, c.get("apiToken").userId));
