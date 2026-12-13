import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

let server: Server;
let delivery: typeof import("./push-delivery");

beforeAll(async () => {
  // Accepts the request and never answers, like a hung Expo edge.
  server = createServer(() => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.EXPO_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  delivery = await import("./push-delivery");
  (await import("../db/migrate")).runMigrations();
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

it("gives up on a hung Expo request and queues the push for a retry", async () => {
  const started = Date.now();
  const result = await delivery.sendPushMessages([
    { to: "ExponentPushToken[hung]", title: "t", body: "b", ttl: 3600, data: { eventId: "evt" } },
  ]);
  const elapsed = Date.now() - started;
  expect(result).toMatchObject({ accepted: 0, retrying: 1 });
  expect(elapsed).toBeGreaterThanOrEqual(delivery.PUSH_SEND_TIMEOUT_MS - 500);
  expect(elapsed).toBeLessThan(delivery.PUSH_SEND_TIMEOUT_MS + 5_000);
}, 30_000);
