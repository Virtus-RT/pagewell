import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const eas = JSON.parse(readFileSync(join(__dirname, "..", "eas.json"), "utf8")) as {
  build: Record<string, { env?: Record<string, string> }>;
};

describe("EAS build profiles", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    vi.resetModules();
  });

  it.each(Object.keys(eas.build))("%s builds with the Critical Alerts entitlement", async (name) => {
    process.env = { ...saved, ...eas.build[name]?.env };
    vi.resetModules();
    const { default: appConfig } = await import("../app.config");
    const config = appConfig({ config: {} } as Parameters<typeof appConfig>[0]);
    expect(config.ios?.entitlements?.["com.apple.developer.usernotifications.critical-alerts"]).toBe(true);
    expect(config.extra?.criticalAlerts).toBe(true);
  });
});
