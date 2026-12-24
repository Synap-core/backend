/**
 * Deployment-level configuration for the pod's OAuth 2.1 authorization server.
 *
 * The two things every endpoint needs and neither `protocol.ts` (pure) nor
 * `store.ts` (storage) should own: WHICH issuer this pod is, and WHICH scopes it
 * is willing to grant.
 */

import {
  CONTROL_PLANE_ISSUER_SCOPES,
  TrustedIssuerService,
  type TrustedIssuer,
} from "@synap/database";
import {
  isPrivilegedMintScope,
  isValidScope,
  type ApiKeyScope,
} from "@synap/database/schema";
import {
  GRANT_SUBJECT_CATALOG,
  assertPermissions,
} from "@synap-core/types/grants";
import { resolveFirstPartyClientName } from "@synap-core/types/vocabulary";

import {
  canonicalizeIssuerUrl,
  nativeRedirectRule,
  type FirstPartyRedirectRule,
} from "./protocol.js";
import type { StoredClient } from "./store.js";

/**
 * Agent type for a grant to any client OTHER than this pod's approved Control
 * Plane — claude.ai, Cursor, anything that points straight at `<pod>/mcp`.
 *
 * Distinct from {@link CP_CONNECTOR_AGENT_TYPE} so the two trust paths stay
 * separable in the data: a pod owner can see, audit and revoke "Claude talked to
 * me directly" independently of "Claude talked to me through the control plane",
 * and /mcp/revoke's `agentType === "claude-web"` security floor can never reach
 * a direct key.
 */
export const OAUTH_AGENT_TYPE = "claude-web-direct";

/**
 * Agent type for the Control Plane's MCP connector (`api.synap.live/mcp`), which
 * proxies `pod__*` tools on a pod key it holds. Founder decision 6 (2026-10-15):
 * this pod's own AS mints that key too — the CP is just an OAuth client whose
 * redirect origin is the approved Control Plane's (see
 * {@link resolveOAuthAgentType}). The SAME agentType the legacy consent-code
 * path (hub-protocol/rest/mcp-redeem.ts) mints, because readers key on it:
 * `services/capability-briefs/door-tool-render.ts` renders `pod__`-prefixed tool
 * names for exactly this agentType.
 */
export const CP_CONNECTOR_AGENT_TYPE = "claude-web";

export type OAuthAgentType =
  typeof OAUTH_AGENT_TYPE | typeof CP_CONNECTOR_AGENT_TYPE;

/** The only agent types whose keys `/revoke` (RFC 7009) may revoke. */
export const OAUTH_REVOCABLE_AGENT_TYPES: readonly OAuthAgentType[] = [
  OAUTH_AGENT_TYPE,
  CP_CONNECTOR_AGENT_TYPE,
];

/**
 * The `api_keys.instance_id` a token minted for (client, human) carries —
 * `oauth:<client_id>:<user_id>`. It is the ONLY link from a minted key back to
 * the client that asked for it (the agent user is shared by every client the
 * same human connects), so the token endpoint writes it and the console's
 * client inventory (`oauthClients.*`) reads it through these two functions.
 * A `dcr_` client id is base64url and never contains `:`, but a CIMD client id
 * is an https URL that always does (`https://…`). A user id never does, so the
 * parse splits at the LAST `:`.
 */
const OAUTH_INSTANCE_PREFIX = "oauth:";

export function oauthKeyInstanceId(clientId: string, userId: string): string {
  return `${OAUTH_INSTANCE_PREFIX}${clientId}:${userId}`;
}

/** Every key minted for one client starts with this (`starts_with` on `instance_id`). */
export function oauthClientInstancePrefix(clientId?: string): string {
  return clientId === undefined
    ? OAUTH_INSTANCE_PREFIX
    : `${OAUTH_INSTANCE_PREFIX}${clientId}:`;
}

