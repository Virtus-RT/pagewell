import type { LiveActivityProps } from "@pagewell/contracts";
import type { LiveActivityFactory } from "expo-widgets";

/**
 * Android stand-in for the Live Activity widget.
 *
 * Live Activities (and the SwiftUI/`expo-widgets` layout this module builds)
 * are iOS-only. `src/lib/live-activities.ts` already returns early off iOS,
 * so this module is only imported, never used: the empty factory keeps that
 * import from evaluating `@expo/ui`'s iOS-native views and native widget
 * objects on Android. A follow-up can replace it with an ongoing notification
 * (Android's closest equivalent) and add Android widgets, which are out of
 * scope for this pass.
 */
const PagewellAgentActivity = {
  start: () => {
    throw new Error("Live Activities are iOS-only");
  },
  getInstances: () => [],
} as unknown as LiveActivityFactory<LiveActivityProps>;

export default PagewellAgentActivity;
