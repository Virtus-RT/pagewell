import { describe, expect, it } from "vitest";
import {
  heartbeatCreateSchema,
  heartbeatUpdateSchema,
  scheduledSendCreateSchema,
  scheduledSendUpdateSchema,
  scheduleRecurrenceSchema,
} from "./index";

describe("heartbeat contracts", () => {
  it("defaults the grace and rejects unknown fields and out-of-range periods", () => {
    expect(heartbeatCreateSchema.parse({ name: " Backup ", periodSeconds: 3600 })).toEqual({
      name: "Backup",
      periodSeconds: 3600,
      graceSeconds: 300,
    });
    expect(heartbeatCreateSchema.safeParse({ name: "x", periodSeconds: 59 }).success).toBe(false);
    expect(
      heartbeatCreateSchema.safeParse({ name: "x", periodSeconds: 3600, extra: 1 }).success,
    ).toBe(false);
    expect(heartbeatUpdateSchema.safeParse({ paused: true }).success).toBe(true);
    expect(heartbeatUpdateSchema.safeParse({ oncall: "bad" }).success).toBe(false);
  });
});

describe("scheduled send contracts", () => {
  const base = { body: "Hi", sendAt: "2026-12-08T09:00:00-05:00" };

  it("requires a timezone offset on sendAt and keeps the notification defaults", () => {
    expect(scheduledSendCreateSchema.parse(base)).toMatchObject({ title: "Pagewell", body: "Hi" });
    expect(
      scheduledSendCreateSchema.safeParse({ ...base, sendAt: "2026-12-08T09:00:00" }).success,
    ).toBe(false);
  });

  it("rejects paging and unknown fields that would be silently dropped", () => {
    expect(scheduledSendCreateSchema.safeParse({ ...base, oncall: "ocg_abcdefgh" }).success).toBe(
      false,
    );
    expect(scheduledSendCreateSchema.safeParse({ ...base, urgency: "high" }).success).toBe(false);
    expect(scheduledSendUpdateSchema.safeParse({ title: "x", bogus: 1 }).success).toBe(false);
  });

  it("validates recurrence, normalizing weekly days into week order", () => {
    expect(
      scheduleRecurrenceSchema.parse({
        kind: "weekly",
        at: "18:30",
        timezone: "Europe/London",
        days: ["thu", "mon", "thu"],
      }),
    ).toMatchObject({ days: ["mon", "thu"] });
    for (const bad of [
      { kind: "interval", everyMinutes: 14 },
      { kind: "interval", everyMinutes: 30 * 24 * 60 + 1 },
      { kind: "daily", at: "24:00", timezone: "UTC" },
      { kind: "daily", at: "09:00", timezone: "Not/AZone" },
      { kind: "weekly", at: "09:00", timezone: "UTC", days: [] },
      { kind: "monthly", at: "09:00", timezone: "UTC" },
    ]) {
      expect(scheduleRecurrenceSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
