/**
 * What the iOS Home Screen and Lock Screen widgets show: three facts, no
 * notification text. `buildStatusTimeline` turns the app's directory snapshot
 * into WidgetKit timeline entries; the widget layout only picks a family and
 * draws these already-worded props (it is serialized to a string and runs in
 * JavaScriptCore, so logic lives here where it can be tested).
 */

export const STATUS_WIDGET_NAME = "PagewellStatus";

/**
 * Counts older than this are hidden: the app is the only thing that updates
 * them, and a number that old would be a guess.
 */
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;
/** How far ahead on-call changes are scheduled into the timeline. */
const TIMELINE_HORIZON_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 12;

export const INBOX_URL = "pagewell://inbox";
export const ONCALL_URL = "pagewell://oncall";

export type StatusWidgetState = "ready" | "stale" | "signedOut";

export interface PagewellStatusProps {
  state: StatusWidgetState;
  unread: number;
  prompts: number;
  onCall: boolean;
  unreadText: string;
  promptsText: string;
  onCallText: string;
  /** Spoken forms of each fact, for the medium widget's separate tap targets. */
  unreadLabel: string;
  promptsLabel: string;
  /** Spoken summary; counts only. */
  a11y: string;
  /** Where a tap on the widget as a whole goes. */
  url: string;
}

export interface StatusTimelineEntry {
  date: Date;
  props: PagewellStatusProps;
}

/** The part of the app's directory snapshot the widget reads. */
export interface StatusInput {
  unread: number;
  /** Needs You prompts and asks; the same count the app icon badge adds to unread. */
  waiting: number;
  oncall: { shifts: readonly { startsAt: string; endsAt: string }[] } | null;
}

interface ShiftWindow {
  start: number;
  end: number;
}

function shiftWindows(input: StatusInput): ShiftWindow[] {
  const windows: ShiftWindow[] = [];
  for (const shift of input.oncall?.shifts ?? []) {
    const start = Date.parse(shift.startsAt);
    const end = Date.parse(shift.endsAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) windows.push({ start, end });
  }
  return windows;
}

function coversAt(windows: readonly ShiftWindow[], at: number): boolean {
  return windows.some((window) => window.start <= at && at < window.end);
}

export function countText(count: number): string {
  return count > 99 ? "99+" : String(Math.max(0, Math.trunc(count)));
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** The screen a tap on the widget as a whole opens: what needs the person most. */
export function primaryUrl(state: StatusWidgetState, prompts: number, onCall: boolean): string {
  if (state === "ready" && prompts === 0 && onCall) return ONCALL_URL;
  return INBOX_URL;
}

export function statusProps(
  state: StatusWidgetState,
  counts: { unread: number; prompts: number },
  onCall: boolean,
): PagewellStatusProps {
  const hidden = state !== "ready";
  const unreadText = hidden ? "–" : countText(counts.unread);
  const promptsText = hidden ? "–" : countText(counts.prompts);
  const onCallText = state === "signedOut" ? "Off call" : onCall ? "On call" : "Off call";
  const unreadLabel = hidden
    ? "Unread notifications unknown"
    : `${counts.unread} ${plural(counts.unread, "unread notification", "unread notifications")}`;
  const promptsLabel = hidden
    ? "Waiting prompts unknown"
    : `${counts.prompts} ${plural(counts.prompts, "prompt", "prompts")} waiting`;
  const a11y =
    state === "signedOut"
      ? "Pagewell. Open the app to sign in."
      : hidden
        ? `Pagewell. ${onCallText}. Open the app to refresh the counts.`
        : `Pagewell. ${unreadLabel}, ${promptsLabel}. ${onCallText}.`;
  return {
    state,
    unread: counts.unread,
    prompts: counts.prompts,
    onCall,
    unreadText,
    promptsText,
    onCallText,
    unreadLabel,
    promptsLabel,
    a11y,
    url: primaryUrl(state, counts.prompts, onCall),
  };
}

/** What the widget shows with nobody signed in: one entry, no counts. */
export function signedOutTimeline(now: number): StatusTimelineEntry[] {
  return [
    { date: new Date(now), props: statusProps("signedOut", { unread: 0, prompts: 0 }, false) },
  ];
}

/**
 * Entries for `now` and for each moment the answer changes without the app:
 * a shift starting or ending, and the counts going stale. WidgetKit shows
 * each entry from its date on.
 */
export function buildStatusTimeline(input: StatusInput, now: number): StatusTimelineEntry[] {
  const counts = { unread: Math.max(0, input.unread), prompts: Math.max(0, input.waiting) };
  const windows = shiftWindows(input);
  const staleAt = now + STALE_AFTER_MS;
  const horizon = now + TIMELINE_HORIZON_MS;

  const moments = new Set<number>([now, staleAt]);
  for (const { start, end } of windows) {
    for (const moment of [start, end]) {
      if (moment > now && moment <= horizon) moments.add(moment);
    }
  }

  const entries: StatusTimelineEntry[] = [];
  for (const moment of [...moments].sort((a, b) => a - b)) {
    const props = statusProps(
      moment >= staleAt ? "stale" : "ready",
      counts,
      coversAt(windows, moment),
    );
    const previous = entries.at(-1);
    if (previous && JSON.stringify(previous.props) === JSON.stringify(props)) continue;
    entries.push({ date: new Date(moment), props });
    if (entries.length === MAX_ENTRIES) break;
  }
  return entries;
}

/**
 * Identity of a timeline apart from when it was built (the first entry and
 * the stale moment both move with `now`), so an unchanged snapshot does not
 * spend one of WidgetKit's reloads.
 */
export function timelineSignature(entries: readonly StatusTimelineEntry[], now: number): string {
  return JSON.stringify(
    entries.map((entry, index) => {
      const at = entry.date.getTime();
      return [index === 0 || at === now + STALE_AFTER_MS ? 0 : at, entry.props];
    }),
  );
}
