const path = require("node:path");

// expo-splash-screen restricts its "exports" to the plugin entry point, so the
// platform halves are loaded from the package directory.
const pluginDir = path.join(
  path.dirname(require.resolve("expo-splash-screen/package.json")),
  "plugin",
  "build",
);
const { withAndroidSplashScreen } = require(path.join(pluginDir, "withAndroidSplashScreen"));
const { withIosSplashScreen } = require(path.join(pluginDir, "withIosSplashScreen"));

/**
 * `expo-splash-screen` with an Android-only splash image.
 *
 * The app config sets only `backgroundColor`. Expo writes Android's
 * `windowSplashScreenAnimatedIcon` style pointing at
 * `@drawable/splashscreen_logo` but, with no image, never writes that
 * drawable, so `:app:processDebugResources` fails. Android gets the app icon
 * on the cream ground; iOS keeps exactly what it had (background colour only).
 */
module.exports = function withPagewellSplashScreen(config, props = {}) {
  config = withAndroidSplashScreen(config, {
    ...props,
    image: "./assets/icon.png",
    imageWidth: 120,
  });
  config = withIosSplashScreen(config, props);
  return config;
};
