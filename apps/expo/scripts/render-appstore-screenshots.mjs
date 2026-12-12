#!/usr/bin/env node
/**
 * Renders the six App Store screenshots (1290×2796, opaque PNG: the 6.9" iPhone size).
 *
 *   node apps/expo/scripts/render-appstore-screenshots.mjs
 *
 * Each slide places `screenshots/raw/<id>.png` (a Simulator capture) in the phone
 * frame when that file exists, and a Virtus-styled mock of the same screen when
 * it does not. Output goes to `screenshots/appstore/<id>.png`.
 *
 * Renders with headless Google Chrome (override with CHROME_PATH). Fonts are the
 * website's Hanken Grotesk and DM Mono, inlined, so nothing loads over the network.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const EXPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const ROOT = join(EXPO, "..", "..");
const RAW = join(EXPO, "screenshots", "raw");
const OUT = join(EXPO, "screenshots", "appstore");
const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const W = 1290;
const H = 2796;
/** The phone: iPhone screen in points, drawn at SCREEN_W pixels wide. */
const PT_W = 402;
const PT_H = 874;
const PHONE_TOP = 700;
const BEZEL = 16;
const SCREEN_W = 920;
const ZOOM = SCREEN_W / PT_W;
const SCREEN_H = Math.round(PT_H * ZOOM);

/** Virtus: marketing ground plus the app's own tokens (src/ui/tokens.ts). */
const C = {
  paper: "#FAF9F5",
  ink: "#141414",
  coral: "#EB5E42",
  warmDark: "#1B1A18",
  raisedDark: "#262522",
  ivory: "#EFEBE3",
  grouped: "#F5F0E8",
  cell: "#FFFFFF",
  label: "#141413",
  secondary: "#696761",
  placeholder: "#A09D96",
  separator: "#E6DFD8",
  fill: "#EFE9DE",
  danger: "#C93B2C",
  dangerSoft: "#FBEAE7",
};

const dataUri = (path, type) => `data:${type};base64,${readFileSync(path).toString("base64")}`;
const FONT_SANS = dataUri(
  join(ROOT, "apps/website/public/fonts/hanken-grotesk-latin.woff2"),
  "font/woff2",
);
const FONT_MONO = dataUri(
  join(ROOT, "apps/website/public/fonts/dm-mono-latin.woff2"),
  "font/woff2",
);
const APP_ICON = dataUri(join(EXPO, "assets/icon.png"), "image/png");

