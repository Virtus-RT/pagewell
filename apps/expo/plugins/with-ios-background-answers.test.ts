import { describe, expect, it } from "vitest";
import plugin from "./with-ios-background-answers";

const appDelegate = `    reactNativeFactory = factory\n\n    PagewellLiveActivityTokenRegistrar.start()\n`;

describe("with-ios-background-answers", () => {
  it("starts the handler once, however many times prebuild runs", () => {
    const once = plugin.addStartCall(appDelegate);
    expect(once).toContain("PagewellBackgroundAnswers.start()");
    expect(plugin.addStartCall(once)).toBe(once);
  });

  it("fails the prebuild when the AppDelegate has no place for it", () => {
    expect(() => plugin.addStartCall("class AppDelegate {}")).toThrow();
  });
});
