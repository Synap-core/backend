/**
 * What a connection may reach: the OAuth scopes its provider GRANTED.
 *
 * Nango keeps the provider's token response in `credentials.raw` on its by-id
 * connection read (`GET /connection/:id`, `ApiPublicConnectionFull.credentials`
 * in `@nangohq/types` 0.69: `CredentialsCommon.raw: Record<string, any>`). The
 * OAuth 2 token response names the granted scopes in `scope` (RFC 6749 §5.1),
 * and providers spell it differently:
 *   - space-separated (Google, Microsoft, Atlassian: the RFC's own form);
 *   - comma-separated (GitHub, Slack);
 *   - an array (a few providers, and `scopes` instead of `scope`);
 *   - Slack's user token: `authed_user.scope`.
 *
 * `null` = the credential was read and names no scope (an API key, or a
 * provider that does not report them). Never `[]`: an empty list would read
 * as "may reach nothing". The scopes the integration REQUESTED
 * (`connection_config.oauth_scopes*`, the integration's `scopes`) are never
 * read here: a provider that reports none shows "not reported", never what was
 * asked for (founder, 7 Dec 2026).
 *
 * The control plane's broker projects the same field for a CP-managed pod
 * (`grantedScopes` on `GET /api/connector-broker/connections/:id`); keep its
 * parser equal to this one.
 */

function scopeList(value: unknown): string[] | null {
  const parts =
    typeof value === "string"
      ? value.split(/[\s,]+/)
      : Array.isArray(value)
        ? value.filter((v): v is string => typeof v === "string")
        : [];
  const scopes = [
    ...new Set(parts.map((s) => s.trim()).filter((s) => s.length > 0)),
  ];
  return scopes.length > 0 ? scopes : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The granted scopes in a Nango `credentials` object, or `null` when it names none. */
export function grantedScopesFromCredentials(
  credentials: unknown
): string[] | null {
  const raw = asRecord(asRecord(credentials)?.raw);
  if (!raw) return null;
  return (
    scopeList(raw.scope) ??
    scopeList(raw.scopes) ??
    scopeList(asRecord(raw.authed_user)?.scope)
  );
}

/**
 * The `grantedScopes` field of a broker by-id answer. `undefined` = the broker
 * did not say (an older control plane, or a malformed value): the pod keeps
 * what it stored. `null` = read, and the provider reported none.
 */
export function brokerGrantedScopes(
  connection: Record<string, unknown>
): string[] | null | undefined {
  if (!("grantedScopes" in connection)) return undefined;
  const value = connection.grantedScopes;
  if (value === null) return null;
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    return undefined;
  }
  return scopeList(value);
}