// ── Glyphs (24×24, stroked like SF Symbols regular) ───────────────────────────
const svg = (body, size = 24, extra = "") =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${body}</svg>`;
const I = {
  back: (s) => svg(`<path d="M15 4l-8 8 8 8"/>`, s),
  chevron: (s) => svg(`<path d="M9 5l7 7-7 7"/>`, s),
  updown: (s) => svg(`<path d="M8 9l4-4 4 4M8 15l4 4 4-4"/>`, s),
  check: (s) => svg(`<path d="M4.5 12.5l5 5L20 6.5"/>`, s, `stroke-width="2.4"`),
  close: (s) => svg(`<path d="M6 6l12 12M18 6L6 18"/>`, s, `stroke-width="2.2"`),
  speaker: (s) =>
    svg(
      `<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>`,
      s,
    ),
  lock: (s) =>
    svg(
      `<rect x="5.5" y="10.5" width="13" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>`,
      s,
    ),
  book: (s) =>
    svg(
      `<path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5v13"/>`,
      s,
    ),
  external: (s) =>
    svg(`<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M10 14l5-5M11 9h4v4"/>`, s),
  search: (s) =>
    svg(`<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>`, s, `stroke-width="2.2"`),
  person: (s) =>
    svg(
      `<circle cx="12" cy="12" r="9"/><circle cx="12" cy="10" r="3.2"/><path d="M6.2 18.4a7 7 0 0 1 11.6 0"/>`,
      s,
    ),
  more: (s) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>`,
  link: (s) =>
    svg(
      `<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>`,
      s,
    ),
  note: (s) =>
    svg(`<rect x="4" y="5" width="16" height="14" rx="3"/><path d="M8 10h8M8 14h5"/>`, s),
  skip: (s) => svg(`<path d="M6 6l9 6-9 6zM18 6v12"/>`, s),
  bell: (s) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3a6 6 0 0 0-6 6v4.2L4.3 16a1 1 0 0 0 .9 1.5h13.6a1 1 0 0 0 .9-1.5L18 13.2V9a6 6 0 0 0-6-6zM9.5 19a2.5 2.5 0 0 0 5 0z"/></svg>`,
  warn: (s) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M10.3 3.6a2 2 0 0 1 3.4 0l8 14A2 2 0 0 1 20 20.5H4a2 2 0 0 1-1.7-2.9zM11 9v5h2V9zm0 7v2h2v-2z"/></svg>`,
  antenna: (s) =>
    svg(
      `<path d="M12 12v8M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" transform="translate(0 -2)"/><circle cx="12" cy="10" r="2" fill="${C.coral}" stroke="none"/>`,
      s,
    ),
  moon: (s) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>`,
  arrowUp: (s) => svg(`<path d="M12 19V5M6 11l6-6 6 6"/>`, s, `stroke-width="2.2"`),
  flashlight: (s) => svg(`<path d="M8 3h8v4l-2 4v10h-4V11L8 7z"/><path d="M12 14v2"/>`, s),
  camera: (s) =>
    svg(`<path d="M4 8h3.5L9 5.5h6L16.5 8H20v11H4z"/><circle cx="12" cy="13" r="3.5"/>`, s),
  gear: (s) =>
    svg(
      `<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>`,
      s,
      `stroke-width="2.2"`,
    ),
  // Tab bar
  inbox: (s) =>
    svg(
      `<path d="M3.5 13.5L6 6.2A2 2 0 0 1 7.9 5h8.2a2 2 0 0 1 1.9 1.2l2.5 7.3V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M3.5 13.5H8.5l1.5 2.5h4l1.5-2.5h5"/>`,
      s,
    ),
  asks: (s) =>
    svg(`<rect x="4" y="9" width="16" height="11" rx="2.5"/><path d="M6.5 6h11M9 3h6"/>`, s),
  apps: (s) =>
    svg(
      `<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>`,
      s,
    ),
  appsFill: (s) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2"/><rect x="13" y="3.5" width="7.5" height="7.5" rx="2"/><rect x="3.5" y="13" width="7.5" height="7.5" rx="2"/><rect x="13" y="13" width="7.5" height="7.5" rx="2"/></svg>`,
  asksFill: (s) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><rect x="3.5" y="8.5" width="17" height="12" rx="2.5"/><rect x="6" y="5" width="12" height="2" rx="1"/><rect x="8.5" y="2" width="7" height="2" rx="1"/></svg>`,
  teams: (s) =>
    svg(
      `<circle cx="8.5" cy="8.5" r="3"/><circle cx="16" cy="8.5" r="3"/><path d="M3 19a5.5 5.5 0 0 1 11 0zM13.5 19H21a5 5 0 0 0-7.6-4.3"/>`,
      s,
    ),
  teamsFill: (s) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><circle cx="8.5" cy="8" r="3.4"/><circle cx="16.2" cy="8" r="3.4"/><path d="M2.5 19.5a6 6 0 0 1 12 0zM15.5 19.5h6a5.5 5.5 0 0 0-8-4.9 7.4 7.4 0 0 1 2 4.9z"/></svg>`,
  // Mini app glyphs (white on colour)
  gauge: (s) =>
    svg(
      `<path d="M4 16a8 8 0 1 1 16 0"/><path d="M12 16l4-5"/><circle cx="12" cy="16" r="1.4" fill="currentColor"/>`,
      s,
      `stroke-width="2.2"`,
    ),
  signpost: (s) =>
    svg(
      `<path d="M12 3v18M12 6h6l2 2.5-2 2.5h-6M12 13H6l-2 2.5L6 18h6"/>`,
      s,
      `stroke-width="2.2"`,
    ),
  rocket: (s) =>
    svg(
      `<path d="M12 3c3 2 4.5 5.5 4.5 9l-2 4h-5l-2-4C7.5 8.5 9 5 12 3z"/><circle cx="12" cy="10" r="1.6"/><path d="M9.5 16l-2 4M14.5 16l2 4"/>`,
      s,
      `stroke-width="2.1"`,
    ),
  doc: (s) =>
    svg(
      `<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M10 12h5M10 16h5"/>`,
      s,
      `stroke-width="2.1"`,
    ),
};

// ── Shared phone chrome (all in points; the screen is zoomed to pixels) ────────
const statusBar = (tone = "dark", time = "9:41") => {
  const c = tone === "light" ? C.ivory : C.label;
  return `<div class="sb" style="color:${c}">
    <span class="sb-time">${time}</span>
    <span class="sb-icons">
      <svg width="19" height="12" viewBox="0 0 19 12" fill="currentColor"><rect x="0" y="8" width="3.2" height="4" rx="1"/><rect x="5" y="5.5" width="3.2" height="6.5" rx="1"/><rect x="10" y="3" width="3.2" height="9" rx="1"/><rect x="15" y="0" width="3.2" height="12" rx="1"/></svg>
      <svg width="17" height="12" viewBox="0 0 17 12" fill="currentColor"><path d="M8.5 2.6c2.4 0 4.6.9 6.2 2.5l1.2-1.2A10.4 10.4 0 0 0 8.5 1 10.4 10.4 0 0 0 1.1 3.9l1.2 1.2a8.7 8.7 0 0 1 6.2-2.5zm0 3.3c1.5 0 2.9.6 3.9 1.6l1.2-1.2a7.2 7.2 0 0 0-10.2 0l1.2 1.2a5.5 5.5 0 0 1 3.9-1.6zm0 3.3c.6 0 1.1.2 1.5.6L8.5 11.3 7 9.8c.4-.4.9-.6 1.5-.6z"/></svg>
      <svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.8" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2.5" fill="currentColor"/><path d="M25 4.5v4a2 2 0 0 0 0-4z" fill="currentColor" opacity=".45"/></svg>
    </span>
  </div>`;
};

const navBar = (title) => `<div class="nav">
  <span class="glass-btn">${I.back(22)}</span>
  <span class="nav-title">${title}</span>
</div>`;

const tabBar = (active, badges = {}) => {
  const tabs = [
    ["Inbox", I.inbox, I.inbox],
    ["Asks", I.asks, I.asksFill],
    ["Apps", I.apps, I.appsFill],
    ["Teams", I.teams, I.teamsFill],
  ];
  return `<div class="tabbar">${tabs
    .map(([name, icon, filled]) => {
      const on = name === active;
      const badge = badges[name] ? `<span class="badge">${badges[name]}</span>` : "";
      return `<span class="tab${on ? " on" : ""}">${(on ? filled : icon)(27)}${badge}<span>${name}</span></span>`;
    })
    .join("")}</div>`;
};

