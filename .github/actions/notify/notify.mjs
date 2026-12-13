#!/usr/bin/env node
import { appendFileSync } from "node:fs";

const enabledRaw = (process.env.PW_ENABLED ?? "true").trim().toLowerCase();
if (enabledRaw === "false" || enabledRaw === "0" || enabledRaw === "off" || enabledRaw === "no") {
  console.log("[pagewell] Disabled via input/variable; skipping.");
  process.exit(0);
}

const mode = (process.env.PW_MODE || "notify").trim().toLowerCase();
const apiUrl = (process.env.PW_API_URL || "https://pagewell.xyz").replace(/\/+$/, "");
const webhookUrl = (process.env.PW_WEBHOOK_URL || "").trim();
const agentToken = (process.env.PW_AGENT_TOKEN || "").trim();
const repo = process.env.GITHUB_REPOSITORY || "";
const repoName = repo.includes("/") ? repo.split("/")[1] : repo;
const defaultRunUrl =
  process.env.GITHUB_SERVER_URL && repo && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : "";

const title = (process.env.PW_TITLE || process.env.GITHUB_WORKFLOW || "GitHub Actions").trim();
const body = (process.env.PW_BODY || "").trim();
const summary = (process.env.PW_SUMMARY || "").trim();
const project = (process.env.PW_PROJECT || repoName || "github").trim();
const url = (process.env.PW_URL || defaultRunUrl).trim();
const bodyFormat = (process.env.PW_BODY_FORMAT || "markdown").trim();
const idempotencyKey = (process.env.PW_IDEMPOTENCY_KEY || "").trim();

function writeOutput(key, value) {
  const outFile = process.env.GITHUB_OUTPUT;
  if (!outFile || value === undefined || value === null) return;
  const str = String(value).replace(/\r?\n/g, " ");
  appendFileSync(outFile, `${key}=${str}\n`, "utf8");
}

