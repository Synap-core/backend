/**
 * The INTERACTIVE half of the pod's authorization server.
 *
 * `/authorize` (routes.ts) cannot itself authenticate the human: the pod API and
 * pod-admin are deliberately different origins (see `publicPodUrl` in
 * pod-admin/lib), and the Kratos session lives on the browser, not on the
 * server-to-server hop claude.ai makes. So /authorize validates the request and
 * bounces the browser to pod-admin's consent screen, which is session-gated;
 * this module is what that screen calls back into (over tRPC, cookie-authed).
 *
 * SECURITY — why every parameter is re-validated here rather than trusted from
 * the round-trip: the consent screen receives the authorize parameters as plain
 * query string, so a user (or anything that can rewrite that URL) can change
 * them between the /authorize redirect and the Allow click. Re-resolving the
 * client and re-checking the redirect_uri against its registered allowlist means
 * a tampered round-trip can only ever produce an authorization the pod would
 * have granted from a fresh /authorize anyway — and one whose real client name,
 * real redirect host and real scopes were on screen when the human approved.
 * Nothing in the round-trip is trusted, with ONE signed exception: `auth_req`,
 * the time /authorize received a request asking for a fresh sign-in
 * (`signAuthRequestTime`, HMAC'd) — forged or missing, it only asks the person
 * to sign in again.
 */

import { oauthConsentId, type PresenceProof } from "@synap-core/types/presence";
import { personHoldsPodAccess } from "@synap/database/person-devices";
import { assertPresenceForRequest } from "../../services/presence/gate.js";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  getActingAgentUserId,
  getRequestGrant,
  users,
} from "@synap/database";
import {
  apps,
  profiles,
  type AppApprovedRequest,
} from "@synap/database/schema";
import {
  AppAccessAskSyntaxError,
  formatAppAccessAskPair,
  hasReadPlace,
  hasWritePlace,
  isReadPermission,
  withoutDormantPermissions,
  pairsOfAccess,
  parseSynapAsk,
  permissionParts,
  type AppAccess,
  type NamedAppAccess,
  type ReconsentView,
} from "@synap-core/types/grants";
import {
  assertPermissions,
  InvalidPermissionError,
} from "@synap/governance-policy/grants";
import { summarizeAppConnectRequest } from "@synap-core/types/proposals/intent";

import {
  appAccessOffer,
  approvalGivesAnything,
  connectOAuthApp,
  assertOwnerCredential,
  connectOAuthAppAccess,
  recordRememberedConsent,
  currentOAuthAppApproval,
  currentOAuthApproval,
  nameAppAccess,
  reconsentViewOf,
  type AccessAsked,
  type AccessAskedItem,
  type AccessPlacesOffer,
  kindGroupIndex,
  oauthAppOffer,
  oauthAppPodWideKinds,
  oauthAppPodWideOffer,
  type OAuthAppKindGroup,
  type OAuthAppOfferItem,
} from "../../services/app-connect.js";
import {
  findPodApproval,
  podAppAdmits,
  readPodAppPolicy,
  type PodAppApproval,
  type PodAppPolicy,
} from "../../services/pod-app-policy.js";
import {
  resolveAskPairs,
  type ResolvedAskPair,
} from "../../services/app-access-ask-pairs.js";
import type { Context } from "../../types/context.js";
import {
  isDeviceSession,
  kratosCredentialTime,
  type KratosAuthenticationFacts,
} from "../../utils/device-session.js";

import {
  OAuthError,
  assertPkceChallenge,
  buildAuthorizationResponseUrl,
  clientAcceptsRedirect,
  firstPartyResourceForIssuer,
  narrowAppScopes,
  narrowScopes,
  parseScopeParam,
  resourceForIssuer,
} from "./protocol.js";
import {
  isFirstPartyClientId,
  personDeviceClient,
  OAUTH_DEFAULT_SCOPES,
  OAUTH_SUPPORTED_SCOPES,
  PERSON_SCOPE,
  askAppName,
  isSynapApp,
  normalizeRequestedScopes,
  resolveFirstPartyClient,
  resolveIssuer,
} from "./config.js";
import {
  ClientMetadataError,
  isClientMetadataUrl,
  resolveCimdClient,
} from "./client-metadata.js";
import {
  deleteAuthorizationCode,
  findClient,
  issueAuthorizationCode,
  type AppGrantRequest,
  type StoredClient,
} from "./store.js";
import {
  APP_CANNOT_SIGN_IN,
  APP_PERSON_SCOPES,
  appGrantFingerprint,
  appNotForYou,
  appSignInReach,
  askIsAnswered,
  consentedAskOf,
  consentedDocumentHolds,
  currentDocumentSha256,
  describeAppSignIn,
  describePodAppActsAs,
  podAppTrusted,
  grantsDecision,
  isAppClientId,
  loadLiveApp,
  resolveAppClient,
  type AppSignInDescription,
  type PodAppActsAsDescription,
} from "./app-client.js";

/**
 * An error that must be shown to the USER rather than redirected to the client.
 *
 * RFC 6749 §4.1.2.1: when client_id or redirect_uri is invalid, the AS MUST NOT
 * redirect — a redirect at that point would be to an unvalidated URI, which is
 * exactly the open-redirect/code-leak hole the rule exists to close.
 */
export class AuthorizeUserError extends Error {
  constructor(
    message: string,
    /** Why: logged (`logOAuthRefusal`) and picks the refusal page's copy. */
    readonly reason: AuthorizeRefusal
  ) {
    super(message);
    this.name = "AuthorizeUserError";
  }
}

/** Every reason a request is refused to the person rather than redirected. */
export type AuthorizeRefusal =
  | "pod_unconfigured"
  | "client_id_missing"
  | "unknown_client"
  | "app_cannot_sign_in"
  | "unverified_apps_off"
  | "app_not_approved"
  | "app_description_unreadable"
  | "redirect_uri_missing"
  | "redirect_uri_mismatch"
  | "no_shared_space"
  | "no_pod_access"
  | "nothing_to_give"
  | "grant_changed"
  | "login_required"
  | "pod_credential_required";

export interface AuthorizeParams {
  clientId?: string | null;
  redirectUri?: string | null;
  responseType?: string | null;
  scope?: string | null;
  state?: string | null;
  codeChallenge?: string | null;
  codeChallengeMethod?: string | null;
  /** RFC 8707. One value; /authorize refuses a repeated parameter itself. */
  resource?: string | null;
  /**
   * OIDC `max_age` (seconds): the person must have REALLY authenticated
   * within it, else they sign in again first (`reauthenticationRequired`).
   */
  maxAge?: number | string | null;
  /** OIDC `prompt`; `login` forces a fresh sign-in (a step-up). */
  prompt?: string | null;
  /**
   * When /authorize received this request, signed (`signAuthRequestTime`):
   * what `prompt=login` / `max_age=0` is measured against.
   */
  authRequest?: string | null;
  /**
   * A pod app's `synap_ask` (`<permission>@<space id or template> …`, plan
   * 647ebfd4 option C): it asks for ONE MORE thing. The screen shows only
   * those pairs, and the approval ADDS them to what the app holds.
   */
  synapAsk?: string | null;
}

/**
 * The consenting person's sign-in is too old for this request (`max_age` /
 * `prompt=login`): the consent screen sends them to sign in again
 * (`reasonCode: LOGIN_REQUIRED`), then asks again.
 */
export class ReauthenticationRequiredError extends AuthorizeUserError {
  readonly reasonCode = "LOGIN_REQUIRED";
  constructor() {
    super(
      "Sign in again to confirm it's you, then continue.",
      "login_required"
    );
    this.name = "ReauthenticationRequiredError";
  }
}

/**
 * A Synap app's "Confirm it's you" was answered by a sign-in that presented
 * no credential at this pod (only Synap Cloud or another federated provider,
 * which may answer silently from its own session). The screen asks for the
 * pod password or passkey instead (`reasonCode: POD_CREDENTIAL_REQUIRED`).
 */
export class PodCredentialRequiredError extends AuthorizeUserError {
  readonly reasonCode = "POD_CREDENTIAL_REQUIRED";
  constructor(clientName: string) {
    super(
      `Confirm it's you with your password or passkey for this pod. Synap Cloud can't confirm it for ${clientName}.`,
      "pod_credential_required"
    );
    this.name = "PodCredentialRequiredError";
  }
}

