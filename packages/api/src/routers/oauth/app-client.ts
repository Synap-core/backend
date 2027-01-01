/**
 * "Sign in with Synap" — an APP registered on this pod as a client of the
 * pod's own OAuth server (founder decision A1, 2026-10-20).
 *
 * The client_id is the app's `public_id` (`app_<uuid>`). The client is NOT a
 * row in `oauth_clients`: nothing is ever registered for it at /register. It
 * is resolved here, from `apps`, every time — so it exists only while the app
 * is live (not revoked, not removed), its owner has APPROVED its access
 * (`approved_requests`, written only by the `app/connect` approval executor)
 * and the owner has said where codes may go (`redirect_uris`, written only by
 * `setAppRedirectUris`). A self-registered (DCR) client can never be one: a
 * DCR id is `dcr_<random>` and only ever resolves from `oauth_clients`.
 *
 * What the person consents to is DERIVED from the grant itself
 * (`describeAppSignIn`, words from `summarizeGrant`), never hand-written.
 */

import { createHash } from "node:crypto";
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  or,
  type KeyGrant,
} from "@synap/database";
import {
  apps,
  oauthClients,
  ProfileScope,
  profiles,
  workspaces,
} from "@synap/database/schema";
import { isAppPublicId } from "@synap-core/types/membrane";
import { hasVocabularyNoun } from "@synap-core/types/vocabulary";
import {
  accessModel,
  assertNeverPlace,
  describeAccess,
  grantScopesForAccess,
  grantsOfRequests,
  LiftTooLargeError,
  normalizeAppAccess,
  pairsOfAccess,
  parseRequestPlace,
  permissionParts,
  pinnedReadsOf,
  placeSpaceIds,
  podPlaceWritesOf,
  scopesWithinBound,
  summarizeGrant,
  type AppAccess,
} from "@synap-core/types/grants";
import {
  GRANT_ACTIONS,
  parsePermission,
  patternMatches,
  QUALIFIED_GRANT_SUBJECTS,
} from "@synap/governance-policy/grants";

import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { isPodAdmin, isPodOwner } from "../../utils/workspace-role.js";
import type { AppDecidesGroup } from "@synap-core/types/app-decides";
import {
  readPodAppPolicy,
  resolveAppDecides,
  trustHeld,
} from "../../services/pod-app-policy.js";
import { isSynapApp, oauthKeyInstanceId } from "./config.js";
import type { AppGrantRequest, StoredClient } from "./store.js";

/**
 * The api_keys scopes a person's app sign-in carries: the Hub door (read +
 * write). What it may touch is the GRANT; these only open the door.
 */
export const APP_PERSON_SCOPES = [
  "hub-protocol.read",
  "hub-protocol.write",
] as const;

/** How long a person's app sign-in lasts. No refresh token (v1). */
export const APP_PERSON_TOKEN_TTL_DAYS = 30;

/** Why an app client could not be resolved — shown to the PERSON (phase 1). */
export const APP_CANNOT_SIGN_IN =
  "This app cannot sign anyone in on this pod: it is not approved here, or its owner has not registered where to send you back.";

/**
 * Is this client_id an app's public id? Anything app-shaped goes down the app
 * path and ONLY that path, so it can never fall through to an `oauth_clients`
 * row of the same spelling.
 */
export function isAppClientId(clientId: string): boolean {
  return isAppPublicId(clientId);
}

/**
 * The app row, when it is live (not revoked, not removed) and REGISTERED
 * (`mode = 'specific'`). A pod app connection (`mode = 'oauth'`, 0338b) is
 * the row a person's consent made for a third-party app: it shares the
 * `app_<uuid>` id shape, but it is not an app anyone registered to sign
 * people in, so it never resolves here — otherwise its owner could give it
 * redirect URIs and sign in through it.
 */
export async function loadLiveApp(publicId: string) {
  const [app] = await db
    .select()
    .from(apps)
    .where(
      and(
        eq(apps.publicId, publicId),
        eq(apps.mode, "specific"),
        isNull(apps.revokedAt),
        isNull(apps.removedAt)
      )
    )
    .limit(1);
  return app ?? null;
}

/**
 * The app a person-held token (`app_person`) names, while that token may still
 * act as the person — the ONE loader `classifyAppPersonKey` reads:
 *  - a live REGISTERED app (`mode = 'specific'`, `loadLiveApp`): "Sign in with
 *    Synap" (A1);
 *  - a live pod app CONNECTION (`mode = 'oauth'`) whose document still holds
 *    (`consentedDocumentHolds`): any Synap app (`isSynapApp`, founder
 *    2026-10-22), and since 12 Nov 2026 any other app whose client-id
 *    document is the one the person consented to. A changed document, or a
 *    connection consented before 12 Nov, makes its person token dead.
 * Re-read here on every request.
 */