async function apiRequest(method, path, payload, extraHeaders = {}) {
  if (!agentToken) {
    throw new Error(`mode=${mode} requires agent-token (PAGEWELL_AGENT_TOKEN).`);
  }
  const headers = {
    Authorization: `Bearer ${agentToken}`,
    ...extraHeaders,
  };
  if (payload !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (idempotencyKey && method === "POST") {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers,
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(
      `Pagewell API ${method} ${path} failed (${res.status}): ${JSON.stringify(json)}`,
    );
  }
  return json;
}

async function runNotify() {
  if (!webhookUrl) {
    console.log("[pagewell] No webhook-url configured; skipping notification.");
    return;
  }
  const oncall = (process.env.PW_ONCALL || "").trim();
  const urgency = (process.env.PW_URGENCY || "").trim();
  const dedupKey = (process.env.PW_DEDUP_KEY || "").trim();
  const payload = {
    title,
    body: body || `${process.env.GITHUB_WORKFLOW || "Workflow"} finished on ${repo || "repo"}.`,
    project,
    bodyFormat,
    ...(summary ? { summary } : {}),
    ...(url ? { url } : {}),
    ...(oncall ? { oncall } : {}),
    ...(urgency ? { urgency } : {}),
    ...(dedupKey ? { dedupKey } : {}),
  };
  const headers = { "Content-Type": "application/json" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Pagewell webhook failed (${res.status}): ${JSON.stringify(data)}`);
  }
  writeOutput("event-id", data.eventId ?? "");
  console.log(`[pagewell] Notification sent (eventId=${data.eventId ?? "ok"}).`);
}

function parseProgress() {
  const raw = (process.env.PW_PROGRESS || "").trim();
  if (!raw) return undefined;
  const num = Number(raw);
  if (Number.isNaN(num)) return undefined;
  return Math.max(0, Math.min(1, num));
}

async function runActivityStart() {
  if (!agentToken) {
    console.log("[pagewell] No agent-token configured; skipping activity-start.");
    return;
  }
  const progress = parseProgress();
  const status = (process.env.PW_STATUS || "Running").trim().slice(0, 60);
  const style = (process.env.PW_STYLE || "steps").trim();
  const symbol = (process.env.PW_SYMBOL || "build").trim();
  const accentColor = (process.env.PW_ACCENT_COLOR || "#EB5E42").trim();
  const key = (process.env.PW_KEY || "").trim();
  const replace = (process.env.PW_REPLACE || "true").trim().toLowerCase() !== "false";

  const data = await apiRequest("POST", "/api/agent/activities", {
    title: title.slice(0, 80),
    status,
    ...(body ? { detail: body.slice(0, 240) } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(style ? { style } : {}),
    ...(symbol ? { symbol } : {}),
    ...(accentColor ? { accentColor } : {}),
    ...(key ? { key: key.slice(0, 100), replace } : {}),
  });
  const id = data.id ?? data.activity?.id ?? "";
  writeOutput("activity-id", id);
  console.log(`[pagewell] Started Live Activity (id=${id}).`);
}

async function runActivityUpdate() {
  if (!agentToken) {
    console.log("[pagewell] No agent-token configured; skipping activity-update.");
    return;
  }
  const id = (process.env.PW_ACTIVITY_ID || process.env.PW_KEY || "").trim();
  if (!id) throw new Error("activity-update requires activity-id or key.");
  const progress = parseProgress();
  const status = (process.env.PW_STATUS || "Running").trim().slice(0, 60);
  const symbol = (process.env.PW_SYMBOL || "").trim();
  await apiRequest("PATCH", `/api/agent/activities/${encodeURIComponent(id)}`, {
    status,
    ...(body ? { detail: body.slice(0, 240) } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(symbol ? { symbol } : {}),
  });
  writeOutput("activity-id", id);
  console.log(`[pagewell] Updated Live Activity (id=${id}, status=${status}).`);
}

async function runActivityEnd() {
  if (!agentToken) {
    console.log("[pagewell] No agent-token configured; skipping activity-end.");
    return;
  }
  const id = (process.env.PW_ACTIVITY_ID || process.env.PW_KEY || "").trim();
  if (!id) throw new Error("activity-end requires activity-id or key.");
  const status = (process.env.PW_STATUS || "Complete").trim().slice(0, 60);
  const progress = parseProgress();
  const symbol = (process.env.PW_SYMBOL || "success").trim();
  await apiRequest("POST", `/api/agent/activities/${encodeURIComponent(id)}/end`, {
    status,
    ...(body ? { detail: body.slice(0, 240) } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(symbol ? { symbol } : {}),
    dismissAfterSeconds: 300,
  });
  writeOutput("activity-id", id);
  console.log(`[pagewell] Ended Live Activity (id=${id}, status=${status}).`);
}

async function runAsk() {
  const options = (process.env.PW_OPTIONS || "Approve,Deny")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const timeoutSec = Math.max(30, Number(process.env.PW_TIMEOUT_SECONDS || "600") || 600);
  const prompt = (
    body || `Approval requested by ${process.env.GITHUB_WORKFLOW || "GitHub Actions"}.`
  ).slice(0, 500);
  const created = await apiRequest("POST", "/api/agent/asks", {
    title: title.slice(0, 80),
    prompt,
    kind: options.length === 2 ? "choice" : "choice",
    project,
    priority: "now",
    options: options.map((label, i) => ({
      label: label.slice(0, 80),
      ...(i === 0 ? { recommended: true } : {}),
    })),
    ...(url ? { links: [{ title: "GitHub Actions Run", url }] } : {}),
    expiresInSeconds: Math.min(604800, Math.max(120, timeoutSec + 60)),
  });
  const askId = created.id ?? created.ask?.id;
  if (!askId) throw new Error(`Unexpected ask response: ${JSON.stringify(created)}`);
  console.log(`[pagewell] Waiting for approval on ask ${askId} (timeout ${timeoutSec}s)...`);

  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const remainingSec = Math.max(1, Math.min(300, Math.ceil((deadline - Date.now()) / 1000)));
    const waited = await apiRequest(
      "GET",
      `/api/agent/asks/${encodeURIComponent(askId)}/wait?timeoutSeconds=${remainingSec}`,
    );
    const ask = waited.ask ?? waited;
    if (ask.status === "answered" || ask.answer) {
      const answer =
        ask.answer?.options?.[0] ??
        ask.answer?.label ??
        ask.answer?.choice ??
        ask.answer?.text ??
        String(ask.answer ?? "");
      const approved =
        answer.toLowerCase() === (options[0] || "approve").toLowerCase() ||
        answer.toLowerCase() === "approve" ||
        answer.toLowerCase() === "yes";
      writeOutput("answer", answer);
      writeOutput("approved", approved ? "true" : "false");
      console.log(`[pagewell] Ask answered: "${answer}" (approved=${approved}).`);
      if (!approved) {
        process.exit(1);
      }
      return;
    }
    if (ask.status === "expired" || ask.status === "canceled" || ask.status === "dismissed") {
      throw new Error(`Ask ${askId} closed with status=${ask.status}`);
    }
  }
  throw new Error(`Timed out after ${timeoutSec}s waiting for ask ${askId}`);
}

try {
  if (mode === "notify") await runNotify();
  else if (mode === "activity-start") await runActivityStart();
  else if (mode === "activity-update") await runActivityUpdate();
  else if (mode === "activity-end") await runActivityEnd();
  else if (mode === "ask") await runAsk();
  else throw new Error(`Unknown mode "${mode}".`);
} catch (err) {
  console.error(`[pagewell] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
