import type { QuietSettingsDto } from "@pagewell/contracts";
import { describe, expect, it } from "vitest";
import {
  digestLabel,
  findMute,
  MUTE_PRESETS,
  muteUntil,
  muteValue,
  QUIET_HOURS_PRESETS,
  quietHoursLabel,
  snoozePresets,
  snoozeValue,
} from "./quiet";

const settings: QuietSettingsDto = {
  snoozedUntil: null,
  quietHours: null,
  mutes: [
    { id: "qmt_1", kind: "service", targetId: "svc_1", name: "Acme", until: null, createdAt: "x" },
    {
      id: "qmt_2",
      kind: "project",
      targetId: "prj_1",
      name: "Ops",
      until: "2026-06-10T15:00:00.000Z",
      createdAt: "x",
    },
  ],
  digests: [],
};

function tomorrowUntil(now: Date): Date {
  const preset = snoozePresets(now)[2];
  if (!preset || !("until" in preset.input)) throw new Error("missing tomorrow preset");
  return new Date(preset.input.until);
}

describe("snoozePresets", () => {
  it("offers hours and tomorrow at 8:00 on the device's calendar", () => {
    const presets = snoozePresets(new Date(2026, 5, 10, 21, 30));
    expect(presets.map((preset) => preset.label)).toEqual([
      "For 1 Hour",
      "For 4 Hours",
      "Until Tomorrow 8:00",
    ]);
    expect(presets[0]?.input).toEqual({ minutes: 60 });
    const tomorrow = tomorrowUntil(new Date(2026, 5, 10, 21, 30));
    expect([tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate()]).toEqual([
      2026, 5, 11,
    ]);
    expect([tomorrow.getHours(), tomorrow.getMinutes()]).toEqual([8, 0]);
  });

  it("rolls over a month end", () => {
    const until = tomorrowUntil(new Date(2026, 0, 31, 23, 0));
    expect(until.getMonth()).toBe(1);
    expect(until.getDate()).toBe(1);
  });
});

describe("labels", () => {
  it("names quiet hours presets and falls back to the times", () => {
    expect(quietHoursLabel(null)).toBe("Off");
    expect(quietHoursLabel({ start: "22:00", end: "07:00" })).toBe("10 PM to 7 AM");
    expect(quietHoursLabel({ start: "20:30", end: "06:15" })).toBe("20:30 to 06:15");
    expect(new Set(QUIET_HOURS_PRESETS.map((preset) => preset.label)).size).toBe(
      QUIET_HOURS_PRESETS.length,
    );
  });

  it("names digest intervals", () => {
    expect(digestLabel(30)).toBe("Every 30 Minutes");
    expect(digestLabel(45)).toBe("Every 45 Minutes");
  });

  it("computes a mute end from the preset, or none for 'until turned back on'", () => {
    const now = new Date("2026-06-10T12:00:00.000Z");
    expect(muteUntil(MUTE_PRESETS[0] as (typeof MUTE_PRESETS)[number], now)).toBe(
      "2026-06-10T13:00:00.000Z",
    );
    expect(muteUntil(MUTE_PRESETS[2] as (typeof MUTE_PRESETS)[number], now)).toBeNull();
  });

  it("finds a mute and describes it", () => {
    expect(findMute(settings, "service", "svc_1")?.id).toBe("qmt_1");
    expect(findMute(settings, "project", "svc_1")).toBeUndefined();
    expect(muteValue(findMute(settings, "service", "svc_1"))).toBe("Muted");
    expect(muteValue(findMute(settings, "project", "prj_1"))).toMatch(/^Until /);
    expect(muteValue(undefined)).toBeUndefined();
  });

  it("describes the snooze", () => {
    expect(snoozeValue(settings)).toBe("Off");
    expect(snoozeValue({ ...settings, snoozedUntil: "2026-06-10T15:00:00.000Z" })).toMatch(
      /^Until /,
    );
  });
});
