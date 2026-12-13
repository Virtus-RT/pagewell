import { afterEach, describe, expect, it, vi } from "vitest";
import easJson from "../eas.json";

const eas: { build: Record<string, { env?: Record<string, string> }> } = easJson;

describe("EAS build profiles", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    vi.resetModules();
  });

  // Apple's App Store profile for xyz.pagewell.app has no Critical Alerts
  // entitlement, so a store build that asks for it fails to sign.
  const withoutCriticalAlerts = new Set(["production"]);

  it.each(Object.keys(eas.build))(
    "%s asks for Critical Alerts only where it can sign",
    async (name) => {
      process.env = { ...saved, ...eas.build[name]?.env };
      vi.resetModules();
      const { default: appConfig } = await import("../app.config");
      const config = appConfig({ config: {} } as Parameters<typeof appConfig>[0]);
      const expected = !withoutCriticalAlerts.has(name);
      expect(
        config.ios?.entitlements?.["com.apple.developer.usernotifications.critical-alerts"] ===
          true,
      ).toBe(expected);
      expect(config.extra?.criticalAlerts).toBe(expected);
    },
  );
});
