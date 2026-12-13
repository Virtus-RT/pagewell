import { describe, expect, it } from "vitest";
import {
  decideQuiet,
  EMPTY_QUIET_SETTINGS,
  inQuietHours,
  type QuietContext,
  type QuietKind,
  type QuietPolicySettings,
} from "./quiet-policy";

const NOW = Date.UTC(2026, 5, 10, 12, 0, 0);
const HOUR = 3_600_000;
const MINUTE = 60_000;

const ordinary: QuietContext = { kind: "notification", serviceId: "svc_1", projectId: "prj_1" };
const settings = (patch: Partial<QuietPolicySettings>): QuietPolicySettings => ({
  ...EMPTY_QUIET_SETTINGS,
  ...patch,
});
const NIGHT = { start: "22:00", end: "07:00", timezone: "America/New_York" };

describe("decideQuiet: nothing configured", () => {
  it("delivers", () => {
    expect(decideQuiet(EMPTY_QUIET_SETTINGS, ordinary, NOW)).toEqual({ action: "deliver" });
  });
});

describe("decideQuiet: mute", () => {
  it("suppresses a muted service", () => {
    const s = settings({ mutes: [{ kind: "service", targetId: "svc_1", until: null }] });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({ action: "suppress", reason: "muted" });
  });

  it("suppresses a muted project", () => {
    const s = settings({ mutes: [{ kind: "project", targetId: "prj_1", until: null }] });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({ action: "suppress", reason: "muted" });
  });

  it("does not match another service or project", () => {
    const s = settings({
      mutes: [
        { kind: "service", targetId: "svc_2", until: null },
        { kind: "project", targetId: "prj_2", until: null },
      ],
    });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({ action: "deliver" });
  });

  it("does not mix up a service id with a project id", () => {
    const s = settings({ mutes: [{ kind: "project", targetId: "svc_1", until: null }] });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({ action: "deliver" });
  });

  it("ignores project mutes for a notification without a project", () => {
    const s = settings({ mutes: [{ kind: "project", targetId: "prj_1", until: null }] });
    expect(decideQuiet(s, { ...ordinary, projectId: null }, NOW)).toEqual({ action: "deliver" });
  });

  it("ignores service mutes for a notification without a service", () => {
    const s = settings({ mutes: [{ kind: "service", targetId: "svc_1", until: null }] });
    expect(decideQuiet(s, { ...ordinary, serviceId: null }, NOW)).toEqual({ action: "deliver" });
  });

  it("mutes until the end time, exclusive", () => {
    const s = settings({ mutes: [{ kind: "service", targetId: "svc_1", until: NOW + HOUR }] });
    expect(decideQuiet(s, ordinary, NOW).action).toBe("suppress");
    expect(decideQuiet(s, ordinary, NOW + HOUR - 1).action).toBe("suppress");
    expect(decideQuiet(s, ordinary, NOW + HOUR).action).toBe("deliver");
  });
});

describe("decideQuiet: snooze", () => {
  it("holds until the snooze ends", () => {
    const s = settings({ snoozedUntil: NOW + HOUR });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({
      action: "hold",
      reason: "snooze",
      releaseAt: NOW + HOUR,
    });
  });

  it("delivers once the snooze has ended", () => {
    const s = settings({ snoozedUntil: NOW + HOUR });
    expect(decideQuiet(s, ordinary, NOW + HOUR - 1).action).toBe("hold");
    expect(decideQuiet(s, ordinary, NOW + HOUR).action).toBe("deliver");
  });

  it("holds notifications with no service or project too", () => {
    const s = settings({ snoozedUntil: NOW + HOUR });
    expect(decideQuiet(s, { ...ordinary, serviceId: null, projectId: null }, NOW).action).toBe(
      "hold",
    );
  });

  it("lets a mute win over a snooze, so muted notifications are never summarised", () => {
    const s = settings({
      snoozedUntil: NOW + HOUR,
      mutes: [{ kind: "service", targetId: "svc_1", until: null }],
    });
    expect(decideQuiet(s, ordinary, NOW).action).toBe("suppress");
  });
});

