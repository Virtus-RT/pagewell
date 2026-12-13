import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("hands Android silent commands to the JS withdrawal task", () => {
  const service = readFileSync(
    join(import.meta.dirname, "android/notifications/PagewellFirebaseMessagingService.kt"),
    "utf8",
  );
  const start = service.indexOf("if (command != null && !hasVisibleAlert) {");
  const end = service.indexOf("super.onMessageReceived(remoteMessage)", start);
  expect(start).toBeGreaterThan(-1);
  expect(service.slice(start, end)).toContain("runTaskManagerTasks(");
});

it("answers natively on Android only when the build turns background answers on", () => {
  const answers = readFileSync(
    join(import.meta.dirname, "android/notifications/PagewellAnswers.kt"),
    "utf8",
  );
  const delegate = answers.slice(
    answers.indexOf("override fun handleNotificationResponse"),
    answers.indexOf("object PagewellAnswers"),
  );
  expect(delegate).toMatch(/backgroundAnswers\(context\)\s*&&\s*PagewellAnswers\.answer\(/);

  const plugin = readFileSync(join(import.meta.dirname, "with-android-notifications.js"), "utf8");
  expect(plugin).toContain('process.env.EXPO_PUBLIC_BACKGROUND_ANSWERS === "1" ? "on" : "off"');
});