/** A Kratos session's `authenticated_at`, or null when absent/unreadable. */
export function sessionAuthenticatedAt(
  session: { authenticated_at?: string | null } | null | undefined
): Date | null {
  const raw = session?.authenticated_at;
  if (!raw) return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * A Synap app asking the person to CONFIRM it's them for a device it already
 * holds (a step-up: `prompt=login`). The screen says "Confirm it's you", and
 * the code it issues is a STEP-UP code: /token takes it only with that
 * device's refresh token, never to make a new device — so the words shown
 * and the effect cannot disagree.
 */
export function isDeviceReconfirm(
  clientKind: string,
  prompt: string | null | undefined
): boolean {
  return clientKind === "first_party" && prompt === "login";
}

/**
 * When the authorize request was made, signed by this pod: `/authorize`
 * stamps it on the consent URL (`auth_req`) whenever the request asks for a
 * fresh sign-in, so `prompt=login` / `max_age=0` can
 * demand a sign-in made AFTER the request (OIDC), and survive the round trip
 * through /login without looping. Derived from JWT_SECRET like the refresh
 * successor key; per process without one (dev/test).
 */
const AUTH_REQUEST_KEY = process.env.JWT_SECRET
  ? createHmac("sha256", process.env.JWT_SECRET)
      .update("oauth-authorize-request-time")
      .digest()
  : randomBytes(32);
/** A stamp older than this is refused: the flow starts again. */
const AUTH_REQUEST_MAX_AGE_MS = 60 * 60 * 1000;
/** Kratos' clock and this pod's may differ by a little. */
const CLOCK_SKEW_MS = 2_000;

const authRequestMac = (at: number) =>
  createHmac("sha256", AUTH_REQUEST_KEY)
    .update(`authorize|${at}`)
    .digest("base64url");

/** The signed `auth_req` value for a request made at `at` (ms). */
export function signAuthRequestTime(at: number = Date.now()): string {
  return `${at}.${authRequestMac(at)}`;
}

/** The request time an `auth_req` value proves, or null (absent, forged, stale). */
export function verifyAuthRequestTime(
  raw: string | null | undefined,
  now: number = Date.now()
): number | null {
  const match = /^([0-9]{1,15})\.([A-Za-z0-9_-]{43})$/.exec(raw ?? "");
  if (!match) return null;
  const at = Number(match[1]);
  const expected = Buffer.from(authRequestMac(at));
  const given = Buffer.from(match[2]!);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return null;
  }
  if (at > now + CLOCK_SKEW_MS || now - at > AUTH_REQUEST_MAX_AGE_MS) {
    return null;
  }
  return at;
}

/**
 * Must the person sign in again before deciding? Only when the request asks
 * for it, and then as OIDC Core §3.1.2.1 says, for every client: `prompt=login`
 * and `max_age=0` need a sign-in made AFTER the authorize request (its signed
 * time, `auth_req`; missing or forged → sign in again), `max_age=N` one within
 * N seconds. An unknown sign-in time is never fresh. (The step-up window is
 * a different rule: how long a Synap app's step-up stays good at a credential
 * door, `utils/device-session.ts`.)
 */
export function reauthenticationRequired(
  params: Pick<AuthorizeParams, "maxAge" | "prompt" | "authRequest">,
  authenticatedAt: Date | null,
  now: number = Date.now()
): boolean {
  const maxAgeSeconds =
    params.maxAge === undefined ||
    params.maxAge === null ||
    params.maxAge === ""
      ? null
      : Number(params.maxAge);
  const hasMaxAge =
    maxAgeSeconds !== null &&
    Number.isInteger(maxAgeSeconds) &&
    maxAgeSeconds >= 0;
  const login = params.prompt === "login";
  if (!login && !hasMaxAge) return false;
  if (!authenticatedAt) return true;
  if (login || maxAgeSeconds === 0) {
    const requestedAt = verifyAuthRequestTime(params.authRequest, now);
    if (requestedAt === null) return true;
    if (authenticatedAt.getTime() < requestedAt - CLOCK_SKEW_MS) return true;
    // Signed in after the request: that IS `max_age=0`.
    if (!hasMaxAge || maxAgeSeconds === 0) return false;
  }
  return now - authenticatedAt.getTime() > maxAgeSeconds! * 1000;
}

/** An authorize request that passed BOTH validation phases. */
export interface ValidatedAuthorizeRequest {
  client: StoredClient;
  redirectUri: string;
  grantedScopes: string[];
  codeChallenge: string;
  state: string | null;
  /** Canonical RFC 8707 resource, or null when the client named none. */
  resource: string | null;
  /**
   * A DCR client's `resource` that names no resource of this pod, dropped
   * (see `resourceFor`). Set only so /authorize can log it once.
   */
  ignoredResource: string | null;
}

/**
 * The pod's canonical issuer, which every authorization response carries as
 * `iss` (RFC 9207). An AS that cannot name itself answers nothing.
 */
function requireIssuer(): string {
  const issuer = resolveIssuer();
  if (!issuer) {
    throw new AuthorizeUserError(
      "This pod is not configured with a canonical PUBLIC_URL",
      "pod_unconfigured"
    );
  }
  return issuer;
}

/** Where the client is being resolved, for when its document is read again. */
export interface ResolveClientOptions {
  /**
   * The consent screen: a person is about to read what the app asks for and
   * decide on it, so the offer is built from the app's CURRENT document, not
   * a copy still fresh by its Cache-Control (`consentRereadIf`).
   */
  consentScreen?: boolean;
}

/** Is this a grant-grammar permission (what a pod app declares and asks)? */
function isGrantPermission(value: string): boolean {
  try {
    assertPermissions([value]);
    return true;
  } catch (err) {
    if (err instanceof InvalidPermissionError) return false;
    throw err;
  }
}

/**
 * Does this request ask a pod app for a permission its cached document does
 * not declare: a grant permission in `scope` (an `mcp.*` scope or `person`
 * is not one) or a `synap_ask` pair's? Then the copy may simply be older than
 * the document that declares it, and the request is read against the current
 * one: otherwise `/authorize` narrows the new permission out of the scope it
 * forwards, and the consent screen can never offer it. A `synap_ask` that does
 * not parse asks for nothing here (its own check refuses it).
 */
export function asksBeyondCachedDocument(
  cached: Pick<StoredClient, "requestedPermissions">,
  params: Pick<AuthorizeParams, "scope" | "synapAsk">
): boolean {
  const declared = new Set(cached.requestedPermissions);
  const notGrant = new Set<string>([...OAUTH_SUPPORTED_SCOPES, PERSON_SCOPE]);
  const asked = normalizeRequestedScopes(parseScopeParam(params.scope)).filter(
    (s) => !notGrant.has(s) && isGrantPermission(s)
  );
  if (params.synapAsk) {
    try {
      asked.push(...parseSynapAsk(params.synapAsk).map((p) => p.permission));
    } catch (err) {
      if (!(err instanceof AppAccessAskSyntaxError)) throw err;
    }
  }
  return asked.some((p) => !declared.has(p));
}

/**
 * When a pod app's cached document is read again before it expires
 * (`resolveCimdClient` `rereadIf`, never sooner than `CIMD_REREAD_FLOOR_MS`
 * after the last read): on the consent screen (a person decides on the
 * offer), on `prompt=consent` (the app asks for the consent again: "Ask
 * again"), and when the request asks for a permission the copy does not
 * declare (`asksBeyondCachedDocument`, which covers the short consent's
 * `synap_ask`). Founder dogfood 18 Nov 2026: an app that newly declared
 * pod-wide reads was offered them per space, from a copy cached before.
 *
 * SECURITY: a re-read only ever replaces the cache with the document the app
 * serves NOW, through the same SSRF-safe fetch, budget and validation; it
 * never widens what a person gives. The consent click still checks the ticks
 * against the offer (`connectOAuthApp`): a pair is given pod-wide only when
 * the person ticked it pod-wide, which only the screen's offer shows, and
 * only a read can be pod-wide (`isPodWideReadPermission`); writes stay per
 * space. The decision itself does not re-read early (`consentScreen`
 * unset), so it judges the ticks against the copy the screen just read.
 */
export function consentRereadIf(
  params: Pick<AuthorizeParams, "scope" | "synapAsk" | "prompt">,
  options: ResolveClientOptions = {}
): (cached: StoredClient) => boolean {
  return (cached) =>
    options.consentScreen === true ||
    params.prompt === "consent" ||
    asksBeyondCachedDocument(cached, params);
}

/**
 * PHASE 1 — resolve the client and its redirect_uri. Failures here throw
 * `AuthorizeUserError` because there is no verified URI to redirect to yet.
 *
 * An absent redirect_uri is NOT defaulted to the client's single registered
 * entry: this AS only ever deals with clients that send one explicitly, and
 * defaulting is how an AS ends up round-tripping a URI the client never asked
 * for.
 */
