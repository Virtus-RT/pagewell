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
 *   (`assets/sounds/android/*.ogg`, converted once with afconvert + ffmpeg).
 *
 * The default expo service is removed from the merged manifest because
 * Firebase delivers `MESSAGING_EVENT` to one service; ours inherits every
 * other behavior (token listeners, task manager, JS listeners).
 */
const EXPO_SERVICE = "expo.modules.notifications.service.ExpoFirebaseMessagingService";
const PAGEWELL_SERVICE = ".notifications.PagewellFirebaseMessagingService";
const SOURCE_DIR = path.join(__dirname, "android", "notifications");
const SOUND_DIR = path.join(__dirname, "..", "assets", "sounds", "android");
const KOTLIN_FILES = ["PagewellChannels.kt", "PagewellFirebaseMessagingService.kt"];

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
    const services = (application.service || []).filter(
      (service) => service.$?.["android:name"] !== PAGEWELL_SERVICE,
    );
    services.push(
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
    );
    application.service = services;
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
