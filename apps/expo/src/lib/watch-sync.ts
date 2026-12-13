import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";
import type { StatusTimelineEntry } from "../widgets/status/summary";

/**
 * Sends the status widget's timeline to the paired Apple Watch app through the
 * local `modules/pagewell-watch-sync` module (WatchConnectivity). The watch
 * draws the same counts and on-call answer the Home Screen widget shows. The
 * module is absent on Android, in Expo Go and in builds without the watch
 * app, and every failure is swallowed: the watch is a convenience.
 */
interface PagewellWatchSyncModule {
  sendAsync(timelineJson: string): Promise<void>;
}

const native =
  Platform.OS === "ios"
    ? requireOptionalNativeModule<PagewellWatchSyncModule>("PagewellWatchSync")
    : null;

/** The JSON the watch app decodes: entries stamped in epoch milliseconds. */
export function watchTimelineJson(entries: readonly StatusTimelineEntry[]): string {
  return JSON.stringify({
    entries: entries.map((entry) => ({ timestamp: entry.date.getTime(), props: entry.props })),
  });
}

export function sendTimelineToWatch(entries: readonly StatusTimelineEntry[]): void {
  if (!native) return;
  native.sendAsync(watchTimelineJson(entries)).catch(() => undefined);
}
