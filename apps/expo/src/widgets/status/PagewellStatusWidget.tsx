import {
  AccessoryWidgetBackground,
  HStack,
  Image,
  Link,
  Spacer,
  Text,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  containerBackground,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget } from "expo-widgets";
import { type PagewellStatusProps, STATUS_WIDGET_NAME } from "./summary";

/**
 * Home Screen (small, medium) and Lock Screen (circular, rectangular) widget:
 * unread notifications, prompts waiting for an answer, and whether you are on
 * call. It only ever draws the counts in `PagewellStatusProps`, never text from
 * a notification, so nothing private reaches a locked screen.
 *
 * Marked `"widget"`: the function is serialized and evaluated in the widget
 * extension, so it uses no helper or constant from outside itself (see
 * CONTRIBUTING_LIVE_ACTIVITY_TEMPLATES.md). The URLs below are literals for
 * that reason; `summary.ts` tests the same strings.
 */
export function PagewellStatusLayout(
  props: PagewellStatusProps,
  environment: { widgetFamily?: string; colorScheme?: string },
) {
  "widget";
  const accent = "#EB5E42";
  const family = environment.widgetFamily ?? "systemSmall";
  const dark = environment.colorScheme === "dark";
  const paper = dark ? "#141413" : "#FAF9F5";
  const secondaryText = foregroundStyle({ type: "hierarchical", style: "secondary" });
  const state = props.state ?? "signedOut";
  const unreadText = props.unreadText ?? "–";
  const promptsText = props.promptsText ?? "–";
  const onCall = props.onCall === true;
  const onCallText = props.onCallText ?? "Off call";
  const hint =
    state === "signedOut" ? "Open to sign in" : state === "stale" ? "Open to refresh" : "Pagewell";
  const url = props.url ?? "pagewell://inbox";
  const summary = props.a11y ?? "Pagewell. Open the app.";
  const onCallColor = onCall ? accent : "gray";

  if (family === "accessoryCircular") {
    return (
      <ZStack
        modifiers={[
          widgetURL(url),
          containerBackground("clear", "widget"),
          accessibilityElement("combine"),
          accessibilityLabel(summary),
        ]}
      >
        <AccessoryWidgetBackground />
        <VStack spacing={0}>
          <Image systemName={onCall ? "bell.badge.fill" : "tray.fill"} size={11} />
          <Text
            modifiers={[
              font({ size: 20, weight: "bold" }),
              monospacedDigit(),
              lineLimit(1),
              minimumScaleFactor(0.6),
            ]}
          >
            {unreadText}
          </Text>
          <HStack spacing={2}>
            <Image systemName="questionmark.bubble.fill" size={9} />
            <Text modifiers={[font({ size: 11, weight: "semibold" }), monospacedDigit()]}>
              {promptsText}
            </Text>
          </HStack>
        </VStack>
      </ZStack>
    );
  }

  if (family === "accessoryRectangular") {
    return (
      <VStack
        alignment="leading"
        spacing={1}
        modifiers={[
          widgetURL(url),
          containerBackground("clear", "widget"),
          frame({ maxWidth: Infinity, alignment: "leading" }),
          accessibilityElement("combine"),
          accessibilityLabel(summary),
        ]}
      >
        <HStack spacing={5}>
          <Image systemName="tray.fill" size={12} />
          <Text modifiers={[font({ size: 13, weight: "semibold" }), lineLimit(1)]}>
            {`${unreadText} unread`}
          </Text>
        </HStack>
        <HStack spacing={5}>
          <Image systemName="questionmark.bubble.fill" size={12} />
          <Text modifiers={[font({ size: 13, weight: "semibold" }), lineLimit(1)]}>
            {`${promptsText} waiting`}
          </Text>
        </HStack>
        <HStack spacing={5}>
          <Image systemName={onCall ? "bell.badge.fill" : "bell.slash"} size={12} />
          <Text modifiers={[font({ size: 13, weight: "semibold" }), lineLimit(1)]}>
            {onCallText}
          </Text>
        </HStack>
      </VStack>
    );
  }

  if (family === "systemMedium") {
    return (
      <HStack
        spacing={0}
        modifiers={[
          widgetURL(url),
          containerBackground(paper, "widget"),
          accessibilityElement("contain"),
        ]}
      >
        <Link destination="pagewell://inbox">
          <VStack
            spacing={4}
            modifiers={[frame({ maxWidth: Infinity }), accessibilityLabel(props.unreadLabel ?? "")]}
          >
            <Image systemName="tray.fill" size={22} color={accent} />
            <Text
              modifiers={[
                font({ size: 34, weight: "bold" }),
                monospacedDigit(),
                lineLimit(1),
                minimumScaleFactor(0.5),
              ]}
            >
              {unreadText}
            </Text>
            <Text modifiers={[font({ size: 13, weight: "medium" }), secondaryText]}>Unread</Text>
          </VStack>
        </Link>
        <Link destination="pagewell://inbox">
          <VStack
            spacing={4}
            modifiers={[
              frame({ maxWidth: Infinity }),
              accessibilityLabel(props.promptsLabel ?? ""),
            ]}
          >
            <Image systemName="questionmark.bubble.fill" size={22} color={accent} />
            <Text
              modifiers={[
                font({ size: 34, weight: "bold" }),
                monospacedDigit(),
                lineLimit(1),
                minimumScaleFactor(0.5),
              ]}
            >
              {promptsText}
            </Text>
            <Text modifiers={[font({ size: 13, weight: "medium" }), secondaryText]}>Waiting</Text>
          </VStack>
        </Link>
        <Link destination="pagewell://oncall">
          <VStack
            spacing={4}
            modifiers={[frame({ maxWidth: Infinity }), accessibilityLabel(onCallText)]}
          >
            <Image
              systemName={onCall ? "bell.badge.fill" : "bell.slash"}
              size={22}
              color={onCallColor}
            />
            <Text
              modifiers={[
                font({ size: 17, weight: "bold" }),
                lineLimit(1),
                minimumScaleFactor(0.6),
                foregroundStyle(onCall ? accent : "primary"),
              ]}
            >
              {onCallText}
            </Text>
            <Text modifiers={[font({ size: 13, weight: "medium" }), secondaryText, lineLimit(1)]}>
              {hint}
            </Text>
          </VStack>
        </Link>
      </HStack>
    );
  }

  return (
    <VStack
      alignment="leading"
      spacing={4}
      modifiers={[
        widgetURL(url),
        containerBackground(paper, "widget"),
        frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }),
        accessibilityElement("combine"),
        accessibilityLabel(summary),
      ]}
    >
      <Text modifiers={[font({ size: 12, weight: "semibold" }), secondaryText, lineLimit(1)]}>
        {hint}
      </Text>
      <HStack spacing={6}>
        <Image systemName="tray.fill" size={15} color={accent} />
        <Text
          modifiers={[
            font({ size: 24, weight: "bold" }),
            monospacedDigit(),
            lineLimit(1),
            minimumScaleFactor(0.5),
          ]}
        >
          {unreadText}
        </Text>
        <Text modifiers={[font({ size: 13, weight: "medium" }), secondaryText]}>unread</Text>
      </HStack>
      <HStack spacing={6}>
        <Image systemName="questionmark.bubble.fill" size={15} color={accent} />
        <Text
          modifiers={[
            font({ size: 24, weight: "bold" }),
            monospacedDigit(),
            lineLimit(1),
            minimumScaleFactor(0.5),
          ]}
        >
          {promptsText}
        </Text>
        <Text modifiers={[font({ size: 13, weight: "medium" }), secondaryText]}>waiting</Text>
      </HStack>
      <Spacer />
      <HStack spacing={5}>
        <Image
          systemName={onCall ? "bell.badge.fill" : "bell.slash"}
          size={13}
          color={onCallColor}
        />
        <Text
          modifiers={[
            font({ size: 14, weight: "semibold" }),
            foregroundStyle(onCall ? accent : "primary"),
            lineLimit(1),
          ]}
        >
          {onCallText}
        </Text>
      </HStack>
    </VStack>
  );
}

export const statusWidget = createWidget<PagewellStatusProps>(
  STATUS_WIDGET_NAME,
  PagewellStatusLayout,
);
