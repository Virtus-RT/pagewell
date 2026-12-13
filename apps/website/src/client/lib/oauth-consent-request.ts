import {
  API_TOKEN_SCOPES,
  type ApiTokenScope,
  OAUTH_OFFLINE_ACCESS_SCOPE,
  OAUTH_UNTICKED_SCOPES_PARAM,
} from "@pagewell/contracts";

export interface ConsentRequest {
  oauthQuery: string;
  clientId: string;
  /** Every requested API scope, ticked or not. */
  apiScopes: ApiTokenScope[];
  /** The requested API scopes that start ticked. */
  ticked: ApiTokenScope[];
  offlineAccess: boolean;
  redirectHost: string | null;
  expired: boolean;
}

/** Reads the signed authorize query the consent page was opened with. */
export function parseConsentRequest(oauthQuery: string, now = Date.now()): ConsentRequest | null {
  const params = new URLSearchParams(oauthQuery);
  const clientId = params.get("client_id");
  if (!clientId) return null;
  const words = (name: string) => new Set((params.get(name) ?? "").split(" ").filter(Boolean));
  const requested = words("scope");
  const unticked = words(OAUTH_UNTICKED_SCOPES_PARAM);
  let redirectHost: string | null = null;
  try {
    const redirect = new URL(params.get("redirect_uri") ?? "");
    redirectHost = redirect.host || redirect.protocol.replace(/:$/, "");
  } catch {
    redirectHost = null;
  }
  const exp = Number(params.get("exp"));
  const apiScopes = API_TOKEN_SCOPES.filter((scope) => requested.has(scope));
  return {
    oauthQuery,
    clientId,
    apiScopes,
    ticked: apiScopes.filter((scope) => !unticked.has(scope)),
    offlineAccess: requested.has(OAUTH_OFFLINE_ACCESS_SCOPE),
    redirectHost,
    expired: Number.isFinite(exp) && exp > 0 && exp * 1000 < now,
  };
}
