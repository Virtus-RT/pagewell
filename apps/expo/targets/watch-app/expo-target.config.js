/**
 * Apple Watch app: one screen with unread notifications, prompts waiting and
 * on-call status. The iPhone sends the same timeline the Home Screen widget
 * uses over WatchConnectivity (`modules/pagewell-watch-sync`); the watch keeps
 * it in the app group so the complication can read it.
 *
 * @type {(config: import('expo/config').ExpoConfig) => import('@bacons/apple-targets').Config}
 */
module.exports = (config) => ({
  type: "watch",
  name: "PagewellWatch",
  displayName: "Pagewell",
  bundleIdentifier: ".watch",
  deploymentTarget: "10.0",
  icon: "../../assets/icon.png",
  entitlements: {
    "com.apple.security.application-groups": [`group.${config.ios?.bundleIdentifier}`],
  },
});
