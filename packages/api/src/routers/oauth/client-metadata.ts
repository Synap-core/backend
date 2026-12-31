/**
 * Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document):
 * how a POD APP identifies itself to this authorization server (spec 17 §6.1,
 * founder decision F1).
 *
 * The app's `client_id` is an https URL on the app's own domain, and the JSON
 * document at that URL is its registration. Identity = the domain, proven by
 * the fact that the app controls what is served there; nothing is registered
 * per pod. DCR (`/register`) stays for MCP clients (claude.ai registers before
 * any user is known) and is untouched here.
 *
 * SECURITY — the pod fetches a URL a stranger chose, at an unauthenticated
 * endpoint. That is a confused-deputy surface (T4) and an amplification surface
 * (T11), so this module is the ONLY place a client URL is ever fetched, and the
 * fetch is the codebase's SSRF-safe one:
 *   - the URL itself: https, no userinfo / query / fragment / dot segments,
 *     already in canonical form, ≤ 512 chars, not an IP literal, not this pod;
 *   - `resolvePublicIssuerEndpoint` refuses local hostnames and any DNS answer
 *     that is not publicly routable, and `pinnedHttpsGet` connects to the IP it
 *     checked (no second lookup, no rebinding window);
 *   - no redirect followed, 5 s for the whole exchange, 8 KB, application/json;
 *   - at most one fetch in flight per client_id, and the validated document is
 *     cached in `oauth_clients` (fresh for its Cache-Control, floored at 5 min,
 *     capped at 24 h);
 *   - at most `CIMD_FETCH_MAX` fetches per 10 min for the whole process
 *     (review O-2): on a shared address `/authorize` is budgeted per client_id,
 *     a value the caller picks, so a stranger inventing one per request would
 *     otherwise buy a fetch per request.
 *
 * The document is then validated as a whole before anything is cached: its
 * `client_id` must equal the URL byte for byte (a document cannot speak for
 * another URL), every `redirect_uri` is https on the SAME ORIGIN as the
 * client_id (Synap policy, stricter than the draft: the code can only ever go
 * back to the domain that is the app's identity), and the client is public
 * (`token_endpoint_auth_method` "none", no `client_secret*`). One exception:
 * a document declaring the `person` scope (a native app signing a person in,
 * config.ts) may also list RFC 8252 native redirects (`nativeRedirectRule`).
 */

import { createHash } from "node:crypto";
import { createLogger } from "@synap-core/core";
import {
  assertPermissions,
  InvalidPermissionError,
} from "@synap/governance-policy/grants";
import {
  isPodWideReadPermission,
  type RequestedKindGroup,
} from "@synap/database/schema";
import {
  isPodPlaceWritePermission,
  KindsRequestError,
  permissionsForKinds,
} from "@synap-core/types/grants";

import {
  resolvePublicIssuerEndpoint,
  type IssuerDnsLookup,
} from "../../utils/issuer-url-safety.js";
import { pinnedHttpsGet } from "../../utils/pinned-https-get.js";
import { sniffImageType } from "../../services/media-copy/image-sniff.js";
import { SETTING_ICON_MAX } from "@synap-core/types/capability-manifest";
import { INLINE_IMAGE_MIME_TYPES } from "@synap-core/types/presentation";
import {
  ClientMetadataError,
  assertClientMetadataUrl,
} from "./client-id-url.js";
import {
  OAUTH_SUPPORTED_SCOPES,
  PERSON_SCOPE,
  normalizeRequestedScopes,
} from "./config.js";
import { nativeRedirectRule, parseScopeParam } from "./protocol.js";
import {
  findClient,
  upsertCimdClient,
  type CimdClientInput,
  type StoredClient,
} from "./store.js";

/** See the `: any` rationale in hub-protocol/rest/_shared.ts (TS2742). */
const logger: any = createLogger({ module: "pod-oauth-cimd" });

/**
 * 8 KB, raised from 5 KB with the request cap (32 → 48, founder 2026-10-27):
 * Content Studio's document measured 3.6 KB at 32 requests and 5.1 KB at 48
 * (~98 bytes a request), so 5 KB no longer held a 48-request app.
 */
