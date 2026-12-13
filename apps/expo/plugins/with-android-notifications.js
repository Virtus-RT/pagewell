const fs = require("node:fs");
const path = require("node:path");
const {
  AndroidConfig,
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
} = require("expo/config-plugins");

/**
 * Android port of targets/notification-service.
 *
 * `expo prebuild` recreates `android/`, so the FCM service and the alarm
 * sounds are written here instead of into the generated project:
 *
 * - `PagewellFirebaseMessagingService` subclasses expo-notifications'
 *   service and replaces its delegate, which gives page/alarm alerts stable
 *   identifiers (repeat rings replace the tray entry) and the Pagewell
 *   notification channel (importance, alarm sound, DND bypass);
 * - `PagewellChannels` creates those channels on the first push;
 * - the bundled `.caf` alarm sounds are copied to `res/raw` as Ogg Opus
 *   (`assets/sounds/android/*.ogg`, converted once with afconvert + ffmpeg);
 * - `PagewellNotificationsService` replaces expo's notification receiver so
 *   its presentation delegate can add full-screen intents (pages, critical
 *   alarms, shown by `PagewellAlertActivity`) and `MessagingStyle`
 *   conversations (`PagewellConversations`) to expo's notification.
 *
 * The default expo service and receiver are removed from the merged manifest
 * because Firebase delivers `MESSAGING_EVENT` to one service and expo
 * resolves its receiver by action; ours inherit every other behavior (token
 * listeners, task manager, JS listeners). Manifest entries are replaced by
 * name, so a second prebuild without `--clean` changes nothing.
 */
const EXPO_SERVICE = "expo.modules.notifications.service.ExpoFirebaseMessagingService";
const PAGEWELL_SERVICE = ".notifications.PagewellFirebaseMessagingService";
const EXPO_RECEIVER = "expo.modules.notifications.service.NotificationsService";
const PAGEWELL_RECEIVER = ".notifications.PagewellNotificationsService";
const ALERT_ACTIVITY = ".notifications.PagewellAlertActivity";
const API_URL_META_DATA = "xyz.pagewell.API_URL";
const BACKGROUND_ANSWERS_META_DATA = "xyz.pagewell.BACKGROUND_ANSWERS";
const SOURCE_DIR = path.join(__dirname, "android", "notifications");
const SOUND_DIR = path.join(__dirname, "..", "assets", "sounds", "android");
const KOTLIN_FILES = [
  "PagewellAlertActivity.kt",
  "PagewellAnswers.kt",
  "PagewellApi.kt",
  "PagewellChannels.kt",
  "PagewellConversations.kt",
  "PagewellFirebaseMessagingService.kt",
  "PagewellNotificationsService.kt",
  "PagewellPictures.kt",
];

/** Replaces any entries with the given `android:name`s, then appends the new ones. */
function replaceByName(entries, names, additions) {
  return [
    ...(entries || []).filter((entry) => !names.includes(entry.$?.["android:name"])),
    ...additions,
  ];
}

function resourceName(fileName) {
  return fileName.replace(/-/g, "_").replace(/\.ogg$/, "");
}

