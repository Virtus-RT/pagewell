import {
  DarkTheme,
  DefaultTheme,
  type NativeStackNavigationOptions,
  type Theme,
} from "expo-router";
import {
  Appearance,
  type ColorValue,
  DynamicColorIOS,
  Platform,
  type TextProps,
  type TextStyle,
  useColorScheme,
} from "react-native";

/**
 * Design tokens for the signed-in app (DESIGN.md 3.1–3.4, 3.12, 5.0).
 * Screens never hard-code colours, sizes or radii; they read them here.
 */

/**
 * Brand hex values (3.2), from Virtus's editorial palette: a cream page and
 * grouped ground with ink as the one action colour (Virtus: "selection and
 * emphasis use ink, not a hue"); in dark mode the ground is ink and the
 * action colour turns to cream. The Virtus coral lives in the icon's dot.
 * Content uses `colors`, which follows the system appearance and Increase
 * Contrast by itself; these plain strings are for APIs that need a string
 * (read them through `usePalette()` so they follow the appearance).
 */
const lightPalette = {
  background: "#FAF9F5",
  groupedBackground: "#F5F0E8",
  cell: "#FFFFFF",
  label: "#141413",
  secondaryLabel: "#696761",
  tertiaryLabel: "#696761",
  /** Non-text UI chrome only (chevrons, trailing glyphs, inactive dots). For `TextInput` `placeholderTextColor`, use `colors.secondaryLabel` or `colors.tertiaryLabel`. */
  placeholder: "#A09D96",
  separator: "#E6DFD8",
  fill: "#EFE9DE",
  fillPressed: "#E8E0D2",
  accent: "#141413",
  accentPressed: "#000000",
  accentSoft: "#E8E0D2",
  danger: "#C93B2C",
  dangerSoft: "#FBEAE7",
  /** Danger text on `dangerSoft`. */
  dangerOnSoft: "#A32A1E",
  warning: "#D48A16",
  /** Warning text on a warning wash. */
  warningOnSoft: "#9A6209",
  warningSoft: "#FBF1DF",
  onAccent: "#FAF9F5",
  /** Code blocks and other inset surfaces on a cell. */
  codeSurface: "#F5F4F0",
  /** Hairline around images and tiles that sit on the page. */
  hairline: "rgba(0, 0, 0, 0.08)",
  /** Toasts stay dark in both appearances (raised off the ink ground in dark). */
  toast: "#141413",
  onToast: "#FAF9F5",
} as const;

type Palette = Record<keyof typeof lightPalette, string>;

/** Dark (warm ink ground, cream ink). Text meets 4.5:1 on `cell`. */
const darkPalette: Palette = {
  background: "#141413",
  groupedBackground: "#0E0E0D",
  cell: "#1F1E1C",
  label: "#F4F2EC",
  secondaryLabel: "#A8A59D",
  tertiaryLabel: "#A8A59D",
  placeholder: "#6E6B65",
  separator: "#34322E",
  fill: "#262522",
  fillPressed: "#302F2B",
  accent: "#F4F2EC",
  accentPressed: "#FFFFFF",
  accentSoft: "#302E2A",
  danger: "#F07062",
  dangerSoft: "#3A1D19",
  dangerOnSoft: "#F58577",
  warning: "#E8A23A",
  warningOnSoft: "#F0B95E",
  warningSoft: "#33270F",
  onAccent: "#141413",
  codeSurface: "#181816",
  hairline: "rgba(255, 255, 255, 0.1)",
  toast: "#33322E",
  onToast: "#F4F2EC",
};

/** Increase Contrast variants, where they differ. */
const increasedLight: Partial<Palette> = {
  label: "#000000",
  secondaryLabel: "#4F4E48",
  tertiaryLabel: "#57564F",
  placeholder: lightPalette.tertiaryLabel,
  separator: "#C9C6BE",
  fill: "#E4E1DA",
  fillPressed: "#D9D6CE",
  danger: "#A32A1E",
};
const increasedDark: Partial<Palette> = {
  label: "#FFFFFF",
  secondaryLabel: "#C9C6BE",
  tertiaryLabel: "#BFBCB4",
  placeholder: darkPalette.tertiaryLabel,
  separator: "#4A4843",
  fill: "#2E2D29",
  fillPressed: "#3A3834",
  danger: "#FF8A7D",
};

export const palettes = { light: lightPalette as Palette, dark: darkPalette } as const;

/** The plain-string palette for the current appearance, for APIs that need a string. */
export function usePalette(): Palette {
  return useColorScheme() === "dark" ? palettes.dark : palettes.light;
}