export async function resolveClientAndRedirect(
  params: AuthorizeParams,
  options: ResolveClientOptions = {}
): Promise<{ client: StoredClient; redirectUri: string }> {
  const clientId = params.clientId?.trim();
  if (!clientId) {
    throw new AuthorizeUserError("client_id is required", "client_id_missing");
  }
  // A pod app names its metadata document; an MCP client its DCR row. The
  // document is fetched (or read from cache) here, before the redirect_uri is
  // trusted, because the document IS the list of redirect_uris.
  let client: StoredClient | null;
  // The pod's app policy, read once when a pod app or MCP client needs it.
  let policy: PodAppPolicy | undefined;
  if (isFirstPartyClientId(clientId)) {
    // A Synap app (desktop, Relay): declared in code, shipped with the pod.
    client = resolveFirstPartyClient(clientId);
  } else if (isAppClientId(clientId)) {
    // "Sign in with Synap": an app registered AND approved on this pod,
    // resolved from `apps` — never from `oauth_clients`, which DCR writes.
    client = await resolveAppClient(clientId);
    if (!client) {
      throw new AuthorizeUserError(APP_CANNOT_SIGN_IN, "app_cannot_sign_in");
    }
  } else if (isClientMetadataUrl(clientId)) {
    // The pod admin's mode, checked before the document is fetched: a pod
    // that does not admit this app fetches nothing for it. Phase 1, so
    // /authorize and the consent screen both show it to the person. The
    // redirect URI named here is checked against the document right after,
    // and the mode once more then (`assertPodAdmits`).
    policy ??= await readPodAppPolicy();
    if (
      !podAppAdmits(policy, {
        clientId,
        redirectUri: params.redirectUri,
        selfRegistered: false,
      })
    ) {
      throw podAppRefusal(policy, new URL(clientId).host);
    }
    try {
      client = await resolveCimdClient(
        clientId,
        resolveIssuer(),
        undefined,
        undefined,
        { rereadIf: consentRereadIf(params, options) }
      );
      // A document declaring `person`: a native app signing the person in
      // on a device, the same door as the built-in Synap apps (config.ts).
      client = personDeviceClient(client) ?? client;
    } catch (err) {
      if (err instanceof ClientMetadataError) {
        throw new AuthorizeUserError(
          `This app's description could not be read: ${err.message}`,
          "app_description_unreadable"
        );
      }
      throw err;
    }
  } else {
    client = await findClient(clientId);
    // A DCR-shaped id must never resolve to a cached document's row.
    if (client && client.clientKind === "cimd") client = null;
  }
  if (!client) {
    // Same message for malformed and unknown — never confirm which client_ids
    // exist on this pod.
    throw new AuthorizeUserError("Unknown client_id", "unknown_client");
  }

  const redirectUri = params.redirectUri?.trim();
  if (!redirectUri) {
    throw new AuthorizeUserError(
      "redirect_uri is required",
      "redirect_uri_missing"
    );
  }
  if (!clientAcceptsRedirect(client, redirectUri)) {
    throw new AuthorizeUserError(
      "redirect_uri does not match a registered redirect URI for this client",
      "redirect_uri_mismatch"
    );
  }
  // The mode once more, now that the redirect URI is the client's own: this
  // is where a self-registering client (claude.ai by DCR, or a document that
  // declares only `mcp.*`) meets `approved_only`, matched by client id or by
  // the host it redirects to. A Synap app and an approved sign-in app (`app`,
  // approved on this pod already) are not pod apps under the mode.
  if (client.clientKind === "dcr" || client.clientKind === "cimd") {
    const refused = podModeRefusal(
      (policy ??= await readPodAppPolicy()),
      client,
      redirectUri
    );
    if (refused) throw refused;
  }

  return { client, redirectUri };
}

/**
 * The pod's mode for a client whose redirect URI is verified as its own:
 * null = admitted, else the refusal to show the person. Only a pod app or a
 * self-registered client (`dcr`, `cimd`) is under the mode; a Synap app and an
 * approved sign-in app (`app`) are not.
 */
function podModeRefusal(
  policy: Pick<PodAppPolicy, "mode" | "approved">,
  client: StoredClient,
  redirectUri: string
): AuthorizeUserError | null {
  if (client.clientKind !== "dcr" && client.clientKind !== "cimd") return null;
  if (
    podAppAdmits(policy, {
      clientId: client.clientId,
      redirectUri,
      selfRegistered: isMcpClient(client),
    })
  ) {
    return null;
  }
  return podAppRefusal(policy, new URL(redirectUri).host || client.clientName);
}

/** The refusal for an app the pod's mode does not admit, in the mode's words. */
function podAppRefusal(
  policy: Pick<PodAppPolicy, "mode">,
  host: string
): AuthorizeUserError {
  if (policy.mode === "approved_only") {
    return new AuthorizeUserError(
      `This pod's admin allows only the apps they approved, so ${host} cannot connect. Ask your pod admin to approve it.`,
      "app_not_approved"
    );
  }
  return new AuthorizeUserError(
    `This pod's admin has turned off apps that are not Synap apps, so ${host} cannot connect. Ask your pod admin to allow unverified apps.`,
    "unverified_apps_off"
  );
}

/**
 * PHASE 2 — validate the rest of the request. Failures here throw `OAuthError`
 * and the caller redirects them back to the (now verified) redirect_uri, per
 * RFC 6749 §4.1.2.1.
 */
export function validateAuthorizeRequest(
  client: StoredClient,
  redirectUri: string,
  params: AuthorizeParams
): ValidatedAuthorizeRequest {
  if (params.responseType !== "code") {
    throw new OAuthError(
      "unsupported_response_type",
      'response_type must be "code"'
    );
  }

  const codeChallenge = assertPkceChallenge(
    params.codeChallenge ?? undefined,
    params.codeChallengeMethod ?? undefined
  );

  const requested = normalizeRequestedScopes(parseScopeParam(params.scope));
  // A pod app (CIMD) gets only what it asked for AND declared — an empty
  // intersection is `invalid_scope`. An MCP client keeps today's
  // drop-unknown + fall-back-to-registered rule, which claude.ai relies on;
  // one that came by CIMD and declared no `mcp.*` scope falls back to the
  // pod default, as a DCR registration naming none does (`validateDcrRequest`).
  // A sign-in app (`app`) always gets the Hub door's two scopes: what its
  // token may touch is the GRANT, decided at consent, not a scope string.
  // A Synap app (`first_party`) gets none: its token is the person on the
  // app API, which no scope string narrows.
  const grantedScopes =
    client.clientKind === "first_party"
      ? []
      : client.clientKind === "app"
        ? [...APP_PERSON_SCOPES]
        : isMcpClient(client)
          ? narrowScopes(
              client.clientKind === "cimd" && client.scopes.length === 0
                ? OAUTH_DEFAULT_SCOPES
                : client.scopes,
              requested
            )
          : narrowAppScopes(
              [...client.scopes, ...client.requestedPermissions],
              requested
            );

  const { resource, ignoredResource } = resourceFor(
    client,
    params.resource,
    requireIssuer()
  );

  return {
    client,
    redirectUri,
    grantedScopes,
    codeChallenge,
    // `state` is opaque and echoed verbatim on every response back to the
    // client — it is the client's CSRF token, not ours to interpret.
    state: params.state ?? null,
    resource,
    ignoredResource,
  };
}

/**
 * RFC 8707 `resource`, by client kind.
 *
 * STRICT for an app (CIMD, or a sign-in `app`) client: anything but this
 * pod's `/mcp` or `/api/hub` is `invalid_target`.
 *
 * LENIENT for an MCP client (claude.ai, the Control Plane connector, by DCR
 * or by CIMD, `isMcpClient`) until claude.ai's real value has been observed
 * in the logs (/authorize warns with it): an unrecognised value is treated as
 * ABSENT — not refused, not bound to the code, so /token does not check it.
 * Refusing it would break live MCP logins over a value nobody has seen yet.
 * Tighten later. A RECOGNISED value is bound and re-checked for both kinds.
 */
export function resourceFor(
  client: Pick<StoredClient, "clientKind" | "requestedPermissions">,
  raw: string | null | undefined,
  issuer: string
): { resource: string | null; ignoredResource: string | null } {
  if (client.clientKind === "first_party") {
    // Strict, and for the pod itself: `firstPartyResourceForIssuer`.
    return {
      resource: firstPartyResourceForIssuer(raw, issuer),
      ignoredResource: null,
    };
  }
  try {
    return { resource: resourceForIssuer(raw, issuer), ignoredResource: null };
  } catch (err) {
    if (err instanceof OAuthError && isMcpClient(client)) {
      return { resource: null, ignoredResource: raw ?? "" };
    }
    throw err;
  }
}

/**
 * Is this an MCP client (an agent connection: `claude-web*` key, `mcp.*`
 * scopes, no refresh token) rather than a pod app? A DCR client always is. A
 * CIMD client is one when its document declares no `synap_requests` (review
 * A1): the AS metadata advertises CIMD to every client, and an MCP client that
 * adopts it (MCP authorization 2025-11) declares only `mcp.*`. The DOCUMENT
 * decides, never the request: a pod app that asks only for `mcp.*` at
 * /authorize stays a pod app, and is refused at consent.
 */
export function isMcpClient(
  client: Pick<StoredClient, "clientKind" | "requestedPermissions">
): boolean {
  if (client.clientKind === "dcr") return true;
  return (
    client.clientKind === "cimd" && client.requestedPermissions.length === 0
  );
}

/** Both phases, in order. Used by the consent surface (which needs both). */
export async function resolveAuthorizeRequest(
  params: AuthorizeParams,
  options: ResolveClientOptions = {}
): Promise<ValidatedAuthorizeRequest> {
  const { client, redirectUri } = await resolveClientAndRedirect(
    params,
    options
  );
  return validateAuthorizeRequest(client, redirectUri, params);
}

// ─── Consent surface (tRPC-facing) ───────────────────────────────────────────

/**
 * What a POD APP (CIMD client) is shown as on the consent screen (spec 17
 * §9.1). Its identity is its DOMAIN (the client_id host), not its name.
 */