/** `oauthKeyInstanceId` read back; null for any other instance id. */
export function parseOauthKeyInstanceId(
  instanceId: string | null | undefined
): { clientId: string; userId: string } | null {
  if (!instanceId?.startsWith(OAUTH_INSTANCE_PREFIX)) return null;
  const rest = instanceId.slice(OAUTH_INSTANCE_PREFIX.length);
  const cut = rest.lastIndexOf(":");
  if (cut <= 0 || cut === rest.length - 1) return null;
  return { clientId: rest.slice(0, cut), userId: rest.slice(cut + 1) };
}

/**
 * The Synap apps (spec 17 §6.2, verified tier v1): a pod app whose client_id
 * origin is EXACTLY `https://<id>.synap.live` for one of these ids is shown as
 * a "Synap app" on the consent screen; every other app is "Unverified". The
 * same exact-origin rule as the browser's hosted-app check, and the ids of the
 * Control Plane's built-in applications plus content-studio and chat (founder
 * decision 7ea7ffbe, 15 Dec 2026: chat.synap.live is an official app).
 *
 * The Control Plane mirrors this list (`src/lib/synap-app-ids.ts`) and
 * reserves every id as a pod name; the `synap-app-ids-reserved` tripwire pins
 * the mirror equal at this repo's pin of control-plane-api. A new id lands in
 * the CP mirror first, then here in the pull request that rolls that pin.
 */
export const SYNAP_APP_IDS = [
  "crm",
  "hub",
  "studio",
  "canvas",
  "devplane",
  "the-arch",
  "content-studio",
  "chat",
] as const;

/**
 * Is this CIMD client_id a Synap app (exact-origin match, https only, no
 * credentials)? Being one is a PRIVILEGE, not only a label: a Synap app's
 * token is held by the person who signs in (`podAppActsAs`), so a lookalike
 * host (`content-studio.synap.live.evil.com`), another scheme or port, or a
 * `user@` prefix the origin would drop never qualifies.
 */
export function isSynapApp(clientId: string): boolean {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  return SYNAP_APP_IDS.some((id) => url.origin === `https://${id}.synap.live`);
}

/**
 * Who the short ask's title names (row 9 of the consent's edge cases, W3b
 * review N1): a Synap app by its name; any other app by its DOMAIN, never
 * by the `client_name` it chose for itself (its own words, which an
 * unverified app can set to anything, "Synap Chat" included).
 */
export function askAppName(client: {
  clientId: string;
  clientName: string;
}): string {
  if (isSynapApp(client.clientId)) return client.clientName;
  try {
    return new URL(client.clientId).host || client.clientName;
  } catch {
    return client.clientId;
  }
}

/**
 * Who a pod app's (CIMD client's) access token acts as — the `synap_acts_as`
 * of its /token answer (spec 17 §6.6 extension).
 *
 * An app is not an AI agent (founder, 12 Nov 2026: "connecting is the
 * approval"): EVERY pod app's token is HELD BY THE PERSON who consented
 * (`app_person`, services/app-person-token.ts), so their own clicks in the
 * app write as them, "via <app>", within what they ticked and their own
 * rights. Being a Synap app (`isSynapApp`) is now a label and one privilege:
 * only a Synap app's token may carry the review verbs (`appSignInReach`).
 * This replaces the 22 Oct 2026 rule (person for a Synap app, its own
 * ask-first agent for every other app).
 *
 * `"agent"` stays in the type: an older pod answers it, and the SDK reads it.
 */
export type PodAppActsAs = "person" | "agent";

export function podAppActsAs(): PodAppActsAs {
  return "person";
}

/**
 * The FIRST-PARTY native clients: the Synap apps, declared HERE and
 * shipped with every pod release — never a DCR row, never a database row, so
 * every pod knows them with no registration. Closed: a `client_id` not in this
 * table is never first-party, whatever it looks like.
 *
 * Their code mints a PERSON DEVICE token (1 h) and a rotating refresh token
 * (30-day idle, 180-day absolute cap), one family per signed-in device
 * (`services/person-device-token.ts`, the one mint door).
 *
 * Consent is ALWAYS a one-click confirm, never silent: a loopback
 * redirect cannot prove which program is listening (RFC 8252 §8.6), and the
 * Relay claimed-https link is not live yet. Names come from the vocabulary
 * door (`resolveFirstPartyClientName`), never from this table.
 */
