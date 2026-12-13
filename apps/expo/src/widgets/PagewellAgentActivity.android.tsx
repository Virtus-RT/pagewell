import type { LiveActivityProps } from "@pagewell/contracts";
import { requireOptionalNativeModule } from "expo";
import type { LiveActivity, LiveActivityDismissalPolicy, LiveActivityFactory } from "expo-widgets";

/**
 * Android stand-in for the Live Activity widget, with the same API as the iOS
 * `createLiveActivity` factory (`start`, `getInstances`, and an instance's
 * `update` / `end`). Each activity renders natively as an Android 16 Live
 * Update (an ongoing progress notification on older releases) through the
 * local `PagewellLiveUpdates` module, the same renderer that shows server
 * pushes. Android has no per-activity push tokens: server updates arrive as
 * FCM data pushes addressed to the device, so the token methods are inert.
 */
interface PagewellLiveUpdatesModule {
  start(propsJson: string): string;
  update(propsJson: string): Promise<boolean>;
  end(activityId: string, propsJson: string | null, dismissAtMs: number | null): Promise<void>;
  getActive(): string[];
}

const native = requireOptionalNativeModule<PagewellLiveUpdatesModule>("PagewellLiveUpdates");

/** iOS keeps an ended activity on the Lock Screen for up to four hours by default. */
const DEFAULT_DISMISS_MS = 4 * 60 * 60 * 1000;

export function dismissAtMs(
  policy: LiveActivityDismissalPolicy | undefined,
  now: number,
): number | null {
  if (policy === "immediate") return null;
  if (policy && typeof policy === "object" && policy.after instanceof Date) {
    return Math.min(policy.after.getTime(), now + DEFAULT_DISMISS_MS);
  }
  return now + DEFAULT_DISMISS_MS;
}

function requireNative(): PagewellLiveUpdatesModule {
  if (!native) throw new Error("Live Updates are unavailable in this build");
  return native;
}

class AndroidLiveActivity {
  constructor(private props: LiveActivityProps) {}

  async update(props: LiveActivityProps): Promise<void> {
    this.props = props;
    await requireNative().update(JSON.stringify(props));
  }

  async end(
    dismissalPolicy?: LiveActivityDismissalPolicy,
    props?: LiveActivityProps,
  ): Promise<void> {
    if (props) this.props = props;
    await requireNative().end(
      this.props.activityId,
      JSON.stringify(this.props),
      dismissAtMs(dismissalPolicy, Date.now()),
    );
  }

  async getPushToken(): Promise<string | null> {
    return null;
  }

  addPushTokenListener(): { remove(): void } {
    return { remove() {} };
  }
}

function asLiveActivity(activity: AndroidLiveActivity): LiveActivity<LiveActivityProps> {
  return activity as unknown as LiveActivity<LiveActivityProps>;
}

const PagewellAgentActivity = {
  start(props: LiveActivityProps): LiveActivity<LiveActivityProps> {
    requireNative().start(JSON.stringify(props));
    return asLiveActivity(new AndroidLiveActivity(props));
  },
  getInstances(): LiveActivity<LiveActivityProps>[] {
    if (!native) return [];
    return native
      .getActive()
      .map((json) =>
        asLiveActivity(new AndroidLiveActivity(JSON.parse(json) as LiveActivityProps)),
      );
  },
} as unknown as LiveActivityFactory<LiveActivityProps>;

export default PagewellAgentActivity;