module.exports = function withAndroidNotifications(config) {
  config = withDangerousMod(config, [
    "android",
    async (config) => {
      const projectRoot = config.modRequest.platformProjectRoot;
      const packageName = config.android?.package || "xyz.pagewell.app";
      const packageDir = path.join(
        projectRoot,
        "app",
        "src",
        "main",
        "java",
        ...packageName.split("."),
        "notifications",
      );
      fs.mkdirSync(packageDir, { recursive: true });
      for (const file of KOTLIN_FILES) {
        fs.copyFileSync(path.join(SOURCE_DIR, file), path.join(packageDir, file));
      }

      const rawDir = path.join(projectRoot, "app", "src", "main", "res", "raw");
      fs.mkdirSync(rawDir, { recursive: true });
      for (const file of fs.readdirSync(SOUND_DIR)) {
        if (!file.endsWith(".ogg")) continue;
        fs.copyFileSync(path.join(SOUND_DIR, file), path.join(rawDir, `${resourceName(file)}.ogg`));
      }
      return config;
    },
  ]);

  config = withAndroidManifest(config, (config) => {
    const manifest = config.modResults;
    manifest.manifest.$ = manifest.manifest.$ || {};
    // `tools:node="remove"` below needs the namespace on the manifest element.
    manifest.manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    application.service = replaceByName(
      application.service,
      [EXPO_SERVICE, PAGEWELL_SERVICE],
      [
        { $: { "android:name": EXPO_SERVICE, "tools:node": "remove" } },
        {
          $: { "android:name": PAGEWELL_SERVICE, "android:exported": "false" },
          "intent-filter": [
            {
              $: { "android:priority": "1" },
              action: [{ $: { "android:name": "com.google.firebase.MESSAGING_EVENT" } }],
            },
          ],
        },
      ],
    );
    // Same intent filter as expo-notifications' own receiver (its manifest).
    application.receiver = replaceByName(
      application.receiver,
      [EXPO_RECEIVER, PAGEWELL_RECEIVER],
      [
        { $: { "android:name": EXPO_RECEIVER, "tools:node": "remove" } },
        {
          $: {
            "android:name": PAGEWELL_RECEIVER,
            "android:enabled": "true",
            "android:exported": "false",
          },
          "intent-filter": [
            {
              $: { "android:priority": "-1" },
              action: [
                "expo.modules.notifications.NOTIFICATION_EVENT",
                "android.intent.action.BOOT_COMPLETED",
                "android.intent.action.REBOOT",
                "android.intent.action.QUICKBOOT_POWERON",
                "com.htc.intent.action.QUICKBOOT_POWERON",
                "android.intent.action.MY_PACKAGE_REPLACED",
              ].map((name) => ({ $: { "android:name": name } })),
            },
          ],
        },
      ],
    );
    application.activity = replaceByName(
      application.activity,
      [ALERT_ACTIVITY],
      [
        {
          $: {
            "android:name": ALERT_ACTIVITY,
            "android:exported": "false",
            "android:excludeFromRecents": "true",
            "android:launchMode": "singleTop",
            "android:showWhenLocked": "true",
            "android:turnScreenOn": "true",
            "android:taskAffinity": "",
            "android:theme": "@android:style/Theme.Material.NoActionBar",
          },
        },
      ],
    );
    // Where the full-screen alert sends Acknowledge / Dismiss (the JS client's API_URL).
    application["meta-data"] = replaceByName(
      application["meta-data"],
      [API_URL_META_DATA, BACKGROUND_ANSWERS_META_DATA],
      [
        {
          $: {
            "android:name": API_URL_META_DATA,
            "android:value": process.env.EXPO_PUBLIC_API_URL || "https://pagewell.xyz",
          },
        },
        {
          // The same build flag that gates background answers in interactions.ts.
          $: {
            "android:name": BACKGROUND_ANSWERS_META_DATA,
            "android:value": process.env.EXPO_PUBLIC_BACKGROUND_ANSWERS === "1" ? "on" : "off",
          },
        },
      ],
    );
    // Allow Android tablets and foldables to rotate freely (Play large-screen
    // guidance) while keeping iOS's portrait phone / all-orientations iPad split.
    const mainActivity = AndroidConfig.Manifest.getMainActivity(manifest);
    if (mainActivity?.$) {
      mainActivity.$["android:screenOrientation"] = "unspecified";
    }
    return config;
  });

  return withAppBuildGradle(config, (config) => {
    // expo-notifications declares firebase-messaging as `implementation`, so
    // the app module cannot see FirebaseMessagingService without its own
    // dependency. The version matches expo-notifications 57.0.9.
    if (!config.modResults.contents.includes("com.google.firebase:firebase-messaging")) {
      config.modResults.contents = config.modResults.contents.replace(
        /^dependencies\s*\{/m,
        'dependencies {\n    implementation("com.google.firebase:firebase-messaging:25.0.1")',
      );
    }
    return config;
  });
};