export async function loadPersonTokenApp(publicId: string) {
  const [app] = await db
    .select()
    .from(apps)
    .where(
      and(
        eq(apps.publicId, publicId),
        isNull(apps.revokedAt),
        isNull(apps.removedAt)
      )
    )
    .limit(1);
  if (!app) return null;
  if (app.mode === "specific") return app;
  if (
    app.mode === "oauth" &&
    app.oauthClientId &&
    (await consentedDocumentHolds(app))
  ) {
    return app;
  }
  return null;
}

/** The document hash the pod holds NOW for this client id, or null. */
export async function currentDocumentSha256(
  oauthClientId: string
): Promise<string | null> {
  const [row] = await db
    .select({ sha: oauthClients.metadataSha256 })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, oauthClientId))
    .limit(1);
  return row?.sha ?? null;
}

/**
 * Has a pod admin marked this app trusted, for the document the pod holds now
 * (founder, 20 Dec 2026)? Trust lets the app open the pod's confirm sheet; it
 * never adds a permission: `appSignInReach` rule 3 still cuts approve/reject
 * from its token.
 */
export async function podAppTrusted(clientId: string): Promise<boolean> {
  return (await podAppTrustNow(clientId)) !== null;
}

/**
 * The trust of this app that holds right now ({@link podAppTrusted}), with
 * what people may approve inside it. ONE read: a changed document ends both.
 */
export async function podAppTrustNow(
  clientId: string
): Promise<{ documentSha256: string; decides: AppDecidesGroup[] } | null> {
  if (isSynapApp(clientId)) return null;
  const { trusted } = await readPodAppPolicy();
  // Most apps are not trusted: skip the document read for them.
  if (!trusted.some((t) => t.clientId === clientId)) return null;
  const held = trustHeld(
    trusted,
    clientId,
    await currentDocumentSha256(clientId)
  );
  return (
    held && {
      documentSha256: held.documentSha256,
      decides: resolveAppDecides(held.decides),
    }
  );
}

/**
 * The security-relevant part of a client-id document, hashed (founder, 28 Dec
 * 2026): what a connection depends on to stay the same app. client_id, the
 * redirect URIs (sorted: where codes may go), the scopes the document may be
 * given (`person` opens native redirects) and `initiate_login_uri`. Grant and
 * auth method fields are not kept: the pod refuses a document whose are not
 * the public-client ones before it is cached (`validateClientMetadataDocument`),
 * so a cached row can only hold the accepted values.
 *
 * Left OUT on purpose: reasons, the name, the logo, `client_uri` (display text),
 * and the permissions asked. A document that asks MORE ends nothing: the token
 * never widens (it holds the stored approval, `appSignInGrant`) and the screen
 * comes back at the next authorization that asks for it (`rememberedAnswer`).
 * A changed redirect set DOES end the connection, as any change did before.
 * Pod-admin approvals and `trusted` keep the whole-document hash
 * (`pod-app-policy.ts`): never this one.
 */