export const CIMD_MAX_BYTES = 8 * 1024;
export const CIMD_TIMEOUT_MS = 5_000;
/** Fresh window bounds for a cached document. */
export const CIMD_MIN_TTL_MS = 5 * 60 * 1000;
export const CIMD_MAX_TTL_MS = 24 * 60 * 60 * 1000;
/** A copy this young is used when a refresh FAILS to fetch (not when invalid). */
export const CIMD_STALE_GRACE_MS = 24 * 60 * 60 * 1000;
/**
 * Document fetches per window, pod-wide. A fresh cached copy spends nothing,
 * and a spent budget is a fetch failure, so a known app keeps its copy (the
 * 24 h grace): only a document the pod has never read waits.
 */
export const CIMD_FETCH_MAX = 120;
export const CIMD_FETCH_WINDOW_MS = 10 * 60 * 1000;
/**
 * A copy fetched this recently is never read again EARLY (`CimdReadOptions.
 * rereadIf`): an early re-read costs at most one fetch per app a minute,
 * whatever asks for it, on top of the pod-wide budget.
 */
export const CIMD_REREAD_FLOOR_MS = 60 * 1000;

const CIMD_MAX_REDIRECT_URIS = 8;
const CIMD_MAX_CLIENT_NAME_LENGTH = 100;
/**
 * 48 (founder 2026-10-27; was 32, which Content Studio filled). Mirrored by
 * the SDK's `MAX_REQUESTS`. It counts ENTRIES (decision 51ad8d1e F4): one
 * entry that lists its kinds counts once, however many kinds it names.
 */
const CIMD_MAX_REQUESTS = 48;
const CIMD_MAX_REASON_LENGTH = 200;
const CIMD_MAX_TEMPLATES = 8;
/** A Contract B workspace-template slug (`ensureTemplate`). */
const TEMPLATE_SLUG_RE = /^[a-z0-9][a-z0-9._/-]{0,99}$/;

export {
  CIMD_MAX_URL_LENGTH,
  ClientMetadataError,
  assertClientMetadataUrl,
  isClientMetadataUrl,
} from "./client-id-url.js";

/** The document could not be READ (network, status, size, type). */
class ClientMetadataFetchError extends ClientMetadataError {}

/** What a valid document contributes to the `oauth_clients` cache row. */
export interface ValidatedClientMetadataDocument {
  clientName: string;
  redirectUris: string[];
  /**
   * `scope` ∩ the scopes this AS supports (`mcp.*`), or exactly `["person"]`
   * for a document that signs a person in (`PERSON_SCOPE`).
   */
  scopes: string[];
  /** `synap_requests[].permission`, grant grammar. */
  requestedPermissions: string[];
  /**
   * The ones declared POD-WIDE (`synap_requests[].scope = "pod"`, decision
   * e1b59d38 "B"): a subset of `requestedPermissions`, each a read of one
   * named kind (`isPodWideReadPermission`).
   */
  requestedPodWide: string[];
  /**
   * The ones declared at the POD PLACE too (`synap_requests[].podPlace:
   * true`, decision 097415a5): a subset of `requestedPermissions`, each a
   * write on the pod-place list (`isPodPlaceWritePermission`). Additive: the
   * write is still offered per space, and a pod that does not know the key
   * ignores it.
   */
  requestedPodPlace: string[];
  /**
   * The entries that list their kinds (decision 51ad8d1e F4), as declared:
   * `{permission: "entity.read", kinds: ["note", "task"]}`, kinds each once.
   * `requestedPermissions` holds them expanded per kind (D4); this keeps the
   * grouping for the consent's one row "Records: N kinds". Display only.
   */
  requestedKindGroups: RequestedKindGroup[];
  /**
   * `synap_requests[].reason` by permission, as display text
   * (`displayReason`); a permission sent with no reason has no entry.
   */
  requestedReasons: Record<string, string>;
  /** `synap_templates`: workspace-template slugs the consent may offer. */
  requestedTemplates: string[];
  clientUri: string | null;
  initiateLoginUri: string | null;
  /** `logo_uri`, when it is on the app's own origin (`ownLogo`); else null. */
  logoUri: string | null;
}