const homeIndicator = (tone = "dark") =>
  `<div class="home-ind" style="background:${tone === "light" ? C.ivory : C.label}"></div>`;

const avatar = (letter, base, glow, size = 36) =>
  `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${size * 0.44}px;background:radial-gradient(circle at 30% 25%, ${glow}, ${base} 70%)">${letter}</span>`;

// ── Screen mocks ───────────────────────────────────────────────────────────────
const SOUNDS = [
  ["Classic", "Original Pagewell pager tone"],
  ["Beacon", "Rising two-tone glassy bell, gently escalating"],
  ["Classic Pager", "Retro quad-beep burst"],
  ["Sonar", "Resonant submarine ping with soft echo"],
  ["Radar", "Rapid triple-pulse staccato triad"],
  ["Klaxon", "Heavy-sleeper dual-tone industrial sweep"],
  ["Chime Rise", "Warm ascending glass arpeggio"],
  ["Wind Chimes", "Cascading metallic tubular chimes"],
];

const mocks = {
  "01-oncall-paging": () => `<div class="screen-bg" style="background:${C.grouped}">
    ${statusBar()}${navBar("On Call")}
    <div class="content" style="top:122px">
      <div class="oncall-card">
        <div class="row-top"><span class="live-dot"></span><b>You’re On Call</b></div>
        <div class="sub">Platform primary · Northwind Platform</div>
        <div class="sub">Until Sat at 3:37 AM</div>
        <div class="handoff"><span class="mono">NEXT</span> Priya Raman · Sat 3:37 AM</div>
      </div>
      <p class="footer">All quiet. No open pages.</p>
      <h3 class="section">Team Rotations</h3>
      <div class="group">
        <div class="cell">${avatar("N", "#2B4C6F", "#5D86AE")}<div class="cell-text"><div>Northwind Platform</div><div class="sub">2 on-call groups · 6 members</div></div><span class="chev">${I.chevron(18)}</span></div>
      </div>
      <h3 class="section">Paging</h3>
      <div class="group">
        <div class="cell"><div class="cell-text"><div>Ring Until Acknowledged</div><div class="sub">Pages repeat until someone acknowledges.</div></div><span class="toggle on"><i></i></span></div>
        <div class="sep"></div>
        <div class="cell"><div class="cell-text"><div>Repeat Every</div></div><span class="value">Group Default ${I.updown(16)}</span></div>
        <div class="sep"></div>
        <div class="cell"><div class="cell-text"><div>Escalate After</div></div><span class="value">5 min ${I.updown(16)}</span></div>
        <div class="sep"></div>
        <div class="cell"><div class="cell-text"><div>Critical Alerts</div></div><span class="value">On <span class="chev">${I.chevron(18)}</span></span></div>
      </div>
      <p class="footer">Pages break through Focus with an alarm sound. Critical Alerts also ring through silent mode.</p>
    </div>
    ${tabBar("Teams", { Inbox: 3 })}${homeIndicator()}
  </div>`,

  "02-critical-alerts": () => `<div class="screen-bg lock">
    ${statusBar("light", "")}
    <div class="lock-focus">${I.moon(13)} Sleep</div>
    <div class="lock-date">Saturday, December 12</div>
    <div class="lock-time">3:12</div>
    <div class="ring-halo"></div>
    <div class="notif">
      <img class="notif-icon" src="${APP_ICON}">
      <div class="notif-body">
        <div class="notif-head"><span class="critical">${I.warn(13)} CRITICAL</span><span class="now">now</span></div>
        <div class="notif-title">API error rate above 20%</div>
        <div class="notif-text">checkout-api 5xx at 23% for the last 5 minutes. Paging Platform primary.</div>
      </div>
    </div>
    <div class="actions">
      <div class="action">Acknowledge <span>${I.check(19)}</span></div>
      <div class="action-sep"></div>
      <div class="action">Escalate <span>${I.arrowUp(19)}</span></div>
    </div>
    <div class="lock-btn" style="left:46px">${I.flashlight(22)}</div>
    <div class="lock-btn" style="right:46px">${I.camera(22)}</div>
    ${homeIndicator("light")}
  </div>`,

  "03-alarm-sounds": () => `<div class="screen-bg" style="background:${C.grouped}">
    ${statusBar()}${navBar("Alert Sound")}
    <div class="content" style="top:118px">
      <h3 class="section small">Sound</h3>
      <div class="group">
        ${SOUNDS.map(
          (
            [label, detail],
            i,
          ) => `${i ? '<div class="sep inset"></div>' : ""}<div class="cell sound${i === 5 ? " picked" : ""}">
            <span class="lead">${I.speaker(20)}</span>
            <div class="cell-text"><div>${label}</div><div class="sub">${detail}</div></div>
            ${i === 5 ? `<span class="pick">${I.check(20)}</span>` : ""}
          </div>`,
        ).join("")}
      </div>
      <p class="footer">Tap a sound to select it and hear a short preview.</p>
      <h3 class="section small" style="margin-top:22px">Critical Volume</h3>
      <div class="group"><div class="cell slider"><span class="lead">${I.speaker(18)}</span><span class="track"><i style="width:82%"></i><b style="left:82%"></b></span></div></div>
    </div>
    ${homeIndicator()}
  </div>`,

  "04-one-webhook": () => `<div class="screen-bg" style="background:#CFCAC1">
    ${statusBar()}
    <div class="sheet">
      <span class="glass-btn close">${I.close(20)}</span>
      <div class="sheet-icon">${I.antenna(34)}</div>
      <h2 class="sheet-title">Connect a Service</h2>
      <p class="sheet-text">Anything that can send an HTTP request can page this iPhone: monitoring, CI, scripts and agents.</p>
      <div class="group">
        <div class="cell tall"><span class="lead">${I.lock(20)}</span><div class="cell-text"><div>Your Own Webhook URL</div><div class="sub">Pagewell makes a private URL for you. Anyone with it can notify you, so keep it secret.</div></div></div>
      </div>
      <div class="url-card">
        <div class="mono url-label">POST</div>
        <div class="mono url">pagewell.xyz/hooks/whk_<span class="mask">••••••••</span></div>
      </div>
      <div class="chips">${["Grafana", "Datadog", "Sentry", "Alertmanager", "CloudWatch", "Any JSON"].map((n) => `<span class="chip">${n}</span>`).join("")}</div>
      <div class="group" style="margin-top:20px">
        <div class="cell"><span class="lead">${I.book(20)}</span><div class="cell-text"><div>Read the Docs</div></div><span class="chev">${I.external(18)}</span></div>
      </div>
      <div class="primary">Create Webhook URL</div>
    </div>
    ${homeIndicator()}
  </div>`,

  "05-agent-asks": () => `<div class="screen-bg" style="background:${C.grouped}">
    ${statusBar()}
    <div class="large-head">
      <div><h1>Asks</h1><div class="sub">1 of 8 · All Projects</div></div>
      <span class="head-btns"><span class="glass-btn">${I.more(22)}</span><span class="glass-btn">${I.person(24)}</span></span>
    </div>
    <div class="filters"><span class="filter on">All · 8</span><span class="filter">mobile-app · 3</span><span class="filter">northwind-api · 1</span><span class="filter">infra · 4</span></div>
    <div class="ask">
      <div class="ask-meta">${avatar("C", "#8B4232", "#C67A5E", 28)}<span class="now-tag"><i></i>Now</span><span class="tag">web-dashboard</span><span class="agent">Agent</span><span class="left">12 min left</span></div>
      <div class="ask-title">Roll web-dashboard back to v2.13.2?</div>
      <div class="ask-text">Errors on /billing rose to 4.2% after the 12:05 deploy. This request expires in 12 minutes; I won’t roll back without you.</div>
      <div class="ask-link">${I.link(16)}<b>Incident #482 · TypeError in Billing</b></div>
      <div class="mono ask-ctx">web-dashboard · main · build-mac</div>
      <div class="ask-spacer"></div>
      <div class="ask-note">${I.note(16)} Add note…</div>
      <div class="ask-actions">
        <span class="deny">${I.close(18)} Keep v2.14</span>
        <span class="skipb">${I.skip(20)}</span>
        <span class="approve">${I.check(18)} Roll Back</span>
      </div>
    </div>
    <div class="accessory"><span class="acc-bell">${I.bell(20)}</span><div><b>2 Pages Need You</b><div class="sub">Platform primary · API p99 latency above 2s</div></div></div>
    ${tabBar("Asks", { Inbox: 19, Asks: 8, Teams: 2 })}${homeIndicator()}
  </div>`,

  "06-mini-apps": () => `<div class="screen-bg" style="background:${C.grouped}">
    ${statusBar()}
    <div class="island-live"><span style="color:${C.coral}">${I.gear(20)}</span><span class="mono live-pct">62%</span></div>
    <div class="large-head" style="top:58px"><div></div><span class="head-btns"><span class="glass-btn">${I.person(24)}</span></span></div>
    <div class="content" style="top:112px">
      <h1 class="big">Apps</h1>
      <div class="searchbar">${I.search(19)}<span>Search Apps</span></div>
      <h3 class="section">Yours</h3>
      <div class="app-grid">
        <div class="app"><span class="app-tile" style="background:linear-gradient(160deg,#3E3F7A,#2B2C5E)">O</span><span>Ops Dashboard</span></div>
        <div class="app"><span class="app-tile" style="background:linear-gradient(160deg,#7A5A1E,#5C4416)">${I.doc(30)}</span><span>Nightly Report</span></div>
      </div>
      <div class="section-row"><h3 class="section">Northwind Platform</h3><span class="sub">6 members</span></div>
      <div class="app-grid">
        <div class="app"><span class="app-tile" style="background:linear-gradient(160deg,#8B4232,#6B3024)">${I.gauge(32)}</span><span>Status Board</span></div>
        <div class="app"><span class="app-tile" style="background:linear-gradient(160deg,#2B4C6F,#1E3752)">${I.signpost(32)}</span><span>Runbooks</span></div>
        <div class="app"><span class="app-tile" style="background:linear-gradient(160deg,#63395B,#4A2A44)">${I.rocket(32)}</span><span>Deploys</span></div>
        <div class="app"><span class="app-tile" style="background:linear-gradient(160deg,#2C2D2B,#141413)">${I.teams(30)}</span><span>Rotations</span></div>
      </div>
      <div class="live-card">
        <div class="live-row"><span class="live-icon">${I.gear(18)}</span><b>Deploying checkout-api</b><span class="mono live-pct dark">62%</span></div>
        <div class="live-track"><i style="width:62%"></i></div>
        <div class="sub">Step 4 of 6 · Migrating database · about 3 min left</div>
      </div>
    </div>
    ${tabBar("Apps", { Inbox: 3 })}${homeIndicator()}
  </div>`,
};

