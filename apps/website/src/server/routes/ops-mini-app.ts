import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { auth } from "../auth";
import { db } from "../db";
import {
  alarm,
  app as appTable,
  event,
  interaction,
  liveActivity,
  service,
  teamMember,
  user,
} from "../db/schema";
import { env } from "../env";
import { pairwiseSubject, verifyAppPass } from "../lib/app-pass";
import { acknowledgePage, memberPage, openPagesFor, resolvePage } from "../lib/oncall";

interface OpsViewer {
  id: string;
  email: string;
  name: string;
}

async function resolveOpsViewer(c: Context): Promise<OpsViewer | null> {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (session?.user) {
    return {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
    };
  }

  const authHeader = c.req.header("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const passToken = authHeader.slice("Bearer ".length).trim();
  if (!passToken) return null;

  const origin = new URL(env.APP_URL).origin;
  const verified = await verifyAppPass(passToken, origin);
  if (!verified) return null;

  const [registeredApp] = await db
    .select({ id: appTable.id, userId: appTable.userId, teamId: appTable.teamId })
    .from(appTable)
    .where(eq(appTable.id, verified.appId))
    .limit(1);
  if (!registeredApp) return null;

  const candidateIds = new Set<string>([registeredApp.userId]);
  if (registeredApp.teamId) {
    const members = await db
      .select({ userId: teamMember.userId })
      .from(teamMember)
      .where(eq(teamMember.teamId, registeredApp.teamId));
    for (const m of members) candidateIds.add(m.userId);
  }

  for (const uid of candidateIds) {
    if ((await pairwiseSubject(uid, origin)) === verified.sub) {
      const [u] = await db
        .select({ id: user.id, email: user.email, name: user.name })
        .from(user)
        .where(eq(user.id, uid))
        .limit(1);
      if (u) return u;
    }
  }
  return null;
}

async function loadOpsSnapshot(viewer: OpsViewer) {
  const [userServices, openPages, pendingAsks, upcomingAlarms, activeActivities] =
    await Promise.all([
      db
        .select({ id: service.id, title: service.title, url: service.url })
        .from(service)
        .where(eq(service.userId, viewer.id))
        .orderBy(desc(service.createdAt))
        .limit(20),
      openPagesFor(viewer.id),
      db
        .select({
          id: interaction.id,
          title: interaction.title,
          prompt: interaction.prompt,
          kind: interaction.kind,
          priority: interaction.priority,
          createdAt: interaction.createdAt,
        })
        .from(interaction)
        .where(and(eq(interaction.userId, viewer.id), eq(interaction.status, "pending")))
        .orderBy(desc(interaction.createdAt))
        .limit(10),
      db
        .select({
          id: alarm.id,
          title: alarm.title,
          body: alarm.body,
          status: alarm.status,
          urgency: alarm.urgency,
          fireAt: alarm.fireAt,
        })
        .from(alarm)
        .where(
          and(
            eq(alarm.userId, viewer.id),
            inArray(alarm.status, ["scheduled", "snoozed", "ringing"]),
          ),
        )
        .orderBy(asc(alarm.fireAt))
        .limit(10),
      db
        .select({
          id: liveActivity.id,
          status: liveActivity.status,
          props: liveActivity.props,
          updatedAt: liveActivity.updatedAt,
        })
        .from(liveActivity)
        .where(and(eq(liveActivity.userId, viewer.id), isNull(liveActivity.endedAt)))
        .orderBy(desc(liveActivity.updatedAt))
        .limit(10),
    ]);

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

  return {
    viewer: { email: viewer.email, name: viewer.name },
    openPages: openPages.map((p) => ({
      id: p.id,
      title: p.title,
      body: p.body,
      status: p.status,
      urgency: p.urgency,
      groupName: p.groupName,
      createdAt: p.createdAt,
    })),
    pendingAsks: pendingAsks.map((a) => ({
      id: a.id,
      title: a.title,
      prompt: a.prompt,
      kind: a.kind,
      priority: a.priority,
      createdAt: a.createdAt.toISOString(),
    })),
    upcomingAlarms: upcomingAlarms.map((a) => ({
      id: a.id,
      title: a.title,
      body: a.body,
      status: a.status,
      urgency: a.urgency,
      fireAt: a.fireAt.toISOString(),
    })),
    activeActivities: activeActivities.map((a) => ({
      id: a.id,
      status: a.status,
      title: typeof a.props?.title === "string" ? a.props.title : `Activity ${a.id.slice(0, 8)}`,
      statusText: typeof a.props?.status === "string" ? a.props.status : a.status,
      detail: typeof a.props?.detail === "string" ? a.props.detail : "",
      progress: typeof a.props?.progress === "number" ? a.props.progress : null,
      updatedAt: a.updatedAt.toISOString(),
    })),
    recentEvents: recentEvents.map((e) => ({
      id: e.id,
      source: serviceTitleById.get(e.serviceId) ?? "Webhook",
      title: e.title || serviceTitleById.get(e.serviceId) || "Webhook",
      body: e.body.slice(0, 140),
      status: e.status,
      createdAt: e.createdAt.toISOString(),
    })),
    services: userServices,
    refreshedAt: new Date().toISOString(),
  };
}

const OPS_CLIENT_JS = `
(function () {
  const state = { token: null, busy: false };

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function rel(iso) {
    const ms = Date.now() - new Date(iso).getTime();
    const abs = Math.abs(Math.floor(ms / 1000));
    const suffix = ms >= 0 ? " ago" : "";
    const prefix = ms < 0 ? "in " : "";
    if (abs < 60) return prefix + abs + "s" + suffix;
    const m = Math.floor(abs / 60);
    if (m < 60) return prefix + m + "m" + suffix;
    const h = Math.floor(m / 60);
    if (h < 24) return prefix + h + "h" + suffix;
    return prefix + Math.floor(h / 24) + "d" + suffix;
  }

  async function authHeaders() {
    if (window.pagewell && typeof window.pagewell.getToken === "function") {
      try {
        const res = await window.pagewell.getToken();
        const tok = typeof res === "string" ? res : res && res.token;
        if (tok) state.token = tok;
      } catch (_) {}
    }
    return state.token ? { Authorization: "Bearer " + state.token } : {};
  }

  async function pageAction(id, action) {
    const headers = Object.assign({ "Content-Type": "application/json" }, await authHeaders());
    const r = await fetch("/ops/pages/" + encodeURIComponent(id) + "/" + action, {
      method: "POST",
      credentials: "same-origin",
      headers,
    });
    if (r.ok) await refresh();
  }

  function render(d) {
    document.getElementById("viewer-email").textContent = d.viewer.email + " · updated " + new Date(d.refreshedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

    document.getElementById("pages-count").textContent = String(d.openPages.length);
    document.getElementById("pages-list").innerHTML = d.openPages.length === 0
      ? '<p class="muted">All clear — no open on-call pages.</p>'
      : d.openPages.map(function (p) {
          const ackBtn = p.status === "triggered"
            ? '<button class="btn btn-ack" data-act="ack" data-id="' + esc(p.id) + '">Ack</button>'
            : "";
          return '<div class="row">' +
            '<div><div class="row-title">' + esc(p.title) + '</div>' +
            '<div class="row-sub">' + esc(p.groupName + (p.body ? " · " + p.body.slice(0, 120) : "")) + '</div></div>' +
            '<div class="actions"><span class="pill pill-hot">' + esc(p.status) + " · " + rel(p.createdAt) + "</span>" +
            ackBtn +
            '<button class="btn btn-res" data-act="resolve" data-id="' + esc(p.id) + '">Resolve</button></div></div>';
        }).join("");

    document.getElementById("asks-count").textContent = String(d.pendingAsks.length);
    document.getElementById("asks-list").innerHTML = d.pendingAsks.length === 0
      ? '<p class="muted">No pending asks waiting for your decision.</p>'
      : d.pendingAsks.map(function (a) {
          return '<div class="row"><div><div class="row-title">' + esc(a.title) + '</div>' +
            '<div class="row-sub">' + esc(a.prompt.slice(0, 140)) + '</div></div>' +
            '<span class="pill">' + esc(a.priority) + " · " + rel(a.createdAt) + "</span></div>";
        }).join("");

    document.getElementById("activities-count").textContent = String(d.activeActivities.length);
    document.getElementById("activities-list").innerHTML = d.activeActivities.length === 0
      ? '<p class="muted">No active Live Activities right now.</p>'
      : d.activeActivities.map(function (a) {
          const pct = a.progress !== null ? " (" + Math.round(a.progress * 100) + "%)" : "";
          const sub = a.detail ? a.statusText + " — " + a.detail : a.statusText;
          return '<div class="row"><div><div class="row-title">' + esc(a.title + pct) + '</div>' +
            '<div class="row-sub">' + esc(sub) + '</div></div>' +
            '<span class="pill">' + esc(a.status) + " · " + rel(a.updatedAt) + "</span></div>";
        }).join("");

    document.getElementById("alarms-count").textContent = String(d.upcomingAlarms.length);
    document.getElementById("alarms-list").innerHTML = d.upcomingAlarms.length === 0
      ? '<p class="muted">No upcoming scheduled alarms.</p>'
      : d.upcomingAlarms.map(function (a) {
          return '<div class="row"><div><div class="row-title">' + esc(a.title) + '</div>' +
            '<div class="row-sub">' + esc((a.body || "").slice(0, 140)) + '</div></div>' +
            '<span class="pill">' + rel(a.fireAt) + "</span></div>";
        }).join("");

    document.getElementById("events-count").textContent = String(d.recentEvents.length);
    document.getElementById("events-list").innerHTML = d.recentEvents.length === 0
      ? '<p class="muted">No deliveries yet.</p>'
      : d.recentEvents.map(function (e) {
          return '<div class="row"><div><div class="row-title">' + esc(e.title) + '</div>' +
            '<div class="row-sub">' + esc(e.body) + '</div></div>' +
            '<span class="pill">' + esc(e.status) + " · " + rel(e.createdAt) + "</span></div>";
        }).join("");

    document.getElementById("services-count").textContent = String(d.services.length);
    document.getElementById("services-list").innerHTML = d.services.length === 0
      ? '<p class="muted">No webhook services yet.</p>'
      : d.services.map(function (s) {
          return '<div class="row"><div class="row-title">' + esc(s.title) + '</div>' +
            '<span class="pill">active</span></div>';
        }).join("");

    document.querySelectorAll("button[data-act]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        btn.disabled = true;
        pageAction(btn.getAttribute("data-id"), btn.getAttribute("data-act"));
      });
    });
  }

  async function refresh() {
    if (state.busy) return;
    state.busy = true;
    try {
      const headers = await authHeaders();
      const res = await fetch("/ops/data", { credentials: "same-origin", headers });
      if (res.status === 401) {
        if (!window.pagewell) {
          window.location.href = "/?next=/ops";
        } else {
          document.getElementById("viewer-email").textContent = "Sign-in required — approve Pagewell Pass in the app.";
        }
        return;
      }
      if (!res.ok) return;
      render(await res.json());
    } finally {
      state.busy = false;
    }
  }

  refresh();
  setInterval(refresh, 15000);
})();
`;

/**
 * Internal Ops Mini App (`/ops`), supporting both SAML cookie sessions in a browser
 * and Pagewell Pass (`window.pagewell.getToken()`) inside the Pagewell iOS Apps tab.
 */
export const opsMiniAppRoute = new Hono()
  .get("/client.js", (c) => {
    c.header("Cache-Control", "no-store");
    return c.body(OPS_CLIENT_JS, 200, { "Content-Type": "application/javascript; charset=utf-8" });
  })
  .get("/data", async (c) => {
    c.header("Cache-Control", "no-store");
    const viewer = await resolveOpsViewer(c);
    if (!viewer) {
      return c.json({ ok: false, error: "Unauthorized" }, 401);
    }
    return c.json(await loadOpsSnapshot(viewer));
  })
  .post("/pages/:id/ack", async (c) => {
    c.header("Cache-Control", "no-store");
    const viewer = await resolveOpsViewer(c);
    if (!viewer) return c.json({ ok: false, error: "Unauthorized" }, 401);
    const page = await memberPage(c.req.param("id"), viewer.id);
    if (!page) return c.json({ ok: false, error: "Not found" }, 404);
    const result = await acknowledgePage(page, viewer.id);
    return c.json({ ok: true, page: result.page });
  })
  .post("/pages/:id/resolve", async (c) => {
    c.header("Cache-Control", "no-store");
    const viewer = await resolveOpsViewer(c);
    if (!viewer) return c.json({ ok: false, error: "Unauthorized" }, 401);
    const page = await memberPage(c.req.param("id"), viewer.id);
    if (!page) return c.json({ ok: false, error: "Not found" }, 404);
    const result = await resolvePage(page, viewer.id, undefined);
    return c.json({ ok: true, page: result.page });
  })
  .get("/", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#1B1A18" />
  <title>Pagewell Ops</title>
  <style>
    :root {
      --bg: #1B1A18;
      --surface: #262522;
      --line: rgba(245, 244, 239, 0.12);
      --ink: #F5F4EF;
      --muted: #A6A299;
      --accent: #EB5E42;
      --ok: #5ED8B7;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px 16px 40px;
      background: var(--bg);
      color: var(--ink);
      font-family: "Hanken Grotesk", -apple-system, BlinkMacSystemFont, sans-serif;
      line-height: 1.45;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--line);
      margin-bottom: 18px;
    }
    h1 { font-size: 20px; margin: 0; letter-spacing: -0.02em; }
    .dot {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--accent);
      margin-right: 8px;
    }
    .sub { color: var(--muted); font-size: 13px; margin-top: 2px; }
    a { color: var(--accent); text-decoration: none; font-size: 14px; }
    section {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 14px;
      padding: 14px 16px;
      margin-bottom: 14px;
    }
    h2 {
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      margin: 0 0 10px;
    }
    .row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 0;
      border-top: 1px solid var(--line);
    }
    .row:first-of-type { border-top: 0; padding-top: 2px; }
    .row-title { font-weight: 600; font-size: 15px; }
    .row-sub { color: var(--muted); font-size: 13px; margin-top: 2px; }
    .actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .pill {
      flex-shrink: 0;
      font-family: "DM Mono", ui-monospace, monospace;
      font-size: 11px;
      padding: 4px 8px;
      border-radius: 999px;
      border: 1px solid var(--line);
      color: var(--muted);
    }
    .pill-hot { border-color: rgba(235, 94, 66, 0.5); color: var(--accent); }
    .btn {
      border: 1px solid var(--line);
      background: transparent;
      color: var(--ink);
      border-radius: 8px;
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-ack { border-color: rgba(235, 94, 66, 0.6); color: var(--accent); }
    .btn-res { border-color: rgba(94, 216, 183, 0.5); color: var(--ok); }
    .btn:disabled { opacity: 0.5; }
    .muted { color: var(--muted); font-size: 14px; margin: 4px 0; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1><span class="dot"></span>Pagewell Ops</h1>
      <div class="sub" id="viewer-email">Loading…</div>
    </div>
    <a href="/dashboard">Dashboard →</a>
  </header>

  <section>
    <h2>Open On-Call Pages (<span id="pages-count">0</span>)</h2>
    <div id="pages-list"><p class="muted">Loading…</p></div>
  </section>

  <section>
    <h2>Pending Asks (<span id="asks-count">0</span>)</h2>
    <div id="asks-list"><p class="muted">Loading…</p></div>
  </section>

  <section>
    <h2>Active Live Activities (<span id="activities-count">0</span>)</h2>
    <div id="activities-list"><p class="muted">Loading…</p></div>
  </section>

  <section>
    <h2>Upcoming Alarms (<span id="alarms-count">0</span>)</h2>
    <div id="alarms-list"><p class="muted">Loading…</p></div>
  </section>

  <section>
    <h2>Recent Deliveries (<span id="events-count">0</span>)</h2>
    <div id="events-list"><p class="muted">Loading…</p></div>
  </section>

  <section>
    <h2>Connected Services (<span id="services-count">0</span>)</h2>
    <div id="services-list"><p class="muted">Loading…</p></div>
  </section>

  <script src="/ops/client.js"></script>
</body>
</html>`);
  });