function sameOriginHttpsUrl(
  value: unknown,
  origin: string,
  field: string
): string {
  if (typeof value !== "string") {
    throw new ClientMetadataError(`${field} must be a string`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ClientMetadataError(`${field} is not an absolute URL`);
  }
  if (parsed.protocol !== "https:") {
    throw new ClientMetadataError(`${field} must use https`);
  }
  if (parsed.username || parsed.password || parsed.hash) {
    throw new ClientMetadataError(
      `${field} must not contain credentials or a fragment`
    );
  }
  if (parsed.origin !== origin) {
    throw new ClientMetadataError(
      `${field} must be on the same origin as the client_id (${origin})`
    );
  }
  return value;
}

/** The longest `logo_uri` read. */
const LOGO_URI_MAX_LENGTH = 2000;
/** The picture is decoration: a slow one is not waited for. */
export const LOGO_TIMEOUT_MS = 2_000;
/** Its bytes, as base64, fit the console's inline picture (`SETTING_ICON_MAX`). */
export const LOGO_MAX_BYTES = 12 * 1024;

/**
 * The picture a document names, or null. It is decoration: one that is missing,
 * malformed or on another origin (a CDN) is left out, never a reason to refuse
 * the document (it was ignored before 0614).
 */
function ownLogo(value: unknown, origin: string): string | null {
  if (typeof value !== "string" || value.length > LOGO_URI_MAX_LENGTH) {
    return null;
  }
  try {
    return sameOriginHttpsUrl(value, origin, "logo_uri");
  } catch {
    return null;
  }
}

/**
 * One `synap_requests[].permission`: what an app may ASK for is exactly what an
 * agent key may hold (founder decision 4, 2026-10-26: apps = agents), so the
 * check is the one every key door runs, `assertPermissions` — any valid
 * grant-grammar pattern, gate verbs (`playbook.run`, `entity.deal.transition`)
 * and `*` included. Asking is not getting: the person ticks what the app gets
 * on the consent screen, in spaces where they may give it, and every act then
 * runs the agent ladder — an app's own agent never approves
 * (`refuseAgentProposalApprover`) and proposes under `ask-first`.
 */
function assertAppPermission(permission: string): void {
  try {
    assertPermissions([permission]);
  } catch (err) {
    if (err instanceof InvalidPermissionError) {
      throw new ClientMetadataError(`synap_requests: ${err.message}`);
    }
    throw err;
  }
}

/**
 * One `synap_requests[].scope`: absent or `"space"` (given per space, the
 * default) or `"pod"` (given everywhere in the pod, one tick). `"pod"` is
 * accepted ONLY on a read (`isPodWideReadPermission`: one kind, every kind, or
 * a subject on the pod-wide list; decision e1b59d38 "B", widened 2026-11-09):
 * writes, gate verbs, an act (`chat.stream`), a whole kind or subject and
 * every subject outside the list stay per space, and a document asking
 * otherwise is refused, as an invalid permission is.
 */
function requestScope(permission: string, scope: unknown): "space" | "pod" {
  if (scope === undefined || scope === "space") return "space";
  if (scope !== "pod") {
    throw new ClientMetadataError(
      `synap_requests scope must be "space" or "pod" (for ${permission})`
    );
  }
  if (!isPodWideReadPermission(permission)) {
    throw new ClientMetadataError(
      `synap_requests: "${permission}" cannot be asked pod-wide: only a read can (entity.<kind>.read, entity.read, or the read of a subject on the pod-wide list); every other permission is given in a space`
    );
  }
  return "pod";
}

/**
 * One `synap_requests[].podPlace` (decision 097415a5): absent or `false`
 * (spaces only, as before) or `true` (offered at the POD PLACE too, the rows
 * in no space, besides the spaces). An ADDITIVE key, not a `scope` value: a
 * pod that does not know it ignores it and offers the write per space. `true`
 * is accepted ONLY on a write of the pod-place list
 * (`isPodPlaceWritePermission`), never on a read, never with `scope: "pod"`
 * (a pod-wide read is its own place); a document asking otherwise is
 * refused, as an invalid permission is.
 */
function requestPodPlace(
  permission: string,
  podPlace: unknown,
  scope: "space" | "pod"
): boolean {
  if (podPlace === undefined || podPlace === false) return false;
  if (podPlace !== true) {
    throw new ClientMetadataError(
      `synap_requests podPlace must be true or false (for ${permission})`
    );
  }
  if (scope === "pod" || !isPodPlaceWritePermission(permission)) {
    throw new ClientMetadataError(
      `synap_requests: "${permission}" cannot be asked at the pod place: only a write on the pod-place list can (entity[.<kind>].create|update, view.create|update|update_content, document.create|update, relation.create), never with scope "pod"`
    );
  }
  return true;
}

/**
 * The permissions one `synap_requests` entry asks: its `permission`, or,
 * with `kinds`, that permission once per kind (`permissionsForKinds`,
 * decision 51ad8d1e F4). `kinds` must be a non-empty array of kind slugs on
 * an every-kind record permission (`entity.read`, `entity.create`…).
 */
function entryPermissions(permission: string, kinds: unknown): string[] {
  if (kinds === undefined) return [permission];
  if (!Array.isArray(kinds)) {
    throw new ClientMetadataError(
      `synap_requests kinds must be an array of kind slugs (for ${permission})`
    );
  }
  try {
    return permissionsForKinds(permission, kinds);
  } catch (err) {
    if (err instanceof KindsRequestError) {
      throw new ClientMetadataError(`synap_requests: ${err.message}`);
    }
    throw err;
  }
}

/** Removed from a reason: they could make it read as something else. */
function isHiddenChar(cp: number): boolean {
  return (
    (cp >= 0x200b && cp <= 0x200f) || // zero-width, LRM / RLM
    (cp >= 0x202a && cp <= 0x202e) || // bidi embeddings and overrides
    (cp >= 0x2066 && cp <= 0x2069) || // bidi isolates
    cp === 0xfeff
  );
}

/**
 * A `synap_requests[].reason` as display text (review, be-admin contract
 * `app.permissions[i].reason`): the developer's own words, which the consent
 * screen shows as TEXT and never as a reason to trust the app. Control
 * characters read as spaces, invisible and bidi-control characters are
 * removed, whitespace runs collapse; empty means no reason. The length is
 * already bounded (`CIMD_MAX_REASON_LENGTH`).
 */
export function displayReason(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) out += " ";
    else if (!isHiddenChar(cp)) out += ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Validate a fetched document against the URL it was fetched from. */
export function validateClientMetadataDocument(
  doc: unknown,
  clientId: string
): ValidatedClientMetadataDocument {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new ClientMetadataError("the document is not a JSON object");
  }
  const d = doc as Record<string, unknown>;
  const origin = new URL(clientId).origin;

  if (d.client_id !== clientId) {
    throw new ClientMetadataError(
      "the document's client_id does not equal the URL it was served from"
    );
  }

  // ── public client only ───────────────────────────────────────────────────
  if (Object.keys(d).some((k) => k.startsWith("client_secret"))) {
    throw new ClientMetadataError(
      "the document declares a client secret; only public clients (PKCE) are supported"
    );
  }
  if (
    d.token_endpoint_auth_method !== undefined &&
    d.token_endpoint_auth_method !== "none"
  ) {
    throw new ClientMetadataError(
      'token_endpoint_auth_method must be "none" (public client + PKCE)'
    );
  }
  if (d.grant_types !== undefined) {
    if (
      !Array.isArray(d.grant_types) ||
      !d.grant_types.every(
        (g) => g === "authorization_code" || g === "refresh_token"
      ) ||
      !d.grant_types.includes("authorization_code")
    ) {
      throw new ClientMetadataError(
        "grant_types must include authorization_code and nothing but refresh_token besides"
      );
    }
  }
  if (d.response_types !== undefined) {
    if (
      !Array.isArray(d.response_types) ||
      d.response_types.some((t) => t !== "code")
    ) {
      throw new ClientMetadataError('response_types must be ["code"]');
    }
  }

  // ── what it may ask for ──────────────────────────────────────────────────
  if (d.scope !== undefined && typeof d.scope !== "string") {
    throw new ClientMetadataError("scope must be a space-delimited string");
  }
  const declaredScopes = normalizeRequestedScopes(
    parseScopeParam(d.scope as string | undefined)
  );
  // A client that signs a person in (`person`, config.ts): its token is the
  // person, so it is nothing else besides — no `mcp.*` key, no pod-app grant.
  const signsInPerson = declaredScopes.includes(PERSON_SCOPE);
  if (
    signsInPerson &&
    Array.isArray(d.synap_requests) &&
    d.synap_requests.length > 0
  ) {
    throw new ClientMetadataError(
      `a document that declares the "${PERSON_SCOPE}" scope signs a person in and cannot also declare synap_requests`
    );
  }
  const scopes = signsInPerson
    ? [PERSON_SCOPE]
    : [
        ...new Set(
          declaredScopes.filter((s) =>
            (OAUTH_SUPPORTED_SCOPES as readonly string[]).includes(s)
          )
        ),
      ];

  // ── redirect_uris: https, same origin as the client_id; a client that
  // signs a person in may also name a native one (RFC 8252: loopback, or a
  // private-use scheme), `nativeRedirectRule` ─────────────────────────────
  if (!Array.isArray(d.redirect_uris) || d.redirect_uris.length === 0) {
    throw new ClientMetadataError(
      "redirect_uris is required and must be a non-empty array"
    );
  }
  if (d.redirect_uris.length > CIMD_MAX_REDIRECT_URIS) {
    throw new ClientMetadataError(
      `at most ${CIMD_MAX_REDIRECT_URIS} redirect_uris are accepted`
    );
  }
  const redirectUris = d.redirect_uris.map((u) =>
    signsInPerson && typeof u === "string" && nativeRedirectRule(u)
      ? u
      : sameOriginHttpsUrl(u, origin, "redirect_uri")
  );

  // ── display + links ──────────────────────────────────────────────────────
  let clientName = new URL(clientId).host;
  if (d.client_name !== undefined) {
    if (typeof d.client_name !== "string" || d.client_name.trim() === "") {
      throw new ClientMetadataError("client_name must be a non-empty string");
    }
    if (d.client_name.trim().length > CIMD_MAX_CLIENT_NAME_LENGTH) {
      throw new ClientMetadataError(
        `client_name is longer than ${CIMD_MAX_CLIENT_NAME_LENGTH} characters`
      );
    }
    clientName = d.client_name.trim();
  }
  const clientUri =
    d.client_uri === undefined
      ? null
      : sameOriginHttpsUrl(d.client_uri, origin, "client_uri");
  const initiateLoginUri =
    d.initiate_login_uri === undefined
      ? null
      : sameOriginHttpsUrl(d.initiate_login_uri, origin, "initiate_login_uri");
  // The pod reads the picture itself (`readLogo`) and shows it only for an app an
  // admin approved or the person already allowed (consent.ts `PodConsentView`):
  // no browser loads it, and an app nobody approved shows no logo (T7).
  const logoUri = ownLogo(d.logo_uri, origin);

  const requestedPermissions: string[] = [];
  // A permission listed twice keeps its first entry's reason.
  const requestedReasons = new Map<string, string>();
  // Each permission's scope as first declared: "space" (default) or "pod".
  const scopeOf = new Map<string, "space" | "pod">();
  // The permissions declared at the pod place too (any entry naming it).
  const podPlaceOf = new Set<string>();
  // The entries that list their kinds, as declared (F4).
  const requestedKindGroups: RequestedKindGroup[] = [];
  if (d.synap_requests !== undefined) {
    if (!Array.isArray(d.synap_requests)) {
      throw new ClientMetadataError("synap_requests must be an array");
    }
    if (d.synap_requests.length > CIMD_MAX_REQUESTS) {
      throw new ClientMetadataError(
        `at most ${CIMD_MAX_REQUESTS} synap_requests are accepted`
      );
    }
    for (const r of d.synap_requests) {
      if (!r || typeof r !== "object" || Array.isArray(r)) {
        throw new ClientMetadataError(
          "each synap_requests entry must be an object"
        );
      }
      const { permission, reason, scope, kinds, podPlace } = r as Record<
        string,
        unknown
      >;
      if (typeof permission !== "string") {
        throw new ClientMetadataError(
          "each synap_requests entry needs a permission string"
        );
      }
      if (
        reason !== undefined &&
        (typeof reason !== "string" || reason.length > CIMD_MAX_REASON_LENGTH)
      ) {
        throw new ClientMetadataError(
          `synap_requests reason must be a string of at most ${CIMD_MAX_REASON_LENGTH} characters`
        );
      }
      // One entry may list its kinds (F4): `{permission: "entity.read",
      // kinds: ["note", "task"]}` asks `entity.note.read` and
      // `entity.task.read`, each checked and granted per kind (D4), with the
      // entry's reason and scope. Without `kinds`, the entry is one
      // permission, as before.
      const expanded = entryPermissions(permission, kinds);
      if (kinds !== undefined) {
        requestedKindGroups.push({
          permission: permission.trim(),
          // `entity.<kind>.<action>` → its kind (`permissionsForKinds`).
          kinds: expanded.map((p) => p.split(".")[1]!),
        });
      }
      for (const one of expanded) {
        assertAppPermission(one);
        const asked = requestScope(one, scope);
        const before = scopeOf.get(one);
        if (before && before !== asked) {
          throw new ClientMetadataError(
            `synap_requests: "${one}" is declared both pod-wide and per space; declare it once`
          );
        }
        scopeOf.set(one, asked);
        if (requestPodPlace(one, podPlace, asked)) podPlaceOf.add(one);
        if (!requestedPermissions.includes(one)) {
          requestedPermissions.push(one);
          const shown = typeof reason === "string" ? displayReason(reason) : "";
          if (shown) requestedReasons.set(one, shown);
        }
      }
    }
  }

  // ── spaces it can work in (doc 18): offered when the person has none ─────
  const requestedTemplates: string[] = [];
  if (d.synap_templates !== undefined) {
    if (!Array.isArray(d.synap_templates)) {
      throw new ClientMetadataError("synap_templates must be an array");
    }
    if (d.synap_templates.length > CIMD_MAX_TEMPLATES) {
      throw new ClientMetadataError(
        `at most ${CIMD_MAX_TEMPLATES} synap_templates are accepted`
      );
    }
    for (const slug of d.synap_templates) {
      if (typeof slug !== "string" || !TEMPLATE_SLUG_RE.test(slug)) {
        throw new ClientMetadataError(
          "each synap_templates entry must be a template slug (lowercase letters, digits, . _ / -)"
        );
      }
      if (!requestedTemplates.includes(slug)) requestedTemplates.push(slug);
    }
  }

  return {
    clientName,
    redirectUris,
    scopes,
    requestedPermissions,
    requestedPodWide: requestedPermissions.filter(
      (p) => scopeOf.get(p) === "pod"
    ),
    requestedPodPlace: requestedPermissions.filter((p) => podPlaceOf.has(p)),
    requestedKindGroups,
    requestedReasons: Object.fromEntries(requestedReasons),
    requestedTemplates,
    clientUri,
    initiateLoginUri,
    logoUri,
  };
}

