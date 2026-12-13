import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Critical Alerts need an entitlement Apple grants on request, for each App
 * ID. The App Store profile Apple issues for `xyz.pagewell.app` does not carry
 * it (checked 2026-12-13), and a store build that asks for it fails to sign, so
 * the `production` profile in eas.json sets `PAGEWELL_CRITICAL_ALERTS=0`. A
 * build made without the flag leaves the entitlement out and the app never
 * offers the prompt.
 */
const criticalAlerts = process.env.PAGEWELL_CRITICAL_ALERTS === "1";

/**
 * Universal links for invites: `https://pagewell.xyz/join/<code>` opens the app
 * instead of Safari. Needs the Associated Domains capability on the
 * `xyz.pagewell.app` App ID and the site's apple-app-site-association file, so
 * it is off until `PAGEWELL_ASSOCIATED_DOMAINS=1` is set in eas.json. The app
 * accepts those links in every build (the invite page's Smart App Banner
 * hands them over too); this flag only adds the entitlement.
 */
const associatedDomains = process.env.PAGEWELL_ASSOCIATED_DOMAINS === "1";
/**
 * The Apple Watch app and its complication (`targets/watch-*`) are built unless
 * `PAGEWELL_WATCH=0`. They add two bundle IDs (`<app>.watch` and
 * `<app>.watch.complication`) that EAS registers on the first build; the flag
 * is the way to ship without them if that registration or the watch build fails.
 */
const watchApp = process.env.PAGEWELL_WATCH !== "0";
const bundleIdentifier = process.env.PAGEWELL_IOS_BUNDLE_ID?.trim() || "xyz.pagewell.app";
const androidPackage = process.env.PAGEWELL_ANDROID_PACKAGE?.trim() || "xyz.pagewell.app";
/**
 * `google-services.json` is never committed: EAS supplies it as a file secret
 * and points this variable at the downloaded path (`GOOGLE_SERVICES_JSON`).
 * Without it the Android build has no Firebase config and cannot get a push
 * token, but still runs (development builds use Expo Go-style remote push
 * only when configured).
 */
const googleServicesFile = process.env.GOOGLE_SERVICES_JSON?.trim();