export const FIRST_PARTY_CLIENTS = {
  "synap-desktop": {
    redirects: [{ kind: "loopback", path: "/oauth/callback" }],
  },
  "synap-relay": {
    redirects: [
      { kind: "claimed-https", uri: "https://synap.live/app/oauth/callback" },
      { kind: "private-scheme", uri: "live.synap.relay:/oauth/callback" },
    ],
  },
} as const satisfies Record<
  string,
  { redirects: readonly FirstPartyRedirectRule[] }
>;

export type FirstPartyClientId = keyof typeof FIRST_PARTY_CLIENTS;

export const FIRST_PARTY_CLIENT_IDS = Object.keys(
  FIRST_PARTY_CLIENTS
) as FirstPartyClientId[];

/** Is this client_id one of the Synap apps? Exact, own-property lookup. */
export function isFirstPartyClientId(
  clientId: string | null | undefined
): clientId is FirstPartyClientId {
  return (
    typeof clientId === "string" &&
    Object.prototype.hasOwnProperty.call(FIRST_PARTY_CLIENTS, clientId)
  );
}

/**
 * A first-party client as every AS door sees a client: resolved from the code
 * registry, never from `oauth_clients` (which DCR writes) — so a
 * self-registered client can never become one, and no row can change one.
 * Its name comes from the vocabulary door; it lists no redirect URIs, only
 * rules (`clientAcceptsRedirect`). Null for any other client_id.
 */
export function resolveFirstPartyClient(
  clientId: string | null | undefined
): StoredClient | null {
  if (!isFirstPartyClientId(clientId)) return null;
  return {
    clientId,
    clientKind: "first_party",
    clientName: resolveFirstPartyClientName(clientId),
    redirectUris: [],
    firstPartyRedirects: FIRST_PARTY_CLIENTS[clientId].redirects,
    scopes: [],
    requestedPermissions: [],
    // Shipped with the pod, never registered: no registration date to show.
    createdAt: new Date(0),
  };
}

/**
 * Scopes this AS advertises and is willing to grant, in POD grammar.
 *
 * Pod grammar (dot) rather than the CP's wire grammar (colon) because these
 * strings are what ends up on the minted `api_keys` row, and
 * `mapCpScopesToPodScopes` — which owns the mcp→hub-protocol peering rule — is
 * tolerant of both spellings. Inbound requests are normalized to this grammar by
 * `normalizeRequestedScopes` before any intersection, so a client that asks in
 * either grammar gets exactly what it asked for rather than falling through to
 * the registered default.
 *
 * `offline_access` is deliberately absent: an MCP client is issued no refresh
 * token, and a pod app gets one without asking (see
 * `buildAuthorizationServerMetadata`), so advertising it would be a lie a
 * client acts on.
 */
export const OAUTH_SUPPORTED_SCOPES = ["mcp.read", "mcp.write"] as const;

/**
 * The scope of a client that signs a PERSON in on a device: its token is the
 * person on this pod's app API (`/trpc` and the routes beside it), the same
 * person device token the built-in Synap apps get (`FIRST_PARTY_CLIENTS`,
 * `services/person-device-token.ts`). Founder decision 2026-11-05: any app
 * may be such a client, registered like every app by its client metadata
 * document; the pod names none of them in code.
 *
 * Only a DOCUMENT that declares it makes a client one (`personDeviceClient`),
 * never a request: DCR registers within `OAUTH_SUPPORTED_SCOPES` (which never
 * holds it), and a document that also asks for `synap_requests` is refused.
 * The person confirms every sign-in on the consent screen, which names the
 * client by its domain.
 */
export const PERSON_SCOPE = "person";

/** What the AS metadata advertises (`scopes_supported`). */
export const OAUTH_ADVERTISED_SCOPES = [
  ...OAUTH_SUPPORTED_SCOPES,
  PERSON_SCOPE,
] as const;

/**
 * A client whose metadata document declares the `person` scope, as every AS
 * door sees it: the same device sign-in as the built-in Synap apps
 * (`clientKind: "first_party"`), its redirect rules derived from the URIs its
 * document lists (`nativeRedirectRule`; an https one is exact). Null for any
 * other client, so the caller keeps the client it had.
 *
 * Safe on a cached row: a document validated before `person` existed was
 * cached with `mcp.*` scopes only, so no old row can become one.
 */
