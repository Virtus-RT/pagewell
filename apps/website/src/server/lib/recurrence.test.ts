import type { ScheduleRecurrence } from "@pagewell/contracts";
import { describe, expect, it } from "vitest";
import { nextSlotAfter } from "./recurrence";

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();

describe("nextSlotAfter", () => {
  it("steps an interval from the first send and skips every missed slot", () => {
    const rule: ScheduleRecurrence = { kind: "interval", everyMinutes: 30 };
    const first = at("2026-09-01T12:10:00Z");
    expect(iso(nextSlotAfter(rule, first, at("2026-09-01T12:00:00Z")))).toBe(
      "2026-09-01T12:10:00.000Z",
    );
    expect(iso(nextSlotAfter(rule, first, first))).toBe("2026-09-01T12:40:00.000Z");
    expect(iso(nextSlotAfter(rule, first, at("2026-09-01T17:11:00Z")))).toBe(
      "2026-09-01T17:40:00.000Z",
    );
  });

  it("keeps a daily local time across the spring-forward change", () => {
    const rule: ScheduleRecurrence = { kind: "daily", at: "09:00", timezone: "America/New_York" };
    const first = at("2026-03-07T14:00:00Z");
    expect(iso(nextSlotAfter(rule, first, first))).toBe("2026-03-08T13:00:00.000Z");
    expect(iso(nextSlotAfter(rule, first, at("2026-03-08T13:00:00Z")))).toBe(
      "2026-03-09T13:00:00.000Z",
    );
  });

  it("keeps a daily local time across the fall-back change", () => {
    const rule: ScheduleRecurrence = { kind: "daily", at: "09:00", timezone: "America/New_York" };
    const first = at("2026-10-31T13:00:00Z");
    expect(iso(nextSlotAfter(rule, first, first))).toBe("2026-11-01T14:00:00.000Z");
  });

  it("fires a skipped local time once, later that day", () => {
    const rule: ScheduleRecurrence = { kind: "daily", at: "02:30", timezone: "America/New_York" };
    const slot = nextSlotAfter(rule, at("2026-03-07T00:00:00Z"), at("2026-03-08T00:00:00Z"));
    expect(iso(slot)).toBe("2026-03-08T07:30:00.000Z");
    expect(iso(nextSlotAfter(rule, slot, slot))).toBe("2026-03-09T06:30:00.000Z");
  });

  it("fires a repeated local time once, at its first occurrence", () => {
    const rule: ScheduleRecurrence = { kind: "daily", at: "01:30", timezone: "America/New_York" };
    const slot = nextSlotAfter(rule, at("2026-10-31T00:00:00Z"), at("2026-11-01T00:00:00Z"));
    expect(iso(slot)).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(nextSlotAfter(rule, slot, slot))).toBe("2026-11-02T06:30:00.000Z");
  });

  it("picks the next listed weekday at the local time, following daylight saving", () => {
    const rule: ScheduleRecurrence = {
      kind: "weekly",
      at: "18:00",
      timezone: "Europe/London",
      days: ["mon", "thu"],
    };
    const first = at("2026-09-02T12:00:00Z");
    const thursday = nextSlotAfter(rule, first, first);
    expect(iso(thursday)).toBe("2026-09-03T17:00:00.000Z");
    expect(iso(nextSlotAfter(rule, first, thursday))).toBe("2026-09-07T17:00:00.000Z");
    expect(iso(nextSlotAfter(rule, first, at("2026-10-26T18:00:00Z")))).toBe(
      "2026-10-29T18:00:00.000Z",
    );
  });

  it("moves a weekly slot across the spring-forward change", () => {
    const rule: ScheduleRecurrence = {
      kind: "weekly",
      at: "09:00",
      timezone: "America/New_York",
      days: ["mon"],
    };
    const first = at("2026-03-02T14:00:00Z");
    expect(iso(nextSlotAfter(rule, first, first))).toBe("2026-03-09T13:00:00.000Z");
  });
});
