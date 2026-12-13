import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { auth } from "../auth";
import { db } from "../db";
import { event, liveActivity, service } from "../db/schema";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatRelative(date: Date): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

/**
 * Internal Ops Mini App (`/ops`), designed to run in a browser or pinned
 * inside the Pagewell iOS Apps tab using the user's Google SAML session.
 */
export const opsMiniAppRoute = new Hono().get("/", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) {
    return c.redirect("/?next=/ops", 302);
  }

  const userServices = await db
    .select({
      id: service.id,
      title: service.title,
      url: service.url,
    })
    .from(service)
    .where(eq(service.userId, session.user.id))
    .orderBy(desc(service.createdAt))
    .limit(20);

  const serviceIds = userServices.map((s) => s.id);
  const serviceTitleById = new Map(userServices.map((s) => [s.id, s.title]));

  const recentEvents =
    serviceIds.length > 0
      ? await db
          .select({
            id: event.id,
            serviceId: event.serviceId,
            title: event.title,
            body: event.body,
            status: event.status,
            deliveredCount: event.deliveredCount,
            createdAt: event.createdAt,
          })
          .from(event)
          .where(inArray(event.serviceId, serviceIds))
          .orderBy(desc(event.createdAt))
          .limit(15)
      : [];

  const activeActivities = await db
    .select({
      id: liveActivity.id,
      status: liveActivity.status,
      props: liveActivity.props,
      updatedAt: liveActivity.updatedAt,
    })
    .from(liveActivity)
    .where(and(eq(liveActivity.userId, session.user.id), isNull(liveActivity.endedAt)))
    .orderBy(desc(liveActivity.updatedAt))
    .limit(10);

  const activityRows =
    activeActivities.length === 0
      ? `<p class="muted">No active Live Activities right now. Deploys and OCR/embedding batches appear here while running.</p>`
      : activeActivities
          .map((a) => {
            const title =
              typeof a.props?.title === "string" ? a.props.title : `Activity ${a.id.slice(0, 8)}`;
            const statusText = typeof a.props?.status === "string" ? a.props.status : a.status;
            const detailText = typeof a.props?.detail === "string" ? a.props.detail : "";
            const subtitle = detailText ? `${statusText} — ${detailText}` : statusText;
            return `<div class="row">
              <div>
                <div class="row-title">${escapeHtml(title)}</div>
                <div class="row-sub">${escapeHtml(subtitle)}</div>
              </div>
              <span class="pill">${escapeHtml(a.status)} · ${formatRelative(a.updatedAt)}</span>
            </div>`;
          })
          .join("");

  const eventRows =
    recentEvents.length === 0
      ? `<p class="muted">No deliveries yet. Wire a GitHub Action or Python batch job to see deliveries here.</p>`
      : recentEvents
          .map((e) => {
            const source = serviceTitleById.get(e.serviceId) ?? "Webhook";
            return `<div class="row">
              <div>
                <div class="row-title">${escapeHtml(e.title || source)}</div>
                <div class="row-sub">${escapeHtml(e.body.slice(0, 120))}</div>
              </div>
              <span class="pill">${escapeHtml(e.status)} · ${formatRelative(e.createdAt)}</span>
            </div>`;
          })
          .join("");

  const serviceRows =
    userServices.length === 0
      ? `<p class="muted">No webhook services yet. Create one in <a href="/dashboard">Dashboard</a>.</p>`
      : userServices
          .map(
            (s) => `<div class="row">
              <div class="row-title">${escapeHtml(s.title)}</div>
              <span class="mono">${escapeHtml(s.id)}</span>
            </div>`,
          )
          .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#1B1A18" />
  <title>Ops — Pagewell</title>
  <style>
    :root {
      --bg: #1B1A18;
      --card: #262522;
      --line: rgba(239, 235, 227, 0.12);
      --ink: #EFEBE3;
      --muted: #A39E93;
      --accent: #EB5E42;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: max(20px, env(safe-area-inset-top)) 18px max(32px, env(safe-area-inset-bottom));
      background: var(--bg);
      color: var(--ink);
      font-family: "Hanken Grotesk", -apple-system, BlinkMacSystemFont, sans-serif;
      line-height: 1.45;
    }
    main { max-width: 720px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
    h1 { margin: 0; font-size: 24px; letter-spacing: -0.02em; }
    h1 .dot { color: var(--accent); }
    h2 { margin: 0 0 10px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); font-family: "DM Mono", ui-monospace, monospace; }
    .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 16px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
    .row:first-of-type { border-top: none; padding-top: 0; }
    .row:last-of-type { padding-bottom: 0; }
    .row-title { font-weight: 600; font-size: 15px; }
    .row-sub { color: var(--muted); font-size: 13px; margin-top: 2px; }
    .pill { font-family: "DM Mono", ui-monospace, monospace; font-size: 11px; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--ink); white-space: nowrap; }
    .mono { font-family: "DM Mono", ui-monospace, monospace; font-size: 12px; color: var(--muted); }
    .muted { color: var(--muted); font-size: 14px; margin: 0; }
    pre { margin: 8px 0 0; padding: 10px 12px; background: #141413; border: 1px solid var(--line); border-radius: 10px; overflow-x: auto; font-family: "DM Mono", ui-monospace, monospace; font-size: 12px; color: var(--ink); }
    a { color: var(--accent); text-decoration: none; }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>Pagewell Ops<span class="dot">.</span></h1>
      <span class="mono">${escapeHtml(session.user.email)}</span>
    </header>

    <section class="card">
      <h2>Active Live Activities (${activeActivities.length})</h2>
      ${activityRows}
    </section>

    <section class="card">
      <h2>Recent Deliveries (${recentEvents.length})</h2>
      ${eventRows}
    </section>

    <section class="card">
      <h2>Connected Services (${userServices.length})</h2>
      ${serviceRows}
    </section>

    <section class="card">
      <h2>Quick Wiring</h2>
      <div class="row-sub">GitHub Actions (any Virtus-RT repo):</div>
      <pre>- uses: Virtus-RT/pagewell/.github/actions/notify@main
  with:
    enabled: \${{ vars.PAGEWELL_ENABLED != 'false' }}
    webhook-url: \${{ secrets.PAGEWELL_WEBHOOK_URL }}
    title: "\${{ github.workflow }} (\${{ job.status }})"</pre>
      <div class="row-sub" style="margin-top:12px;">Python OCR / Embedding Batch (toggle with PAGEWELL_BATCH_ALERTS=1):</div>
      <pre>with BatchActivityTracker("Corpus OCR Batch", total=len(docs)) as t:
    for i, doc in enumerate(docs, 1):
        process(doc)
        t.update(i)</pre>
      <div class="row-sub" style="margin-top:12px;">Coding Agents MCP: <span class="mono">https://pagewell.xyz/mcp</span> · <a href="/dashboard">Open Dashboard</a></div>
    </section>
  </main>
</body>
</html>`;

  c.header("Cache-Control", "no-store");
  return c.html(html);
});
