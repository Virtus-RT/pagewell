import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

let app: typeof import("../app")["app"];
let health: typeof import("../lib/worker-health");
let sqlite: typeof import("../db")["sqlite"];
const stops: Array<() => void> = [];

beforeAll(async () => {
  const { runMigrations } = await import("../db/migrate");
  runMigrations();
  ({ app } = await import("../app"));
  ({ sqlite } = await import("../db"));
  health = await import("../lib/worker-health");
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  health.resetWorkerHealthForTests();
  vi.useRealTimers();
});

async function deep(): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.request("/api/health/deep");
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function startEveryWorker(): Promise<Record<string, () => void>> {
  const { startAlarmWorker } = await import("../lib/alarms");
  const { startOncallEscalationWorker } = await import("../lib/oncall");
  const { startInteractionCallbackWorker } = await import("../lib/interaction-callbacks");
  const started: Record<string, () => void> = {
    alarms: health.monitorWorker("alarms", startAlarmWorker),
    escalations: health.monitorWorker("escalations", startOncallEscalationWorker),
    callbacks: health.monitorWorker("callbacks", startInteractionCallbackWorker),
    askExpiry: health.monitorWorker("askExpiry", () => {
      const timer = setInterval(() => {}, 30_000);
      return () => clearInterval(timer);
    }),
    dbWrite: health.startDbHeartbeat(),
  };
  for (const name of health.MONITORED_WORKERS) {
    started[name] ??= health.monitorWorker(name, () => {
      const timer = setInterval(() => {}, 30_000);
      return () => clearInterval(timer);
    });
  }
  stops.push(...Object.values(started));
  return started;
}

describe("GET /api/health/deep", () => {
  it("is 503 when no worker has started, while /api/health stays 200", async () => {
    expect((await app.request("/api/health")).status).toBe(200);
    const { status, body } = await deep();
    expect(status).toBe(503);
    expect(body.ok).toBe(false);
    expect(Object.keys(body.workers as object).sort()).toEqual(
      [...health.MONITORED_WORKERS].sort(),
    );
  });

  it("stays 200 while every real worker keeps ticking, and writes the heartbeat row", async () => {
    vi.useFakeTimers();
    await startEveryWorker();
    expect((await deep()).status).toBe(200);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const { status, body } = await deep();
    expect(status, JSON.stringify(body)).toBe(200);

    const row = sqlite
      .prepare("select beat_at from health_heartbeat where id = 'server'")
      .get() as {
      beat_at: number;
    };
    expect(Date.now() - row.beat_at).toBeLessThanOrEqual(health.DB_HEARTBEAT_INTERVAL_MS);
  });

  it("turns 503 and names the worker whose timer stopped", async () => {
    vi.useFakeTimers();
    const started = await startEveryWorker();
    started.alarms?.();

    await vi.advanceTimersByTimeAsync(2 * 60_000);
    const { status, body } = await deep();
    expect(status).toBe(503);
    const workers = body.workers as Record<string, { ok: boolean }>;
    expect(workers.alarms?.ok).toBe(false);
    expect(workers.escalations?.ok).toBe(true);
    expect(workers.dbWrite?.ok).toBe(true);
  });

  it("turns 503 when the database stops taking writes", async () => {
    vi.useFakeTimers();
    await startEveryWorker();
    sqlite.exec(`create trigger reject_heartbeat before update on health_heartbeat
      begin select raise(abort, 'disk full'); end`);
    const silence = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      const { status, body } = await deep();
      expect(status).toBe(503);
      expect((body.workers as Record<string, { ok: boolean }>).dbWrite?.ok).toBe(false);
    } finally {
      silence.mockRestore();
      sqlite.exec("drop trigger reject_heartbeat");
    }
  });
});
