const {
  withNotificationsAndroid,
} = require("expo-notifications/plugin/build/withNotificationsAndroid");
const { withNotificationsIOS } = require("expo-notifications/plugin/build/withNotificationsIOS");

/**
 * `expo-notifications` with platform-specific sound handling.
 *
 * The plugin's `sounds` option is shared by both platforms: its Android half
 * copies each file into `res/raw` under a name that must be all lowercase
 * a-z, 0-9 or `_`, so the iOS alarm files (`pagewell-page.caf`, the names the
 * server sends in APNs payloads) fail `expo prebuild -p android`. iOS keeps
 * them; Android gets Ogg Opus copies from `plugins/with-android-notifications`,
 * which also creates the channels that give those sounds their importance.
 */
module.exports = function withPagewellNotifications(config, props = {}) {
  config = withNotificationsAndroid(config, { ...props, sounds: [] });
  config = withNotificationsIOS(config, props);
  return config;
};
