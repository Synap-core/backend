/**
 * OAuth 2.1 protocol core — storage-agnostic, dependency-free.
 *
 * Everything in this file is a pure function over its arguments: no database,
 * no `process.env`, no Hono, no Drizzle. That is deliberate. The control plane
 * runs the SAME protocol (see `synap-control-plane-api/src/lib/oauth.ts`), and
 * if the two implementations are ever unified into a shared package, THIS file
 * is the part that moves — the storage and identity halves live in `store.ts`
 * and `routes.ts` respectively and stay per-deployment.
 *
 * (Why the pod does not simply import the CP's implementation today: the CP is a
 * separate repo with its OWN pnpm workspace, so a shared package would have to
 * travel over npm publish + version pin — and the two ASs mint fundamentally
 * different tokens anyway. The CP signs an ES256 JWT; the pod's only bearer
 * model is an `api_keys` row. See the module header in `routes.ts`.)
 *
 * Specs implemented here:
 *   RFC 8414 — Authorization Server Metadata
 *   RFC 9728 — Protected Resource Metadata
 *   RFC 7591 — Dynamic Client Registration (validation half)
 *   RFC 7636 — PKCE (S256 only)
 *   RFC 8707 — Resource Indicators (the `resource` check)
 *   RFC 9207 — Authorization Server Issuer Identification (`iss`)
 */

import { createHash, timingSafeEqual } from "crypto";

// ─── Errors ──────────────────────────────────────────────────────────────────

/** RFC 6749 §5.2 token-endpoint / §4.1.2.1 authorize-endpoint error. */
export class OAuthError extends Error {
  constructor(
    public readonly code:
      | "invalid_request"
      | "invalid_client"
      | "invalid_grant"
      | "invalid_scope"
      | "invalid_target"
      | "unauthorized_client"
      | "unsupported_grant_type"
      | "unsupported_response_type"
      | "access_denied"
      | "server_error",
    message: string
  ) {
    super(message);
    this.name = "OAuthError";
  }
  toJSON() {
    return { error: this.code, error_description: this.message };
  }
}

/** RFC 7591 §3.2.2 registration error. */
export class DcrError extends Error {
  constructor(
    public readonly code: "invalid_redirect_uri" | "invalid_client_metadata",
    message: string
  ) {
    super(message);
    this.name = "DcrError";
  }
  toJSON() {
    return { error: this.code, error_description: this.message };
  }
}

// ─── Issuer canonicality ─────────────────────────────────────────────────────

/**
 * Canonical issuer form. RFC 8414 §2 requires the metadata `issuer` to be the
 * exact string a client can concatenate paths onto and compare byte-for-byte,
 * so the same pod must never be spellable two ways: no credentials, no query,
 * no fragment, no trailing slash.
 *
 * This is the same rule `normalizeIssuerUrl` (utils/issuer-url-safety.ts)
 * enforces for INBOUND trusted issuers, with one deliberate difference: that
 * function is https-only because it guards an outbound JWKS fetch (an SSRF
 * surface). Here the issuer is the pod's OWN `PUBLIC_URL` and never becomes a
 * network target, so http is tolerated for loopback development only — and
 * `allowInsecureLoopback` must be false in production.
 */
