import { describe, expect, it } from "vitest";
import { auth } from "./auth";

describe("expoSsoBridge", () => {
  it("redirects SAML authorization URLs carrying RelayState through /expo-authorization-proxy", async () => {
    const samlUrl =
      "https://accounts.google.com/o/saml2/idp?idpid=C01zmy0u1&SAMLRequest=abc&RelayState=relay-token-123";
    const req = new Request(
      `http://localhost:5173/api/auth/expo-authorization-proxy?authorizationURL=${encodeURIComponent(samlUrl)}`,
    );
    const res = await auth.handler(req);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(samlUrl);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("relay_state=");
  });

  it("rejects non-HTTPS SAML authorization URLs on /expo-authorization-proxy", async () => {
    const badUrl = "http://evil.example/idp?RelayState=relay-token-123";
    const req = new Request(
      `http://localhost:5173/api/auth/expo-authorization-proxy?authorizationURL=${encodeURIComponent(badUrl)}`,
    );
    const res = await auth.handler(req);
    expect(res.status).toBe(400);
  });
});