/**
 * How long a fetched document stays fresh: its `Cache-Control: max-age`,
 * floored at 5 min (so a client cannot make every /authorize a fetch) and
 * capped at 24 h (so a changed document is seen within a day). `no-store` /
 * `no-cache` and a missing header get the floor.
 */
export function cimdCacheTtlMs(cacheControl: string | undefined): number {
  const m = /(?:^|[,\s])max-age\s*=\s*"?(\d+)"?/i.exec(cacheControl ?? "");
  const seconds = m ? Number.parseInt(m[1]!, 10) : 0;
  return Math.min(
    CIMD_MAX_TTL_MS,
    Math.max(CIMD_MIN_TTL_MS, Number.isFinite(seconds) ? seconds * 1000 : 0)
  );
}

export interface FetchedClientMetadata {
  body: string;
  cacheControl: string | undefined;
}

export interface ClientMetadataDeps {
  /** DNS for `resolvePublicIssuerEndpoint` (tests inject one). */
  lookup?: IssuerDnsLookup;
  now?: () => number;
  /** The fetch budget (tests inject a small one); the process's by default. */
  fetchBudget?: CimdFetchBudget;
}

export interface CimdFetchBudget {
  /** Spend one fetch at `now`; false once the window's budget is spent. */
  take(now: number): boolean;
}