export function canonicalizeIssuerUrl(
  rawUrl: string | undefined | null,
  opts: { allowInsecureLoopback?: boolean } = {}
): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  if (parsed.protocol !== "https:") {
    const isLoopback =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1";
    if (!(
      opts.allowInsecureLoopback &&
      parsed.protocol === "http:" &&
      isLoopback
    )) {
      return null;
    }
  }
  const pathname = parsed.pathname.replace(/(?<!\/)\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

// ─── Metadata documents ──────────────────────────────────────────────────────

/**
 * RFC 8414 authorization-server metadata.
 *
 * Every endpoint is derived from the SAME `issuer` string so the document is
 * self-consistent for a strict client (claude.ai refuses a document whose
 * `issuer` does not match the origin it fetched the document from).
 *
 * Deliberate omissions vs. the control plane's document:
 *   - `code_challenge_methods_supported` is S256 ONLY. OAuth 2.1 removes
 *     `plain`, and every client that reaches this AS is a public web client, so
 *     there is no legacy client to accommodate.
 *   - `refresh_token` is a supported grant, for pod apps (CIMD clients) only:
 *     their access key lives 1 h and every one gets a rotating refresh token
 *     with it, asked for or not (spec 17 §6.6, F5). An MCP (DCR) client still
 *     gets a 90-day key and no refresh token, and its registration response
 *     says so (`buildDcrResponse`: authorization_code only).
 *   - No `offline_access` scope: no client needs to ask for a refresh token,
 *     and none that asks for one gets it unless it is a pod app.
 */
export function buildAuthorizationServerMetadata(
  issuer: string,
  supportedScopes: readonly string[]
): Record<string, unknown> {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    // RFC 7009 / RFC 8414 §2. Public clients only, so possession is the auth.
    revocation_endpoint: `${issuer}/revoke`,
    revocation_endpoint_auth_methods_supported: ["none"],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...supportedScopes],
    // RFC 9207: every authorization response (code or error) carries `iss`,
    // so a client talking to many pods can tell which one answered (T5).
    authorization_response_iss_parameter_supported: true,
    // A pod app's client_id is the https URL of its metadata document
    // (client-metadata.ts). An MCP client may use one too (no
    // `synap_requests`: `isMcpClient`, review A1), or DCR above.
    client_id_metadata_document_supported: true,
  };
}

/**
 * RFC 9728 protected-resource metadata — the FIRST hop of claude.ai's discovery.
 *
 * A 401 from `<pod>/mcp` carries `WWW-Authenticate: Bearer resource_metadata=
 * "<pod>/.well-known/oauth-protected-resource"`. Claude fetches this document,
 * reads `authorization_servers[0]` (it uses ONLY the first entry), then fetches
 * that origin's RFC 8414 document. For Path B the pod is both the resource AND
 * the authorization server, so both fields are the same canonical issuer.
 */
export function buildProtectedResourceMetadata(
  issuer: string,
  supportedScopes: readonly string[]
): Record<string, unknown> {
  return {
    resource: `${issuer}/mcp`,
    authorization_servers: [issuer],
    scopes_supported: [...supportedScopes],
  };
}

// ─── PKCE (RFC 7636) ─────────────────────────────────────────────────────────

/** base64url(sha256(verifier)) — the S256 challenge transform. */
export function computeS256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Constant-time string compare (avoids a timing oracle on secret material). */
export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  // timingSafeEqual throws on length mismatch, which would itself leak length.
  // Hashing first makes both operands fixed-width so the compare is uniform.
  return timingSafeEqual(
    createHash("sha256").update(bufA).digest(),
    createHash("sha256").update(bufB).digest()
  );
}

/**
 * RFC 7636 §4.1: the verifier is 43–128 chars from the unreserved set. Checking
 * it here means a malformed verifier is rejected as `invalid_grant` rather than
 * silently hashing to something that cannot match.
 */
const PKCE_VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

/**
 * Verify a PKCE code_verifier against a stored S256 challenge.
 *
 * Throws — never returns false — so a caller cannot forget to check the result.
 * A missing verifier is an error, not a skip: every code issued by this AS is
 * bound to a challenge (see `assertPkceChallenge`), so there is no
 * challenge-less path where the check could be legitimately absent. That
 * "absent challenge ⇒ skip PKCE" branch is exactly the hole this AS does not have.
 */
export function verifyPkce(
  storedChallenge: string,
  codeVerifier: string | null | undefined
): void {
  if (!codeVerifier) {
    throw new OAuthError("invalid_grant", "code_verifier is required");
  }
  if (!PKCE_VERIFIER_RE.test(codeVerifier)) {
    throw new OAuthError("invalid_grant", "Malformed code_verifier");
  }
  if (!constantTimeEqual(computeS256Challenge(codeVerifier), storedChallenge)) {
    throw new OAuthError("invalid_grant", "code_verifier mismatch");
  }
}

/**
 * Validate the PKCE parameters on an INCOMING authorize request. PKCE is
 * mandatory here (OAuth 2.1) and S256 is the only accepted method.
 */
