import { describe, expect, it } from "vitest";
import { docsMarkdown } from "./markdown";

describe("heartbeat and scheduled notification docs", () => {
  const markdown = docsMarkdown();

  it("documents heartbeats end to end", () => {
    expect(markdown).toContain("## Heartbeats");
    expect(markdown).toContain("pagewell heartbeats create");
    expect(markdown).toContain("/hooks/ping/hbt_");
    expect(markdown).toContain("/api/agent/heartbeats/:id/rotate");
    expect(markdown).toContain("`heartbeats_create`");
    expect(markdown).toContain("`alertIfNeverPinged`");
  });

  it("documents scheduled notifications end to end", () => {
    expect(markdown).toContain("## Scheduled notifications");
    expect(markdown).toContain("pagewell scheduled create");
    expect(markdown).toContain("POST https://pagewell.xyz/api/agent/scheduled-sends");
    expect(markdown).toContain("`scheduled_sends_create`");
    expect(markdown).toContain("once on catch-up");
  });
});
