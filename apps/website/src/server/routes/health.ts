import { Hono } from "hono";
import { deepHealth } from "../lib/worker-health";

/**
 * Readiness for uptime monitors: 503 when a background worker or the database
 * heartbeat is stale. The container healthcheck stays on the constant
 * /api/health, so a stuck worker alerts instead of failing deploys.
 */
export const healthRoute = new Hono().get("/deep", (c) => {
  const report = deepHealth();
  return c.json(report, report.ok ? 200 : 503);
});