// ── Slides ─────────────────────────────────────────────────────────────────────
const SLIDES = [
  {
    id: "01-oncall-paging",
    eyebrow: "On call",
    headline: ["On-call paging,", "free for teams"],
    sub: "Rotations, escalation, any number of members.",
  },
  {
    id: "02-critical-alerts",
    eyebrow: "Critical Alerts",
    headline: ["Rings through", "Silent &amp; Focus"],
    sub: "Critical Alerts wake whoever is on call.",
  },
  {
    id: "03-alarm-sounds",
    eyebrow: "Alarm sounds",
    headline: ["8 built-in", "alarm sounds"],
    sub: "From a soft chime to a full klaxon.",
  },
  {
    id: "04-one-webhook",
    eyebrow: "Webhooks",
    headline: ["One webhook URL", "for every tool"],
    sub: "Grafana, Datadog, Sentry, or any JSON.",
  },
  {
    id: "05-agent-asks",
    eyebrow: "Agent asks",
    headline: ["Agents ask.", "You decide"],
    sub: "Approve or deny over <code>MCP</code> or <code>pagewell</code>",
  },
  {
    id: "06-mini-apps",
    eyebrow: "Apps &amp; Live Activities",
    headline: ["Your tools,", "already signed in"],
    sub: "Team web apps and Live Activities.",
  },
];