describe("decideQuiet: digest", () => {
  const digest = { serviceId: "svc_1", intervalMinutes: 30, windowEndsAt: null };

  it("delivers the first notification and opens a window", () => {
    expect(decideQuiet(settings({ digests: [digest] }), ordinary, NOW)).toEqual({
      action: "deliver",
      opensDigestWindow: { serviceId: "svc_1", endsAt: NOW + 30 * MINUTE },
    });
  });

  it("holds until the window closes", () => {
    const s = settings({ digests: [{ ...digest, windowEndsAt: NOW + 10 * MINUTE }] });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({
      action: "hold",
      reason: "digest",
      releaseAt: NOW + 10 * MINUTE,
    });
  });

  it("opens a new window once the old one has closed, at the boundary included", () => {
    const s = settings({ digests: [{ ...digest, windowEndsAt: NOW }] });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({
      action: "deliver",
      opensDigestWindow: { serviceId: "svc_1", endsAt: NOW + 30 * MINUTE },
    });
  });

  it("applies only to the configured service", () => {
    const s = settings({ digests: [{ ...digest, serviceId: "svc_2", windowEndsAt: NOW + HOUR }] });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({ action: "deliver" });
  });

  it("ignores digests for a notification without a service", () => {
    const s = settings({ digests: [{ ...digest, windowEndsAt: NOW + HOUR }] });
    expect(decideQuiet(s, { ...ordinary, serviceId: null }, NOW)).toEqual({ action: "deliver" });
  });

  it("lets a snooze win over a digest", () => {
    const s = settings({
      snoozedUntil: NOW + 2 * HOUR,
      digests: [{ ...digest, windowEndsAt: NOW + 10 * MINUTE }],
    });
    expect(decideQuiet(s, ordinary, NOW)).toEqual({
      action: "hold",
      reason: "snooze",
      releaseAt: NOW + 2 * HOUR,
    });
  });

  it("does not open a window for a muted or snoozed notification", () => {
    const muted = settings({
      mutes: [{ kind: "service", targetId: "svc_1", until: null }],
      digests: [digest],
    });
    expect(decideQuiet(muted, ordinary, NOW)).toEqual({ action: "suppress", reason: "muted" });
    const snoozed = settings({ snoozedUntil: NOW + HOUR, digests: [digest] });
    expect(decideQuiet(snoozed, ordinary, NOW).action).toBe("hold");
  });
});

describe("decideQuiet: quiet hours", () => {
  // 2026-06-10 is EDT (UTC-4): 23:00 local is 03:00Z, 12:00 local is 16:00Z.
  const night = Date.UTC(2026, 5, 11, 3, 0, 0);
  const day = Date.UTC(2026, 5, 10, 16, 0, 0);

  it("softens during the window and delivers outside it", () => {
    const s = settings({ quietHours: NIGHT });
    expect(decideQuiet(s, ordinary, night)).toEqual({ action: "soften", reason: "quiet_hours" });
    expect(decideQuiet(s, ordinary, day)).toEqual({ action: "deliver" });
  });

  it("softens a notification that opens a digest window", () => {
    const s = settings({
      quietHours: NIGHT,
      digests: [{ serviceId: "svc_1", intervalMinutes: 60, windowEndsAt: null }],
    });
    expect(decideQuiet(s, ordinary, night)).toEqual({
      action: "soften",
      reason: "quiet_hours",
      opensDigestWindow: { serviceId: "svc_1", endsAt: night + HOUR },
    });
  });

  it("lets a digest hold win over quiet hours", () => {
    const s = settings({
      quietHours: NIGHT,
      digests: [{ serviceId: "svc_1", intervalMinutes: 60, windowEndsAt: night + HOUR }],
    });
    expect(decideQuiet(s, ordinary, night).action).toBe("hold");
  });
});