/**
 * iOS swaps these by itself when the appearance or Increase Contrast changes,
 * without a re-render. Android has no dynamic colours in React Native, so it
 * takes the appearance at launch.
 */
function dynamic(name: keyof Palette): ColorValue {
  const light = lightPalette[name];
  const dark = darkPalette[name];
  if (Platform.OS !== "ios") return Appearance.getColorScheme() === "dark" ? dark : light;
  return DynamicColorIOS({
    light,
    dark,
    highContrastLight: increasedLight[name] ?? light,
    highContrastDark: increasedDark[name] ?? dark,
  });
}

/** Semantic colours (3.2). `placeholder` is for non-text only; input placeholders should use `secondaryLabel` or `tertiaryLabel`. */
export const colors = Object.fromEntries(
  (Object.keys(lightPalette) as (keyof Palette)[]).map((name) => [name, dynamic(name)]),
) as Record<keyof Palette, ColorValue>;

export type ColorName = keyof typeof colors;

/** Spacing scale in points (3.3). */
export const space = {
  xxs: 4,
  xs: 8,
  s: 12,
  m: 16,
  l: 20,
  xl: 24,
  xxl: 32,
  xxxl: 40,
} as const;

/** Layout metrics (3.3). Screen margins come from `useScreenMargin()` in `src/ui/list.tsx`. */
export const metrics = {
  marginCompact: 16,
  marginRegular: 20,
  /** Above a section header. */
  sectionGap: 28,
  /** Header to container, and container to footer. */
  sectionInnerGap: 8,
  rowPaddingHorizontal: 16,
  rowMinHeight: 52,
  rowMinHeightSubtitle: 64,
  /** Leading column for symbols; avatars use their own size. */
  rowSymbolColumn: 32,
  rowAccessoryGap: 12,
  /** Detail screens (notification, page, consent, join, critical alerts) on iPad. */
  readingWidth: 680,
  /**
   * The longest text line in full-width lists on iPad (Inbox): about 88
   * characters per line at 15 pt. Times, badges and answers sit past it, in
   * the trailing column.
   */
  measureWidth: 600,
  /** The Inbox's trailing column on iPad: two 120-pt answer buttons. */
  trailingColumnWidth: 248,
  hitTarget: 44,
  /**
   * At or above this `fontScale` rows stack their value under the label
   * (3.6): the accessibility sizes (AX1 is 1.79 in React Native's scale),
   * as Apple does. xxxLarge (1.35) still lays rows out side by side.
   */
  accessibilityFontScale: 1.6,
  /** xxxLarge and up: for layouts that must check whether text still fits. */
  largeFontScale: 1.35,
} as const;

/** Radii (3.4). Always pair with `borderCurve: "continuous"`. */
export const radius = {
  section: 26,
  /** Anything nested in a section with an inset: `section − inset`. */
  inner: (inset: number) => 26 - inset,
  thumb: 10,
  code: 12,
  icon: (size: number) => size * 0.225,
  /** Buttons, pills, badges. */
  capsule: (height: number) => height / 2,
} as const;

export type TypeRamp = Pick<
  TextStyle,
  "fontFamily" | "fontSize" | "lineHeight" | "fontWeight" | "letterSpacing"
> & {
  dynamicTypeRamp: NonNullable<TextProps["dynamicTypeRamp"]>;
  maxFontSizeMultiplier?: number;
};

/**
 * Type scale (3.1). System font inside the app; Hanken Grotesk (Virtus's
 * sans) only for the `brand*` variants on Sign In and Set Up. Rendered through `Text`
 * (`src/ui/text.tsx`), which applies `dynamicTypeRamp` so text follows
 * Apple's Dynamic Type curve. Named `typography` because `type` is a keyword.
 */
