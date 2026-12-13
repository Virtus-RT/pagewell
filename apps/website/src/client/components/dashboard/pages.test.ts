import type { OncallPageEventDto } from "@pagewell/contracts";
import { describe, expect, it } from "vitest";
import { timelineEntry } from "./pages";

const ana = { userId: "user_a", name: "Ana", image: null };
const event = (fallback: NonNullable<OncallPageEventDto["fallback"]>): OncallPageEventDto => ({
  at: "2026-12-13T10:00:00.000Z",
  kind: "fallback",
  level: null,
  loop: null,
  people: [ana],
  escalatedBy: null,
  fallback,
});

describe("page timeline fallback entries", () => {
  it("says which channel reached whom and why one was skipped", () => {
    expect(timelineEntry(event({ channel: "email", outcome: "sent", reason: null })).title).toBe(
      "Sent an email to Ana",
    );
    expect(timelineEntry(event({ channel: "sms", outcome: "sent", reason: null })).title).toBe(
      "Sent a text to Ana",
    );
    expect(
      timelineEntry(event({ channel: "voice", outcome: "skipped", reason: "no_verified_phone" })),
    ).toEqual({ title: "Skipped the call for Ana", detail: "No verified phone" });
  });
});