describe("inQuietHours", () => {
  it("includes the start and excludes the end of a window that crosses midnight", () => {
    // 22:00 EDT is 02:00Z, 07:00 EDT is 11:00Z.
    const start = Date.UTC(2026, 5, 11, 2, 0, 0);
    const end = Date.UTC(2026, 5, 11, 11, 0, 0);
    expect(inQuietHours(NIGHT, start - 1)).toBe(false);
    expect(inQuietHours(NIGHT, start)).toBe(true);
    expect(inQuietHours(NIGHT, end - 1)).toBe(true);
    expect(inQuietHours(NIGHT, end)).toBe(false);
  });

  it("handles a window inside one day", () => {
    const lunch = { start: "12:00", end: "13:30", timezone: "UTC" };
    expect(inQuietHours(lunch, Date.UTC(2026, 5, 10, 11, 59))).toBe(false);
    expect(inQuietHours(lunch, Date.UTC(2026, 5, 10, 12, 0))).toBe(true);
    expect(inQuietHours(lunch, Date.UTC(2026, 5, 10, 13, 29))).toBe(true);
    expect(inQuietHours(lunch, Date.UTC(2026, 5, 10, 13, 30))).toBe(false);
  });

  it("uses the recipient's time zone, not the server's", () => {
    const rule = { start: "22:00", end: "07:00" };
    const instant = Date.UTC(2026, 5, 10, 23, 0, 0);
    expect(inQuietHours({ ...rule, timezone: "UTC" }, instant)).toBe(true);
    expect(inQuietHours({ ...rule, timezone: "Asia/Tokyo" }, instant)).toBe(false);
    expect(inQuietHours({ ...rule, timezone: "America/Los_Angeles" }, instant)).toBe(false);
  });

  it("follows the spring-forward change: the night of 2026-03-07 to 03-08 is 9 hours", () => {
    // 22:00 EST Mar 7 is 03:00Z. 07:00 EDT Mar 8 is 11:00Z.
    expect(inQuietHours(NIGHT, Date.UTC(2026, 2, 8, 2, 59))).toBe(false);
    expect(inQuietHours(NIGHT, Date.UTC(2026, 2, 8, 3, 0))).toBe(true);
    expect(inQuietHours(NIGHT, Date.UTC(2026, 2, 8, 10, 59))).toBe(true);
    // A fixed UTC-5 offset would still be inside at 11:00Z (06:00 EST); real 07:00 EDT is not.
    expect(inQuietHours(NIGHT, Date.UTC(2026, 2, 8, 11, 0))).toBe(false);
  });

  it("follows the fall-back change: the night of 2026-10-31 to 11-01 is 11 hours", () => {
    // 22:00 EDT Oct 31 is 02:00Z Nov 1. 07:00 EST Nov 1 is 12:00Z.
    expect(inQuietHours(NIGHT, Date.UTC(2026, 10, 1, 1, 59))).toBe(false);
    expect(inQuietHours(NIGHT, Date.UTC(2026, 10, 1, 2, 0))).toBe(true);
    expect(inQuietHours(NIGHT, Date.UTC(2026, 10, 1, 11, 59))).toBe(true);
    expect(inQuietHours(NIGHT, Date.UTC(2026, 10, 1, 12, 0))).toBe(false);
  });

  it("covers the early morning of the window that began the previous local day", () => {
    expect(inQuietHours(NIGHT, Date.UTC(2026, 5, 10, 8, 0))).toBe(true);
    expect(inQuietHours(NIGHT, Date.UTC(2026, 5, 10, 11, 0))).toBe(false);
  });
});

describe("decideQuiet: never quiets what a person or agent is waiting on", () => {
  const everything = settings({
    mutes: [
      { kind: "service", targetId: "svc_1", until: null },
      { kind: "project", targetId: "prj_1", until: null },
    ],
    snoozedUntil: NOW + HOUR,
    quietHours: { start: "00:00", end: "23:59", timezone: "UTC" },
    digests: [{ serviceId: "svc_1", intervalMinutes: 60, windowEndsAt: NOW + HOUR }],
  });

  it.each(["page", "alarm", "prompt"] as QuietKind[])(
    "delivers a %s under every control",
    (kind) => {
      expect(decideQuiet(everything, { ...ordinary, kind }, NOW)).toEqual({ action: "deliver" });
    },
  );

  it("never holds a summary, and does not let a mute or snooze affect it", () => {
    expect(decideQuiet(everything, { ...ordinary, kind: "summary" }, NOW)).toEqual({
      action: "soften",
      reason: "quiet_hours",
    });
    expect(
      decideQuiet(settings({ snoozedUntil: NOW + HOUR }), { ...ordinary, kind: "summary" }, NOW),
    ).toEqual({ action: "deliver" });
  });
});