export interface OAuthAppConsent {
  /** The client_id host — the headline. */
  domain: string;
  /** "Synap app" (exact first-party origin, `isSynapApp`) vs "Unverified app". */
  verified: boolean;
  /**
   * Who its token will act as, and the words for it (`describePodAppActsAs`):
   * a Synap app acts AS THE PERSON; every other app is its own agent, every
   * change for review.
   */
  actsAs: PodAppActsAsDescription;
  /**
   * The pod's own names for the kinds it asks about (`kind` → display
   * name), for the kinds a person defined: the screen names them as the pod
   * does, never humanized from a slug. Additive.
   */
  kindNames: Record<string, string>;
  /** The document's `client_uri` (same origin as the client_id), or null. */
  homepage: string | null;
  /**
   * Each permission the app asked for AND declared, with the spaces this
   * person may give it in (`oauthAppOffer`), with its kinds group (F4) and
   * the projects it may be given in (W3c: offered only, nothing mints a
   * project grant yet). An empty list means the person
   * has no space to give that permission in. `reason`: the document's own
   * `synap_requests[].reason` (display text, `displayReason`), or null —
   * the developer's words, shown as text, never a reason to trust the app.
   */
  permissions: Array<OAuthAppOfferItem & { reason: string | null }>;
  /**
   * The permissions it asks for EVERYWHERE IN THE POD (`synap_requests[].scope
   * = "pod"`, decision e1b59d38 "B"): each a read of one named kind, one tick
   * each, shown in their own section. Ticked, each is sent as
   * `{ permission, workspaceId: null }`. Never also in `permissions`.
   * `kindGroup`: the entry it was declared in when that entry listed its
   * kinds (F4), else null; items that share one draw as ONE row ("Records:
   * N kinds"), as in `permissions`.
   */
  podWide: Array<{
    permission: string;
    reason: string | null;
    kindGroup?: OAuthAppKindGroup | null;
  }>;
  /** What this person approved for this app before (re-consent pre-ticks it). */
  approved: AppApprovedRequest[];
  /**
   * Workspace templates the app declared (`synap_templates`): the screen
   * offers to create a space from one when a permission has no space.
   */
  templates: string[];
  /**
   * The kinds it asks for that are pod-wide (`oauthAppPodWideKinds`): such an
   * entity reaches it only through a role in a space it is given, and the
   * screen says so on that kind's row.
   */
  podWideKinds: string[];
  /** Scopes it asked for that a pod app is never given (`mcp.*`), shown as dropped. */
  ignoredScopes: string[];
  /**
   * The short consent (`synap_ask`): the pairs it asks for that the person
   * may give it, each in one space; null for the full screen. Allow ADDS
   * them to what it holds; nothing it holds is shown or changed here.
   */
  ask: OAuthAppAsk | null;
  /**
   * The consent in v2 terms (W3d): what the new screen reads. Always set by
   * the server; optional so a screen or fixture written before W3d still
   * types (additive).
   */
  access?: OAuthAppAccessConsent;
}

/** What the short consent shows (`OAuthAppConsent.ask`). */
export interface OAuthAppAsk {
  /** "Content Studio asks to read notes in Content OS" (the card's words). */
  title: string;
  /** The pairs the person may give it, each in one space. */
  pairs: ResolvedAskPair[];
  /** Pairs it asked for that the person cannot give it (`perm@place`). */
  unavailable: string[];
  /** The app's page in pod admin ("See everything it has"), once connected. */
  connectionPublicId: string | null;
}

/**
 * The consent in v2 terms (app permissions W3d, decision fc37f740 design A):
 * what the app asked, the places the person may give per tier, what it holds
 * now, why it asks again, and the short ask. Contract: pod document be6caecc
 * ("W3d consent contract"). Allow sends an `AppAccess` (`access`) or, for the
 * short ask, nothing but Q4's `askWritePlace`.
 */
export interface OAuthAppAccessConsent {
  asked: { permissions: AccessAskedItem[]; templates: string[] };
  places: AccessPlacesOffer;
  /** Already connected: what it holds now (stored v2, or the exact lift of its pairs). */
  current: NamedAppAccess | null;
  /** Its old pairs cannot become v2 as they are (Q3): never auto-allow. */
  reconsent: ReconsentView | null;
  /** The short consent, v2: null for the full screen. */
  ask: OAuthAppAccessAsk | null;
}

/** The short consent in v2 terms: it only adds permissions (Q4 aside). */
export interface OAuthAppAccessAsk {
  /** "Content Studio asks to also read notes". */
  title: string;
  /** The permissions it adds, as the asked items. */
  adds: AccessAskedItem[];
  /** Q4: it has no write place and asks its first write: show the write picker. */
  needsWritePlace: boolean;
  /** What it asked that the person cannot give (`perm@place`, or a permission). */
  unavailable: string[];
  connectionPublicId: string | null;
}

export interface OAuthConsentContext {
  clientId: string;
  /**
   * 'dcr' — an MCP client (claude.ai); 'cimd' — a pod app; 'app' — an
   * approved app a person signs in to ("Sign in with Synap"); 'first_party'
   * — a Synap app (desktop, Relay) signing the person in on this device.
   */
  clientKind: "dcr" | "cimd" | "app" | "first_party";
  /** Untrusted, attacker-chosen at registration — the UI renders it as TEXT. */
  clientName: string;
  redirectUri: string;
  /** Where the code will actually be delivered — shown so the human can judge. */
  redirectHost: string;
  scopes: string[];
  /** When the client registered itself with this pod (DCR) — a fresh one is worth a second look. */
  registeredAt: Date;
  /** Present for a pod app only. */
  app: OAuthAppConsent | null;
  /**
   * "Sign in with Synap" (an `app_…` client): what the app will do AS the
   * viewer, derived from the grant they would receive. null for every other
   * client (an MCP agent connection).
   */
  appSignIn: AppSignInDescription | null;
  /**
   * The request asks for a fresh sign-in (`prompt=login` / `max_age`) and
   * the viewer's is older: the screen sends them to sign in again first.
   */
  reauthenticate: boolean;
  /**
   * A Synap app re-confirming a device it holds (`isDeviceReconfirm`): the
   * screen asks "Confirm it's you", not "Sign in".
   */
  reconfirmDevice: boolean;
  /**
   * That re-confirmation was answered by a federated sign-in only (Synap
   * Cloud): the screen asks for the pod password or passkey instead
   * (`PodCredentialRequiredError`).
   */
  podCredentialRequired: boolean;
  /**
   * What the pod decides for this person and this request, before anything
   * is shown (`podConsentDecision`): `silent` = the screen Allows at once
   * (`podApproved` on the decision), with no choice and no proof asked of the
   * person; `consent` = the person decides here, `reason` saying why (a lapsed
   * approval is flagged to them). Optional so a screen written before it
   * still types.
   */
  podConsent?: PodConsentView | null;
}

/** The pod's consent decision, as the consent screen reads it. */
export interface PodConsentView {
  decision: "silent" | "consent";
  /** Why the person decides on the screen; null when it is silent. */
  reason: PodConsentReason | null;
  /**
   * When silent, why: `pod` = a pod admin approved the app for everyone;
   * `remembered` = this person already accepted it and signs in on a new
   * device (`rememberedConnection`). Absent on an older pod's answer: `pod`.
   */
  source?: "pod" | "remembered";
}

/**
 * The permissions a pod app may be given from this request: what it asked for
 * (narrowed to what it declared at /authorize) that is a grant-grammar
 * permission. An `mcp.*` scope is never given to a pod app (spec 17 §6.6: its
 * key carries no `mcp.*` in v1), so it is dropped here.
 */
function appPermissions(req: ValidatedAuthorizeRequest): {
  permissions: string[];
  ignoredScopes: string[];
} {
  const declared = new Set(req.client.requestedPermissions);
  // A pod app that is not a Synap app is never offered the review verbs: it
  // acts as the person, but never decides their proposals (`appSignInReach`
  // rule 3 holds it on every request; this keeps the screen honest).
  const offerable = (s: string) =>
    declared.has(s) &&
    (req.client.clientKind !== "cimd" ||
      isSynapApp(req.client.clientId) ||
      !grantsDecision(s));
  return {
    permissions: req.grantedScopes.filter(offerable),
    ignoredScopes: req.grantedScopes.filter((s) => !offerable(s)),
  };
}

/** Why the person decides on the consent screen (`podConsentDecision`). */
export type PodConsentReason =
  /** Not a pod app (a Synap app's device, an MCP client): its own screen. */
  | "not_pod_app"
  /** No pod approval names this app. */
  | "not_approved"
  /** Its description document changed since the approval: an admin looks again. */
  | "lapsed"
  /** The app asked for the screen (`prompt=consent`). */
  | "prompt_consent"
  /** The app asks for one more thing (`synap_ask`). */
  | "asks_more"
  /** The request needs a fresh sign-in first (`prompt=login`, `max_age`). */
  | "sign_in_again"
  /** The approval gives this person nothing in their own spaces. */
  | "nothing_to_give";

/** What the pod decides for one member and one request (`podConsentDecision`). */
export type PodConsentDecision =
  | {
      /** Connect with no screen and no proof, giving exactly `pairs`. */
      decision: "silent";
      source: "pod";
      approval: PodAppApproval;
      /** The (permission, space) pairs it gives, in the member's own spaces. */
      pairs: AppApprovedRequest[];
    }
  | {
      /**
       * This person already accepted this app (a live connection of theirs)
       * and signs in on a new device: the code redeems to THAT connection as
       * it is, with no screen and no proof (founder, 28 Dec 2026).
       */
      decision: "silent";
      source: "remembered";
      /** The connection (`apps.id`) the code redeems to. */
      appId: string;
    }
  | {
      /** The member decides on the consent screen, as for any app. */
      decision: "consent";
      reason: PodConsentReason;
      /** The approval that names it (lapsed, or held back), or null. */
      approval: PodAppApproval | null;
    }
  | {
      /** The pod's mode does not admit this app (`podApps.mode`). */
      decision: "not_allowed";
      refusal: AuthorizeUserError;
    };

