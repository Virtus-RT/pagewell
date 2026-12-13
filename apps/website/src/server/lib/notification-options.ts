import type { NotificationPriority } from "@pagewell/contracts";
import type { ExpoPushMessage } from "expo-server-sdk";

/**
 * Android channels for the non-default priorities. Importance is fixed when a
 * channel is created, so each level needs its own; PagewellChannels.kt creates
 * the same ids. An app that predates them falls back to `pagewell-messages`.
 */
export const ANDROID_CHANNEL_MESSAGES_QUIET = "pagewell-messages-quiet";
export const ANDROID_CHANNEL_MESSAGES_URGENT = "pagewell-messages-urgent";

type PriorityDelivery = Pick<ExpoPushMessage, "interruptionLevel" | "sound" | "channelId">;

/**
 * Delivery fields for a sender-chosen priority. Mirrors the mapping asks use
 * in `buildAskPushMessages` (`now` is time-sensitive with a sound, `later` is
 * passive) so the two surfaces stay equal; `soon` and an absent priority add
 * nothing, which keeps the pre-existing push byte for byte.
 */
export function priorityDelivery(priority: NotificationPriority | undefined): PriorityDelivery {
  if (priority === "now") {
    return {
      interruptionLevel: "time-sensitive",
      sound: "default",
      channelId: ANDROID_CHANNEL_MESSAGES_URGENT,
    };
  }
  if (priority === "later") {
    return { interruptionLevel: "passive", channelId: ANDROID_CHANNEL_MESSAGES_QUIET };
  }
  return {};
}
