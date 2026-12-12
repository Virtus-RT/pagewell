import { Button, Divider, HStack, Text, VStack } from "@expo/ui/swift-ui";
import {
  activityBackgroundTint,
  buttonBorderShape,
  buttonStyle,
  controlSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  padding,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import type { LiveActivityLayout } from "expo-widgets";
import type { PagewellLiveActivityEnvironment, PagewellLiveActivityProps } from "./types";

export function VerdictLiveActivityStyle(
  props: PagewellLiveActivityProps,
  environment: PagewellLiveActivityEnvironment,
  approval: LiveActivityLayout,
): LiveActivityLayout {
  "widget";
  const status = props.privacyMode === "private" ? "In progress" : props.status;
  const detail = props.privacyMode === "private" ? undefined : props.detail;
  const interaction = props.interaction;
  const isPending = interaction?.state === "pending";
  const header = isPending ? "\u201CPagewell\u201D requests approval" : status;
  const prompt = isPending && interaction ? interaction.prompt : detail;
  const previewInteraction = props.labInteractionPreview === true;
  const pagewellInteractionId =
    environment.pagewellInteractionId ??
    (previewInteraction && interaction ? interaction.id : undefined);
  const pagewellInteractionCredential =
    environment.pagewellInteractionCredential ?? (previewInteraction ? "preview" : undefined);
  const pagewellInteractionDeviceId =
    environment.pagewellInteractionDeviceId ?? (previewInteraction ? "lab-device" : undefined);
  const pagewellInteractionDeliveryId =
    environment.pagewellInteractionDeliveryId ?? (previewInteraction ? "lab-delivery" : undefined);
  const canRespond =
    isPending &&
    pagewellInteractionId !== undefined &&
    pagewellInteractionCredential !== undefined &&
    pagewellInteractionDeviceId !== undefined &&
    pagewellInteractionDeliveryId !== undefined;
  const primaryButtonProps = interaction
    ? ({
        target: interaction.primaryAction,
        pagewellInteractionId,
        pagewellInteractionCredential,
        pagewellInteractionDeviceId,
        pagewellInteractionDeliveryId,
        modifiers: [
          buttonStyle("borderedProminent"),
          buttonBorderShape("roundedRectangle", 10),
          controlSize("regular"),
          tint("#0A84FF"),
          frame({ height: 48, maxWidth: Infinity }),
        ],
      } as Parameters<typeof Button>[0] & Record<string, unknown>)
    : undefined;
  const secondaryButtonProps = interaction
    ? ({
        target: interaction.secondaryAction,
        role: "cancel",
        pagewellInteractionId,
        pagewellInteractionCredential,
        pagewellInteractionDeviceId,
        pagewellInteractionDeliveryId,
        modifiers: [
          buttonStyle("bordered"),
          buttonBorderShape("roundedRectangle", 10),
          controlSize("regular"),
          tint("#8E8E93"),
          frame({ height: 48, maxWidth: Infinity }),
        ],
      } as Parameters<typeof Button>[0] & Record<string, unknown>)
    : undefined;
  const actions =
    canRespond && interaction && primaryButtonProps && secondaryButtonProps ? (
      <HStack spacing={9} modifiers={[frame({ maxWidth: Infinity })]}>
        <Button {...primaryButtonProps}>
          <Text
            modifiers={[
              font({ size: 14, weight: "semibold" }),
              foregroundStyle("#FFFFFF"),
              frame({ maxWidth: Infinity }),
            ]}
          >
            {interaction.primaryLabel}
          </Text>
        </Button>
        <Button {...secondaryButtonProps}>
          <Text
            modifiers={[
              font({ size: 14, weight: "semibold" }),
              foregroundStyle("#EBEBF0"),
              frame({ maxWidth: Infinity }),
            ]}
          >
            {interaction.secondaryLabel}
          </Text>
        </Button>
      </HStack>
    ) : null;

  const banner = (
    <VStack
      alignment="center"
      spacing={8}
      modifiers={[padding({ horizontal: 16, vertical: 13 }), activityBackgroundTint("#1C1C1E")]}
    >
      <Text
        modifiers={[
          font({ textStyle: "footnote", weight: "semibold" }),
          foregroundStyle("#FFFFFF"),
        ]}
      >
        {header}
      </Text>
      {prompt ? (
        <Text
          modifiers={[font({ textStyle: "subheadline" }), foregroundStyle("#EBEBF5"), lineLimit(2)]}
        >
          {prompt}
        </Text>
      ) : null}
      {actions ? <Divider /> : null}
      {actions}
    </VStack>
  );

  return {
    banner,
    bannerSmall: approval.bannerSmall,
    compactLeading: approval.compactLeading,
    compactTrailing: approval.compactTrailing,
    minimal: approval.minimal,
    expandedLeading: approval.expandedLeading,
    expandedTrailing: approval.expandedTrailing,
    expandedBottom: approval.expandedBottom,
  };
}
