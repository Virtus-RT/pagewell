import { describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  sent: [] as string[],
  reject: false,
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({
    sendAsync: async (json: string) => {
      native.sent.push(json);
      if (native.reject) throw new Error("watch unavailable");
    },
  }),
}));

import { buildStatusTimeline } from "../widgets/status/summary";
import { sendTimelineToWatch, watchTimelineJson } from "./watch-sync";

const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const entries = buildStatusTimeline(
  {
    unread: 4,
    waiting: 2,
    oncall: {
      shifts: [{ startsAt: "2026-12-13T09:00:00.000Z", endsAt: "2026-12-13T12:00:00.000Z" }],
    },
  },
  NOW,
);

describe("watchTimelineJson", () => {
  it("stamps each entry in epoch milliseconds with the fields the watch draws", () => {
    const decoded = JSON.parse(watchTimelineJson(entries)) as {
      entries: { timestamp: number; props: Record<string, unknown> }[];
    };
    expect(decoded.entries.map((entry) => entry.timestamp)).toEqual(
      entries.map((entry) => entry.date.getTime()),
    );
    expect(decoded.entries[0]?.props).toMatchObject({
      state: "ready",
      unreadText: "4",
      promptsText: "2",
      onCall: true,
      onCallText: "On call",
    });
    expect(decoded.entries[0]?.props.a11y).toEqual(expect.any(String));
  });
});

describe("sendTimelineToWatch", () => {
  it("hands the timeline to the native module", () => {
    native.sent = [];
    sendTimelineToWatch(entries);
    expect(native.sent).toEqual([watchTimelineJson(entries)]);
  });

  it("swallows a native rejection", async () => {
    native.reject = true;
    expect(() => sendTimelineToWatch(entries)).not.toThrow();
    await Promise.resolve();
    native.reject = false;
  });
});