/**
 * THE one place the pod decides whether a member connects an app silently,
 * on the consent screen, or not at all (founder, 15 Dec 2026, decision
 * 15a58e96). The consent screen's context and the decision read it; a
 * `prompt=none` answers from it too. Nothing in the browser decides it.
 *
 * - `not_allowed`: the pod's mode refuses this client (`podModeRefusal`, the
 *   check `/authorize` already made: asked again here so a caller of this
 *   function alone can never skip it).
 * - `silent`: a pod admin approved this pod app for the whole pod, the
 *   approval holds for the app's CURRENT description document, the request
 *   asks for no screen (`prompt=consent`, a `synap_ask`, a fresh sign-in),
 *   and the approval gives this member something. Its reach is the approved
 *   template ∩ what the app asked and may be offered (`appPermissions`:
 *   declared, never a review verb for an app that is not a Synap app) ∩ what
 *   the member may give, in THEIR OWN spaces (`oauthAppOffer`). Pod-wide
 *   reads are never given silently.
 * - `consent`: anything else, with the reason. An MCP client and a client
 *   approved by redirect host (no template) always show their screen.
 *
 * The session floors stay with the caller: the decision door refuses an
 * agent, a device token and an old sign-in before it asks this.
 */
export async function podConsentDecision(
  req: ValidatedAuthorizeRequest,
  member: {
    userId: string;
    /** The request needs a fresh sign-in this session does not have. */
    signInTooOld: boolean;
  },
  params: Pick<AuthorizeParams, "prompt" | "synapAsk">
): Promise<PodConsentDecision> {
  const decided = await podApprovalDecision(req, member, params);
  // The person's own earlier consent is a second way to be silent, tried only
  // where the pod's approval did not already decide for them. Any other reason
  // for the screen stays, a lapsed approval first: the app changed since an
  // admin looked, and they look again (decision 15a58e96).
  if (
    decided.decision === "consent" &&
    (decided.reason === "not_approved" || decided.reason === "nothing_to_give")
  ) {
    return (await rememberedConnection(req, member, params)) ?? decided;
  }
  return decided;
}

/**
 * This person already accepted this pod app and now signs in on another
 * device (founder, 28 Dec 2026: signing in to the account is enough; the
 * consent comes back as soon as the app wants more). Silent only when ALL hold:
 *
 *  - the request asks for no screen (`prompt=consent`, `synap_ask`, a fresh
 *    sign-in the session lacks);
 *  - this person holds a LIVE connection of this exact client_id (not revoked,
 *    not removed) that still gives something;
 *  - its document still holds (`consentedDocumentHolds`: redirect URIs, scopes,
 *    `initiate_login_uri`) and the app's name is the one the person saw
 *    (`metadata.consentedClientName`);
 *  - the request asks for nothing beyond what they ANSWERED then
 *    (`metadata.consentedAsk`, `askIsAnswered`: a permission offered and left
 *    unticked counts as answered; a new permission, or one asked pod-wide that
 *    was offered per space, does not). A connection with no `consentedAsk`
 *    (made before it was kept) shows the screen once, which records it.
 *
 * What it gives is EXACTLY the approval the connection holds: the decision
 * door redeems the code to that connection and changes nothing in it. The
 * pod's mode was asked first (`podApprovalDecision`).
 */
async function rememberedConnection(
  req: ValidatedAuthorizeRequest,
  member: { userId: string; signInTooOld: boolean },
  params: Pick<AuthorizeParams, "prompt" | "synapAsk">
): Promise<PodConsentDecision | null> {
  if (params.prompt === "consent" || params.synapAsk || member.signInTooOld) {
    return null;
  }
  if (req.client.clientKind !== "cimd" || isMcpClient(req.client)) return null;
  const clientId = req.client.clientId;
  const held = await liveConnectionOf(member.userId, clientId);
  if (!held) return null;
  const approval = await currentOAuthAppApproval(member.userId, clientId);
  if (!approval || !approvalGivesAnything(approval)) return null;
  if (!(await consentedDocumentHolds(held))) return null;
  const metadata = (held.metadata ?? {}) as Record<string, unknown>;
  const answered = consentedAskOf(metadata);
  // The name the person saw is the one shown now; else they decide again.
  if (!answered || metadata["consentedClientName"] !== req.client.clientName) {
    return null;
  }
  const { permissions } = appPermissions(req);
  if (permissions.length === 0) return null;
  const asked = new Set(permissions);
  const within = (xs: readonly string[] | undefined) =>
    (xs ?? []).filter((p) => asked.has(p));
  if (
    !askIsAnswered(answered, {
      permissions,
      podWide: within(req.client.requestedPodWide),
      podPlace: within(req.client.requestedPodPlace),
      templates: req.client.requestedTemplates ?? [],
    })
  ) {
    return null;
  }
  return { decision: "silent", source: "remembered", appId: held.id };
}

async function podApprovalDecision(
  req: ValidatedAuthorizeRequest,
  member: {
    userId: string;
    /** The request needs a fresh sign-in this session does not have. */
    signInTooOld: boolean;
  },
  params: Pick<AuthorizeParams, "prompt" | "synapAsk">
): Promise<PodConsentDecision> {
  const policy = await readPodAppPolicy();
  const refusal = podModeRefusal(policy, req.client, req.redirectUri);
  if (refusal) return { decision: "not_allowed", refusal };
  if (req.client.clientKind !== "cimd" || isMcpClient(req.client)) {
    return { decision: "consent", reason: "not_pod_app", approval: null };
  }
  const clientId = req.client.clientId;
  const approval = findPodApproval(policy, clientId);
  if (!approval) {
    return { decision: "consent", reason: "not_approved", approval: null };
  }
  const consent = (reason: PodConsentReason): PodConsentDecision => ({
    decision: "consent",
    reason,
    approval,
  });
  const holds =
    isSynapApp(clientId) ||
    (approval.documentSha256 !== null &&
      (await currentDocumentSha256(clientId)) === approval.documentSha256);
  if (!holds) return consent("lapsed");
  if (params.prompt === "consent") return consent("prompt_consent");
  if (params.synapAsk) return consent("asks_more");
  if (member.signInTooOld) return consent("sign_in_again");
  const allowed = new Set(approval.template.permissions);
  const { permissions } = appPermissions(req);
  const podWide = oauthAppPodWideOffer(
    permissions,
    req.client.requestedPodWide ?? []
  );
  const perSpace = permissions.filter(
    (p) => allowed.has(p) && !podWide.includes(p)
  );
  const offer = await oauthAppOffer(member.userId, perSpace);
  const pairs = offer.flatMap((o) =>
    o.workspaces.map((w) => ({
      permission: o.permission,
      workspaceId: w.workspaceId,
    }))
  );
  if (pairs.length === 0) return consent("nothing_to_give");
  return { decision: "silent", source: "pod", approval, pairs };
}

/**
 * A pod app connects only for a person who holds access to the pod: every
 * mint asks it (`loadAppOAuthConnection`), so the consent says so first, on
 * the screen and at the click, instead of approving a connection whose first
 * token is then refused.
 */
async function assertHoldsPodAccess(
  userId: string,
  appName: string
): Promise<void> {
  if (await personHoldsPodAccess(db, userId)) return;
  throw new AuthorizeUserError(
    `You're in no open space on this pod, so ${appName} can't connect for you. Ask a pod admin to add you first.`,
    "no_pod_access"
  );
}

/** The person's live connection of this pod app, or null. */
async function liveConnectionOf(ownerUserId: string, oauthClientId: string) {
  const [row] = await db
    .select({
      id: apps.id,
      oauthClientId: apps.oauthClientId,
      metadata: apps.metadata,
    })
    .from(apps)
    .where(
      and(
        eq(apps.ownerUserId, ownerUserId),
        eq(apps.oauthClientId, oauthClientId),
        isNull(apps.revokedAt),
        isNull(apps.removedAt)
      )
    )
    .limit(1);
  return row ?? null;
}

/** The document's reason for one permission, as cached (0339b), or null. */
function reasonFor(client: StoredClient, permission: string): string | null {
  const reasons = client.requestedReasons ?? {};
  const reason = Object.hasOwn(reasons, permission)
    ? reasons[permission]
    : undefined;
  return typeof reason === "string" && reason ? reason : null;
}

/**
 * The app's `synap_ask`, resolved within what this screen may offer (`offer`,
 * the per-space permissions it declared): null when it sent none. A value
 * that is not the grammar, or names a permission the app did not declare,
 * is the app's mistake (`invalid_request`); an ask the person can give
 * nothing of is `nothing_to_give`.
 */
function resolveConsentAsk(
  raw: string | null | undefined,
  offer: readonly OAuthAppOfferItem[]
): { pairs: ResolvedAskPair[]; unavailable: string[] } | null {
  if (raw === undefined || raw === null || raw === "") return null;
  let asked;
  try {
    asked = parseSynapAsk(raw);
  } catch (err) {
    if (err instanceof AppAccessAskSyntaxError)
      throw new OAuthError("invalid_request", `synap_ask: ${err.message}`);
    throw err;
  }
  const resolved = resolveAskPairs(offer, asked);
  if (resolved.undeclared.length > 0) {
    throw new OAuthError(
      "invalid_request",
      `synap_ask names what this app does not declare: ${resolved.undeclared.join(", ")}`
    );
  }
  if (resolved.pairs.length === 0) {
    throw new AuthorizeUserError(
      "This app asks for something you cannot give it: none of your spaces can hold it.",
      "nothing_to_give"
    );
  }
  return {
    pairs: resolved.pairs,
    unavailable: resolved.notOnOffer.map(formatAppAccessAskPair),
  };
}

/** The person's live connection of this pod app (its public id), or null. */
async function connectionPublicId(
  ownerUserId: string,
  oauthClientId: string
): Promise<string | null> {
  const [row] = await db
    .select({ publicId: apps.publicId })
    .from(apps)
    .where(
      and(
        eq(apps.ownerUserId, ownerUserId),
        eq(apps.oauthClientId, oauthClientId),
        isNull(apps.revokedAt)
      )
    )
    .limit(1);
  return row?.publicId ?? null;
}