const css = `
@font-face { font-family: "Hanken Grotesk"; font-weight: 100 900; src: url(${FONT_SANS}) format("woff2"); }
@font-face { font-family: "DM Mono"; font-weight: 400; src: url(${FONT_MONO}) format("woff2"); }
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: ${C.warmDark}; }
body { font-family: "Hanken Grotesk", sans-serif; -webkit-font-smoothing: antialiased; color: ${C.ivory}; position: relative; }
.mono, code { font-family: "DM Mono", monospace; }

/* Marketing ground: Warm Dark, rings that echo the icon's bowl, a coral full stop. */
.rings { position: absolute; inset: 0; }
.eyebrow { position: absolute; top: 150px; left: 0; right: 0; text-align: center; font-family: "DM Mono", monospace; font-size: 30px; letter-spacing: .16em; text-transform: uppercase; color: #8E8A82; }
.eyebrow .n { color: ${C.coral}; margin-right: 18px; }
h1.hl { position: absolute; top: 214px; left: 40px; right: 40px; text-align: center; font-weight: 640; font-size: 146px; line-height: 1.0; letter-spacing: -0.045em; color: ${C.ivory}; }
h1.hl .stop { color: ${C.coral}; }
.lede { position: absolute; top: 546px; left: 60px; right: 60px; text-align: center; font-size: 46px; font-weight: 450; letter-spacing: -0.012em; color: #A8A49C; display: flex; align-items: center; justify-content: center; gap: 18px; }
.lede::before { content: ""; width: 16px; height: 16px; border-radius: 50%; background: ${C.coral}; flex: none; }
.lede code { font-size: 40px; color: ${C.ivory}; background: ${C.raisedDark}; border: 2px solid #34322E; border-radius: 12px; padding: 4px 16px; margin: 0 4px; }

.phone { position: absolute; top: ${PHONE_TOP}px; left: ${(W - SCREEN_W) / 2 - BEZEL}px; width: ${SCREEN_W + BEZEL * 2}px; height: ${SCREEN_H + BEZEL * 2}px; border-radius: ${Math.round(62 * ZOOM) + BEZEL}px; background: #0C0B0A; box-shadow: 0 0 0 3px #3A3834, 0 0 0 5px #121110, 0 60px 120px rgba(0,0,0,.55); padding: ${BEZEL}px; }
.screen { position: relative; width: ${SCREEN_W}px; height: ${SCREEN_H}px; border-radius: ${Math.round(62 * ZOOM)}px; overflow: hidden; background: ${C.paper}; }
.screen > img.raw { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: top; }
.pt { position: absolute; inset: 0; width: ${PT_W}px; height: ${PT_H}px; zoom: ${ZOOM}; color: ${C.label}; font-size: 17px; letter-spacing: -0.01em; }
.island { position: absolute; top: 11px; left: ${(PT_W - 125) / 2}px; width: 125px; height: 37px; border-radius: 20px; background: #000; z-index: 50; }

/* iOS chrome, in points */
.screen-bg { position: absolute; inset: 0; overflow: hidden; }
.sb { position: absolute; top: 0; left: 0; right: 0; height: 54px; display: flex; align-items: center; justify-content: space-between; padding: 4px 30px 0 52px; z-index: 40; }
.sb-time { font-weight: 650; font-size: 17px; letter-spacing: -0.02em; }
.sb-icons { display: flex; gap: 6px; align-items: center; }
.nav { position: absolute; top: 58px; left: 16px; right: 16px; height: 48px; display: flex; align-items: center; justify-content: center; }
.nav .glass-btn { position: absolute; left: 0; }
.nav-title { font-weight: 650; font-size: 17px; }
.glass-btn { width: 44px; height: 44px; border-radius: 22px; background: rgba(255,255,255,.82); box-shadow: 0 0 0 .5px rgba(0,0,0,.1), 0 2px 8px rgba(0,0,0,.06); display: inline-flex; align-items: center; justify-content: center; color: ${C.label}; }
.content { position: absolute; left: 16px; right: 16px; }
.section { font-size: 17px; font-weight: 650; margin: 26px 16px 8px; }
.section.small { font-size: 15px; font-weight: 500; color: ${C.secondary}; margin-top: 6px; }
.section-row { display: flex; align-items: baseline; justify-content: space-between; }
.section-row .sub { margin-right: 16px; }
.footer { font-size: 13px; color: ${C.secondary}; margin: 8px 16px 0; line-height: 1.35; }
.group { background: ${C.cell}; border-radius: 26px; overflow: hidden; }
.cell { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 12px 16px; }
.cell-text { flex: 1; min-width: 0; line-height: 1.3; }
.sub { font-size: 15px; color: ${C.secondary}; line-height: 1.3; }
.sep { height: .5px; background: ${C.separator}; margin-left: 16px; }
.sep.inset { margin-left: 60px; }
.chev { color: ${C.placeholder}; display: inline-flex; }
.value { color: ${C.secondary}; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.toggle { width: 64px; height: 28px; border-radius: 14px; background: #E4DED3; position: relative; flex: none; }
.toggle.on { background: ${C.ink}; }
.toggle i { position: absolute; top: 2px; left: 2px; width: 38px; height: 24px; border-radius: 12px; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.2); }
.toggle.on i { left: 24px; }
.avatar { border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; color: #fff; font-weight: 650; flex: none; }
.lead { width: 32px; color: ${C.label}; display: inline-flex; flex: none; }

.oncall-card { background: ${C.fill}; border-radius: 26px; padding: 16px 18px 16px 44px; position: relative; line-height: 1.45; }
.oncall-card b { font-weight: 650; font-size: 18px; }
.live-dot { position: absolute; left: 18px; top: 23px; width: 11px; height: 11px; border-radius: 50%; background: ${C.coral}; box-shadow: 0 0 0 4px rgba(235,94,66,.18); }
.handoff { margin-top: 10px; padding-top: 10px; border-top: .5px solid #DCD4C6; font-size: 14px; color: ${C.secondary}; }
.handoff .mono { font-size: 11px; letter-spacing: .1em; color: ${C.label}; margin-right: 6px; }

.tabbar { position: absolute; left: 22px; right: 22px; bottom: 26px; height: 64px; border-radius: 32px; background: rgba(255,255,255,.9); box-shadow: 0 0 0 .5px rgba(0,0,0,.08), 0 8px 30px rgba(20,20,19,.1); display: flex; align-items: center; padding: 4px; z-index: 30; }
.tab { flex: 1; height: 56px; border-radius: 28px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; font-size: 10.5px; font-weight: 600; color: ${C.label}; position: relative; }
.tab.on { background: ${C.fill}; }
.badge { position: absolute; top: 2px; left: calc(50% + 6px); min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; background: ${C.danger}; color: #fff; font-size: 12px; font-weight: 600; display: flex; align-items: center; justify-content: center; border: 2px solid rgba(255,255,255,.95); }
.home-ind { position: absolute; bottom: 8px; left: ${(PT_W - 140) / 2}px; width: 140px; height: 5px; border-radius: 3px; z-index: 60; }

/* Lock screen */
.lock { background: radial-gradient(120% 60% at 50% 30%, #3A2219 0%, #1B1A18 55%, #0E0D0C 100%); color: ${C.ivory}; }
.lock-focus { position: absolute; top: 68px; left: 0; right: 0; margin: 0 auto; width: max-content; display: flex; gap: 6px; align-items: center; padding: 5px 12px; border-radius: 14px; background: rgba(239,235,227,.14); font-size: 14px; font-weight: 600; }
.lock-date { position: absolute; top: 104px; width: 100%; text-align: center; font-size: 21px; font-weight: 600; color: rgba(239,235,227,.82); }
.lock-time { position: absolute; top: 120px; width: 100%; text-align: center; font-size: 112px; font-weight: 600; letter-spacing: -0.03em; line-height: 1.1; color: rgba(239,235,227,.92); }
.ring-halo { position: absolute; top: 330px; left: 50%; width: 520px; height: 520px; margin-left: -260px; border-radius: 50%; background: radial-gradient(circle, rgba(235,94,66,.28), rgba(235,94,66,0) 62%); }
.notif { position: absolute; top: 402px; left: 12px; right: 12px; display: flex; gap: 12px; padding: 14px 16px; border-radius: 26px; background: rgba(250,249,245,.96); color: ${C.label}; box-shadow: 0 10px 40px rgba(0,0,0,.35); }
.notif-icon { width: 40px; height: 40px; border-radius: 10px; flex: none; margin-top: 2px; }
.notif-body { flex: 1; line-height: 1.3; }
.notif-head { display: flex; justify-content: space-between; align-items: center; }
.critical { color: ${C.danger}; font-weight: 700; font-size: 13px; letter-spacing: .04em; display: inline-flex; gap: 4px; align-items: center; }
.now { color: ${C.secondary}; font-size: 14px; }
.notif-title { font-weight: 650; font-size: 16px; margin-top: 2px; }
.notif-text { font-size: 15px; }
.actions { position: absolute; top: 534px; left: 12px; right: 12px; border-radius: 22px; background: rgba(239,235,227,.9); color: ${C.label}; overflow: hidden; }
.action { display: flex; justify-content: space-between; align-items: center; padding: 15px 20px; font-size: 17px; }
.action-sep { height: .5px; background: rgba(20,20,19,.15); }
.lock-btn { position: absolute; bottom: 50px; width: 50px; height: 50px; border-radius: 25px; background: rgba(239,235,227,.14); display: flex; align-items: center; justify-content: center; color: ${C.ivory}; }

/* Alert Sound */
.cell.sound { padding-top: 11px; padding-bottom: 11px; }
.cell.sound .lead { color: ${C.secondary}; }
.cell.sound.picked .lead { color: ${C.label}; }
.pick { color: ${C.label}; display: inline-flex; }
.cell.slider { min-height: 52px; }
.track { flex: 1; height: 6px; border-radius: 3px; background: ${C.fill}; position: relative; }
.track i { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; background: ${C.ink}; }
.track b { position: absolute; top: -11px; width: 28px; height: 28px; margin-left: -14px; border-radius: 14px; background: #fff; box-shadow: 0 0 0 .5px rgba(0,0,0,.08), 0 2px 8px rgba(0,0,0,.16); }

/* Connect sheet */
.sheet { position: absolute; top: 56px; left: 0; right: 0; bottom: 0; background: ${C.paper}; border-radius: 38px 38px 0 0; padding: 0 16px; }
.sheet .close { position: absolute; top: 14px; right: 16px; }
.sheet-icon { margin: 72px auto 0; width: 72px; height: 72px; border-radius: 18px; background: #fff; box-shadow: 0 0 0 .5px rgba(0,0,0,.06), 0 4px 14px rgba(20,20,19,.06); display: flex; align-items: center; justify-content: center; color: ${C.label}; }
.sheet-title { text-align: center; font-size: 28px; font-weight: 700; letter-spacing: -0.02em; margin-top: 20px; }
.sheet-text { text-align: center; color: ${C.secondary}; line-height: 1.38; margin: 10px 14px 24px; }
.cell.tall { align-items: flex-start; padding-top: 14px; padding-bottom: 14px; }
.cell.tall .lead { margin-top: 2px; }
.url-card { margin-top: 12px; background: ${C.raisedDark}; border-radius: 18px; padding: 14px 16px; display: flex; gap: 12px; align-items: center; }
.url-label { font-size: 12px; color: ${C.coral}; letter-spacing: .08em; }
.url { font-size: 14px; color: ${C.ivory}; }
.mask { color: #8E8A82; letter-spacing: .05em; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; justify-content: center; }
.chip { font-size: 14px; font-weight: 550; padding: 7px 12px; border-radius: 16px; background: ${C.fill}; color: ${C.label}; }
.primary { position: absolute; bottom: 42px; left: 0; right: 0; margin: 0 auto; width: max-content; padding: 17px 32px; border-radius: 30px; background: ${C.ink}; color: ${C.paper}; font-size: 17px; font-weight: 650; }

/* Asks */
.large-head { position: absolute; top: 62px; left: 16px; right: 16px; display: flex; justify-content: space-between; align-items: flex-start; }
.large-head h1, h1.big { font-size: 34px; font-weight: 700; letter-spacing: -0.025em; line-height: 1.15; }
h1.big { margin: 0 4px 10px; }
.head-btns { display: flex; gap: 10px; margin-top: 4px; }
.filters { position: absolute; top: 146px; left: 16px; display: flex; gap: 8px; white-space: nowrap; }
.filter { padding: 9px 15px; border-radius: 20px; background: #fff; font-size: 16px; font-weight: 600; box-shadow: 0 0 0 .5px rgba(0,0,0,.06); }
.filter.on { background: ${C.ink}; color: ${C.paper}; }
.ask { position: absolute; top: 202px; left: 16px; right: 16px; bottom: 192px; background: #fff; border-radius: 30px; padding: 18px 18px 16px; box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 12px 32px rgba(20,20,19,.07); display: flex; flex-direction: column; }
.ask-meta { display: flex; align-items: center; gap: 7px; font-size: 13.5px; white-space: nowrap; }
.now-tag { color: ${C.danger}; font-weight: 600; display: inline-flex; align-items: center; gap: 5px; }
.now-tag i { width: 7px; height: 7px; border-radius: 50%; background: ${C.danger}; }
.tag { background: ${C.fill}; padding: 3px 8px; border-radius: 8px; }
.agent { color: ${C.secondary}; }
.left { margin-left: auto; color: ${C.danger}; font-weight: 600; }
.ask-title { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.2; margin-top: 18px; }
.ask-text { color: ${C.secondary}; line-height: 1.38; margin-top: 10px; }
.ask-link { display: flex; gap: 8px; align-items: center; margin-top: 16px; padding: 11px 14px; border-radius: 14px; background: ${C.grouped}; font-size: 15px; }
.ask-link b { font-weight: 550; }
.ask-ctx { font-size: 12.5px; color: ${C.secondary}; margin-top: 14px; }
.ask-spacer { flex: 1; }
.ask-note { display: flex; gap: 8px; align-items: center; color: ${C.secondary}; font-size: 15px; border-top: .5px solid ${C.separator}; padding-top: 14px; margin: 0 -18px; padding-left: 18px; }
.ask-actions { display: flex; gap: 10px; margin-top: 14px; }
.ask-actions > span { height: 54px; border-radius: 27px; display: flex; align-items: center; justify-content: center; gap: 6px; font-weight: 650; font-size: 17px; }
.deny { flex: 1; background: ${C.dangerSoft}; color: ${C.danger}; }
.skipb { width: 54px; background: ${C.fill}; color: ${C.label}; }
.approve { flex: 1; background: ${C.ink}; color: ${C.paper}; }
.accessory { position: absolute; left: 22px; right: 22px; bottom: 104px; height: 64px; border-radius: 32px; background: rgba(255,255,255,.9); box-shadow: 0 0 0 .5px rgba(0,0,0,.08), 0 6px 20px rgba(20,20,19,.08); display: flex; gap: 12px; align-items: center; padding: 0 20px; line-height: 1.25; }
.accessory b { font-weight: 650; font-size: 16px; }
.accessory .sub { font-size: 13.5px; }
.acc-bell { color: ${C.danger}; display: inline-flex; }

/* Apps */
.island-live { position: absolute; top: 11px; left: 50%; width: 184px; margin-left: -92px; height: 37px; border-radius: 20px; background: #000; z-index: 55; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; }
.live-pct { color: ${C.coral}; font-size: 14px; }
.live-pct.dark { color: ${C.label}; margin-left: auto; }
.searchbar { display: flex; align-items: center; gap: 8px; height: 44px; padding: 0 14px; border-radius: 22px; background: ${C.fill}; color: ${C.secondary}; }
.app-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px 6px; margin: 0 6px; }
.app { display: flex; flex-direction: column; align-items: center; gap: 7px; font-size: 12.5px; text-align: center; }
.app-tile { width: 66px; height: 66px; border-radius: 16px; display: flex; align-items: center; justify-content: center; color: #fff; font-size: 30px; font-weight: 600; box-shadow: inset 0 0 0 .5px rgba(255,255,255,.15); }
.live-card { margin-top: 28px; background: #fff; border-radius: 26px; padding: 16px 18px; }
.live-row { display: flex; align-items: center; gap: 10px; font-size: 16px; }
.live-row b { font-weight: 650; }
.live-icon { width: 30px; height: 30px; border-radius: 9px; background: ${C.ink}; color: ${C.coral}; display: flex; align-items: center; justify-content: center; }
.live-track { height: 6px; border-radius: 3px; background: ${C.fill}; margin: 14px 0 10px; overflow: hidden; }
.live-track i { display: block; height: 100%; background: ${C.coral}; border-radius: 3px; }
`;

