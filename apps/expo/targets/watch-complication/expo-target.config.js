/**
 * Watch face complication for the Pagewell watch app. Its bundle identifier
 * must sit under the watch app's (`<app>.watch`).
 *
 * @type {(config: import('expo/config').ExpoConfig) => import('@bacons/apple-targets').Config}
 */
module.exports = (config) => ({
  type: "watch-widget",
  name: "PagewellWatchComplication",
  displayName: "Pagewell",
  bundleIdentifier: ".watch.complication",
  deploymentTarget: "10.0",
  entitlements: {
    "com.apple.security.application-groups": [`group.${config.ios?.bundleIdentifier}`],
  },
});