/**
 * The pod's own display names of the kinds some permissions name
 * (`entity.<kind>.<action>`): what a person defined (an estimate, a quote)
 * is named as the pod names it. A kind the pod does not hold is absent.
 */
async function kindNamesOf(
  permissions: readonly string[]
): Promise<Record<string, string>> {
  const kinds = [
    ...new Set(
      permissions
        .map((p) => permissionParts(p).kind)
        .filter((k): k is string => !!k && k !== "*")
    ),
  ];
  if (kinds.length === 0) return {};
  const rows = await db
    .select({ slug: profiles.slug, displayName: profiles.displayName })
    .from(profiles)
    .where(inArray(profiles.slug, kinds))
    .limit(200);
  const out: Record<string, string> = {};
  for (const r of rows) {
    if (!(r.slug in out) && r.displayName?.trim()) out[r.slug] = r.displayName;
  }
  return out;
}

/**
 * The grant a person would receive signing in to an app, and who registered
 * it — through THE reach rule (`appSignInReach`: who may, and what). A
 * refusal is an `AuthorizeUserError`: shown to the person, never redirected.
 */
async function appSignInFor(
  client: StoredClient,
  viewerUserId: string
): Promise<{
  grant: AppGrantRequest[];
  registeredBy: string;
  registeredByName: string | null;
}> {
  const app = await loadLiveApp(client.clientId);
  if (!app) {
    throw new AuthorizeUserError(APP_CANNOT_SIGN_IN, "app_cannot_sign_in");
  }
  const reach = await appSignInReach(app, viewerUserId);
  if (reach === "not_for_you") {
    // A refusal of WHO decides is FORBIDDEN; `AuthorizeUserError` (400) is
    // for a malformed request. The screen shows the message either way.
    throw new TRPCError({
      code: "FORBIDDEN",
      message: appNotForYou(client.clientName),
      // The screen words it in the reader's language from this code.
      cause: { reasonCode: "app_not_for_you" },
    });
  }
  if (reach.length === 0) {
    throw new AuthorizeUserError(
      `You are not in any space ${client.clientName} was approved for, so it cannot act as you here.`,
      "no_shared_space"
    );
  }
  const owner = await db.query.users.findFirst({
    where: eq(users.id, app.ownerUserId),
    columns: { name: true },
  });
  return {
    grant: reach,
    // Never their address: any member who signs in to the app reads this.
    registeredBy: owner?.name?.trim() || "a member of this pod",
    // The name alone (null = unknown), so the screen can say "a member of
    // this pod" in its own language.
    registeredByName: owner?.name?.trim() || null,
  };
}

/**
 * Does a connection's v2 access take a short ask as an ADD of permissions
 * (W3d)? Only when its access says what no pair can (it names a project):
 * every other connection keeps the pairs merge, each pair at the place it
 * was asked (W2/W3c), which design A's "the place does not change" would
 * otherwise move (`entity.note.read@content-os` landing in Brand).
 */
function addsThroughAccess(access: AppAccess | null | undefined): boolean {
  return !!access && !pairsOfAccess(access).exact;
}

/**
 * The asked pairs whose place the connection does not hold (W3d): a short
 * ask adds permissions where its tier already holds, so an ask for another
 * place is the full consent's. A first write's place is the person's pick
 * (Q4), never refused here. A write with no space (the POD PLACE, decision
 * 097415a5) is never held by a short ask: a short ask never adds to the pod
 * place (`addPermissionsToAccess`), only the full consent does.
 */
function askPlacesNotHeld(
  access: AppAccess,
  pairs: ReadonlyArray<{ permission: string; workspaceId: string | null }>
): string[] {
  return pairs
    .filter((p) => {
      if (isReadPermission(p.permission))
        return !(
          access.read.spaces === "all" ||
          (p.workspaceId !== null && access.read.spaces.includes(p.workspaceId))
        );
      if (p.workspaceId === null) return true;
      if (!hasWritePlace(access)) return false;
      return !(
        p.workspaceId !== null && access.write.spaces.includes(p.workspaceId)
      );
    })
    .map((p) => `${p.permission}@${p.workspaceId ?? "pod"}`);
}

/**
 * The short ask's title (review of #1197): it names EVERY place the added
 * permissions land in, since a short ask adds them where their tier already
 * holds, never only the place the app's pair named. Places the person can
 * no longer see are not named.
 */
function askTitle(
  appName: string,
  current: AppAccess,
  adds: readonly AccessAskedItem[],
  needsWritePlace: boolean,
  offer: { places: AccessPlacesOffer }
): string {
  const spaceName = new Map(
    [...offer.places.read.spaces, ...offer.places.write.spaces].map((x) => [
      x.id,
      x.name,
    ])
  );
  const projectName = new Map(
    [...offer.places.read.projects, ...offer.places.write.projects].map((x) => [
      x.id,
      x.name,
    ])
  );
  const placesOf = (tier: AppAccess["read"] | AppAccess["write"]): string => {
    const spaces: readonly string[] | "all" = tier.spaces;
    const projectIds: readonly string[] | "all" = tier.projects;
    if (spaces === "all") return "everywhere in your pod";
    const named = [
      ...spaces.map((id) => spaceName.get(id) ?? "a space you no longer see"),
      ...(projectIds === "all"
        ? ["every project"]
        : projectIds.map(
            (id) => `project ${projectName.get(id) ?? "you no longer see"}`
          )),
    ];
    return `in ${named.join(", ")}`;
  };
  const parts: string[] = [];
  const reads = adds.filter((i) => i.tier === "read");
  const writes = adds.filter((i) => i.tier === "write");
  if (reads.length > 0)
    parts.push(
      `to also read ${reads.map((i) => i.permission).join(", ")} ${placesOf(current.read)}`
    );
  if (writes.length > 0)
    parts.push(
      needsWritePlace
        ? `to also make changes (${writes.map((i) => i.permission).join(", ")}) in a place you choose`
        : `to also make changes (${writes.map((i) => i.permission).join(", ")}) ${placesOf(current.write)}`
    );
  return parts.length > 0
    ? `${appName} asks ${parts.join(", and ")}`
    : `${appName} asks for access`;
}

/** What the app asked, in v2 terms, read from the request and its document. */
function accessAskedOf(
  client: StoredClient,
  permissions: readonly string[]
): AccessAsked {
  return {
    permissions,
    podWide: client.requestedPodWide ?? [],
    podPlace: client.requestedPodPlace ?? [],
    reasons: client.requestedReasons ?? {},
    kindGroups: client.requestedKindGroups ?? [],
    templates: client.requestedTemplates ?? [],
  };
}

/**
 * The consent's v2 block (W3d): the asked access, the places the person may
 * give, what the connection holds now and why it must ask again (names
 * everywhere), and the short ask in v2 terms when the connection holds a v2
 * access (it then only adds permissions; Q4: a first write needs a place).
 */
async function consentAccessBlock(
  callerUserId: string,
  client: StoredClient,
  permissions: readonly string[],
  ask: { pairs: ResolvedAskPair[]; unavailable: string[] } | null
): Promise<OAuthAppAccessConsent> {
  const offer = await appAccessOffer(
    callerUserId,
    accessAskedOf(client, permissions)
  );
  const approval = await currentOAuthAppApproval(callerUserId, client.clientId);
  // Nothing dormant: a stored permission with no place in its tier never
  // counts as held, and a first write place switches on only what is added.
  const current = approval?.access
    ? withoutDormantPermissions(approval.access)
    : null;
  let accessAsk: OAuthAppAccessAsk | null = null;
  if (ask && current && addsThroughAccess(current)) {
    const asked = [...new Set(ask.pairs.map((p) => p.permission))].filter(
      (p) => !current.permissions.includes(p)
    );
    const adds = offer.asked.permissions.filter((i) =>
      asked.includes(i.permission)
    );
    const readsNowhere =
      !hasReadPlace(current) && adds.some((i) => i.tier === "read");
    // Under All spaces a read lands everywhere: one that may not ride All
    // spaces cannot be added here (review of #1197), never an Allow the
    // server then refuses.
    const notAllSpaces =
      current.read.spaces === "all"
        ? adds.filter((i) => i.tier === "read" && !i.allSpaces)
        : [];
    const needsWritePlace =
      adds.some((i) => i.tier === "write") && !hasWritePlace(current);
    accessAsk = {
      title: askTitle(
        askAppName(client),
        current,
        adds,
        needsWritePlace,
        offer
      ),
      adds,
      needsWritePlace,
      unavailable: [
        ...ask.unavailable,
        ...askPlacesNotHeld(current, ask.pairs),
        ...notAllSpaces.map((i) => `${i.permission}@all`),
        ...(readsNowhere
          ? adds.filter((i) => i.tier === "read").map((i) => i.permission)
          : []),
      ],
      connectionPublicId: await connectionPublicId(
        callerUserId,
        client.clientId
      ),
    };
  }
  return {
    asked: offer.asked,
    places: offer.places,
    current: current ? await nameAppAccess(current, callerUserId) : null,
    reconsent: approval
      ? await reconsentViewOf(approval, callerUserId, offer.ceiling)
      : null,
    ask: accessAsk,
  };
}

