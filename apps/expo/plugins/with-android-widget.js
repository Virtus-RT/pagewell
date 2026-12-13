const fs = require("node:fs");
const path = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

/**
 * Android home-screen widget (`PagewellWidgetProvider`), the counterpart of
 * the iOS Lock Screen Live Activity: a running activity's progress, ringing
 * pages, or the unread count, with a tap through to the app.
 *
 * `expo prebuild` recreates `android/`, so the provider and its resources are
 * written here: Kotlin into `java/<package>/widget`, layouts and widget info
 * into `res`, and the receiver into the manifest. Every step overwrites or
 * replaces by name, so a prebuild without `--clean` changes nothing.
 */
const SOURCE_DIR = path.join(__dirname, "android", "widget");
const PROVIDER = ".widget.PagewellWidgetProvider";
const REFRESH_ACTION = "xyz.pagewell.WIDGET_REFRESH";

function copyTree(from, to) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(target, { recursive: true });
      copyTree(source, target);
    } else {
      fs.copyFileSync(source, target);
    }
  }
}

module.exports = function withAndroidWidget(config) {
  config = withDangerousMod(config, [
    "android",
    async (config) => {
      const projectRoot = config.modRequest.platformProjectRoot;
      const packageName = config.android?.package || "xyz.pagewell.app";
      const main = path.join(projectRoot, "app", "src", "main");
      const packageDir = path.join(main, "java", ...packageName.split("."), "widget");
      fs.mkdirSync(packageDir, { recursive: true });
      fs.copyFileSync(
        path.join(SOURCE_DIR, "PagewellWidgetProvider.kt"),
        path.join(packageDir, "PagewellWidgetProvider.kt"),
      );
      copyTree(path.join(SOURCE_DIR, "res"), path.join(main, "res"));
      return config;
    },
  ]);

  return withAndroidManifest(config, (config) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);
    const receivers = (application.receiver || []).filter(
      (receiver) => receiver.$?.["android:name"] !== PROVIDER,
    );
    receivers.push({
      $: { "android:name": PROVIDER, "android:exported": "false", "android:label": "Pagewell" },
      "intent-filter": [
        {
          action: [
            { $: { "android:name": "android.appwidget.action.APPWIDGET_UPDATE" } },
            { $: { "android:name": REFRESH_ACTION } },
          ],
        },
      ],
      "meta-data": [
        {
          $: {
            "android:name": "android.appwidget.provider",
            "android:resource": "@xml/pagewell_widget_info",
          },
        },
      ],
    });
    application.receiver = receivers;
    return config;
  });
};