function rings() {
  const cx = W / 2;
  const cy = PHONE_TOP + (SCREEN_H + BEZEL * 2) / 2;
  const radii = [520, 660, 800, 940, 1080, 1220, 1360];
  return `<svg class="rings" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${radii
    .map(
      (r, i) =>
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${C.raisedDark}" stroke-width="${i % 2 ? 2 : 3}"/>`,
    )
    .join("")}</svg>`;
}

function slideHtml(slide, index) {
  const rawPath = join(RAW, `${slide.id}.png`);
  const raw = existsSync(rawPath);
  const screen = raw
    ? `<img class="raw" src="${dataUri(rawPath, "image/png")}">`
    : `<div class="pt">${mocks[slide.id]()}</div>`;
  const islandOverlay =
    raw || slide.id !== "06-mini-apps"
      ? `<div class="pt" style="pointer-events:none"><div class="island"></div></div>`
      : "";
  const [first, second] = slide.headline;
  return {
    raw,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>
    ${rings()}
    <div class="eyebrow"><span class="n">0${index + 1}</span>${slide.eyebrow}</div>
    <h1 class="hl">${first}<br>${second}${second.endsWith(".") ? "" : '<span class="stop">.</span>'}</h1>
    <div class="lede"><span>${slide.sub}</span></div>
    <div class="phone"><div class="screen">${screen}${islandOverlay}</div></div>
  </body></html>`,
  };
}