export function structuralDocumentSha256(doc: {
  clientId: string;
  redirectUris: readonly string[];
  scopes: readonly string[];
  initiateLoginUri: string | null | undefined;
}): string {
  const canonical = JSON.stringify({
    v: 1,
    clientId: doc.clientId,
    redirectUris: [...new Set(doc.redirectUris)].sort(),
    scopes: [...new Set(doc.scopes)].sort(),
    initiateLoginUri: doc.initiateLoginUri ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/** The structural hash of the document the pod holds NOW, or null. */
export async function currentStructuralSha256(
  oauthClientId: string
): Promise<string | null> {
  const [row] = await db
    .select({
      redirectUris: oauthClients.redirectUris,
      scopes: oauthClients.scopes,
      initiateLoginUri: oauthClients.initiateLoginUri,
    })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, oauthClientId))
    .limit(1);
  return row
    ? structuralDocumentSha256({ clientId: oauthClientId, ...row })
    : null;
}

/**
 * May this pod app connection still act as its person, as far as its
 * DOCUMENT goes? A Synap app: always (Synap serves its document, decision
 * 2026-10-22). Any other app: only while the document the pod holds is the
 * one the person consented to, by its structural hash
 * (`structuralDocumentSha256`, `metadata.consentedStructuralSha256`), or, for a
 * connection consented before that hash existed, while the whole document
 * still hashes to `metadata.consentedDocumentSha256` (byte for byte the one
 * consented to; it is never converted here: this is a read, and a read writes
 * nothing on a connection). A changed redirect set, or a connection made before 12 Nov
 * 2026 (consented as an ask-first agent, so never to "saved as you"), has the
 * person connect it again. Re-read on every request (`loadPersonTokenApp`).
 */
export async function consentedDocumentHolds(app: {
  oauthClientId: string | null;
  metadata?: Record<string, unknown> | null;
}): Promise<boolean> {
  if (!app.oauthClientId) return false;
  if (isSynapApp(app.oauthClientId)) return true;
  const metadata = app.metadata ?? {};
  const structural = metadata["consentedStructuralSha256"];
  if (
    typeof structural === "string" &&
    structural &&
    (await currentStructuralSha256(app.oauthClientId)) === structural
  ) {
    return true;
  }
  const consented = metadata["consentedDocumentSha256"];
  if (typeof consented !== "string" || !consented) return false;
  return (await currentDocumentSha256(app.oauthClientId)) === consented;
}

/**
 * What a person ANSWERED at their last consent of a pod app, as the pod stored
 * it in the connection's `metadata.consentedAsk` (the permissions the screen
 * offered, with the places it offered them: pod-wide, the pod place, the
 * templates). A permission offered and left unticked is in it: it was
 * answered. Absent on a connection consented before this was kept: its
 * person sees the screen once, which stores it.
 */
export interface ConsentedAsk {
  permissions: string[];
  podWide: string[];
  podPlace: string[];
  templates: string[];
}

/** `metadata.consentedAsk` read back, or null when absent or not one. */
export function consentedAskOf(
  metadata: Record<string, unknown> | null | undefined
): ConsentedAsk | null {
  const raw = (metadata ?? {})["consentedAsk"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const list = (v: unknown) =>
    Array.isArray(v) && v.every((x) => typeof x === "string")
      ? (v as string[])
      : null;
  const permissions = list(r.permissions);
  const podWide = list(r.podWide);
  const podPlace = list(r.podPlace);
  const templates = list(r.templates);
  return permissions && podWide && podPlace && templates
    ? { permissions, podWide, podPlace, templates }
    : null;
}

/**
 * Does this request ask for nothing the person has not already answered? Each
 * permission asked was offered before AT THE SAME PLACE KIND: one asked
 * pod-wide was offered pod-wide, one asked at the pod place was offered there
 * (a widened scope is a new question), and every template it declares was
 * declared. Asking for LESS is covered.
 */
export function askIsAnswered(
  answered: ConsentedAsk,
  asks: {
    permissions: readonly string[];
    podWide: readonly string[];
    podPlace: readonly string[];
    templates: readonly string[];
  }
): boolean {
  const has = (held: readonly string[], p: string) => held.includes(p);
  return (
    asks.permissions.every((p) => has(answered.permissions, p)) &&
    asks.podWide.every((p) => has(answered.podWide, p)) &&
    asks.podPlace.every((p) => has(answered.podPlace, p)) &&
    asks.templates.every((t) => has(answered.templates, t))
  );
}

/**
 * The key slot (`api_keys.instance_id`) a person's token for `app` lives in:
 * `oauth:<OAuth client_id>:<person>`. A registered app's client_id is its
 * `public_id`; a pod app connection's is its CIMD URL — the same slot its
 * refresh tokens and /revoke's client binding name.
 */
export function personTokenInstanceId(
  app: { publicId: string; mode: string; oauthClientId: string | null },
  personUserId: string
): string {
  return oauthKeyInstanceId(
    app.mode === "oauth" && app.oauthClientId
      ? app.oauthClientId
      : app.publicId,
    personUserId
  );
}

/**
 * The app as an OAuth client, or null when it cannot sign anyone in: unknown,
 * revoked, removed, never approved, or with no registered redirect URI.
 */
export async function resolveAppClient(
  publicId: string
): Promise<StoredClient | null> {
  if (!isAppClientId(publicId)) return null;
  const app = await loadLiveApp(publicId);
  if (!app) return null;
  if ((app.approvedRequests ?? []).length === 0) return null;
  if ((app.redirectUris ?? []).length === 0) return null;
  return {
    clientId: app.publicId,
    clientKind: "app",
    clientName: app.name,
    redirectUris: [...app.redirectUris],
    scopes: [...APP_PERSON_SCOPES],
    requestedPermissions: [],
    createdAt: app.createdAt,
  };
}

/** The pairs present in BOTH lists (exact permission × workspace). */
export function intersectAppGrant(
  a: readonly AppGrantRequest[],
  b: readonly AppGrantRequest[]
): AppGrantRequest[] {
  // The pod place's pairs (`scope: "podPlace"`) are keyed apart from a
  // pod-wide read's (both have no space), and keep their scope: without it a
  // pair with no space that is a write is no place an app may hold.
  const key = (r: AppGrantRequest) =>
    `${r.scope === "podPlace" ? "podPlace" : r.workspaceId} ${r.permission}`;
  const inB = new Set(b.map(key));
  const seen = new Set<string>();
  const out: AppGrantRequest[] = [];
  for (const r of a) {
    const k = key(r);
    if (!inB.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(
      r.scope === "podPlace"
        ? { permission: r.permission, workspaceId: null, scope: "podPlace" }
        : { permission: r.permission, workspaceId: r.workspaceId }
    );
  }
  return out;
}

/**
 * THE rule for what a person may get from an app RIGHT NOW — at consent, at
 * the decision, at mint and on EVERY request the token makes (one rule, four
 * call sites):
 *
 *  1. WHO (PR #29 H1, founder default): the app's OWNER always; anyone else
 *     only when the owner is a POD ADMIN. Any member can register and approve
 *     an app for their own spaces, so without this a member could point an
 *     app at their own domain and phish another member into a token that acts
 *     as them. A refusal is shown on the pod, never redirected.
 *  2. WHAT: the app's current approval ∩ what its owner could STILL give
 *     (an approval outlives a role — `ownerGrantableNow`) ∩ the spaces the
 *     person can reach. Their own role still decides each write.
 *  3. DECISIONS: a pod app connection (`mode = 'oauth'`) that is not a
 *     Synap app never holds the review verbs (`grantsDecision`).
 *
 * `"not_for_you"` = rule 1 refused; `[]` = nothing left.
 */
export async function appSignInReach(
  app: {
    ownerUserId: string;
    approvedRequests: readonly AppGrantRequest[] | null;
    /** Required, so no caller can skip rule 3 by passing a partial row. */
    mode: string;
    oauthClientId: string | null;
  },
  personUserId: string
): Promise<AppGrantRequest[] | "not_for_you"> {
  if (
    personUserId !== app.ownerUserId &&
    !(await isPodAdmin(app.ownerUserId))
  ) {
    return "not_for_you";
  }
  // 3. DECISIONS: a pod app that is not a Synap app never decides proposals
  //    for the person (founder, 12 Nov 2026): the review verbs, and `*`
  //    which covers them, are never in its reach, whatever was ticked.
  const decides = app.mode === "oauth" && !isSynapApp(app.oauthClientId ?? "");
  const approved = (app.approvedRequests ?? []).filter(
    (r) => !decides || !grantsDecision(r.permission)
  );
  if (approved.length === 0) return [];
  // Loaded on use: the app service pulls a large graph the protocol
  // endpoints (and their tests) otherwise never load.
  const { ownerGrantableNow } = await import("../../services/app-connect.js");
  const grantable = await ownerGrantableNow(app.ownerUserId, approved);
  const reach = new Set(await getUserWorkspaceIds(personUserId));
  // The pod place is given only to the pod's owner (read once, only when a
  // pair asks for it).
  const personOwnsPod =
    personUserId === app.ownerUserId &&
    grantable.some((r) => r.scope === "podPlace") &&
    (await isPodOwner(personUserId));
  return intersectAppGrant(
    approved,
    grantable.filter((r) => {
      const place = parseRequestPlace(r, "app");
      switch (place.kind) {
        case "pod":
          // A pod-wide read is its owner's own (a pod app connection):
          // never handed to another member signing in.
          return personUserId === app.ownerUserId;
        case "spaces":
          return place.ids.every((id) => reach.has(id));
        case "podPlace":
          // The pod place (decision 097415a5) is the pod OWNER's own: their
          // rows in no space, never handed to another member signing in.
          return personUserId === app.ownerUserId && personOwnsPod;
        case "unbounded":
          return false; // an app never holds one
        case "projects":
          return false; // a pair names no project (W2: projects are v2 only)
        default:
          return assertNeverPlace(place);
      }
    })
  );
}

/** Why rule 1 refused — shown to the person on the pod's consent page. */
export function appNotForYou(appName: string): string {
  return `${appName} was registered by a member of this pod who is not an administrator, so only that member can sign in to it.`;
}

/**
 * What a person may get from an app RIGHT NOW, as the grant scopes a token
 * carries (W3d): THE reach rule (`appSignInReach`'s three rules) applied to
 * the connection's v2 access (`appApprovalOf`, the stored v2 is the
 * authority), so a token reaches the PROJECTS the person chose, not only
 * spaces. Each tier's places are cut to what its owner could still give
 * (reads where they read, writes where they still write, projects they still
 * see or write in) and to the person's own reach (the spaces they read, the
 * projects they see). All spaces stays the owner's own (a pod-wide read is
 * never handed to another member). "all" projects is resolved NOW
 * (`allProjects`: the projects both the owner and the person see), so a
 * project made later is reached at the next mint.
 *
 * A connection whose pairs cannot become v2 (a re-consent, Q3) keeps its
 * pairs until W5: `appSignInReach` and their per-space grants.
 */
export interface AppSignInGrant {
  /** The grant scopes the token holds now (never mixing spaces and projects). */
  scopes: GrantInputScope[];
  /** Its space and pod part as the old pairs (`synap_grant`, the fingerprint). */
  pairs: AppGrantRequest[];
  /** The v2 reach, or null for a connection that keeps its pairs. */
  access: AppAccess | null;
  /** What "all" projects meant at this read. */
  allProjects: string[];
}

/** One grant scope as minted (`GrantInput` without its label). */
export interface GrantInputScope {
  permissions: string[];
  workspaceIds?: string[];
  projectIds?: string[];
}

export async function appSignInGrant(
  app: {
    ownerUserId: string;
    approvedRequests: readonly AppGrantRequest[] | null;
    approvedAccess?: unknown;
    mode: string;
    oauthClientId: string | null;
  },
  personUserId: string
): Promise<AppSignInGrant | "not_for_you"> {
  const { appApprovalOf, grantsForPairs, ownerAccessFloor } =
    await import("../../services/app-connect.js");
  // The stored v2 only (no lift per request): a row with none keeps its
  // pairs, whose reach a lift would only restate.
  const approval = appApprovalOf(app, { lift: false });
  if (!approval.access) {
    const reach = await appSignInReach(app, personUserId);
    if (reach === "not_for_you") return reach;
    return {
      scopes: grantsForPairs(reach),
      pairs: reach,
      access: null,
      allProjects: [],
    };
  }
  // 1. WHO: unchanged.
  if (
    personUserId !== app.ownerUserId &&
    !(await isPodAdmin(app.ownerUserId))
  ) {
    return "not_for_you";
  }
  const a = approval.access;
  // 3. DECISIONS: never the review verbs for a pod app that is not a Synap app.
  const decides = app.mode === "oauth" && !isSynapApp(app.oauthClientId ?? "");
  const permissions = a.permissions.filter(
    (p) => !decides || !grantsDecision(p)
  );
  // 2. WHAT: each tier cut to the owner's floor now and the person's reach.
  const projects =
    (a.read.spaces !== "all" &&
      (a.read.projects === "all" || a.read.projects.length > 0)) ||
    a.write.projects.length > 0;
  const owner = await ownerAccessFloor(app.ownerUserId, {
    projects,
    writeSpaces: a.write.spaces,
  });
  const person =
    personUserId === app.ownerUserId
      ? owner
      : await ownerAccessFloor(personUserId, { projects, writeSpaces: [] });
  const both = (
    ids: readonly string[],
    x: readonly string[],
    y: readonly string[]
  ) => ids.filter((id) => x.includes(id) && y.includes(id));
  const allProjects =
    a.read.projects === "all"
      ? both(owner.readProjects, owner.readProjects, person.readProjects)
      : [];
  const pinned = pinnedReadsOf(a);
  // The pod place (decision 097415a5): the pod OWNER's own rows in no space,
  // so it holds only for the connection's own person who owns the pod NOW
  // (read only when the access holds it); never another member signing in.
  const podPlace = podPlaceWritesOf(a).filter(
    (p) => !decides || !grantsDecision(p)
  );
  const ownsPod =
    podPlace.length > 0 &&
    personUserId === app.ownerUserId &&
    (await isPodOwner(personUserId));
  const access = normalizeAppAccess({
    version: 2,
    permissions,
    read: {
      spaces:
        a.read.spaces === "all"
          ? personUserId === app.ownerUserId
            ? "all"
            : []
          : both(a.read.spaces, owner.readSpaces, person.readSpaces),
      projects:
        a.read.projects === "all"
          ? "all"
          : both(a.read.projects, owner.readProjects, person.readProjects),
      // Pinned reads (under All spaces only): their declared spaces, cut
      // to the same floors as every other place.
      pinned: {
        permissions: pinned.permissions,
        spaces: both(pinned.spaces, owner.readSpaces, person.readSpaces),
      },
    },
    write: {
      spaces: both(a.write.spaces, owner.writeSpaces, person.readSpaces),
      projects: both(
        a.write.projects,
        owner.writeProjects,
        person.readProjects
      ),
      ...(ownsPod ? { podPlace } : {}),
    },
  });
  return {
    scopes: grantScopesForAccess(access, { allProjects }),
    pairs: pairsOfAccess(access).pairs,
    access,
    allProjects,
  };
}

/** `narrowKeyGrant`'s memo: (stored, reach) → kept scopes, oldest out first. */
const NARROW_MEMO = new Map<string, KeyGrant["scopes"][number][]>();
const NARROW_MEMO_MAX = 512;

/** Deep copies of scopes (their id and permission lists included). */
function cloneScopes(
  scopes: readonly KeyGrant["scopes"][number][]
): KeyGrant["scopes"][number][] {
  // Each list copied as it is (null stays null): a copy, not a reading.
  const copy = (ids: readonly string[] | null | undefined) =>
    Array.isArray(ids) ? [...ids] : ids;
  return scopes.map((s) => ({
    ...s,
    permissions: [...s.permissions],
    workspaceIds: copy(s.workspaceIds),
    projectIds: copy(s.projectIds),
    entityIds: copy(s.entityIds),
  }));
}

/** A scope's structure, order-free: equal keys mean the same scope. */
function scopeKey(scope: {
  permissions: readonly string[];
  workspaceIds?: readonly string[] | null;
  projectIds?: readonly string[] | null;
  entityIds?: readonly string[] | null;
}): string {
  const list = (ids: readonly string[] | null | undefined) =>
    ids && ids.length > 0 ? [...ids].sort().join(",") : "-";
  return [
    [...scope.permissions].sort().join(","),
    list(scope.workspaceIds),
    list(scope.projectIds),
    list(scope.entityIds),
  ].join("|");
}

/**
 * A key's grant cut down to `reach` (PR #29 L1): every request a person token
 * makes is bounded by what the reach rule allows NOW (`appSignInGrant`), not
 * only by what was attached at mint. Compared BY MEANING (W3d, review finding
 * 4 of #1196): what the stored grant permits that the reach permits too
 * (`scopesWithinBound`: each stored scope whole, else each of its pieces, one
 * permission in one place), so a read held through a wider pattern
 * (`entity.note.read` in A under `entity.read` in A) is kept. A stored scope
 * that IS a reach scope (the token was minted from this reach) passes as is.
 * Too large to compare: only the stored scopes that are literally reach
 * scopes are kept (fail closed). Nothing left = one deny-all scope.
 */
export function narrowKeyGrant(
  grant: KeyGrant,
  reach: { readonly scopes: readonly GrantInputScope[] }
): KeyGrant {
  const reachKeys = new Set(reach.scopes.map(scopeKey));
  const live = grant.scopes.filter((s) => s.permissions.length > 0);
  let kept: KeyGrant["scopes"][number][];
  if (live.every((s) => reachKeys.has(scopeKey(s)))) kept = live;
  else {
    // Pure in its two inputs, and asked on every request of the token: the
    // answer is kept per (stored, reach) pair, a bounded memo.
    const memoKey = `${live.map(scopeKey).sort().join(";")}#${[...reachKeys].sort().join(";")}`;
    const memo = NARROW_MEMO.get(memoKey);
    if (memo) kept = cloneScopes(memo);
    else {
      try {
        kept = scopesWithinBound(live, reach.scopes);
      } catch (err) {
        if (!(err instanceof LiftTooLargeError)) throw err;
        kept = live.filter((s) => reachKeys.has(scopeKey(s)));
      }
      if (NARROW_MEMO.size >= NARROW_MEMO_MAX) {
        const oldest = NARROW_MEMO.keys().next().value;
        if (oldest !== undefined) NARROW_MEMO.delete(oldest);
      }
      // Stored as a copy, handed out as copies: nothing a caller does to
      // its grant reaches another request (review of #1197).
      NARROW_MEMO.set(memoKey, cloneScopes(kept));
    }
  }
  return {
    clientId: grant.clientId,
    scopes: kept.length > 0 ? kept : [{ permissions: [] }],
  };
}

/** A stable digest of a grant (order-free): what a consent was given to. */
export function appGrantFingerprint(
  requests: readonly AppGrantRequest[]
): string {
  const pairs = [
    ...new Set(requests.map((r) => `${r.workspaceId} ${r.permission}`)),
  ].sort();
  return createHash("sha256").update(pairs.join("\n")).digest("hex");
}

/**
 * Does this permission let its holder decide proposals (approve or reject)?
 * Matched with the grant matcher the approval door itself uses, so `*`,
 * `proposal.*` and the review verbs are all caught (backend#984,
 * `decidesProposals`).
 */
export function grantsDecision(pattern: string): boolean {
  return (["approve", "reject"] as const).some((action) =>
    patternMatches(pattern, { subject: "proposal", action })
  );
}

/** Does this permission pattern grant `verb` on anything? (grammar.ts) */
function patternGrants(pattern: string, verb: string): boolean {
  const segs = parsePermission(pattern);
  if (segs[0] === "*") return true;
  const qualified = (QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(
    segs[0]!
  );
  const action = segs[qualified ? 2 : 1];
  // A bare subject / kind and an action wildcard cover read/create/update/
  // delete — never a gate verb, which must be named.
  const crud = (GRANT_ACTIONS as readonly string[]).includes(verb);
  if (action === undefined || action === "*") return crud;
  return action === verb;
}

/** "a, b, c, or d" */
function orList(items: readonly string[]): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(", ")}, or ${items[items.length - 1]}`
    : (items[0] ?? "");
}

/**
 * The names a person gave to the kinds some permissions name
 * (`entity.<kind>.<action>`), for a kind the vocabulary has no noun for: what
 * a pod app asks about (an estimate, a quote) is named as the pod names it.
 * A kind with a vocabulary noun is never named here (a person's profile may
 * not rename `person`). Only a kind this person can see counts: a system
 * kind, one of their own, or one homed in a space they may give the app in
 * (`spaceIds`), so another member's private kind never supplies a word. One
 * name per kind, from a fixed order; control characters out, 60 characters
 * at most.
 */
export async function kindNamesOf(
  permissions: readonly string[],
  viewerUserId: string,
  spaceIds: readonly string[]
): Promise<Record<string, string>> {
  const kinds = [
    ...new Set(
      permissions
        .map((p) => permissionParts(p).kind)
        .filter((k): k is string => !!k && k !== "*" && !hasVocabularyNoun(k))
    ),
  ];
  if (kinds.length === 0) return {};
  // A system kind is never named here: the system's own kinds read as the
  // product says them ("Read mails"), whatever a profile's display name is.
  const visible = [
    and(
      eq(profiles.scope, ProfileScope.USER),
      eq(profiles.userId, viewerUserId)
    ),
    ...(spaceIds.length > 0
      ? [
          and(
            inArray(profiles.scope, [
              ProfileScope.WORKSPACE,
              ProfileScope.SHARED,
            ]),
            inArray(profiles.workspaceId, [...spaceIds])
          ),
        ]
      : []),
  ];
  const rows = await db
    .select({
      id: profiles.id,
      slug: profiles.slug,
      scope: profiles.scope,
      displayName: profiles.displayName,
    })
    .from(profiles)
    .where(and(inArray(profiles.slug, kinds), or(...visible)))
    .limit(200);
  const rank: Record<ProfileScope, number> = {
    system: 0,
    shared: 1,
    workspace: 2,
    user: 3,
  };
  const out: Record<string, string> = {};
  for (const r of [...rows].sort(
    (a, b) =>
      rank[a.scope] - rank[b.scope] ||
      a.slug.localeCompare(b.slug) ||
      String(a.id).localeCompare(String(b.id))
  )) {
    if (Object.hasOwn(out, r.slug)) continue;
    const name = (r.displayName ?? "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
    if (name) out[r.slug] = name;
  }
  return out;
}

export interface AppSignInSpace {
  workspaceId: string;
  name: string;
  /** What it may do there, from the grant ("Create People; Approve Proposals"). */
  can: string;
  /** The permissions behind `can`, for a screen that words them itself. */
  permissions: string[];
}

/** What the consent screen says, every word derived from the grant. */
export interface AppSignInDescription {
  appName: string;
  /** Who registered the app on this pod — shown so the person can judge it. */
  registeredBy: string;
  /**
   * Which grant this description was derived from. The consent screen sends
   * it back with Allow; a decision for any other grant (the approval or the
   * person's reach changed while they read) is refused — consent is to what
   * was SHOWN.
   */
  fingerprint: string;
  /**
   * The ONE access sentence (`describeAccess`), the same the app's page shows
   * for this grant: "Reads decisions everywhere in your pod; changes people in
   * Sales." (founder, 2 Nov 2026: the sign-in headline IS the holder sentence).
   */
  headline: string;
  spaces: AppSignInSpace[];
  /** "It cannot delete, manage keys, approve outside these spaces, or see anything outside what a member of these spaces sees." */
  cannot: string;
  /** How a write through it lands, and how long the sign-in lasts. */
  note: string;
  expiresInDays: number;
  /**
   * The facts behind the sentences above, so a screen can say them in the
   * reader's language (`headline`, `cannot` and `note` stay as the fallback
   * for a screen that does not). Additive.
   */
  facts: {
    /** The grant this describes: `describeAccess` over it is `headline`. */
    requests: AppGrantRequest[];
    /** Space names by id, for the places those requests name. */
    names: Record<string, string>;
    /** The person who registered the app; null = unknown (`registeredBy` then says so). */
    registeredByName: string | null;
    /** The pod's own names for kinds a person defined (`kind` → name). */
    kindNames: Record<string, string>;
    canDelete: boolean;
    canApprove: boolean;
    /** It reads somewhere outside any one space (a pod-wide read). */
    podWide: boolean;
  };
}

/**
 * Describe a person's app sign-in from the grant they would receive.
 * `requests` is already the person's reach (`appSignInReach`).
 */
export async function describeAppSignIn(
  appName: string,
  registeredBy: string,
  requests: readonly AppGrantRequest[],
  registeredByName: string | null = null,
  viewerUserId: string | null = null
): Promise<AppSignInDescription> {
  // Spaces by name; a pod-wide read (the owner's own, `appSignInReach`) has
  // no space: the headline says it as its own place.
  const ids = [
    ...new Set(
      requests.flatMap((r) => placeSpaceIds(parseRequestPlace(r, "app")))
    ),
  ];
  const rows =
    ids.length > 0
      ? await db
          .select({ id: workspaces.id, name: workspaces.name })
          .from(workspaces)
          .where(inArray(workspaces.id, ids))
      : [];
  const nameOf = new Map(rows.map((r) => [r.id, r.name]));
  const spaces = ids.map((id) => {
    const permissions = requests
      .filter((r) => r.workspaceId === id)
      .map((r) => r.permission);
    return {
      workspaceId: id,
      name: nameOf.get(id) ?? "a space",
      can: summarizeGrant({ permissions, workspaceIds: [id] }).what,
      permissions,
    };
  });
  const podWide = requests.some(
    (r) => parseRequestPlace(r, "app").kind === "pod"
  );
  const all = requests.map((r) => r.permission);
  const canDelete = all.some((p) => patternGrants(p, "delete"));
  const canApprove = all.some((p) => patternGrants(p, "approve"));
  const cannot = [
    ...(canDelete ? [] : ["delete"]),
    "manage keys",
    canApprove ? "approve outside these spaces" : "approve changes",
    podWide
      ? "see anything else outside what a member of these spaces sees"
      : "see anything outside what a member of these spaces sees",
  ];
  const headline = describeAccess(
    accessModel(grantsOfRequests(requests), "app"),
    { names: Object.fromEntries(nameOf) }
  ).sentence;
  return {
    appName,
    registeredBy,
    fingerprint: appGrantFingerprint(requests),
    headline,
    spaces,
    cannot: `It cannot ${orList(cannot)}.`,
    note: `What you do in ${appName} is saved as you, right away — not sent for review. You stay signed in for ${APP_PERSON_TOKEN_TTL_DAYS} days, and you can sign it out any time from Connected.`,
    expiresInDays: APP_PERSON_TOKEN_TTL_DAYS,
    facts: {
      requests: [...requests],
      names: Object.fromEntries(nameOf),
      registeredByName,
      kindNames: viewerUserId
        ? await kindNamesOf(
            requests.map((r) => r.permission),
            viewerUserId,
            ids
          )
        : {},
      canDelete,
      canApprove,
      podWide,
    },
  };
}

/**
 * What a POD APP's consent screen says about who its token acts as
 * (`podAppActsAs`: the person, for every pod app since 12 Nov 2026), every
 * word from here — the screen writes none of it. `note` says it acts as the
 * person, how a write lands and what it cannot do, derived from the
 * permissions the app asked for; deciding proposals only for a Synap app
 * (`appSignInReach` rule 3). What it may do where is the consent's headline,
 * the ONE access sentence over the person's ticks (pod admin
 * `consentHeadline`). `agent` stays in the type for the pod admin screen,
 * which still renders an older pod's answer.
 */
export type PodAppActsAsDescription =
  | {
      kind: "person";
      note: string;
      /**
       * The facts behind `note`, so a screen can say it in the reader's
       * language (`note` stays as the fallback). Additive.
       */
      facts: {
        trusted: boolean;
        canApprove: boolean;
        canDelete: boolean;
        /** It asks for \`proposal.approve_ordinary\` (a decision the person may switch on). */
        asksOrdinaryApproval: boolean;
      };
    }
  | { kind: "agent"; note: string };

export function describePodAppActsAs(
  clientId: string,
  appName: string,
  permissions: readonly string[],
  /** A pod admin marked this app trusted (`podAppTrusted`). */
  trusted = false
): PodAppActsAsDescription {
  const canApprove =
    isSynapApp(clientId) &&
    permissions.some((p) => patternGrants(p, "approve"));
  const canDelete = permissions.some((p) => patternGrants(p, "delete"));
  const asksOrdinaryApproval = permissions.includes(
    "proposal.approve_ordinary"
  );
  // No "see other spaces": a space grant reads what a member of the space
  // reads, including records of other spaces with a role there (the consent
  // screen's SPACE_REACH_NOTE, rv-ui U1).
  const cannot = [
    ...(canApprove ? [] : ["approve changes"]),
    ...(canDelete ? [] : ["delete"]),
    "create keys",
  ];
  if (trusted && !isSynapApp(clientId)) {
    return {
      kind: "person",
      facts: {
        trusted: true,
        canApprove: false,
        canDelete,
        asksOrdinaryApproval,
      },
      note: `${appName} acts as you. What you do in it is saved as you, right away. When it suggests a change for you to look over, you approve it on Synap with a tap${
        asksOrdinaryApproval
          ? `. If you turn it on, you can approve everyday changes with a tap in ${appName}. Sending, ${canDelete ? "" : "deleting, "}sharing or paying always goes through Synap's own page`
          : "; the app itself can never approve"
      }. It cannot ${orList(cannot.filter((c) => c !== "approve changes"))}. You can sign it out any time from Connected.`,
    };
  }
  return {
    kind: "person",
    facts: { trusted: false, canApprove, canDelete, asksOrdinaryApproval },
    note: `What you do in ${appName} is saved as you, right away — not sent for review${
      canApprove ? ", approving changes included" : ""
    }. It cannot ${orList(cannot)}. ${
      asksOrdinaryApproval
        ? `If you turn on approving everyday changes with a tap, it takes effect only once an admin of this pod trusts ${appName}. `
        : ""
    }You can sign it out any time from Connected.`,
  };
}