export function assertPkceChallenge(
  codeChallenge: string | undefined,
  codeChallengeMethod: string | undefined
): string {
  if (!codeChallenge) {
    throw new OAuthError(
      "invalid_request",
      "code_challenge is required (PKCE S256)"
    );
  }
  // Absent method defaults to `plain` per RFC 7636 §4.3 — which this AS does not
  // support, so it must be sent explicitly as S256 rather than defaulted.
  if (codeChallengeMethod !== "S256") {
    throw new OAuthError(
      "invalid_request",
      "code_challenge_method must be S256"
    );
  }
  // base64url(sha256) is always 43 chars, unpadded.
  if (!/^[A-Za-z0-9\-_]{43}$/.test(codeChallenge)) {
    throw new OAuthError("invalid_request", "Malformed S256 code_challenge");
  }
  return codeChallenge;
}

// ─── Redirect URI ────────────────────────────────────────────────────────────

/**
 * Exact-match redirect validation. Byte-for-byte against the registered list —
 * NOT a prefix or origin comparison, either of which lets a registered
 * `https://good.example/cb` authorize `https://good.example/cb/../evil` or
 * `https://good.example.attacker.tld/cb`.
 */
export function isRegisteredRedirectUri(
  registered: readonly string[],
  candidate: string
): boolean {
  return registered.includes(candidate);
}

/**
 * Where a FIRST-PARTY native client (the Synap apps, `FIRST_PARTY_CLIENTS` in
 * config.ts) may receive a code — RFC 8252's three redirect kinds:
 *   - `loopback` (§7.3): `http://127.0.0.1:<port><path>` or `http://[::1]:…`,
 *     ANY port (the app binds an ephemeral one), the path exact. `localhost`
 *     is refused (§8.3: a name can resolve elsewhere; an IP literal cannot).
 *   - `claimed-https` (§7.2): an https URL the app's OS binds to it (universal
 *     link / app link), exact.
 *   - `private-scheme` (§7.1): a reverse-DNS scheme the app owns, exact.
 * DCR never reaches this: a self-registered client stays https-only.
 */
export type FirstPartyRedirectRule =
  | { kind: "loopback"; path: string }
  | { kind: "claimed-https"; uri: string }
  | { kind: "private-scheme"; uri: string };

/** An explicit TCP port, 1–65535, written without a leading zero. */
const LOOPBACK_PORT_RE = "([1-9][0-9]{0,4})";

/**
 * Does `candidate` satisfy one of a first-party client's redirect rules?
 *
 * The loopback rule is a whole-string match with ONLY the port left open:
 * scheme, host literal and path are fixed, and nothing may follow the path (no
 * query, fragment, userinfo, dot-segment or percent-encoded variant — each
 * makes the string differ, so each is refused rather than normalised).
 */
export function matchFirstPartyRedirect(
  rules: readonly FirstPartyRedirectRule[],
  candidate: string
): boolean {
  return rules.some((rule) => {
    if (rule.kind !== "loopback") return rule.uri === candidate;
    const escapedPath = rule.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(
      `^http://(?:127\\.0\\.0\\.1|\\[::1\\]):${LOOPBACK_PORT_RE}${escapedPath}$`
    ).exec(candidate);
    return match !== null && Number(match[1]) <= 65535;
  });
}

/**
 * A redirect path: one or more `/segment`s of plain characters. A segment
 * never starts with `.` (no dot-segment) and is never empty; no query,
 * fragment or percent-encoding, so the string the matcher compares is the
 * only spelling there is.
 */