/**
 * What the consent screen renders. Re-derives everything from the stored client
 * so the screen can never show a name or scope set the pod would not honor.
 * For a pod app it also derives, for THIS person, the spaces each permission
 * may be given in.
 */
export async function getOAuthConsentContext(
  params: AuthorizeParams,
  /**
   * The person deciding. Required for a pod app (its offer is per person) and
   * for an app sign-in (its grant is this person's reach).
   */
  callerUserId?: string,
  /** The viewer's Kratos session, for `prompt=login` / `max_age`. */
  callerSession?:
    (KratosAuthenticationFacts & { authenticated_at?: string | null }) | null
): Promise<OAuthConsentContext> {
  // The person reads the offer now: built from the app's current document.
  const req = await resolveAuthorizeRequest(params, { consentScreen: true });
  const reauthenticate = reauthenticationRequired(
    params,
    sessionAuthenticatedAt(callerSession)
  );
  const reconfirmDevice = isDeviceReconfirm(
    req.client.clientKind,
    params.prompt
  );
  let appSignIn: AppSignInDescription | null = null;
  if (req.client.clientKind === "app") {
    if (!callerUserId) {
      throw new Error(
        "getOAuthConsentContext: an app sign-in needs the caller"
      );
    }
    const signIn = await appSignInFor(req.client, callerUserId);
    appSignIn = await describeAppSignIn(
      req.client.clientName,
      signIn.registeredBy,
      signIn.grant,
      signIn.registeredByName
    );
  }
  const base = {
    clientId: req.client.clientId,
    clientKind: req.client.clientKind,
    clientName: req.client.clientName,
    redirectUri: req.redirectUri,
    redirectHost: new URL(req.redirectUri).host,
    scopes: req.grantedScopes,
    registeredAt: req.client.createdAt,
    appSignIn,
    reauthenticate,
    reconfirmDevice,
    podCredentialRequired:
      reconfirmDevice &&
      !reauthenticate &&
      reauthenticationRequired(params, kratosCredentialTime(callerSession)),
  };
  // An MCP client is shown as one, whichever way it registered (A1).
  if (req.client.clientKind !== "cimd" || isMcpClient(req.client)) {
    return { ...base, app: null };
  }
  if (!callerUserId) {
    throw new Error("getOAuthConsentContext: a pod app needs the caller");
  }
  await assertHoldsPodAccess(callerUserId, req.client.clientName);

  const { permissions, ignoredScopes } = appPermissions(req);
  // The pod's own decision for this member: `silent` = the screen Allows at
  // once (approved for the whole pod), else the person decides here.
  const decided = await podConsentDecision(
    req,
    { userId: callerUserId, signInTooOld: reauthenticate },
    params
  );
  // Refused by the mode: resolveAuthorizeRequest above already threw it.
  if (decided.decision === "not_allowed") throw decided.refusal;
  const podConsent: PodConsentView =
    decided.decision === "silent"
      ? { decision: "silent", reason: null, source: decided.source }
      : { decision: "consent", reason: decided.reason };
  const podWide = oauthAppPodWideOffer(
    permissions,
    req.client.requestedPodWide ?? []
  );
  const perSpace = permissions.filter((p) => !podWide.includes(p));
  // The screen's offer also carries each item's kinds group (F4: one row
  // "Records: N kinds") and the projects it may be given in (W3c). A copy
  // cached before 0437 has no grouping: its kinds show one per row.
  const kindGroups = req.client.requestedKindGroups ?? [];
  const groupOf = kindGroupIndex(kindGroups);
  const offer = await oauthAppOffer(callerUserId, perSpace, {
    kindGroups,
    projects: true,
  });
  const ask = resolveConsentAsk(params.synapAsk, offer);
  const access = await consentAccessBlock(
    callerUserId,
    req.client,
    permissions,
    ask
  );
  return {
    ...base,
    podConsent,
    app: {
      access,
      domain: new URL(req.client.clientId).host,
      verified: isSynapApp(req.client.clientId),
      actsAs: describePodAppActsAs(
        req.client.clientId,
        req.client.clientName,
        permissions,
        await podAppTrusted(req.client.clientId)
      ),
      kindNames: await kindNamesOf(permissions),
      homepage: req.client.clientUri ?? null,
      permissions: offer.map((item) => ({
        ...item,
        reason: reasonFor(req.client, item.permission),
      })),
      podWide: podWide.map((permission) => ({
        permission,
        reason: reasonFor(req.client, permission),
        kindGroup: groupOf.get(permission) ?? null,
      })),
      approved: await currentOAuthApproval(callerUserId, req.client.clientId),
      templates: req.client.requestedTemplates ?? [],
      // A kind asked pod-wide reaches the app everywhere: no role note.
      podWideKinds: await oauthAppPodWideKinds(perSpace),
      ignoredScopes,
      ask: ask
        ? {
            title: summarizeAppConnectRequest({
              appName: req.client.clientName,
              requests: ask.pairs,
              mode: "add",
            }).title,
            pairs: ask.pairs,
            unavailable: ask.unavailable,
            connectionPublicId: await connectionPublicId(
              callerUserId,
              req.client.clientId
            ),
          }
        : null,
    },
  };
}

export interface OAuthDecisionInput extends AuthorizeParams {
  approve: boolean;
  /**
   * A pod app only: the (permission, space) pairs the person left ticked.
   * Untrusted — `connectOAuthApp` refuses anything beyond the pod's offer.
   * Ignored when `access` is sent.
   */
  approved?: AppApprovedRequest[];
  /**
   * A pod app, the full consent and the re-consent (W3d): the person's v2
   * access. Untrusted — `connectOAuthAppAccess` refuses anything beyond what
   * the app asked ∩ what the person may give.
   */
  access?: AppAccess;
  /**
   * The short consent only (W3d, Q4): where a first write lands, when
   * `access.ask.needsWritePlace`. Refused otherwise.
   */
  askWritePlace?: { spaces: string[]; projects: string[] };
  /** App sign-in only: `appSignIn.fingerprint` of the screen the person saw. */
  appSignInFingerprint?: string | null;
  /** Proof of presence (W3) for this authorization (`presence.challenge` `oauthConsent`). */
  presence?: PresenceProof | null;
  /**
   * A silent authorization (`podConsent.decision` `silent`): a pod app
   * approved for the whole pod, or one this person already accepted
   * (`rememberedConnection`). Connects it as the approval gives, with no ticks
   * and no proof. Re-derived here; refused when it no longer holds.
   */
  podApproved?: boolean;
}

/**
 * Record the human's decision and return the URL to send the browser to.
 *
 * On approve this is the ONLY place an authorization code is minted, and the
 * code carries `userId` = the consenting human. That field is load-bearing far
 * downstream: /token copies it to the minted key's `linkedUserId`, and
 * `http-handler.ts` derives `agentUserId` from `linkedUserId` — a defined
 * `agentUserId` is the only thing that routes Claude's writes through
 * `checkPermissionOrPropose()` into a proposal instead of auto-applying them as
 * the operator. An agent user must therefore never be able to author its own
 * consent, which is what the `userType === "human"` check below enforces.
 */