export function personDeviceClient(
  client: StoredClient | null | undefined
): StoredClient | null {
  if (!client || client.clientKind !== "cimd") return null;
  if (!client.scopes.includes(PERSON_SCOPE)) return null;
  return {
    ...client,
    clientKind: "first_party",
    firstPartyRedirects: client.redirectUris.map(
      (uri) =>
        nativeRedirectRule(uri) ?? { kind: "claimed-https" as const, uri }
    ),
    scopes: [],
    requestedPermissions: [],
  };
}

/**
 * What a pod APP (website client, CIMD) may ask a person for in its metadata
 * document's `synap_requests`: `<subject>.<action>` for every subject x action
 * the grant catalog offers a person to give. Derived from
 * `GRANT_SUBJECT_CATALOG`, the catalog the consent screen draws its ticks from,
 * and checked by `assertPermissions`, the check `client-metadata.ts` runs on
 * every request, so this list never drifts from what the server accepts. It is
 * a SUBSET of the grammar (a valid pattern outside it, `vault.redeem` or `*`,
 * is still accepted), not a second grammar.
 *
 * Deliberately NOT in `scopes_supported`: an app's `scope` parameter is
 * narrowed to `OAUTH_SUPPORTED_SCOPES` (client-metadata.ts), so advertising
 * these there would invite a request the server drops. Advertised as the
 * `synap_app_permissions` extension instead.
 */
export const OAUTH_APP_PERMISSIONS: readonly string[] =
  GRANT_SUBJECT_CATALOG.flatMap((spec) =>
    spec.actions.map((action) => `${spec.subject}.${action}`)
  );
assertPermissions(OAUTH_APP_PERMISSIONS);

/** Granted when a client registers or authorizes without naming any scope. */
export const OAUTH_DEFAULT_SCOPES = ["mcp.read", "mcp.write"] as const;

/**
 * The pod's canonical issuer, or null when `PUBLIC_URL` is unset/unusable.
 *
 * RFC 8414 §2 requires the metadata `issuer` to be the exact string a client can
 * both concatenate endpoint paths onto AND compare byte-for-byte against the
 * origin it fetched the document from — so an AS that cannot name itself
 * canonically must not serve metadata at all. Every endpoint returns 503 rather
 * than guessing from the request Host header, which is attacker-controlled and
 * would let a Host-spoofed request mint a document pointing at another origin.
 *
 * Read at call time (not module load) so tests and a re-exec'd process see the
 * current environment.
 */
export function resolveIssuer(): string | null {
  return canonicalizeIssuerUrl(process.env.PUBLIC_URL, {
    // Loopback http is a development affordance only. In production the issuer
    // must be https, matching `normalizeIssuerUrl`'s rule for trusted issuers.
    allowInsecureLoopback: process.env.NODE_ENV !== "production",
  });
}

/**
 * Normalize inbound scope strings to pod grammar.
 *
 * claude.ai and the CP speak `mcp:read`; the pod's `api_keys.scope` column holds
 * `mcp.read`. Normalizing BEFORE `narrowScopes` intersects matters: without it,
 * a request for `mcp:read` alone would intersect to nothing against a client
 * registered for `["mcp.read","mcp.write"]`, and the empty-intersection fallback
 * would silently grant WRITE to a caller that only asked to read.
 */
export function normalizeRequestedScopes(
  requested: readonly string[]
): string[] {
  return requested.map((s) => s.replace(/:/g, "."));
}

/**
 * Functional default scope set for an MCP agent key — the same capability
 * surface as `INTEGRATION_HUB_SCOPES.custom`. An MCP agent drives the pod's
 * `/mcp` endpoint, which dispatches through the hub, so it needs both the
 * `mcp.*` scopes AND their `hub-protocol.*` peers to function end-to-end.
 */
export const MCP_CONNECT_DEFAULT_SCOPES: readonly ApiKeyScope[] = [
  "hub-protocol.read",
  "hub-protocol.write",
  "mcp.read",
  "mcp.write",
];

