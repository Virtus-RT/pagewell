import type {
  QuietMuteDto,
  QuietMuteKind,
  QuietSettingsDto,
  QuietSettingsUpdateInput,
} from "@pagewell/contracts";
import { formatUpcoming } from "./dates";

/**
 * Pure helpers for the Quiet Controls screens (no React Native imports, so
 * they stay unit-testable). Quiet controls only touch ordinary notifications:
 * they are always stored and in the inbox, and pages, alarms and questions are
 * never quieted.
 */

type SnoozeInput = NonNullable<QuietSettingsUpdateInput["snooze"]>;

export interface SnoozePreset {
  label: string;
  input: SnoozeInput;
}

/** "Until Tomorrow 8:00" is 08:00 on the device's next calendar day, daylight saving included. */
export function snoozePresets(now: Date): SnoozePreset[] {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8, 0, 0, 0);
  return [
    { label: "For 1 Hour", input: { minutes: 60 } },
    { label: "For 4 Hours", input: { minutes: 240 } },
    { label: "Until Tomorrow 8:00", input: { until: tomorrow.toISOString() } },
  ];
}

export interface QuietHoursPreset {
  label: string;
  start: string;
  end: string;
}

export const QUIET_HOURS_PRESETS: readonly QuietHoursPreset[] = [
  { label: "9 PM to 6 AM", start: "21:00", end: "06:00" },
  { label: "10 PM to 7 AM", start: "22:00", end: "07:00" },
  { label: "11 PM to 8 AM", start: "23:00", end: "08:00" },
  { label: "12 AM to 8 AM", start: "00:00", end: "08:00" },
];

export function quietHoursLabel(hours: { start: string; end: string } | null): string {
  if (!hours) return "Off";
  const preset = QUIET_HOURS_PRESETS.find(
    (candidate) => candidate.start === hours.start && candidate.end === hours.end,
  );
  return preset?.label ?? `${hours.start} to ${hours.end}`;
}

/** The device's time zone, which quiet hours follow (daylight saving included). */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export interface MutePreset {
  label: string;
  /** Milliseconds from now, or `null` to mute until it is turned off. */
  forMs: number | null;
}

export const MUTE_PRESETS: readonly MutePreset[] = [
  { label: "For 1 Hour", forMs: 3_600_000 },
  { label: "For 1 Day", forMs: 86_400_000 },
  { label: "Until I Turn It Back On", forMs: null },
];

export function muteUntil(preset: MutePreset, now: Date): string | null {
  return preset.forMs === null ? null : new Date(now.getTime() + preset.forMs).toISOString();
}

export const DIGEST_PRESETS: ReadonlyArray<{ label: string; minutes: number }> = [
  { label: "Every 15 Minutes", minutes: 15 },
  { label: "Every 30 Minutes", minutes: 30 },
  { label: "Every Hour", minutes: 60 },
  { label: "Every 4 Hours", minutes: 240 },
];

export function digestLabel(minutes: number): string {
  return (
    DIGEST_PRESETS.find((preset) => preset.minutes === minutes)?.label ?? `Every ${minutes} Minutes`
  );
}

export function findMute(
  settings: QuietSettingsDto,
  kind: QuietMuteKind,
  targetId: string,
): QuietMuteDto | undefined {
  return settings.mutes.find((mute) => mute.kind === kind && mute.targetId === targetId);
}

/** A mute's state for a row's value: "Muted" or "Until 9:41 AM". */
export function muteValue(mute: QuietMuteDto | undefined): string | undefined {
  if (!mute) return undefined;
  return mute.until ? `Until ${formatUpcoming(mute.until)}` : "Muted";
}

export function snoozeValue(settings: QuietSettingsDto): string {
  return settings.snoozedUntil ? `Until ${formatUpcoming(settings.snoozedUntil)}` : "Off";
}