export const typography = {
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: "700", dynamicTypeRamp: "largeTitle" },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: "700", dynamicTypeRamp: "title1" },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: "700", dynamicTypeRamp: "title2" },
  title3: { fontSize: 20, lineHeight: 25, fontWeight: "600", dynamicTypeRamp: "title3" },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: "600", dynamicTypeRamp: "headline" },
  body: { fontSize: 17, lineHeight: 22, fontWeight: "400", dynamicTypeRamp: "body" },
  callout: { fontSize: 16, lineHeight: 21, fontWeight: "400", dynamicTypeRamp: "callout" },
  subheadline: { fontSize: 15, lineHeight: 20, fontWeight: "400", dynamicTypeRamp: "subheadline" },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: "400", dynamicTypeRamp: "footnote" },
  caption1: { fontSize: 12, lineHeight: 16, fontWeight: "400", dynamicTypeRamp: "caption1" },
  caption2: { fontSize: 11, lineHeight: 13, fontWeight: "400", dynamicTypeRamp: "caption2" },
  brandHero: {
    fontFamily: "HankenGrotesk_600SemiBold",
    fontSize: 40,
    lineHeight: 42,
    letterSpacing: -0.4,
    dynamicTypeRamp: "largeTitle",
    maxFontSizeMultiplier: 1.5,
  },
  brandDisplay: {
    fontFamily: "HankenGrotesk_600SemiBold",
    fontSize: 34,
    lineHeight: 38,
    letterSpacing: -0.34,
    dynamicTypeRamp: "largeTitle",
    maxFontSizeMultiplier: 1.6,
  },
  brandMark: {
    fontFamily: "HankenGrotesk_600SemiBold",
    fontSize: 18,
    lineHeight: 22,
    letterSpacing: -0.18,
    dynamicTypeRamp: "headline",
  },
} as const satisfies Record<string, TypeRamp>;

export type TextVariant = keyof typeof typography;

/**
 * React Navigation theme (3.2), one for each appearance. Also gives native
 * tabs the right background, so switching tabs never flashes white, and is
 * the bar tint (`primary`) for every stack and sheet, so bar items follow the
 * appearance without each screen asking for it.
 */
function navigationThemeFor(scheme: "light" | "dark"): Theme {
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const p = palettes[scheme];
  return {
    ...base,
    colors: {
      ...base.colors,
      primary: p.accent,
      background: p.background,
      card: p.cell,
      text: p.label,
      border: p.separator,
      notification: p.danger,
    },
  };
}

const navigationThemes = { light: navigationThemeFor("light"), dark: navigationThemeFor("dark") };

export function useNavigationTheme(): Theme {
  return useColorScheme() === "dark" ? navigationThemes.dark : navigationThemes.light;
}

/**
 * Navigation titles in UIKit's own title fonts, which follow Dynamic Type
 * like Settings' and Mail's. expo-router always sends a title colour and a
 * weight (the theme's), and react-native-screens then sets a fixed 17- and
 * 34-pt font, so titles stayed the same size at AX5. No colour or family
 * and an empty weight reach native as nil and leave the bar's default fonts
 * in place (same size and weight at the default text size; the system's
 * label colour instead of our near-black ink).
 */
const systemTitleStyle: { color?: ColorValue; fontFamily?: string; fontWeight?: "normal" } = {
  color: undefined,
  fontFamily: undefined,
  // Typed as a weight; native reads "" as no weight at all.
  fontWeight: "" as unknown as "normal",
};

/**
 * Every native-stack screen (3.12): transparent header so content scrolls
 * under the glass bar with the system's soft scroll-edge effect, minimal
 * back button, ink bar items (the theme's `primary`). Never add `headerStyle.backgroundColor`,
 * `headerBlurEffect` or `headerShadowVisible`.
 */
export const stackScreenOptions = {
  headerTransparent: true,
  headerBackButtonDisplayMode: "minimal",
  headerTitleStyle: systemTitleStyle,
  headerLargeTitleStyle: systemTitleStyle,
  // The soft edges are explicit: "automatic" drew nothing under the iPad top
  // tab bar (rows ran crisp under the status bar) or above the floating tab
  // bar and pages accessory (rows ran crisp behind them and green buttons
  // tinted the tab bar). Both checked in the simulator.
  scrollEdgeEffects: { top: "soft", bottom: "soft", left: "automatic", right: "automatic" },
  contentStyle: { backgroundColor: colors.background },
} satisfies NativeStackNavigationOptions;

/**
 * Root-level form sheets (3.12, 5.0). Header visibility is fixed here; never
 * toggle it from a screen: react-native-screens remounts the sheet and keeps
 * the header (checked in the simulator). Screens set `title` in-page; the
 * default is none. Never set `sheetCornerRadius`.
 */
export const sheetOptions = {
  presentation: "formSheet",
  headerShown: true,
  title: "",
  headerTransparent: true,
  headerBackButtonDisplayMode: "minimal",
  headerTitleStyle: systemTitleStyle,
  // Same soft edges as stacks. With "automatic" the Reply sheet drew the hard
  // style (opaque band and divider) under its header even at rest, because
  // its list starts under the header, and content ran crisp under bottom
  // toolbars (checked in the simulator).
  scrollEdgeEffects: { top: "soft", bottom: "soft", left: "automatic", right: "automatic" },
  sheetAllowedDetents: [1],
  contentStyle: { backgroundColor: colors.groupedBackground },
} satisfies NativeStackNavigationOptions;
