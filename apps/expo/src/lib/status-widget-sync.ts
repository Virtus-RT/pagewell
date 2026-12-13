import { Platform } from "react-native";
import { statusWidget } from "../widgets/status/PagewellStatusWidget";
import {
  buildStatusTimeline,
  type StatusInput,
  signedOutTimeline,
  timelineSignature,
} from "../widgets/status/summary";
import { sendTimelineToWatch } from "./watch-sync";

/**
 * Pushes the app's counts into the iOS Home Screen and Lock Screen widgets
 * (`widgets/status`) and the paired Apple Watch (`watch-sync`). The directory snapshot is the one place every count is
 * known, so `publishDirectory` calls this on each load and sign-out clears it.
 *
 * WidgetKit limits how often a widget may reload, so an unchanged timeline is
 * not written again, except as a heartbeat: the timeline hides counts six
 * hours after it was written (they would be a guess), and the heartbeat keeps
 * that moment ahead of an app that is in use.
 */
const HEARTBEAT_MS = 30 * 60 * 1000;

let lastSignature = "";
let lastWrittenAt = 0;

export function syncStatusWidget(directory: StatusInput | null, now = Date.now()): void {
  if (Platform.OS !== "ios") return;
  const entries = directory ? buildStatusTimeline(directory, now) : signedOutTimeline(now);
  const signature = timelineSignature(entries, now);
  if (signature === lastSignature && now - lastWrittenAt < HEARTBEAT_MS) return;
  try {
    statusWidget.updateTimeline(entries);
    sendTimelineToWatch(entries);
    lastSignature = signature;
    lastWrittenAt = now;
  } catch {
    // A widget that cannot refresh must never break the inbox.
  }
}

/** Test seam: forget what was written. */
export function resetStatusWidgetSync(): void {
  lastSignature = "";
  lastWrittenAt = 0;
}
