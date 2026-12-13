import type { ScheduleRecurrence, ScheduleWeekday } from "@pagewell/contracts";
import { localDate, zonedTimeToUtc } from "./oncall-schedule";

type LocalDate = ReturnType<typeof localDate>;

const WEEKDAYS_BY_UTC_INDEX: readonly ScheduleWeekday[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
];

function addDays(date: LocalDate, days: number): LocalDate {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

function weekdayOf(date: LocalDate): ScheduleWeekday {
  return WEEKDAYS_BY_UTC_INDEX[
    new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay()
  ] as ScheduleWeekday;
}

/**
 * The first slot of `recurrence` strictly after `afterMs`, as epoch ms.
 * `firstSendMs` anchors an interval. Daily and weekly slots are local
 * wall-clock times, so they stay at the same local time across daylight
 * saving changes; a skipped local time fires later that day, a repeated one
 * fires once, at its first occurrence. Callers pass "now" as `afterMs`, so a
 * slot missed while the server was down is not replayed.
 */
export function nextSlotAfter(
  recurrence: ScheduleRecurrence,
  firstSendMs: number,
  afterMs: number,
): number {
  if (recurrence.kind === "interval") {
    const step = recurrence.everyMinutes * 60_000;
    if (afterMs < firstSendMs) return firstSendMs;
    return firstSendMs + (Math.floor((afterMs - firstSendMs) / step) + 1) * step;
  }

  const today = localDate(afterMs, recurrence.timezone);
  const days = recurrence.kind === "weekly" ? new Set<ScheduleWeekday>(recurrence.days) : null;
  // A week plus one day always contains a matching weekday whose time is still ahead.
  for (let offset = 0; offset <= 8; offset += 1) {
    const date = addDays(today, offset);
    if (days && !days.has(weekdayOf(date))) continue;
    const candidate = zonedTimeToUtc(date, recurrence.at, recurrence.timezone);
    if (candidate > afterMs) return candidate;
  }
  throw new Error("No recurrence slot found");
}
