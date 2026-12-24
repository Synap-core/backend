import { describe, expect, it } from "vitest";
import {
  brokerGrantedScopes,
  grantedScopesFromCredentials,
} from "./granted-scopes.js";

/**
 * The granted-scope projection: Nango's `credentials.raw` is the provider's
 * own token response, so each spelling a provider uses must land as the same
 * list, and "named none" must be `null`, never `[]`.
 */
describe("grantedScopesFromCredentials", () => {
  const oauth = (raw: Record<string, unknown>) => ({
    type: "OAUTH2",
    access_token: "secret-token",
    raw,
  });

  it("space-separated (RFC 6749, Google)", () => {
    expect(
      grantedScopesFromCredentials(
        oauth({
          scope:
            "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
        })
      )
    ).toEqual([
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.send",
    ]);
  });

  it("comma-separated (GitHub, Slack), trimmed and de-duplicated", () => {
    expect(
      grantedScopesFromCredentials(oauth({ scope: "repo, read:org,repo" }))
    ).toEqual(["repo", "read:org"]);
  });

  it("an array, and the `scopes` spelling", () => {
    expect(
      grantedScopesFromCredentials(oauth({ scope: ["read", "write", 3] }))
    ).toEqual(["read", "write"]);
    expect(
      grantedScopesFromCredentials(
        oauth({ scopes: "offline_access User.Read" })
      )
    ).toEqual(["offline_access", "User.Read"]);
  });

  it("Slack's user token: authed_user.scope", () => {
    expect(
      grantedScopesFromCredentials(
        oauth({ authed_user: { scope: "search:read,users:read" } })
      )
    ).toEqual(["search:read", "users:read"]);
  });

  it("names none → null, never []", () => {
    expect(grantedScopesFromCredentials(oauth({}))).toBeNull();
    expect(grantedScopesFromCredentials(oauth({ scope: "" }))).toBeNull();
    expect(grantedScopesFromCredentials(oauth({ scope: " , " }))).toBeNull();
    expect(
      grantedScopesFromCredentials({ type: "API_KEY", apiKey: "k" })
    ).toBeNull();
    expect(grantedScopesFromCredentials(null)).toBeNull();
  });

  it("never reads the requested scopes in their place", () => {
    // `connection_config.oauth_scopes` is what was ASKED for, not granted.
    expect(
      grantedScopesFromCredentials({
        ...oauth({}),
        connection_config: { oauth_scopes: "gmail.send" },
        oauth_scopes_override: ["gmail.send"],
      })
    ).toBeNull();
  });
});

describe("brokerGrantedScopes (the control plane's by-id answer)", () => {
  it("absent → undefined: the broker did not say, keep what is stored", () => {
    expect(brokerGrantedScopes({ connectionId: "c" })).toBeUndefined();
  });

  it("null → null: read, and the provider reported none", () => {
    expect(brokerGrantedScopes({ grantedScopes: null })).toBeNull();
    expect(brokerGrantedScopes({ grantedScopes: [] })).toBeNull();
  });

  it("a list passes through, de-duplicated", () => {
    expect(
      brokerGrantedScopes({ grantedScopes: ["repo", "repo", "user"] })
    ).toEqual(["repo", "user"]);
  });

  it("a malformed value is not an answer → undefined", () => {
    expect(brokerGrantedScopes({ grantedScopes: "repo" })).toBeUndefined();
    expect(brokerGrantedScopes({ grantedScopes: [1, 2] })).toBeUndefined();
  });
});