const NATIVE_REDIRECT_PATH_RE = /^(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+$/;

function isPlainRedirectPath(path: string): boolean {
  return NATIVE_REDIRECT_PATH_RE.test(path);
}

/** `http://127.0.0.1/<path>` or `http://[::1]/<path>`: no port, nothing after the path. */
const LOOPBACK_DECLARED_RE = /^http:\/\/(?:127\.0\.0\.1|\[::1\])(\/.*)$/;

/**
 * A reverse-DNS private-use scheme (RFC 8252 §7.1: it holds a period),
 * lowercase as written canonically, then `:/` and a path. One slash only:
 * `scheme://…` would name an authority, which a native redirect has none of.
 */
const PRIVATE_SCHEME_REDIRECT_RE =
  /^([a-z][a-z0-9+-]*(?:\.[a-z][a-z0-9+-]*)+):(\/(?!\/).*)$/;

/**
 * The NATIVE redirect a client declared in its metadata document, as the rule
 * `matchFirstPartyRedirect` applies, or null when it is not one. Only a
 * client that signs a person in (`person` scope, `personDeviceClient` in
 * config.ts) may declare one; every other document stays https-only.
 *   - loopback: `http://127.0.0.1/<path>` or `http://[::1]/<path>`, declared
 *     WITHOUT a port (RFC 8252 §7.3: the app binds one when it listens, so
 *     any port matches); `localhost` is not one (§8.3).
 *   - private-use scheme: `<reverse.dns>:/<path>`, matched exactly. The pod
 *     cannot verify who owns a scheme; PKCE makes an intercepted code useless.
 */
export function nativeRedirectRule(uri: string): FirstPartyRedirectRule | null {
  const loopback = LOOPBACK_DECLARED_RE.exec(uri);
  if (loopback) {
    return isPlainRedirectPath(loopback[1]!)
      ? { kind: "loopback", path: loopback[1]! }
      : null;
  }
  const scheme = PRIVATE_SCHEME_REDIRECT_RE.exec(uri);
  if (scheme && isPlainRedirectPath(scheme[2]!)) {
    return { kind: "private-scheme", uri };
  }
  return null;
}

/**
 * The ONE redirect check every door runs (/authorize, the consent screen,
 * /token): a first-party client by its rules, every other client by its
 * registered list, byte for byte.
 */
export function clientAcceptsRedirect(
  client: {
    redirectUris: readonly string[];
    firstPartyRedirects?: readonly FirstPartyRedirectRule[] | null;
  },
  candidate: string
): boolean {
  if (client.firstPartyRedirects) {
    return matchFirstPartyRedirect(client.firstPartyRedirects, candidate);
  }
  return isRegisteredRedirectUri(client.redirectUris, candidate);
}

/**
 * The redirect that carries an authorization response — a code or an error —
 * back to the client. The ONE builder for it, so every response carries `iss`
 * (RFC 9207 §2, invariant I7): a client that talks to many pods binds its
 * pending request to the issuer it started with and refuses a response from
 * any other, which closes the mix-up attack (T5). `redirectUri` must already be
 * verified against the client's registration.
 */
export function buildAuthorizationResponseUrl(
  redirectUri: string,
  issuer: string,
  fields: Record<string, string | null | undefined>
): string {
  const target = new URL(redirectUri);
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) target.searchParams.set(k, v);
  }
  target.searchParams.set("iss", issuer);
  return target.toString();
}

// ─── Scopes ──────────────────────────────────────────────────────────────────

/** RFC 6749 §3.3: scope is a space-delimited, order-insignificant list. */
export function parseScopeParam(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw.split(/\s+/).filter(Boolean);
}

/**
 * Intersect requested scopes with what the client registered for.
 *
 * Unknown/unregistered scopes are DROPPED rather than rejected: claude.ai sends
 * a fixed scope string it uses across every connector, and failing the whole
 * authorization because one of them is unknown to this AS would break the flow
 * for a request the user genuinely made. An empty intersection falls back to
 * the client's registered set, which is already ⊆ what the pod supports.
 */
export function narrowScopes(
  registeredScopes: readonly string[],
  requested: readonly string[]
): string[] {
  if (requested.length === 0) return [...registeredScopes];
  const granted = requested.filter((s) => registeredScopes.includes(s));
  return granted.length > 0 ? granted : [...registeredScopes];
}

/**
 * Intersect an APP client's (CIMD) requested scopes with what its document
 * declares. Unlike `narrowScopes`, an empty intersection is an error, never a
 * fallback to the declared set: an app that asked for nothing it may have gets
 * nothing, and the human is never shown a consent wider than the request.
 */
export function narrowAppScopes(
  declared: readonly string[],
  requested: readonly string[]
): string[] {
  const granted = [...new Set(requested.filter((s) => declared.includes(s)))];
  if (granted.length === 0) {
    throw new OAuthError(
      "invalid_scope",
      "None of the requested scopes is declared in the client's metadata document"
    );
  }
  return granted;
}

