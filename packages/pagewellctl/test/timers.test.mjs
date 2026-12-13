import assert from "node:assert/strict";
import test from "node:test";
import { execute, parseArgs } from "../src/cli.mjs";

const AGENT_ENV = { PAGEWELL_TOKEN: "pagewell_test", PAGEWELL_API_URL: "https://example.test" };

/** Replaces fetch for one test, recording each request and answering from `respond`. */
async function withMockServer(respond, callback) {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    const request = {
      path: String(url).replace("https://example.test", ""),
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    requests.push(request);
    return respond(request);
  };
  try {
    await callback(requests);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const heartbeat = (extra = {}) => ({
  id: "hb_1",
  name: "Nightly backup",
  status: "waiting",
  periodSeconds: 86_400,
  graceSeconds: 300,
  lastPingAt: null,
  oncallGroupId: null,
  ...extra,
});

test("timer flags only parse for heartbeats and scheduled", () => {
  assert.equal(parseArgs(["scheduled", "create", "x", "--every", "1h"]).options.every, "1h");
  assert.equal(parseArgs(["heartbeats", "create", "x", "--grace", "5m"]).options.grace, "5m");
  assert.throws(() => parseArgs(["notify", "x", "--every", "1h"]), /Unknown option: --every/);
});

test("heartbeats commands build the expected API requests", async () => {
  await withMockServer(
    (req) => {
      if (req.method === "POST" && req.path.endsWith("/rotate")) {
        return Response.json({
          heartbeat: heartbeat(),
          pingUrl: "https://example.test/hooks/ping/hbt_x",
          failUrl: "https://example.test/hooks/ping/hbt_x/fail",
        });
      }
      if (req.method === "POST") {
        return Response.json(
          {
            heartbeat: heartbeat(),
            pingUrl: "https://example.test/hooks/ping/hbt_x",
            failUrl: "https://example.test/hooks/ping/hbt_x/fail",
          },
          { status: 201 },
        );
      }
      if (req.method === "DELETE") return Response.json({ deleted: true });
      if (req.path === "/api/agent/heartbeats") return Response.json({ heartbeats: [heartbeat()] });
      return Response.json({
        heartbeat: heartbeat({ status: req.method === "PATCH" ? "paused" : "up" }),
      });
    },
    async (seen) => {
      const created = await execute(
        [
          "heartbeats",
          "create",
          "Nightly backup",
          "--period",
          "1d",
          "--grace",
          "10m",
          "--oncall",
          "ocg_abcdefgh",
          "--urgency",
          "low",
          "--alert-if-never-pinged",
        ],
        AGENT_ENV,
      );
      assert.match(created.output, /ping: https:\/\/example\.test\/hooks\/ping\/hbt_x/);
      assert.match(created.output, /shown only once/);
      const listed = await execute(["heartbeats", "list"], AGENT_ENV);
      assert.match(listed.output, /hb_1 {2}waiting {2}Nightly backup/);
      await execute(["heartbeats", "get", "hb_1"], AGENT_ENV);
      await execute(["heartbeats", "pause", "hb_1"], AGENT_ENV);
      await execute(["heartbeats", "resume", "hb_1"], AGENT_ENV);
      await execute(
        ["heartbeats", "update", "hb_1", "--period", "2h", "--oncall", "none", "--urgency", "none"],
        AGENT_ENV,
      );
      await execute(["heartbeats", "rotate", "hb_1"], AGENT_ENV);
      const deleted = await execute(["heartbeats", "delete", "hb_1"], AGENT_ENV);
      assert.equal(deleted.output, "Deleted hb_1");

      assert.deepEqual(seen[0], {
        method: "POST",
        path: "/api/agent/heartbeats",
        body: {
          name: "Nightly backup",
          periodSeconds: 86_400,
          graceSeconds: 600,
          oncall: "ocg_abcdefgh",
          urgency: "low",
          alertIfNeverPinged: true,
        },
      });
      assert.deepEqual(seen[3].body, { paused: true });
      assert.deepEqual(seen[4].body, { paused: false });
      assert.deepEqual(seen[5].body, { periodSeconds: 7200, oncall: null, urgency: null });
      assert.equal(seen[6].path, "/api/agent/heartbeats/hb_1/rotate");
      assert.equal(seen[7].method, "DELETE");
    },
  );
  await assert.rejects(execute(["heartbeats", "create", "x"], AGENT_ENV), /requires --period/);
  await assert.rejects(
    execute(["heartbeats", "create", "x", "--period", "30s"], AGENT_ENV),
    /at least 60 seconds/,
  );
  await assert.rejects(execute(["heartbeats", "update", "hb_1"], AGENT_ENV), /at least one field/);
});

test("scheduled commands build the expected API requests", async () => {
  const fixedNow = Date.parse("2026-12-07T12:00:00.000Z");
  const scheduled = (extra = {}) => ({
    id: "sch_1",
    status: "scheduled",
    title: "Stretch",
    sendAt: "2026-12-07T13:30:00.000Z",
    nextRunAt: "2026-12-07T13:30:00.000Z",
    recurrence: null,
    maxRuns: null,
    runCount: 0,
    ...extra,
  });
  await withMockServer(
    (req) => {
      if (req.method === "POST") {
        return Response.json({ scheduledSend: scheduled(), upserted: false }, { status: 201 });
      }
      if (req.method === "GET" && req.path.startsWith("/api/agent/scheduled-sends?")) {
        return Response.json({ scheduledSends: [scheduled()] });
      }
      return Response.json({
        scheduledSend: scheduled({ status: req.method === "DELETE" ? "canceled" : "scheduled" }),
      });
    },
    async (seen) => {
      await execute(
        [
          "scheduled",
          "create",
          "Stand up",
          "--in",
          "1h30m",
          "--title",
          "Stretch",
          "--weekly",
          "09:00",
          "--days",
          "thu,mon",
          "--timezone",
          "Europe/Paris",
          "--max-runs",
          "10",
          "--ends-at",
          "2027-01-01T00:00:00Z",
          "--key",
          "stretch",
          "--project",
          "Health",
        ],
        AGENT_ENV,
        { now: () => fixedNow },
      );
      await execute(
        ["scheduled", "create", "Hourly", "--at", "2026-12-07T15:00:00Z", "--every", "6h"],
        AGENT_ENV,
      );
      await execute(["scheduled", "list", "--status", "history", "--limit", "5"], AGENT_ENV);
      await execute(["scheduled", "get", "sch_1"], AGENT_ENV);
      await execute(["scheduled", "update", "sch_1", "--no-repeat", "--body", "New"], AGENT_ENV);
      const canceled = await execute(["scheduled", "cancel", "sch_1"], AGENT_ENV);
      assert.equal(canceled.output, "Canceled sch_1");

      assert.deepEqual(seen[0], {
        method: "POST",
        path: "/api/agent/scheduled-sends",
        body: {
          body: "Stand up",
          sendAt: "2026-12-07T13:30:00.000Z",
          title: "Stretch",
          project: "Health",
          endsAt: "2027-01-01T00:00:00Z",
          maxRuns: 10,
          recurrence: {
            kind: "weekly",
            at: "09:00",
            timezone: "Europe/Paris",
            days: ["thu", "mon"],
          },
          key: "stretch",
        },
      });
      assert.deepEqual(seen[1].body.recurrence, { kind: "interval", everyMinutes: 360 });
      assert.equal(seen[2].path, "/api/agent/scheduled-sends?status=history&limit=5");
      assert.deepEqual(seen[4].body, { body: "New", recurrence: null });
      assert.equal(seen[5].method, "DELETE");
    },
  );

  const bad = [
    [["scheduled", "create", "x"], /requires --at/],
    [["scheduled", "create", "x", "--in", "1h", "--every", "5m"], /at least 900 seconds/],
    [["scheduled", "create", "x", "--in", "1h", "--daily", "09:00"], /needs --timezone/],
    [
      ["scheduled", "create", "x", "--in", "1h", "--weekly", "09:00", "--timezone", "UTC"],
      /needs --days/,
    ],
    [
      [
        "scheduled",
        "create",
        "x",
        "--in",
        "1h",
        "--daily",
        "09:00",
        "--every",
        "1h",
        "--timezone",
        "UTC",
      ],
      /cannot be used together/,
    ],
    [["scheduled", "update", "sch_1"], /at least one field/],
  ];
  for (const [argv, pattern] of bad) await assert.rejects(execute(argv, AGENT_ENV), pattern);
});