/**
 * Map requested scopes in either grammar — the CP's (`mcp:read`, colon) or the
 * pod's (`mcp.read`, dot) — to valid pod `api_keys` scopes, and ensure the
 * hub-protocol peer of each mcp scope is present so the minted key can actually
 * drive the pod's `/mcp` endpoint (MCP tool dispatch gates on the matching
 * `hub-protocol.*` scope). Unknown/invalid scopes are dropped; an empty result
 * falls back to the functional default set.
 *
 * A privileged scope (`PRIVILEGED_MINT_SCOPES`: `setup.agent`,
 * `providers.write`, …) is dropped too. These scopes are requested by the
 * CLIENT (an OAuth `scope` parameter, a consent code's stored scopes), and an
 * MCP connection is data access: operator authority is minted only by a pod
 * admin's own session (`services/privileged-mint.ts`). Before this, any DCR
 * client could ask for `setup.agent` and get it on the consenting person's
 * key (pre-launch audit F7, 2026-10-28).
 *
 * Shared by both mint doors: `/token` (this AS) and the legacy `/mcp/redeem`.
 */
export function mapCpScopesToPodScopes(
  raw: readonly string[] | null | undefined
): ApiKeyScope[] {
  if (!raw || raw.length === 0) return [...MCP_CONNECT_DEFAULT_SCOPES];

  const mapped = new Set<ApiKeyScope>();
  for (const s of raw) {
    // CP grammar separates with ':' (mcp:read); pod grammar uses '.' (mcp.read).
    const normalized = s.replace(/:/g, ".").trim();
    if (isValidScope(normalized) && !isPrivilegedMintScope(normalized))
      mapped.add(normalized);
  }

  // An MCP grant needs the matching hub-protocol scope to function (tool dispatch
  // rides the hub). Read implies hub-protocol.read; write implies both.
  if (mapped.has("mcp.read")) mapped.add("hub-protocol.read");
  if (mapped.has("mcp.write")) {
    mapped.add("hub-protocol.write");
    mapped.add("hub-protocol.read");
  }

  if (mapped.size === 0) return [...MCP_CONNECT_DEFAULT_SCOPES];
  return Array.from(mapped);
}

/** True when the registry row is this pod's APPROVED Control Plane. */
function isApprovedControlPlane(issuer: TrustedIssuer): boolean {
  return (
    issuer.status === "approved" &&
    Array.isArray(issuer.allowedScopes) &&
    CONTROL_PLANE_ISSUER_SCOPES.every((s) => issuer.allowedScopes.includes(s))
  );
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Which agent a `/token` grant mints for, decided by WHERE the code was
 * delivered: a redirect_uri on the origin of this pod's approved Control Plane
 * (`trusted_issuers`, status approved, holding the full
 * `CONTROL_PLANE_ISSUER_SCOPES` set — the same test every CP-only door uses)
 * is the CP connector; every other client is a direct one.
 *
 * Why the redirect origin and not the client's self-declared name: DCR is
 * public, so `client_name` is attacker-chosen, but the code is only ever
 * delivered to a registered https redirect_uri. A client that registers a CP
 * callback can never see its own code — the CP receives it and refuses the
 * unknown `state` — so claiming the CP's origin buys nothing.
 *
 * A failed registry read THROWS (the caller answers server_error): guessing
 * "direct" on a read error would silently mint the CP connector a key its
 * readers mis-render — the failure must stay visible.
 */
export async function resolveOAuthAgentType(
  redirectUri: string,
  issuers: Pick<TrustedIssuerService, "list"> = new TrustedIssuerService()
): Promise<OAuthAgentType> {
  const redirectOrigin = originOf(redirectUri);
  if (!redirectOrigin) return OAUTH_AGENT_TYPE;
  const approved = (await issuers.list()).filter(isApprovedControlPlane);
  return approved.some((i) => originOf(i.issuerUrl) === redirectOrigin)
    ? CP_CONNECTOR_AGENT_TYPE
    : OAUTH_AGENT_TYPE;
}
