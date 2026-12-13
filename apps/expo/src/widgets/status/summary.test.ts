import { describe, expect, it } from "vitest";
import {
  buildStatusTimeline,
  countText,
  INBOX_URL,
  ONCALL_URL,
  primaryUrl,
  STALE_AFTER_MS,
  signedOutTimeline,
  statusProps,
  timelineSignature,
} from "./summary";

const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const hour = 60 * 60 * 1000;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

describe("countText", () => {
  it("caps at 99+ and never goes negative", () => {
    expect([0, 7, 99, 100, 4000, -3].map(countText)).toEqual(["0", "7", "99", "99+", "99+", "0"]);
  });
});

describe("statusProps", () => {
  it("words the three facts and speaks counts only", () => {
    const props = statusProps("ready", { unread: 3, prompts: 1 }, true);
    expect(props).toMatchObject({
      unreadText: "3",
      promptsText: "1",
      onCallText: "On call",
      a11y: "Pagewell. 3 unread notifications, 1 prompt waiting. On call.",
    });
  });

  it("uses the singular for one unread notification", () => {
    expect(statusProps("ready", { unread: 1, prompts: 2 }, false).a11y).toBe(
      "Pagewell. 1 unread notification, 2 prompts waiting. Off call.",
    );
  });

  it("hides counts when stale and keeps the on-call answer", () => {
    const props = statusProps("stale", { unread: 9, prompts: 4 }, true);
    expect(props.unreadText).toBe("–");
    expect(props.promptsText).toBe("–");
    expect(props.onCallText).toBe("On call");
    expect(props.a11y).not.toMatch(/\d/);
  });

  it("says to sign in when nobody is signed in", () => {
    const [entry] = signedOutTimeline(NOW);
    expect(entry?.props.state).toBe("signedOut");
    expect(entry?.props.onCallText).toBe("Off call");
    expect(entry?.props.a11y).toContain("sign in");
  });
});

describe("primaryUrl", () => {
  it.each([
    ["ready", 2, true, INBOX_URL],
    ["ready", 0, true, ONCALL_URL],
    ["ready", 0, false, INBOX_URL],
    ["stale", 0, true, INBOX_URL],
    ["signedOut", 0, false, INBOX_URL],
  ] as const)("%s with %i prompts, on call %s opens %s", (state, prompts, onCall, url) => {
    expect(primaryUrl(state, prompts, onCall)).toBe(url);
  });
});

describe("buildStatusTimeline", () => {
  it("starts at now and goes stale after six hours", () => {
    const entries = buildStatusTimeline({ unread: 2, waiting: 1, oncall: null }, NOW);
    expect(entries.map((entry) => [entry.date.getTime(), entry.props.state])).toEqual([
      [NOW, "ready"],
      [NOW + STALE_AFTER_MS, "stale"],
    ]);
    expect(entries[0]?.props).toMatchObject({ unread: 2, prompts: 1, onCall: false });
  });

  it("flips on call when a shift starts and ends", () => {
    const entries = buildStatusTimeline(
      {
        unread: 0,
        waiting: 0,
        oncall: { shifts: [{ startsAt: iso(hour), endsAt: iso(3 * hour) }] },
      },
      NOW,
    );
    expect(entries.map((entry) => [entry.date.getTime() - NOW, entry.props.onCall])).toEqual([
      [0, false],
      [hour, true],
      [3 * hour, false],
      [STALE_AFTER_MS, false],
    ]);
  });

  it("is on call now inside a running shift and stays on call across back-to-back shifts", () => {
    const entries = buildStatusTimeline(
      {
        unread: 1,
        waiting: 0,
        oncall: {
          shifts: [
            { startsAt: iso(-hour), endsAt: iso(hour) },
            { startsAt: iso(hour), endsAt: iso(2 * hour) },
          ],
        },
      },
      NOW,
    );
    expect(entries[0]?.props.onCall).toBe(true);
    expect(entries.map((entry) => entry.props.onCall)).toEqual([true, false, false]);
  });

  it("keeps the on-call flip after counts go stale", () => {
    const entries = buildStatusTimeline(
      {
        unread: 5,
        waiting: 5,
        oncall: { shifts: [{ startsAt: iso(7 * hour), endsAt: iso(9 * hour) }] },
      },
      NOW,
    );
    const afterStale = entries.filter((entry) => entry.date.getTime() >= NOW + STALE_AFTER_MS);
    expect(afterStale.map((entry) => [entry.props.state, entry.props.onCall])).toEqual([
      ["stale", false],
      ["stale", true],
      ["stale", false],
    ]);
  });

  it("ignores shifts that are malformed, empty, or past the horizon", () => {
    const entries = buildStatusTimeline(
      {
        unread: 0,
        waiting: 0,
        oncall: {
          shifts: [
            { startsAt: "nope", endsAt: iso(hour) },
            { startsAt: iso(hour), endsAt: iso(hour) },
            { startsAt: iso(30 * hour), endsAt: iso(31 * hour) },
          ],
        },
      },
      NOW,
    );
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => !entry.props.onCall)).toBe(true);
  });

  it("clamps negative counts", () => {
    const [first] = buildStatusTimeline({ unread: -2, waiting: -1, oncall: null }, NOW);
    expect(first?.props).toMatchObject({ unread: 0, prompts: 0 });
  });
});

describe("timelineSignature", () => {
  const input = { unread: 2, waiting: 1, oncall: null };

  it("does not change with the time the timeline was built", () => {
    const later = NOW + 20 * 60 * 1000;
    expect(timelineSignature(buildStatusTimeline(input, NOW), NOW)).toBe(
      timelineSignature(buildStatusTimeline(input, later), later),
    );
  });

  it("changes with a count or a shift boundary", () => {
    const base = timelineSignature(buildStatusTimeline(input, NOW), NOW);
    expect(timelineSignature(buildStatusTimeline({ ...input, unread: 3 }, NOW), NOW)).not.toBe(
      base,
    );
    const shifted = (startsAt: string) =>
      timelineSignature(
        buildStatusTimeline(
          { ...input, oncall: { shifts: [{ startsAt, endsAt: iso(4 * hour) }] } },
          NOW,
        ),
        NOW,
      );
    expect(shifted(iso(hour))).not.toBe(shifted(iso(2 * hour)));
  });
});