/** A fixed window over every document fetch it is asked for. */
export function createCimdFetchBudget(
  max = CIMD_FETCH_MAX,
  windowMs = CIMD_FETCH_WINDOW_MS
): CimdFetchBudget {
  let start = 0;
  let used = 0;
  return {
    take(now) {
      if (now < start || now - start >= windowMs) {
        start = now;
        used = 0;
      }
      if (used >= max) return false;
      used += 1;
      return true;
    },
  };
}

/** Process-wide, as `inflight`. */
const cimdFetchBudget = createCimdFetchBudget();

function headerValue(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v.join(", ") : v;
}

/**
 * Fetch the document over the SSRF-safe channel. Throws a
 * `ClientMetadataFetchError` for anything that is not a 200 application/json
 * body of at most `CIMD_MAX_BYTES` (8 KB) delivered within 5 s.
 */
export async function fetchClientMetadata(
  url: URL,
  deps: ClientMetadataDeps = {}
): Promise<FetchedClientMetadata> {
  let target;
  try {
    target = await resolvePublicIssuerEndpoint(url.href, deps.lookup);
  } catch (err) {
    throw new ClientMetadataFetchError(
      `the document's host is not reachable as a public address (${(err as Error).message})`
    );
  }

  let response;
  try {
    response = await pinnedHttpsGet(target, url.pathname, {
      timeoutMs: CIMD_TIMEOUT_MS,
      maxBytes: CIMD_MAX_BYTES,
      accept: "application/json",
    });
  } catch (err) {
    throw new ClientMetadataFetchError(
      `the document could not be fetched (${(err as Error).message})`
    );
  }

  if (response.statusCode >= 300 && response.statusCode < 400) {
    throw new ClientMetadataFetchError(
      `the document URL answered a redirect (${response.statusCode}); redirects are not followed`
    );
  }
  if (response.statusCode !== 200) {
    throw new ClientMetadataFetchError(
      `the document URL answered ${response.statusCode}`
    );
  }
  const contentType = headerValue(response.headers["content-type"]) ?? "";
  if (contentType.split(";")[0]!.trim().toLowerCase() !== "application/json") {
    throw new ClientMetadataFetchError(
      "the document is not served as application/json"
    );
  }
  return {
    body: response.body,
    cacheControl: headerValue(response.headers["cache-control"]),
  };
}