// ─── Resource indicators (RFC 8707) ──────────────────────────────────────────

/**
 * The resources a token from this AS may be for: the pod's MCP endpoint and its
 * Hub REST API. A token minted here is an `api_keys` row of THIS pod's
 * database, so it is useless anywhere else by construction; the check exists so
 * a client that names another resource learns at /authorize, not after.
 */
export function supportedResources(issuer: string): string[] {
  return [`${issuer}/mcp`, `${issuer}/api/hub`];
}

/**
 * Validate an RFC 8707 `resource` parameter. Absent → null. Otherwise it must
 * name one of `supportedResources` (a trailing slash is tolerated and dropped),
 * and the canonical spelling is returned so the code stores one form.
 */
export function resourceForIssuer(
  raw: string | null | undefined,
  issuer: string
): string | null {
  if (raw === undefined || raw === null) return null;
  const candidate = raw.trim().replace(/(?<!\/)\/+$/, "");
  const match = supportedResources(issuer).find((r) => r === candidate);
  if (!match) {
    throw new OAuthError(
      "invalid_target",
      "resource must be this pod's /mcp or /api/hub URL"
    );
  }
  return match;
}

/**
 * RFC 8707 `resource` for a FIRST-PARTY client (a Synap app signing a person
 * in). Its token is for the app API of THIS pod — `/trpc` and realtime — so
 * the resource is the pod itself (`issuer`, or `issuer/trpc`); naming `/mcp`
 * or `/api/hub`, where the token is refused, is `invalid_target`. Absent →
 * null. Returns the canonical form, the issuer.
 */
export function firstPartyResourceForIssuer(
  raw: string | null | undefined,
  issuer: string
): string | null {
  if (raw === undefined || raw === null) return null;
  const candidate = raw.trim().replace(/(?<!\/)\/+$/, "");
  if (candidate === issuer || candidate === `${issuer}/trpc`) return issuer;
  throw new OAuthError(
    "invalid_target",
    "resource must be this pod (a Synap app's sign-in is for the pod itself)"
  );
}

// ─── Dynamic Client Registration (RFC 7591) ──────────────────────────────────

/** Raw §3.1 registration request — every field untrusted until validated. */
export interface DcrRequest {
  redirect_uris?: unknown;
  client_name?: unknown;
  grant_types?: unknown;
  response_types?: unknown;
  token_endpoint_auth_method?: unknown;
  scope?: unknown;
}

/** The validated, normalized metadata a store is safe to persist. */
export interface ValidatedClientMetadata {
  clientName: string;
  redirectUris: string[];
  scopes: string[];
}

/** §3.2.1 registration response. */
export interface DcrResponse {
  client_id: string;
  client_id_issued_at: number;
  redirect_uris: string[];
  client_name: string;
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: string;
  scope: string;
}

const DCR_MAX_REDIRECT_URIS = 8;
const DCR_MAX_CLIENT_NAME_LENGTH = 200;

/**
 * Validate an RFC 7591 §3.1 registration request.
 *
 * This endpoint is PUBLIC and unauthenticated, so validation is strict:
 *
 *   - redirect_uris: required, non-empty, absolute **https** only. No loopback
 *     allowance (RFC 8252's http-loopback carve-out is for native clients,
 *     which do not reach this web path) and no custom schemes.
 *   - token_endpoint_auth_method: "none" only. Every client of this AS is a
 *     PUBLIC client authenticated by PKCE; the pod never issues a client_secret,
 *     so accepting a confidential method would promise an authentication the
 *     token endpoint does not perform.
 *   - grant_types / response_types: authorization_code + code only.
 *   - scope: intersected with what the pod actually supports; unsupported
 *     entries are dropped, and an empty result falls back to the pod default.
 */