export default ({ config: _config }: ConfigContext): ExpoConfig => ({
  name: "Pagewell",
  slug: "pagewell",
  owner: "virtus-rt",
  version: "1.4.2",
  icon: "./assets/icon.png",
  scheme: "pagewell",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  platforms: ["ios", "android"],
  ios: {
    bundleIdentifier,
    ...(process.env.PAGEWELL_IOS_BUILD_NUMBER
      ? { buildNumber: process.env.PAGEWELL_IOS_BUILD_NUMBER }
      : {}),
    // iOS 26 is the minimum: the app is built on the system's Liquid Glass
    // controls. The widget extension reads this value too (it links pods).
    deploymentTarget: "26.0",
    usesAppleSignIn: true,
    ...(associatedDomains
      ? {
          associatedDomains: ["applinks:pagewell.xyz", "applinks:www.pagewell.xyz"],
        }
      : {}),
    icon: "./assets/icon.png",
    supportsTablet: true,
    // Communication Notifications + SiriKit. `aps-environment` is managed by
    // EAS capability sync but included so bare prebuilds get push entitlements.
    entitlements: {
      "aps-environment":
        process.env.EXPO_PUBLIC_APNS_ENVIRONMENT === "production" ? "production" : "development",
      "com.apple.developer.usernotifications.communication": true,
      // Without this, iOS delivers interruptionLevel "time-sensitive" pushes
      // (on-call pages) as ordinary alerts that Focus can silence.
      "com.apple.developer.usernotifications.time-sensitive": true,
      "com.apple.developer.siri": true,
      ...(criticalAlerts ? { "com.apple.developer.usernotifications.critical-alerts": true } : {}),
    },
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      NSUserActivityTypes: ["INSendMessageIntent"],
      // iPhone stays portrait; iPad turns with the device and runs in Split
      // View, Slide Over and Stage Manager, which need every orientation.
      "UISupportedInterfaceOrientations~ipad": [
        "UIInterfaceOrientationPortrait",
        "UIInterfaceOrientationPortraitUpsideDown",
        "UIInterfaceOrientationLandscapeLeft",
        "UIInterfaceOrientationLandscapeRight",
      ],
    },
  },
  android: {
    package: androidPackage,
    ...(process.env.PAGEWELL_ANDROID_VERSION_CODE
      ? { versionCode: Number(process.env.PAGEWELL_ANDROID_VERSION_CODE) }
      : {}),
    // Android 8+ draws a separate foreground layer; the paper background is
    // the same one the iOS icon uses.
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-icon.png",
      backgroundColor: "#FAF9F5",
    },
    ...(googleServicesFile ? { googleServicesFile } : {}),
    // POST_NOTIFICATIONS is Android 13+'s runtime permission; VIBRATE and
    // RECEIVE_BOOT_COMPLETED support high-importance page/alarm channels.
    // USE_FULL_SCREEN_INTENT rings on-call pages and critical alarms over the
    // lock screen (PagewellAlertActivity; Play's alarm use case), and
    // POST_PROMOTED_NOTIFICATIONS lets Live Activities appear as Android 16
    // Live Updates. SCHEDULE_EXACT_ALARM stays out: alarms ring by push.
    permissions: [
      "android.permission.POST_NOTIFICATIONS",
      "android.permission.VIBRATE",
      "android.permission.RECEIVE_BOOT_COMPLETED",
      "android.permission.USE_FULL_SCREEN_INTENT",
      "android.permission.POST_PROMOTED_NOTIFICATIONS",
    ],
    // Invite links: `https://pagewell.xyz/join/<code>` (verified) and the
    // `pagewell://` scheme, the same two entry points the iOS app accepts.
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: [{ scheme: "https", host: "pagewell.xyz", pathPrefix: "/join" }],
        category: ["BROWSABLE", "DEFAULT"],
      },
      {
        action: "VIEW",
        data: [{ scheme: "pagewell" }],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },
  plugins: [
    "./plugins/with-ios-scene-delegate",
    ...(process.env.EXPO_PUBLIC_BACKGROUND_ANSWERS === "1"
      ? ["./plugins/with-ios-background-answers"]
      : []),
    "expo-router",
    "expo-apple-authentication",
    "expo-secure-store",
    [
      "expo-alternate-app-icons",
      [
        {
          name: "Teal",
          ios: "./assets/app-icons/teal.png",
          android: {
            foregroundImage: "./assets/app-icons/teal.png",
            backgroundColor: "#09606B",
          },
        },
        {
          name: "Blue",
          ios: "./assets/app-icons/blue.png",
          android: {
            foregroundImage: "./assets/app-icons/blue.png",
            backgroundColor: "#245493",
          },
        },
        {
          name: "Indigo",
          ios: "./assets/app-icons/indigo.png",
          android: {
            foregroundImage: "./assets/app-icons/indigo.png",
            backgroundColor: "#414781",
          },
        },
        {
          name: "Violet",
          ios: "./assets/app-icons/violet.png",
          android: {
            foregroundImage: "./assets/app-icons/violet.png",
            backgroundColor: "#66437D",
          },
        },
        {
          name: "Rose",
          ios: "./assets/app-icons/rose.png",
          android: {
            foregroundImage: "./assets/app-icons/rose.png",
            backgroundColor: "#84465F",
          },
        },
        {
          name: "Red",
          ios: "./assets/app-icons/red.png",
          android: {
            foregroundImage: "./assets/app-icons/red.png",
            backgroundColor: "#8D403D",
          },
        },
        {
          name: "Orange",
          ios: "./assets/app-icons/orange.png",
          android: {
            foregroundImage: "./assets/app-icons/orange.png",
            backgroundColor: "#925134",
          },
        },
        {
          name: "Gold",
          ios: "./assets/app-icons/gold.png",
          android: {
            foregroundImage: "./assets/app-icons/gold.png",
            backgroundColor: "#80651F",
          },
        },
        {
          name: "Black",
          ios: "./assets/app-icons/black.png",
          android: {
            foregroundImage: "./assets/app-icons/black.png",
            backgroundColor: "#292D2C",
          },
        },
      ],
    ],
    [
      "./plugins/with-expo-notifications",
      {
        enableBackgroundRemoteNotifications: true,
        // Alarm sounds for on-call pages (28 s mono 44.1 kHz ima4, under the 30 s iOS limit).
        sounds: [
          "./assets/sounds/pagewell-page.caf",
          "./assets/sounds/pagewell-beacon.caf",
          "./assets/sounds/pagewell-pager.caf",
          "./assets/sounds/pagewell-sonar.caf",
          "./assets/sounds/pagewell-radar.caf",
          "./assets/sounds/pagewell-klaxon.caf",
          "./assets/sounds/pagewell-chime-rise.caf",
          "./assets/sounds/pagewell-wind-chimes.caf",
        ],
      },
    ],
    "expo-web-browser",
    [
      "./plugins/with-splash-screen",
      {
        backgroundColor: "#FAF9F5",
        dark: { backgroundColor: "#141413" },
      },
    ],
    [
      "expo-build-properties",
      {
        ios: {
          deploymentTarget: "26.0",
        },
      },
    ],
    [
      "expo-widgets",
      {
        bundleIdentifier: `${bundleIdentifier}.widgets`,
        groupIdentifier: `group.${bundleIdentifier}`,
        enablePushNotifications: true,
        frequentUpdates: true,
        // Home Screen and Lock Screen counts (`src/widgets/status`). Same
        // extension and app group as the Live Activity; the name must match
        // `STATUS_WIDGET_NAME` in `src/widgets/status/summary.ts`.
        widgets: [
          {
            name: "PagewellStatus",
            displayName: "Pagewell",
            description:
              "Unread notifications, prompts waiting for you, and whether you are on call.",
            supportedFamilies: [
              "systemSmall",
              "systemMedium",
              "accessoryCircular",
              "accessoryRectangular",
            ],
            contentMarginsDisabled: false,
          },
        ],
      },
    ],
    [
      "@bacons/apple-targets",
      {
        appleTeamId: process.env.APPLE_TEAM_ID || "YG8TW2523B",
        ...(watchApp ? {} : { match: "!(watch-*)" }),
      },
    ],
    "./plugins/with-ios-aps-environment",
    "./plugins/with-android-notifications",
    "./plugins/with-android-widget",
  ],
  extra: {
    /** Read by the app to decide whether to offer the Critical Alerts prompt. */
    criticalAlerts,
    eas: {
      projectId: process.env.EAS_PROJECT_ID || "d37427fb-f462-40a9-b90b-6ff991564e47",
    },
  },
});