/**
 * The app's picture as a small inline raster, read over the same SSRF-safe
 * channel as its document (public pinned address, no redirect). Its type is what
 * its BYTES say, never its header: an SVG or anything else is not a picture
 * here. undefined = not read this time; it never fails the document.
 */
async function readLogo(
  logoUri: string | null,
  deps: ClientMetadataDeps
): Promise<string | null | undefined> {
  if (!logoUri) return null;
  try {
    const { origin, pathname, search } = new URL(logoUri);
    // The host is what is checked and pinned: the resolver refuses a query.
    const target = await resolvePublicIssuerEndpoint(origin, deps.lookup);
    const { statusCode, bytes } = await pinnedHttpsGet(
      target,
      pathname + search,
      {
        timeoutMs: LOGO_TIMEOUT_MS,
        maxBytes: LOGO_MAX_BYTES,
        accept: INLINE_IMAGE_MIME_TYPES.join(", "),
      }
    );
    if (statusCode !== 200) return undefined;
    const mime = sniffImageType(bytes);
    if (!mime) return null;
    const logo = `data:${mime};base64,${bytes.toString("base64")}`;
    return logo.length <= SETTING_ICON_MAX ? logo : null;
  } catch {
    return undefined;
  }
}

/** Where the cache lives — the real `oauth_clients` table by default. */
export interface ClientMetadataStore {
  find(clientId: string): Promise<StoredClient | null>;
  upsert(input: CimdClientInput): Promise<StoredClient>;
}