/** Reads width, height and colour type from a PNG's IHDR (2 = RGB, 6 = RGBA). */
function pngInfo(path) {
  const b = readFileSync(path);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), colorType: b[25] };
}

async function render(slide, index, work) {
  const { html, raw } = slideHtml(slide, index);
  const htmlPath = join(work, `${slide.id}.html`);
  const outPath = join(OUT, `${slide.id}.png`);
  writeFileSync(htmlPath, html);
  await run(CHROME, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--default-background-color=1B1A18FF",
    "--virtual-time-budget=3000",
    `--user-data-dir=${join(work, `profile-${slide.id}`)}`,
    `--window-size=${W},${H}`,
    `--screenshot=${outPath}`,
    `file://${htmlPath}`,
  ]);
  const info = pngInfo(outPath);
  if (info.width !== W || info.height !== H || info.colorType !== 2) {
    throw new Error(
      `${slide.id}: got ${info.width}×${info.height} colour type ${info.colorType}, want ${W}×${H} RGB`,
    );
  }
  return `${outPath}  (${raw ? "raw capture" : "mock"})`;
}

if (!existsSync(CHROME)) {
  console.error(`Chrome not found at ${CHROME}. Set CHROME_PATH.`);
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });
mkdirSync(RAW, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "appstore-shots-"));
try {
  const results = await Promise.all(SLIDES.map((slide, i) => render(slide, i, work)));
  for (const line of results) console.log(line);
} finally {
  if (!process.env.KEEP_HTML) rmSync(work, { recursive: true, force: true });
  else console.log(`HTML kept in ${work}`);
}
