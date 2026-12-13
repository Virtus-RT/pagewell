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