const defaultStore: ClientMetadataStore = {
  find: findClient,
  upsert: upsertCimdClient,
};

/**
 * When a caller needs the app's CURRENT document rather than any copy still
 * fresh by its Cache-Control (founder dogfood 18 Nov 2026: an app that newly
 * declared pod-wide reads was offered them per space, from a copy cached
 * before it declared them).
 */
export interface CimdReadOptions {
  /**
   * Read the document again, before its copy expires, when this says the
   * cached copy cannot answer the request (it lacks what the request asks
   * for, or a person is about to decide on it). Never sooner than
   * `CIMD_REREAD_FLOOR_MS` after the copy was fetched; the same SSRF-safe
   * fetch, budget and one-in-flight rule apply, and a re-read that FAILS to
   * fetch keeps the cached copy (it is still fresh by its own TTL).
   */
  rereadIf?: (cached: StoredClient) => boolean;
}

/** May a copy still fresh by its TTL be read again now (`rereadIf`)? */
function rereadEarly(
  cached: StoredClient,
  now: number,
  options: CimdReadOptions
): boolean {
  if (!options.rereadIf) return false;
  const fetchedAt = cached.metadataFetchedAt?.getTime();
  if (fetchedAt !== undefined && now - fetchedAt < CIMD_REREAD_FLOOR_MS)
    return false;
  return options.rereadIf(cached);
}

