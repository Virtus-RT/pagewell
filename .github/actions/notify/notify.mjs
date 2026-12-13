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

function writeOutput(key, value) {
  const outFile = process.env.GITHUB_OUTPUT;
  if (!outFile || value === undefined || value === null) return;
  const str = String(value).replace(/\r?\n/g, " ");
  appendFileSync(outFile, `${key}=${str}\n`, "utf8");
}

async function apiRequest(method, path, payload) {
  if (!agentToken) {
    throw new Error(`mode=${mode} requires agent-token (PAGEWELL_AGENT_TOKEN).`);
  }
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${agentToken}`,
      "Content-Type": "application/json",
    },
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
  const payload = {
    title,
    body: body || `${process.env.GITHUB_WORKFLOW || "Workflow"} finished on ${repo || "repo"}.`,
    project,
    bodyFormat,
    ...(summary ? { summary } : {}),
    ...(url ? { url } : {}),
  };
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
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
  const progress = parseProgress();
  const status = (process.env.PW_STATUS || "running").trim();
  const data = await apiRequest("POST", "/api/agent/activities", {
    title,
    subtitle: body || `${repoName || "CI"} · ${status}`,
    state: status,
    ...(progress !== undefined ? { progress } : {}),
    ...(url ? { url } : {}),
  });
  const id = data.id ?? data.activity?.id ?? "";
  writeOutput("activity-id", id);
  console.log(`[pagewell] Started Live Activity (id=${id}).`);
}

async function runActivityUpdate() {
  const id = (process.env.PW_ACTIVITY_ID || "").trim();
  if (!id) throw new Error("activity-update requires activity-id.");
  const progress = parseProgress();
  const status = (process.env.PW_STATUS || "running").trim();
  await apiRequest("PATCH", `/api/agent/activities/${encodeURIComponent(id)}`, {
    title,
    subtitle: body || status,
    state: status,
    ...(progress !== undefined ? { progress } : {}),
  });
  writeOutput("activity-id", id);
  console.log(`[pagewell] Updated Live Activity (id=${id}, state=${status}).`);
}

async function runActivityEnd() {
  const id = (process.env.PW_ACTIVITY_ID || "").trim();
  if (!id) throw new Error("activity-end requires activity-id.");
  const status = (process.env.PW_STATUS || "done").trim();
  await apiRequest("DELETE", `/api/agent/activities/${encodeURIComponent(id)}`, {
    subtitle: body || status,
    state: status,
  });
  writeOutput("activity-id", id);
  console.log(`[pagewell] Ended Live Activity (id=${id}, state=${status}).`);
}

async function runAsk() {
  const options = (process.env.PW_OPTIONS || "Approve,Deny")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const timeoutSec = Math.max(30, Number(process.env.PW_TIMEOUT_SECONDS || "600") || 600);
  const created = await apiRequest("POST", "/api/agent/asks", {
    question: title,
    context: body || undefined,
    project,
    options: options.map((label) => ({ label })),
    ...(url ? { url } : {}),
  });
  const askId = created.id ?? created.ask?.id;
  if (!askId) throw new Error(`Unexpected ask response: ${JSON.stringify(created)}`);
  console.log(`[pagewell] Waiting for approval on ask ${askId} (timeout ${timeoutSec}s)...`);

  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const current = await apiRequest("GET", `/api/agent/asks/${encodeURIComponent(askId)}`);
    const ask = current.ask ?? current;
    if (ask.status === "answered" || ask.answer) {
      const answer = ask.answer?.label ?? ask.answer?.text ?? String(ask.answer ?? "");
      const approved =
        answer.toLowerCase() === "approve" ||
        (options[0] !== undefined && answer.toLowerCase() === options[0].toLowerCase());
      writeOutput("answer", answer);
      writeOutput("approved", approved ? "true" : "false");
      console.log(`[pagewell] Ask answered: "${answer}" (approved=${approved}).`);
      if (!approved) {
        process.exitCode = 1;
      }
      return;
    }
    if (ask.status === "expired" || ask.status === "cancelled") {
      throw new Error(`Pagewell ask ${askId} ended with status: ${ask.status}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`Timed out waiting for Pagewell ask ${askId} after ${timeoutSec}s.`);
}

try {
  if (mode === "notify") await runNotify();
  else if (mode === "activity-start") await runActivityStart();
  else if (mode === "activity-update") await runActivityUpdate();
  else if (mode === "activity-end") await runActivityEnd();
  else if (mode === "ask") await runAsk();
  else throw new Error(`Unknown Pagewell mode: ${mode}`);
} catch (error) {
  console.error(`[pagewell] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
