import type { LiveActivityProps } from "@pagewell/contracts";
import type { LiveActivityEnvironment } from "expo-widgets";

export type PagewellLiveActivityProps = LiveActivityProps & {
  labInteractionPreview?: boolean;
};

export type PagewellLiveActivityEnvironment = LiveActivityEnvironment & {
  pagewellInteractionId?: string;
  pagewellInteractionCredential?: string;
  pagewellInteractionDeviceId?: string;
  pagewellInteractionDeliveryId?: string;
};