/** One fetch in flight per client_id, process-wide (T11). */
const inflight = new Map<string, Promise<StoredClient>>();

async function refresh(
  url: URL,
  clientId: string,
  store: ClientMetadataStore,
  deps: ClientMetadataDeps
): Promise<StoredClient> {
  const now = deps.now?.() ?? Date.now();
  const fetched = await fetchClientMetadata(url, deps);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fetched.body);
  } catch {
    throw new ClientMetadataError("the document is not valid JSON");
  }
  const { logoUri, ...validated } = validateClientMetadataDocument(
    parsed,
    clientId
  );
  return store.upsert({
    clientId,
    ...validated,
    logo: await readLogo(logoUri, deps),
    metadataFetchedAt: new Date(now),
    metadataExpiresAt: new Date(now + cimdCacheTtlMs(fetched.cacheControl)),
    metadataSha256: createHash("sha256").update(fetched.body).digest("hex"),
  });
}

/**
 * The client a CIMD client_id names: the cached copy while fresh (and while
 * `options.rereadIf` does not ask for the current one), else a new fetch. A
 * FETCH failure falls back to a copy fetched within the last 24 h; an INVALID
 * document never does (the app changed it, and the pod must not keep
 * honouring the version it replaced). Throws `ClientMetadataError`.
 */
export async function resolveCimdClient(
  clientId: string,
  issuer: string | null,
  store: ClientMetadataStore = defaultStore,
  deps: ClientMetadataDeps = {},
  options: CimdReadOptions = {}
): Promise<StoredClient> {
  const url = assertClientMetadataUrl(clientId, issuer);
  const now = deps.now?.() ?? Date.now();

  const cachedRow = await store.find(clientId);
  const cached = cachedRow?.clientKind === "cimd" ? cachedRow : null;
  const fresh = Boolean(
    cached?.metadataExpiresAt && cached.metadataExpiresAt.getTime() > now
  );
  if (cached && fresh && !rereadEarly(cached, now, options)) {
    return cached;
  }

  let pending = inflight.get(clientId);
  if (!pending) {
    if ((deps.fetchBudget ?? cimdFetchBudget).take(now)) {
      pending = refresh(url, clientId, store, deps).finally(() =>
        inflight.delete(clientId)
      );
      inflight.set(clientId, pending);
    } else {
      pending = Promise.reject(
        new ClientMetadataFetchError(
          "this pod has read too many app descriptions in the last few minutes"
        )
      );
    }
  }
  try {
    return await pending;
  } catch (err) {
    if (
      err instanceof ClientMetadataFetchError &&
      cached &&
      // An early re-read (`rereadIf`) of a copy still fresh by its own TTL,
      // or a copy fetched within the grace window.
      (fresh ||
        (cached.metadataFetchedAt &&
          now - cached.metadataFetchedAt.getTime() < CIMD_STALE_GRACE_MS))
    ) {
      logger.warn(
        { clientId, reason: err.message },
        "pod-oauth: client metadata refresh failed — using the cached copy"
      );
      return cached;
    }
    throw err;
  }
}