export function validateDcrRequest(
  req: DcrRequest,
  supportedScopes: readonly string[],
  defaultScopes: readonly string[]
): ValidatedClientMetadata {
  // ── redirect_uris ────────────────────────────────────────────────────────
  if (!Array.isArray(req.redirect_uris) || req.redirect_uris.length === 0) {
    throw new DcrError(
      "invalid_redirect_uri",
      "redirect_uris is required and must be a non-empty array"
    );
  }
  if (req.redirect_uris.length > DCR_MAX_REDIRECT_URIS) {
    throw new DcrError(
      "invalid_redirect_uri",
      `At most ${DCR_MAX_REDIRECT_URIS} redirect_uris may be registered`
    );
  }
  const redirectUris: string[] = [];
  for (const uri of req.redirect_uris) {
    if (typeof uri !== "string") {
      throw new DcrError(
        "invalid_redirect_uri",
        "Each redirect_uri must be a string"
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      throw new DcrError("invalid_redirect_uri", `Not an absolute URI: ${uri}`);
    }
    if (parsed.protocol !== "https:") {
      throw new DcrError(
        "invalid_redirect_uri",
        `redirect_uri must use https: ${uri}`
      );
    }
    if (parsed.hash) {
      throw new DcrError(
        "invalid_redirect_uri",
        `redirect_uri must not contain a fragment: ${uri}`
      );
    }
    redirectUris.push(uri);
  }

  // ── token_endpoint_auth_method ───────────────────────────────────────────
  const authMethod =
    req.token_endpoint_auth_method === undefined
      ? "none"
      : req.token_endpoint_auth_method;
  if (authMethod !== "none") {
    throw new DcrError(
      "invalid_client_metadata",
      'Only token_endpoint_auth_method "none" is supported (public clients + PKCE)'
    );
  }

  // ── grant_types / response_types ─────────────────────────────────────────
  if (req.grant_types !== undefined) {
    if (
      !Array.isArray(req.grant_types) ||
      req.grant_types.some((g) => typeof g !== "string")
    ) {
      throw new DcrError(
        "invalid_client_metadata",
        "grant_types must be a string array"
      );
    }
    // `refresh_token` is tolerated in the REQUEST (claude.ai always asks) but is
    // not echoed back in the response — the AS only implements authorization_code.
    const unsupported = (req.grant_types as string[]).filter(
      (g) => g !== "authorization_code" && g !== "refresh_token"
    );
    if (unsupported.length > 0) {
      throw new DcrError(
        "invalid_client_metadata",
        `Unsupported grant_types: ${unsupported.join(", ")}`
      );
    }
    if (!(req.grant_types as string[]).includes("authorization_code")) {
      throw new DcrError(
        "invalid_client_metadata",
        "grant_types must include authorization_code"
      );
    }
  }
  if (req.response_types !== undefined) {
    if (
      !Array.isArray(req.response_types) ||
      req.response_types.some((t) => t !== "code")
    ) {
      throw new DcrError(
        "invalid_client_metadata",
        'response_types must be ["code"]'
      );
    }
  }

  // ── client_name ──────────────────────────────────────────────────────────
  // Untrusted display text: length-capped here, rendered as TEXT (never markup)
  // by the consent screen.
  let clientName = "Unnamed client";
  if (req.client_name !== undefined) {
    if (typeof req.client_name !== "string" || req.client_name.trim() === "") {
      throw new DcrError(
        "invalid_client_metadata",
        "client_name must be a non-empty string"
      );
    }
    clientName = req.client_name.trim().slice(0, DCR_MAX_CLIENT_NAME_LENGTH);
  }

  // ── scope ────────────────────────────────────────────────────────────────
  if (req.scope !== undefined && typeof req.scope !== "string") {
    throw new DcrError(
      "invalid_client_metadata",
      "scope must be a space-delimited string"
    );
  }
  const requested = parseScopeParam(req.scope as string | undefined);
  const scopes =
    requested.length === 0
      ? [...defaultScopes]
      : (() => {
          const kept = requested.filter((s) => supportedScopes.includes(s));
          return kept.length > 0 ? kept : [...defaultScopes];
        })();

  return { clientName, redirectUris, scopes };
}

/** Build the §3.2.1 response for a stored client. Public → no client_secret. */
export function buildDcrResponse(
  clientId: string,
  metadata: ValidatedClientMetadata,
  issuedAt: Date
): DcrResponse {
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(issuedAt.getTime() / 1000),
    redirect_uris: metadata.redirectUris,
    client_name: metadata.clientName,
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: metadata.scopes.join(" "),
  };
}