export async function decideOAuthAuthorization(
  input: OAuthDecisionInput,
  callerUserId: string,
  /**
   * The caller's request context. Required for a pod app: its consent is an
   * approval, and the approve door's agent floor reads it.
   */
  ctx?: Context
): Promise<{ redirectTo: string }> {
  const req = await resolveAuthorizeRequest(input);
  const issuer = requireIssuer();

  if (!input.approve) {
    return {
      redirectTo: buildAuthorizationResponseUrl(req.redirectUri, issuer, {
        error: "access_denied",
        error_description: "The pod owner denied this authorization request",
        state: req.state || null,
      }),
    };
  }

  // Consent is a person's own act in their own browser session. A request
  // carrying a key's grant or an acting agent (any key door) never decides
  // it — otherwise an agent key, remapped to the human it acts for, could
  // mint a sign-in as that human (threat T4, app-person-token.ts).
  // A refusal of WHO decides is FORBIDDEN, as at the approve door's agent
  // floor and the MCP consent (`apiKeys.beginMcpConnect`);
  // `AuthorizeUserError` is for a malformed request.
  if (getActingAgentUserId() || getRequestGrant()) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a person signed in to this pod can authorize a connection.",
    });
  }
  // Nor a Synap app's device token: a 1 h token must
  // never turn itself into a new device (180 days) or an agent connection
  // (90 days) through this door. Consent is a browser act, on the console,
  // in a Kratos session.
  if (isDeviceSession(ctx)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Authorize a connection from your pod's console, in your browser.",
    });
  }

  const caller = await db.query.users.findFirst({
    where: eq(users.id, callerUserId),
    columns: { id: true, userType: true },
  });
  if (!caller || caller.userType !== "human") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only a human pod user can authorize an MCP connection.",
    });
  }

  if (req.client.clientKind === "cimd" && !isMcpClient(req.client)) {
    await assertHoldsPodAccess(caller.id, req.client.clientName);
  }

  // `prompt=login` / `max_age`: a decision on an old sign-in is refused
  // BEFORE anything is written; the screen signs the person in again.
  if (reauthenticationRequired(input, sessionAuthenticatedAt(ctx?.session))) {
    throw new ReauthenticationRequiredError();
  }
  // What travels with the code as a Synap app device's step-up clock: when a
  // credential was last presented AT this pod, never a federated sign-in's
  // time. A "Confirm it's you" needs one made after the request.
  const authTime = kratosCredentialTime(ctx?.session);
  if (
    isDeviceReconfirm(req.client.clientKind, input.prompt) &&
    reauthenticationRequired(input, authTime)
  ) {
    throw new PodCredentialRequiredError(req.client.clientName);
  }

  // Approved for the whole pod (decision 15a58e96): re-derived here, never
  // the screen's copy. It must still hold for THIS request (same document,
  // no `prompt=consent`, no `synap_ask`, something to give), else the person
  // decides on the screen as for any app.
  // The old sign-in was refused above, so this asks only for the approval.
  const decided =
    input.podApproved === true
      ? await podConsentDecision(
          req,
          { userId: caller.id, signInTooOld: false },
          input
        )
      : null;
  if (decided?.decision === "not_allowed") throw decided.refusal;
  const silent = decided?.decision === "silent" ? decided : null;
  const podApproved = silent?.source === "pod" ? silent : null;
  const remembered = silent?.source === "remembered" ? silent : null;
  if (input.podApproved === true && !silent) {
    throw new AuthorizeUserError(
      `${req.client.clientName}'s approval for this pod changed since this page was shown — review it again.`,
      "grant_changed"
    );
  }

  // Proof of presence (W3): connecting an app or an AI client is setup, and
  // this consent approves it in the same call, so the proof names this
  // authorization (its parameters, `oauthConsentId`) — checked here, where the
  // client's KIND is known from the pod's own record, never from the input,
  // before any code or app exists. "Sign in with Synap" (`app`: an app signing
  // the person in, no AI and no key) is unchanged. A pod-approved app asks
  // none: the setup act is the pod admin's approval (a fresh sign-in and
  // its own proof, `apps.adminApprovePodApp`), and what the person is given
  // is only that approval within their own spaces.
  if (req.client.clientKind !== "app" && !silent) {
    await assertPresenceForRequest({
      userId: caller.id,
      kind: "oauth_consent",
      // The VALIDATED request: the same values the browser read from the
      // authorize URL, now known to be present and to name this client.
      id: await oauthConsentId({
        clientId: req.client.clientId,
        redirectUri: req.redirectUri,
        codeChallenge: req.codeChallenge,
        state: req.state,
      }),
      proof: input.presence ?? null,
      door: "oauth.consent",
      requestedFrom: req.client.clientName,
    });
  }

  // A pod app: the consent files AND approves its `app/connect` request (F9)
  // before any code exists; the code then redeems to THAT approved app.
  let appId: string | null = null;
  let scopes = req.grantedScopes;
  if (req.client.clientKind === "cimd" && !isMcpClient(req.client)) {
    if (!ctx) {
      throw new Error(
        "decideOAuthAuthorization: a pod app needs the caller's context"
      );
    }
    const { permissions } = appPermissions(req);
    if (permissions.length === 0) {
      throw new AuthorizeUserError(
        "This app asks for nothing a pod app can be given (it declared no permission it requested).",
        "nothing_to_give"
      );
    }
    if (silent) {
      // A silent authorization skips the connect that floors an agent
      // credential (`connectOAuthApp`): the same floor, here.
      assertOwnerCredential("sign in to an app", {
        agentUserId: ctx.agentUserId,
        keyType: ctx.keyType,
      });
    }
    if (remembered) {
      // The person's own earlier consent (`rememberedConnection`): the code
      // redeems to that connection exactly as it is. Nothing is derived from
      // the offer, no proposal is filed, the stored approval is not touched.
      appId = remembered.appId;
      const now = await currentOAuthAppApproval(caller.id, req.client.clientId);
      scopes = now?.access
        ? [...now.access.permissions]
        : [
            ...new Set(
              (await currentOAuthApproval(caller.id, req.client.clientId)).map(
                (r) => r.permission
              )
            ),
          ];
    } else if (podApproved) {
      // The person already holds a connection that still acts as them: the
      // code redeems to it as it is (never widened, never narrowed by the
      // approval). Otherwise the approval connects it, within their spaces.
      const held = await liveConnectionOf(caller.id, req.client.clientId);
      const heldApproval = held
        ? await currentOAuthAppApproval(caller.id, req.client.clientId)
        : null;
      const heldGives =
        held !== null &&
        heldApproval !== null &&
        approvalGivesAnything(heldApproval) &&
        (await consentedDocumentHolds(held));
      appId = heldGives
        ? held!.id
        : (
            await connectOAuthApp({
              ownerUserId: caller.id,
              oauthClientId: req.client.clientId,
              name: `${req.client.clientName} (${new URL(req.client.clientId).host})`,
              permissions,
              podWide: [],
              approved: podApproved.pairs,
              // An admin answered, not this person: nothing to remember.
              answered: null,
              ctx,
              presenceChecked: "oauth.podApproved",
            })
          ).appId;
      const now = await currentOAuthAppApproval(caller.id, req.client.clientId);
      scopes = now?.access
        ? [...now.access.permissions]
        : [
            ...new Set(
              (await currentOAuthApproval(caller.id, req.client.clientId)).map(
                (r) => r.permission
              )
            ),
          ];
    } else {
      // The short consent: the asked pairs, re-resolved here (never the
      // screen's copy), and an approval that ADDS.
      const podWide = oauthAppPodWideOffer(
        permissions,
        req.client.requestedPodWide ?? []
      );
      const ask = resolveConsentAsk(
        input.synapAsk,
        await oauthAppOffer(
          caller.id,
          permissions.filter((p) => !podWide.includes(p))
        )
      );
      const name = `${req.client.clientName} (${new URL(req.client.clientId).host})`;
      // v2 (W3d): the full consent sends `access`; a short ask on a connection
      // that holds a v2 access only adds permissions (and Q4's write place).
      const held = await currentOAuthAppApproval(
        caller.id,
        req.client.clientId
      );
      const v2Ask = ask !== null && addsThroughAccess(held?.access);
      if (v2Ask) {
        const notHeld = askPlacesNotHeld(held!.access!, ask!.pairs);
        if (notHeld.length > 0) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `This app asks for a place it does not have yet (${notHeld.join(", ")}): connect it again to choose its places.`,
          });
        }
      }
      if (!v2Ask && input.askWritePlace) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A place for its first change is chosen only when it asks for one.",
        });
      }
      let connected: { appId: string };
      if (v2Ask || (!ask && input.access)) {
        connected = await connectOAuthAppAccess({
          ownerUserId: caller.id,
          oauthClientId: req.client.clientId,
          name,
          asked: accessAskedOf(req.client, permissions),
          ...(v2Ask
            ? {
                add: {
                  permissions: [
                    ...new Set(ask!.pairs.map((p) => p.permission)),
                  ],
                  writePlace: input.askWritePlace ?? null,
                },
              }
            : { access: input.access! }),
          ctx,
          presenceChecked: "oauth.consent",
        });
      } else {
        connected = await connectOAuthApp({
          ownerUserId: caller.id,
          oauthClientId: req.client.clientId,
          name,
          permissions,
          podWide: req.client.requestedPodWide ?? [],
          approved: input.approved ?? [],
          answered: accessAskedOf(req.client, permissions),
          ctx,
          // Checked above, for this authorization (a pod app is never `app`).
          presenceChecked: "oauth.consent",
          ...(ask
            ? {
                ask: ask.pairs.map(({ permission, workspaceId }) => ({
                  permission,
                  workspaceId,
                })),
              }
            : {}),
        });
      }
      appId = connected.appId;
      // What the connection now holds: after an additive consent, more than
      // what was ticked on this screen.
      const now = await currentOAuthAppApproval(caller.id, req.client.clientId);
      scopes = now?.access
        ? [...now.access.permissions]
        : [
            ...new Set(
              (ask
                ? await currentOAuthApproval(caller.id, req.client.clientId)
                : (input.approved ?? [])
              ).map((r) => r.permission)
            ),
          ];
    }
  }

  // An app sign-in records EXACTLY what this person was shown (the same
  // derivation the consent screen rendered); /token never mints wider.
  const appGrant =
    req.client.clientKind === "app"
      ? (await appSignInFor(req.client, caller.id)).grant
      : null;
  if (
    appGrant &&
    input.appSignInFingerprint !== appGrantFingerprint(appGrant)
  ) {
    throw new AuthorizeUserError(
      `What ${req.client.clientName} may do changed since this page was shown — review it again.`,
      "grant_changed"
    );
  }

  const code = await issueAuthorizationCode({
    clientId: req.client.clientId,
    userId: caller.id,
    redirectUri: req.redirectUri,
    scopes,
    codeChallenge: req.codeChallenge,
    resource: req.resource,
    appId,
    appGrant,
    authTime,
    stepUp: isDeviceReconfirm(req.client.clientKind, input.prompt),
  });

  // A silent sign-in on a remembered connection never wins against a
  // revoke: the code exists now, so a revoke from here deletes it (it deletes
  // codes after marking the app revoked, `revokeApp`), and one that came
  // before is seen here.
  if (remembered) {
    const still = await liveConnectionOf(caller.id, req.client.clientId);
    if (!still || still.id !== remembered.appId) {
      await deleteAuthorizationCode(code);
      throw new AuthorizeUserError(
        `${req.client.clientName}'s connection ended while you signed in — connect it again.`,
        "grant_changed"
      );
    }
    await recordRememberedConsent({
      appId: remembered.appId,
      ownerUserId: caller.id,
      oauthClientId: req.client.clientId,
    });
  }

  return {
    redirectTo: buildAuthorizationResponseUrl(req.redirectUri, issuer, {
      code,
      state: req.state || null,
    }),
  };
}
