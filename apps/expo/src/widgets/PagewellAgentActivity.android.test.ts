import type { LiveActivityProps } from "@pagewell/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  start: vi.fn((json: string) => (JSON.parse(json) as { activityId: string }).activityId),
  update: vi.fn(async () => true),
  end: vi.fn(async () => undefined),
  getActive: vi.fn((): string[] => []),
}));

vi.mock("expo", () => ({ requireOptionalNativeModule: () => native }));

import PagewellAgentActivity, { dismissAtMs } from "./PagewellAgentActivity.android";

const props: LiveActivityProps = {
  schemaVersion: 1,
  activityId: "act_android",
  title: "Deploy #184",
  status: "Building",
  progress: 0.42,
  updatedAt: "2026-07-25T12:00:00.000Z",
  symbol: "build",
  privacyMode: "standard",
};

describe("PagewellAgentActivity on Android", () => {
  beforeEach(() => {
    for (const fn of Object.values(native)) fn.mockClear();
  });

  it("starts, updates and ends through the native Live Update module", async () => {
    const activity = PagewellAgentActivity.start(props);
    expect(native.start).toHaveBeenCalledWith(JSON.stringify(props));

    const next = { ...props, status: "Testing", progress: 0.8 };
    await activity.update(next);
    expect(native.update).toHaveBeenCalledWith(JSON.stringify(next));

    await activity.end("immediate");
    expect(native.end).toHaveBeenCalledWith("act_android", JSON.stringify(next), null);
    expect(await activity.getPushToken()).toBeNull();
  });

  it("rebuilds instances from the activities still in the tray", () => {
    native.getActive.mockReturnValueOnce([JSON.stringify(props)]);
    expect(PagewellAgentActivity.getInstances()).toHaveLength(1);
  });

  it("maps dismissal policies onto a tray deadline within four hours", () => {
    const now = Date.UTC(2026, 6, 25, 12);
    expect(dismissAtMs("immediate", now)).toBeNull();
    expect(dismissAtMs(undefined, now)).toBe(now + 4 * 3_600_000);
    expect(dismissAtMs({ after: new Date(now + 60_000) }, now)).toBe(now + 60_000);
    expect(dismissAtMs({ after: new Date(now + 9 * 3_600_000) }, now)).toBe(now + 4 * 3_600_000);
  });
});
