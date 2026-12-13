const fs = require("node:fs");
const path = require("node:path");
const {
  IOSConfig,
  withAppDelegate,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");

/**
 * Lock Screen answers on iOS (Approve, Deny, Reply, Acknowledge, alarm
 * Dismiss and Snooze) that do not open the app. With the scene delegate shim
 * React Native starts only when a scene connects, so a launch for a
 * background action has no JavaScript; `ios/PagewellBackgroundAnswers.swift`
 * sends the answer itself and hands anything it cannot send to
 * `src/lib/interactions.ts`. It needs the API address, so that goes in
 * Info.plist.
 */
const SWIFT_FILE = "PagewellBackgroundAnswers.swift";
const START_CALL = "PagewellBackgroundAnswers.start()";
const ANCHOR = "    reactNativeFactory = factory\n";

/** Adds the start call to the AppDelegate source once, right after the factory is kept. */
function addStartCall(contents) {
  if (contents.includes(START_CALL)) return contents;
  if (!contents.includes(ANCHOR)) {
    throw new Error("AppDelegate no longer keeps `reactNativeFactory = factory`");
  }
  return contents.replace(ANCHOR, `${ANCHOR}\n    ${START_CALL}\n`);
}

function withIosBackgroundAnswers(config) {
  config = withAppDelegate(config, (mod) => {
    if (mod.modResults.language !== "swift") {
      throw new Error("The background answers plugin requires a Swift AppDelegate");
    }
    mod.modResults.contents = addStartCall(mod.modResults.contents);
    return mod;
  });

  config = withInfoPlist(config, (mod) => {
    mod.modResults.PagewellApiUrl = process.env.EXPO_PUBLIC_API_URL || "https://pagewell.xyz";
    return mod;
  });

  return withXcodeProject(config, (mod) => {
    const projectName = IOSConfig.XcodeUtils.getProjectName(mod.modRequest.projectRoot);
    const filePath = path.join(projectName, SWIFT_FILE);
    const absolutePath = path.join(mod.modRequest.platformProjectRoot, filePath);
    fs.copyFileSync(path.join(__dirname, "ios", SWIFT_FILE), absolutePath);
    if (!mod.modResults.hasFile(filePath)) {
      mod.modResults = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath: filePath,
        groupName: projectName,
        project: mod.modResults,
      });
    }
    return mod;
  });
}

module.exports = withIosBackgroundAnswers;
module.exports.addStartCall = addStartCall;
