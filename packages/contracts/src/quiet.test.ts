import { describe, expect, it } from "vitest";
import { API_TOKEN_SCOPES } from "./index";
import { quietHeldStatusLabel, quietSettingsUpdateSchema } from "./quiet";

describe("quietSettingsUpdateSchema", () => {
  it("accepts each control on its own and together", () => {
    for (const input of [
      { snooze: { minutes: 60 } },
      { snooze: { until: "2026-06-11T08:00:00-04:00" } },
      { snooze: null },
      { quietHours: { start: "22:00", end: "07:00", timezone: "UTC" } },
      { quietHours: null },
      { mute: { kind: "project", targetId: "prj_1" } },
      { mute: { kind: "service", targetId: "svc_1", until: null } },
      { unmute: { kind: "service", targetId: "svc_1" } },
      { digest: { serviceId: "svc_1", intervalMinutes: 30 } },
      { digest: { serviceId: "svc_1", intervalMinutes: null } },
      { snooze: { minutes: 5 }, mute: { kind: "service", targetId: "svc_1" } },
    ]) {
      expect(quietSettingsUpdateSchema.safeParse(input).success, JSON.stringify(input)).toBe(true);
    }
  });

  it.each([
    ["nothing", {}],
    ["a snooze of 0 minutes", { snooze: { minutes: 0 } }],
    ["a snooze over 7 days", { snooze: { minutes: 10_081 } }],
    ["a snooze with both forms", { snooze: { minutes: 5, until: "2026-06-11T08:00:00Z" } }],
    ["24:00", { quietHours: { start: "24:00", end: "07:00", timezone: "UTC" } }],
    ["equal start and end", { quietHours: { start: "07:00", end: "07:00", timezone: "UTC" } }],
    ["muting a page", { mute: { kind: "page", targetId: "x" } }],
    ["muting an alarm", { mute: { kind: "alarm", targetId: "x" } }],
    ["a digest under 5 minutes", { digest: { serviceId: "s", intervalMinutes: 4 } }],
    ["a digest over a day", { digest: { serviceId: "s", intervalMinutes: 1441 } }],
    ["an unknown key", { silenceEverything: true }],
  ])("rejects %s", (_name, input) => {
    expect(quietSettingsUpdateSchema.safeParse(input).success).toBe(false);
  });
});

describe("quietHeldStatusLabel", () => {
  it("labels only the statuses quiet controls set", () => {
    expect(quietHeldStatusLabel("muted")).toContain("Muted");
    expect(quietHeldStatusLabel("snoozed")).toContain("snooze");
    expect(quietHeldStatusLabel("digest")).toContain("digest");
    for (const status of ["accepted", "failed", "constructor", "toString", ""]) {
      expect(quietHeldStatusLabel(status)).toBeNull();
    }
  });
});

describe("scopes", () => {
  it("has separate read and write scopes for quiet controls", () => {
    expect(API_TOKEN_SCOPES).toContain("quiet:read");
    expect(API_TOKEN_SCOPES).toContain("quiet:write");
  });
});
