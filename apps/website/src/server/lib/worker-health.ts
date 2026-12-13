import { db } from "../db";
import { healthHeartbeat } from "../db/schema";

/** Every background loop the deep health check expects to be running. */
export const MONITORED_WORKERS = [
  "escalations",
  "alarms",
  "callbacks",
  "askExpiry",
  "quiet",
  "feedbackCallbacks",
  "heartbeats",
  "scheduledSends",
  "pageFallback",
  "pushDelivery",
  "dbWrite",
] as const;
export type WorkerName = (typeof MONITORED_WORKERS)[number];

export const DB_HEARTBEAT_INTERVAL_MS = 60_000;
const MIN_STALE_AFTER_MS = 60_000;

interface WorkerBeat {
  intervalMs: number;
  lastBeatAt: number;
}

const workers = new Map<WorkerName, WorkerBeat>();

function register(name: WorkerName, intervalMs: number, now: number): void {
  workers.set(name, { intervalMs, lastBeatAt: now });
}

function beat(name: WorkerName): void {
  const worker = workers.get(name);
  if (worker) worker.lastBeatAt = Date.now();
}

/**
 * Runs a worker's start function and records a beat each time the interval it
 * creates fires. The worker modules own their timers, so the interval is
 * observed rather than passed in. A beat means the timer fired and the
 * callback returned; a tick that hangs inside its own in-flight guard still
 * beats.
 */
export function monitorWorker<T>(name: WorkerName, start: () => T): T {
  const original = globalThis.setInterval;
  let intervalMs: number | undefined;
  globalThis.setInterval = ((
    handler: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    intervalMs ??= ms ?? 0;
    return original(
      (...callArgs: unknown[]) => {
        handler(...callArgs);
        beat(name);
      },
      ms,
      ...args,
    );
  }) as typeof setInterval;
  try {
    return start();
  } finally {
    globalThis.setInterval = original;
    if (intervalMs === undefined) {
      console.error(`[health] ${name} started no interval, so it reports as not running`);
    } else {
      register(name, intervalMs, Date.now());
    }
  }
}

export function writeDbHeartbeat(): void {
  const beatAt = new Date();
  db.insert(healthHeartbeat)
    .values({ id: "server", beatAt })
    .onConflictDoUpdate({ target: healthHeartbeat.id, set: { beatAt } })
    .run();
  beat("dbWrite");
}

/** Writes the heartbeat row now and every minute; only a committed write counts as a beat. */
export function startDbHeartbeat(): () => void {
  register("dbWrite", DB_HEARTBEAT_INTERVAL_MS, 0);
  const tick = () => {
    try {
      writeDbHeartbeat();
    } catch (error) {
      console.error("[health] Heartbeat write failed", error);
    }
  };
  tick();
  const timer = setInterval(tick, DB_HEARTBEAT_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export interface WorkerStatus {
  ok: boolean;
  lastBeatAgeMs: number | null;
  staleAfterMs: number | null;
}

export interface DeepHealth {
  ok: boolean;
  workers: Record<WorkerName, WorkerStatus>;
}

export function deepHealth(now = Date.now()): DeepHealth {
  const entries = MONITORED_WORKERS.map((name): [WorkerName, WorkerStatus] => {
    const worker = workers.get(name);
    if (!worker) return [name, { ok: false, lastBeatAgeMs: null, staleAfterMs: null }];
    const staleAfterMs = Math.max(3 * worker.intervalMs, MIN_STALE_AFTER_MS);
    const lastBeatAgeMs = now - worker.lastBeatAt;
    return [name, { ok: lastBeatAgeMs <= staleAfterMs, lastBeatAgeMs, staleAfterMs }];
  });
  return {
    ok: entries.every(([, status]) => status.ok),
    workers: Object.fromEntries(entries) as Record<WorkerName, WorkerStatus>,
  };
}

/** Test hook: forget every registered worker. */
export function resetWorkerHealthForTests(): void {
  workers.clear();
}
