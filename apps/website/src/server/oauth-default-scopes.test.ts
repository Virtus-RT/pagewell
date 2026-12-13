import { createHash } from "node:crypto";
import {
  API_TOKEN_SCOPES,
  OAUTH_DEFAULT_SCOPES,
  OAUTH_OFFERED_SCOPES,
  OAUTH_OPT_IN_SCOPES,
  OAUTH_UNTICKED_SCOPES_PARAM,
} from "@pagewell/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { parseConsentRequest } from "../client/lib/oauth-consent-request";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

let auth: typeof import("./auth")["auth"];
let oauth: typeof import("./lib/oauth");

const REDIRECT = "http://127.0.0.1:33418/callback";

beforeAll(async () => {
  const { db } = await import("./db");
  const schema = await import("./db/schema");
  const { runMigrations } = await import("./db/migrate");
  runMigrations();
  ({ auth } = await import("./auth"));
  oauth = await import("./lib/oauth");
  const now = new Date();
  const client = (clientId: string, scopes: readonly string[]) => ({
    id: `oc_${clientId}`,
    clientId,
    name: clientId,
    redirectUris: JSON.stringify([REDIRECT]),
    scopes: JSON.stringify(scopes),
    tokenEndpointAuthMethod: "none",
    public: true,
    createdAt: now,
    updatedAt: now,
  });
  await db
    .insert(schema.oauthClient)
    .values([
      client("everything", [...API_TOKEN_SCOPES, "offline_access"]),
      client("narrow", ["notifications:send", "oncall:write"]),
    ]);
});

async function authorize(clientId: string, extra: Record<string, string> = {}) {
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    state: "s",
    code_challenge: createHash("sha256").update("verifier").digest("base64url"),
    code_challenge_method: "S256",
    ...extra,
  });
  const response = await auth.handler(
    new Request(`http://localhost:5173/api/auth/oauth2/authorize?${query}`),
  );
  const location = response.headers.get("location") ?? "";
  expect(location, `redirects to the consent page (${response.status})`).toContain(
    "/oauth/consent",
  );
  return new URL(location, "http://localhost:5173").searchParams;
}

describe("default OAuth scope request", () => {
  it("offers every scope but tokens:manage, with the opt-in ones unticked", async () => {
    const requests: Record<string, string>[] = [{}, { scope: OAUTH_OFFERED_SCOPES.join(" ") }];
    for (const extra of requests) {
      const params = await authorize("everything", extra);
      expect(params.get("scope")?.split(" ").sort()).toEqual([...OAUTH_OFFERED_SCOPES].sort());
      expect(params.get(OAUTH_UNTICKED_SCOPES_PARAM)?.split(" ").sort()).toEqual(
        [...OAUTH_OPT_IN_SCOPES].sort(),
      );
      const request = parseConsentRequest(params.toString());
      expect([...(request?.ticked ?? []), "offline_access"].sort()).toEqual(
        [...OAUTH_DEFAULT_SCOPES].sort(),
      );
      expect(request?.apiScopes).toEqual(expect.arrayContaining([...OAUTH_OPT_IN_SCOPES]));
    }
  });

  it("narrows the offer to what the client registered for", async () => {
    const params = await authorize("narrow");
    expect(params.get("scope")).toBe("notifications:send oncall:write");
    expect(params.get(OAUTH_UNTICKED_SCOPES_PARAM)).toBe("oncall:write");
  });

  it("leaves an explicit request ticked as sent and ignores a caller-supplied unticked list", async () => {
    const params = await authorize("everything", {
      scope: "notifications:send services:write oncall:write",
      [OAUTH_UNTICKED_SCOPES_PARAM]: "notifications:send",
    });
    expect(params.get("scope")).toBe("notifications:send services:write oncall:write");
    expect(params.has(OAUTH_UNTICKED_SCOPES_PARAM)).toBe(false);
    expect(parseConsentRequest(params.toString())?.ticked).toEqual([
      "notifications:send",
      "services:write",
      "oncall:write",
    ]);
  });

  it("keeps opt-in scopes a person already granted ticked on reconnect", () => {
    const plan = oauth.planDefaultScopeRequest(undefined, JSON.stringify(["oncall:write"]));
    expect(plan.unticked.sort()).toEqual(
      OAUTH_OPT_IN_SCOPES.filter((scope) => scope !== "oncall:write").sort(),
    );
  });

  it("tells the agent which permission to tick when a scope is missing", () => {
    const hint = oauth.missingScopeHint(["oncall:write"]);
    expect(hint).toContain("`oncall:write`");
    expect(hint).toContain("reconnect");
    expect(hint).toContain("tick that permission");
    expect(hint).toContain("unticked by default");
    expect(oauth.missingScopeHint(["teams:read"])).not.toContain("unticked by default");
  });
});
