import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  os: "ios",
  updates: [] as unknown[][],
  watchSends: [] as unknown[][],
  fail: false,
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
}));
vi.mock("./watch-sync", () => ({
  sendTimelineToWatch: (entries: unknown[]) => {
    state.watchSends.push(entries);
  },
}));
vi.mock("../widgets/status/PagewellStatusWidget", () => ({
  statusWidget: {
    updateTimeline: (entries: unknown[]) => {
      if (state.fail) throw new Error("native module unavailable");
      state.updates.push(entries);
    },
  },
}));

import { resetStatusWidgetSync, syncStatusWidget } from "./status-widget-sync";

const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const minute = 60 * 1000;
const directory = { unread: 2, waiting: 1, oncall: null };

beforeEach(() => {
  state.os = "ios";
  state.updates = [];
  state.watchSends = [];
  state.fail = false;
  resetStatusWidgetSync();
});

describe("syncStatusWidget", () => {
  it("writes once for an unchanged snapshot", () => {
    syncStatusWidget(directory, NOW);
    syncStatusWidget(directory, NOW + 5 * minute);
    expect(state.updates).toHaveLength(1);
  });

  it("sends the same timeline to the watch", () => {
    syncStatusWidget(directory, NOW);
    expect(state.watchSends).toEqual(state.updates);
  });

  it("writes again when a count changes", () => {
    syncStatusWidget(directory, NOW);
    syncStatusWidget({ ...directory, unread: 3 }, NOW + minute);
    expect(state.updates).toHaveLength(2);
  });

  it("rewrites an unchanged snapshot after the heartbeat so counts do not go stale in use", () => {
    syncStatusWidget(directory, NOW);
    syncStatusWidget(directory, NOW + 31 * minute);
    expect(state.updates).toHaveLength(2);
  });

  it("clears the widget on sign-out", () => {
    syncStatusWidget(directory, NOW);
    syncStatusWidget(null, NOW + minute);
    const cleared = state.updates.at(-1) as { props: { state: string } }[];
    expect(cleared[0]?.props.state).toBe("signedOut");
  });

  it("does nothing off iOS", () => {
    state.os = "android";
    syncStatusWidget(directory, NOW);
    expect(state.updates).toHaveLength(0);
  });

  it("swallows a native failure and retries on the next snapshot", () => {
    state.fail = true;
    expect(() => syncStatusWidget(directory, NOW)).not.toThrow();
    state.fail = false;
    syncStatusWidget(directory, NOW + minute);
    expect(state.updates).toHaveLength(1);
  });
});
