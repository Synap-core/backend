/**
 * W1f — minting a key WITH a grant.
 *
 * `GrantInputSchema` is the one wire shape every human-facing mint door accepts
 * (`apiKeys.create`, `apiKeys.createForWorkspace`, `/setup/service`).
 * `attachGrantOrRevoke` writes the grant through GrantRepository (the one write
 * door) right after the key exists; if that fails, the key is REVOKED before
 * the error propagates — a key minted for a narrow grant must never survive
 * without one.
 *
 * P5 — deny by default: a key with no grant row may touch NOTHING, so every
 * mint door attaches one. A door whose key is the holder's own full reach (the
 * person's CLI, a system/service/IS key) attaches `attachFullAccessGrant` —
 * an explicit `*`, shown and revocable like any other grant.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  gt,
  isNull,
  or,
  GrantRepository,
  GrantRoleRepository,
  grantLineage,
  isFullAccessGrant,
  type KeyGrant,
} from "@synap/database";
import { apiKeys, grants as grantRows, users } from "@synap/database/schema";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { resolvePlaceLabel } from "@synap-core/types/vocabulary";
import {
  GRANT_PRESETS,
  holderOfGrant,
  KEY_USES,
  MAX_GRANT_PERMISSIONS,
  meetScope,
  NO_SPACE_ID,
  NO_SPACE_PLACE,
  parsePlace,
  PlaceError,
  pinningWithin,
  scopesForKey,
  type KeyUseId,
} from "@synap-core/types/grants";
import { revokeApiKeys } from "@synap/database/api-key-revocation";
import {
  assertPermissions,
  InvalidPermissionError,
} from "@synap/governance-policy/grants";
import { requestsFromGrantScopes, requestsWithin } from "./agent-connect.js";

export const GrantInputSchema = z.object({
  /** `<subject>[.<kind>].<action>` patterns, e.g. `entity.knowledge.read`. */
  permissions: z
    .array(z.string().min(1).max(120))
    .min(1)
    .max(MAX_GRANT_PERMISSIONS),
  /**
   * Where the key may act. Omitted = not narrowed on that axis. An EMPTY list
   * is refused, never read: the store reads it as "not narrowed" (every
   * space) while `permits` reads it as "nowhere", so narrowing to nothing
   * would silently widen to everything.
   */
  workspaceIds: z
    .array(z.string().uuid())
    .min(1, "Name at least one space, or leave spaces out for every space.")
    .max(64)
    // The pod place's reserved id (decision 097415a5) is an app's alone,
    // written by the app consent (`GrantRepository.attachMany` checks it);
    // a person's or an AI's key never names it.
    .refine((ids) => !ids.includes(NO_SPACE_ID), {
      message:
        "That is no space: a key of a person or an AI names real spaces.",
    })
    .optional(),
  projectIds: z
    .array(z.string().uuid())
    .min(1, "Name at least one project, or leave projects out.")
    .max(64)
    .optional(),
  entityIds: z
    .array(z.string().uuid())
    .min(1, "Name at least one record, or leave records out.")
    .max(256)
    .optional(),
  label: z.string().max(120).optional(),
  /**
   * The stored role this grant was built from (lineage). Recorded only when
   * the role is the minting person's own; the PERMISSIONS above are what bind
   * the key — a role is a template, never a live link.
   */
  roleId: z.string().uuid().optional(),
  /**
   * The BUILT-IN role (a `GRANT_PRESETS` id) this grant was built from
   * (lineage, `grants.preset_id`), as `roleId` is for a stored role. At most
   * one of the two (`assertGrantInput`). Lineage only: the permissions bind.
   */
  presetId: z
    .enum(GRANT_PRESETS.map((p) => p.id) as [string, ...string[]])
    .optional(),
});
export type GrantInput = z.infer<typeof GrantInputSchema>;

/**
 * `expiresInDays` on human mints: omitted → 90 (DEFAULT_KEY_TTL_DAYS), a
 * number → that many days, `null` → never.
 */
export const ExpiresInDaysSchema = z
  .number()
  .int()
  .min(1)
  .max(36_500)
  .nullable()
  .optional();

/**
 * `uses` on a person's mint: where the key is used (`KEY_USES` ids). The door
 * derives the key's scopes from them (`deriveKeyScopes`); a client's scope
 * list is never what a page sends (keys plan Decision 2).
 */
export const KeyUsesSchema = z
  .array(z.enum(KEY_USES.map((u) => u.id) as [KeyUseId, ...KeyUseId[]]))
  .min(1)
  .max(KEY_USES.length);

/**
 * The scopes a key made for `uses` carries, derived HERE, server-side, from
 * the grant it will hold: a write scope only when the grant writes. Never
 * `data.*` or a privileged scope (`KEY_SCOPES_NOT_DERIVED`).
 */
export function deriveKeyScopes(
  uses: readonly KeyUseId[],
  grant: Pick<GrantInput, "permissions">
): string[] {
  const scope = scopesForKey({ uses, permissions: grant.permissions });
  if (scope.length === 0)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Say where the key is used: pick at least one use.",
    });
  return scope;
}

/**
 * A key minted for ONE space is confined to it (D-3): its grant is pinned to
 * `workspaceId` when it names no space, and refused when it names another.
 * Without a `workspaceId` the grant is unchanged.
 */
export function pinGrantToWorkspace(
  grant: GrantInput,
  workspaceId: string | undefined
): GrantInput {
  if (!workspaceId) return grant;
  const named = grant.workspaceIds ?? [];
  if (named.length === 0) return { ...grant, workspaceIds: [workspaceId] };
  if (named.some((id) => id !== workspaceId))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This key is made for one space; its access cannot name another space.",
    });
  return { ...grant, workspaceIds: [workspaceId] };
}

/** Validate patterns at the door (400), before anything is minted. */
export function assertGrantInput(grant: GrantInput | undefined): void {
  if (!grant) return;
  if (grant.roleId && grant.presetId)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A grant comes from one role: name a saved role or a built-in one, not both.",
    });
  try {
    assertPermissions(grant.permissions);
  } catch (err) {
    if (err instanceof InvalidPermissionError)
      throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
    throw err;
  }
}

/** What an explicit full-access grant is called on every key list. */
export const FULL_ACCESS_GRANT_LABEL = "Full access";

/** The calling key's grant as the holder may see it — ids and patterns only. */
export interface KeyGrantSummary {
  /** True only for the unbounded `*` (`isFullAccessGrant`). */
  isFullAccess: boolean;
  /** "full access", or what bounds the key ("limited to 1 space (…)"). */
  summary: string;
  scopes: Array<{
    permissions: string[];
    workspaceIds: string[] | null;
    projectIds: string[] | null;
    entityIds: string[] | null;
  }>;
  /** The app the key acts as (`grants.client_id`), or null for a bare key. */
  clientId: string | null;
}

const listIds = (ids: readonly string[]) =>
  ids.length <= 3
    ? ids.join(", ")
    : `${ids.slice(0, 3).join(", ")}, +${ids.length - 3} more`;

const countOf = (ids: readonly string[], one: string, many: string) =>
  ids.length === 0
    ? `no ${one}`
    : `${ids.length} ${ids.length === 1 ? one : many} (${listIds(ids)})`;

/** The pod place after "limited to", in this phrasing's English. */
function podPlaceLimit(): string {
  const label = resolvePlaceLabel(NO_SPACE_PLACE, undefined, "en");
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * What bounds a key that is NOT full access, as a phrase that reads after
 * "this key is": "limited to 1 space (<id>)", "not granted `*` (it allows:
 * …)", "granted nothing (…)". The ONE phrasing
 * the owner-credential refusal and `/auth/status` share, so the error and
 * `synap whoami` name the same limit.
 */
export function describeGrantLimit(grant: KeyGrant): string {
  if (isFullAccessGrant(grant)) return "full access";
  if (grant.scopes.every((s) => s.permissions.length === 0))
    return "granted nothing (never granted, revoked or expired)";
  const parts = grant.scopes
    .filter((s) => s.permissions.length > 0)
    .map((s) => {
      const limits: string[] = [];
      // The pod place's reserved id is no space (decision 097415a5).
      if (s.workspaceIds?.length === 1 && s.workspaceIds[0] === NO_SPACE_ID)
        limits.push(podPlaceLimit());
      else if (s.workspaceIds)
        limits.push(countOf(s.workspaceIds, "space", "spaces"));
      if (s.projectIds)
        limits.push(countOf(s.projectIds, "project", "projects"));
      if (s.entityIds) limits.push(countOf(s.entityIds, "object", "objects"));
      const where = limits.length ? `limited to ${limits.join(" and ")}` : "";
      const what = s.permissions.includes("*")
        ? ""
        : `not granted \`*\` (it allows: ${listIds(s.permissions)})`;
      return [where, what].filter(Boolean).join("; ");
    })
    .filter(Boolean);
  // Every scope is checked on its own (fail closed): a `*` beside a narrower
  // scope is still not full access, though no single scope names a limit.
  return parts.length
    ? parts.join(" | ")
    : "narrower than full access in one of its grants";
}

/** The calling key's grant for introspection (`GET /auth/status`). */
export function summarizeKeyGrant(grant: KeyGrant): KeyGrantSummary {
  return {
    isFullAccess: isFullAccessGrant(grant),
    summary: describeGrantLimit(grant),
    scopes: grant.scopes.map((s) => ({
      permissions: [...s.permissions],
      workspaceIds: s.workspaceIds ? [...s.workspaceIds] : null,
      projectIds: s.projectIds ? [...s.projectIds] : null,
      entityIds: s.entityIds ? [...s.entityIds] : null,
    })),
    clientId: grant.clientId,
  };
}

/**
 * One part of what the calling credential holds (`GET /auth/grant`): its
 * permissions and the ONE place they reach (`parsePlace`).
 */
export interface OwnGrantPart {
  permissions: string[];
  /**
   * `pod`: reads everywhere in the pod (an app's pod-wide reads, decision
   * e1b59d38 "B"); `podPlace`: writes at the pod place, the rows in no space
   * (an app's, decision 097415a5); `spaces`: only in `spaces` (none =
   * nowhere); `anywhere`: not limited to spaces (a person's or an AI's own
   * key).
   */
  place: "pod" | "podPlace" | "spaces" | "anywhere";
  /** The spaces of a `spaces` part, named; empty for every other place. */
  spaces: Array<{ id: string; name: string | null }>;
  /** Further limits within the place, or null for none. */
  projectIds: string[] | null;
  entityIds: string[] | null;
}

/**
 * What the calling credential holds, for an app (or an AI) to explain itself
 * ("this app can see notes in Brand, and playbooks everywhere"): its grant as
 * the gates read it for THIS request, each part by place. Only ever the
 * caller's own grant; it reads no row a grant bounds beyond the names of the
 * spaces that grant already names.
 */
export interface OwnGrant {
  /** `app`: an app's token (the grant names it); `key`: any other key. */
  holder: "app" | "key";
  /** The app the credential acts as (`grants.client_id`), or null. */
  clientId: string | null;
  /** True only for the unbounded `*` (`isFullAccessGrant`). */
  isFullAccess: boolean;
  /** The same phrase `/auth/status` and the owner refusals print. */
  summary: string;
  /** Each part that grants something; a part that grants nothing is left out. */
  parts: OwnGrantPart[];
}

/**
 * The calling credential's grant by place (`OwnGrant`). `spaceNames` names
 * the spaces it holds (an unknown id keeps a null name). A part whose place
 * cannot be read (an empty or blank space list) reaches no space: it is shown
 * as `spaces` with none, never as `anywhere` (fail closed).
 */
export function describeOwnGrant(
  grant: KeyGrant,
  spaceNames: ReadonlyMap<string, string> = new Map()
): OwnGrant {
  const holder = holderOfGrant(grant);
  const parts: OwnGrantPart[] = [];
  for (const scope of grant.scopes) {
    if (scope.permissions.length === 0) continue;
    let place: OwnGrantPart["place"] = "spaces";
    let spaceIds: readonly string[] = [];
    try {
      const parsed = parsePlace(scope, holder);
      if (parsed.kind === "pod") place = "pod";
      else if (parsed.kind === "podPlace") place = "podPlace";
      else if (parsed.kind === "unbounded") place = "anywhere";
      else if (parsed.kind === "spaces") spaceIds = parsed.ids;
      // A project place names no space: `spaces` with none, its projects in
      // `projectIds` (fail closed, never `anywhere`).
    } catch (err) {
      if (!(err instanceof PlaceError)) throw err;
    }
    parts.push({
      permissions: [...scope.permissions],
      place,
      spaces: spaceIds.map((id) => ({ id, name: spaceNames.get(id) ?? null })),
      projectIds: scope.projectIds ? [...scope.projectIds] : null,
      entityIds: scope.entityIds ? [...scope.entityIds] : null,
    });
  }
  return {
    // `holderOfGrant` names only these two for a stored grant.
    holder: holder === "app" ? "app" : "key",
    clientId: grant.clientId,
    isFullAccess: isFullAccessGrant(grant),
    summary: describeGrantLimit(grant),
    parts,
  };
}

/**
 * Every space a grant names, deduplicated (to name them for
 * `describeOwnGrant`), read through the one place parse (`parsePlace`).
 */
export function grantSpaceIds(grant: KeyGrant): string[] {
  const holder = holderOfGrant(grant);
  const ids = new Set<string>();
  for (const scope of grant.scopes) {
    try {
      const place = parsePlace(scope, holder);
      if (place.kind === "spaces") for (const id of place.ids) ids.add(id);
    } catch (err) {
      if (!(err instanceof PlaceError)) throw err;
    }
  }
  return [...ids];
}

/**
 * Attach the explicit full-access `*` grant to a key minted as its holder's
 * own full reach — still bounded by the holder's floor, never wider. Same
 * revoke-on-failure contract as `attachGrantOrRevoke`.
 */
export async function attachFullAccessGrant(args: {
  apiKeyId: string;
  principalUserId: string;
  onBehalfOf: string;
  /** The key's own expiry (null = never). */
  expiresAt: Date | null;
  createdBy: string;
}): Promise<void> {
  await attachGrantOrRevoke({
    ...args,
    grant: { permissions: ["*"], label: FULL_ACCESS_GRANT_LABEL },
  });
}

export async function attachGrantOrRevoke(args: {
  apiKeyId: string;
  principalUserId: string;
  onBehalfOf: string;
  grant: GrantInput;
  expiresAt: Date | null;
  createdBy: string;
  clientId?: string | null;
}): Promise<void> {
  const { grant, ...rest } = args;
  await attachGrantsOrRevoke({ ...rest, grants: [grant] });
}

/**
 * Several grants on ONE key — the key may act where ANY one permits, each on
 * its own (never their cross product). Same revoke-on-failure contract.
 */
export async function attachGrantsOrRevoke(args: {
  apiKeyId: string;
  principalUserId: string;
  onBehalfOf: string;
  /** A grant's own `expiresAt` (null = never) overrides `expiresAt` below. */
  grants: Array<GrantInput & { expiresAt?: Date | null }>;
  expiresAt: Date | null;
  createdBy: string;
  clientId?: string | null;
}): Promise<void> {
  try {
    for (const grant of args.grants) {
      if (
        grant.roleId &&
        !(await new GrantRoleRepository(db).findUsable(
          args.onBehalfOf,
          grant.roleId
        ))
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "That role is not available to you.",
        });
    }
    await new GrantRepository(db).attachMany(
      args.grants.map((grant) => ({
        apiKeyId: args.apiKeyId,
        principalUserId: args.principalUserId,
        onBehalfOf: args.onBehalfOf,
        permissions: grant.permissions,
        workspaceIds: grant.workspaceIds ?? null,
        projectIds: grant.projectIds ?? null,
        entityIds: grant.entityIds ?? null,
        expiresAt:
          grant.expiresAt !== undefined ? grant.expiresAt : args.expiresAt,
        label: grant.label ?? null,
        clientId: args.clientId ?? null,
        roleId: grant.roleId ?? null,
        presetId: grant.presetId ?? null,
        createdBy: args.createdBy,
      }))
    );
    // A hosted agent never holds more than its computer; a computer whose
    // grant changed re-clips the agents it hosts (MACHINE-IDENTITY-PLAN §2c).
    // Inside the try: if the clip fails, the key is revoked below.
    await clipHostedAgentGrants(args.principalUserId, args.createdBy);
  } catch (err) {
    await revokeApiKeys(db, {
      where: eq(apiKeys.id, args.apiKeyId),
      revokedBy: args.createdBy,
      reason: "Grant could not be attached — key revoked",
    });
    throw err;
  }
}

/** One live grant a key holds, with its own end (null = never). */
export interface LiveGrantScope {
  permissions: string[];
  workspaceIds: string[] | null;
  projectIds: string[] | null;
  entityIds: string[] | null;
  expiresAt: Date | null;
}

/**
 * Every live grant a key holds. EMPTY = it may touch nothing (P5, deny by
 * default: never granted, or every grant ended).
 */
export async function liveGrantsOfKey(
  apiKeyId: string
): Promise<LiveGrantScope[]> {
  const reach = (await new GrantRepository(db).reachForKeys([apiKeyId])).get(
    apiKeyId
  );
  return (reach?.grants ?? [])
    .filter((g) => g.permissions.length > 0)
    .map((g) => ({
      permissions: [...g.permissions],
      workspaceIds: g.workspaceIds ? [...g.workspaceIds] : null,
      projectIds: g.projectIds ? [...g.projectIds] : null,
      entityIds: g.entityIds ? [...g.entityIds] : null,
      expiresAt: g.expiresAt ?? null,
    }));
}

/** The earlier of two ends (null = never). */
export function earlierEnd(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a <= b ? a : b;
}

type ScopeShape = {
  permissions: readonly string[];
  workspaceIds?: readonly string[] | null;
  projectIds?: readonly string[] | null;
  entityIds?: readonly string[] | null;
};

/**
 * `wanted`, cut down to what the holder's live grants reach — one grant per
 * (wanted × live) overlap, never wider than either, each ending no later than
 * its live grant nor `keyEndsAt`. Each overlap is the exact meet of the two
 * (`meetScope`, @synap-core/types/grants algebra): a permission only partly
 * inside a live one is cut to the part they share — `entity.note` against
 * `entity.read` keeps `entity.note.read`, it is no longer dropped.
 * `[{ permissions: ['*'] }]` = copy the live grants. Empty = no overlap.
 */
export function scopesWithinLive(
  wanted: readonly ScopeShape[],
  live: readonly LiveGrantScope[],
  keyEndsAt: Date | null
): Array<GrantInput & { expiresAt: Date | null }> {
  const out: Array<GrantInput & { expiresAt: Date | null }> = [];
  for (const w of wanted)
    for (const l of live) {
      const met = meetScope(w, l);
      if (!met) continue;
      // The pod place (decision 097415a5) is an app's alone: a key cut down
      // to an app's live grants (an AI it connects, a hosted agent) never
      // inherits it unless it was asked for it, and never with a pin.
      if (
        met.workspaceIds?.includes(NO_SPACE_ID) &&
        (!w.workspaceIds?.includes(NO_SPACE_ID) ||
          met.projectIds != null ||
          met.entityIds != null)
      )
        continue;
      out.push({
        permissions: met.permissions,
        ...(met.workspaceIds ? { workspaceIds: met.workspaceIds } : {}),
        ...(met.projectIds ? { projectIds: met.projectIds } : {}),
        ...(met.entityIds ? { entityIds: met.entityIds } : {}),
        expiresAt: earlierEnd(l.expiresAt, keyEndsAt),
      });
    }
  return out;
}

/**
 * Is `grant` inside the holder's live grants? Each (permission × space) it asks
 * for must be covered (`requestsWithin`) by ONE live grant whose project and
 * object pinning it keeps. Returns when that cover ends (the earliest of the
 * latest covering ends), or `null` when it reaches beyond them.
 */
export function grantWithinLive(
  grant: ScopeShape,
  live: readonly LiveGrantScope[]
): { endsAt: Date | null } | null {
  let endsAt: Date | null = null;
  let first = true;
  for (const request of requestsFromGrantScopes([grant])) {
    const covering = live.filter(
      (l) =>
        pinningWithin(grant.projectIds, l.projectIds) &&
        pinningWithin(grant.entityIds, l.entityIds) &&
        requestsWithin([request], requestsFromGrantScopes([l]))
    );
    if (covering.length === 0) return null;
    const latest = covering.some((l) => l.expiresAt === null)
      ? null
      : covering.reduce<Date>(
          (m, l) => (l.expiresAt! > m ? l.expiresAt! : m),
          covering[0]!.expiresAt!
        );
    endsAt = first ? latest : earlierEnd(endsAt, latest);
    first = false;
  }
  return first ? null : { endsAt };
}

// ---------------------------------------------------------------------------
// Hosted agents never exceed their computer (MACHINE-IDENTITY-PLAN §2c).
// ---------------------------------------------------------------------------

/**
 * What a principal may touch right now: the live grants of every key it holds
 * that still works (active, not revoked, not expired). Empty = nothing — a
 * computer whose keys were all revoked lends its agents nothing.
 */
export async function liveGrantsOfPrincipal(
  userId: string
): Promise<LiveGrantScope[]> {
  const now = new Date();
  const keys = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.userId, userId),
        eq(apiKeys.isActive, true),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now))
      )
    );
  const out: LiveGrantScope[] = [];
  for (const key of keys) out.push(...(await liveGrantsOfKey(key.id)));
  return out;
}

/** One scope, written so two equal reaches compare equal. */
function scopeKey(s: {
  permissions: readonly string[];
  workspaceIds?: readonly string[] | null;
  projectIds?: readonly string[] | null;
  entityIds?: readonly string[] | null;
  expiresAt?: Date | null;
}): string {
  const sorted = (v?: readonly string[] | null) =>
    v && v.length > 0 ? [...new Set(v)].sort() : null;
  return JSON.stringify([
    sorted(s.permissions),
    sorted(s.workspaceIds),
    sorted(s.projectIds),
    sorted(s.entityIds),
    s.expiresAt ? s.expiresAt.getTime() : null,
  ]);
}

/**
 * THE ONE DOOR that keeps "an agent never exceeds its computer" true for
 * ACCESS. Call it after EVERY grant write, with the principal whose grants
 * changed:
 *   - a COMPUTER (`agent_type = 'machine'`): every agent it hosts
 *     (`users.host_user_id`) is re-clipped to its new reach — the narrowing
 *     or revoke of a computer reaches its agents at once;
 *   - a HOSTED agent: that agent is clipped to its computer's live grants;
 *   - anyone else: nothing to do (one indexed read).
 *
 * A write-time invariant, not a second evaluator: `KeyGrant` stays "any one
 * scope permits" and no consumer intersects anything at request time. Each
 * key's live grants are intersected with the computer's (`scopesWithinLive`,
 * the same rule `/setup/agent` bounds a new key with) and replaced only when
 * that changes them; a key left with nothing in common touches nothing (its
 * live grants revoked). Fails CLOSED: a key whose clip throws has its live
 * grants revoked before the error propagates. Returns how many keys changed.
 *
 * Tripwire: `__tripwires__/hosted-agent-grant-clip.tripwire.test.ts` derives
 * every grant-write site and asserts each one calls this.
 */
export async function clipHostedAgentGrants(
  principalUserId: string,
  by: string
): Promise<number> {
  const [principal] = await db
    .select({
      id: users.id,
      agentType: users.agentType,
      hostUserId: users.hostUserId,
    })
    .from(users)
    .where(eq(users.id, principalUserId))
    .limit(1);
  if (!principal) return 0;

  let hostUserId: string;
  let agentIds: string[];
  if (principal.agentType === MACHINE_AGENT_TYPE) {
    hostUserId = principal.id;
    agentIds = (
      await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.hostUserId, principal.id))
    ).map((r) => r.id);
  } else if (principal.hostUserId) {
    hostUserId = principal.hostUserId;
    agentIds = [principal.id];
  } else {
    return 0;
  }
  if (agentIds.length === 0) return 0;

  const hostLive = await liveGrantsOfPrincipal(hostUserId);
  const repo = new GrantRepository(db);
  let changed = 0;
  for (const agentId of agentIds) {
    const keys = await db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, agentId), isNull(apiKeys.revokedAt)));
    for (const key of keys) {
      try {
        const now = Date.now();
        const live = (
          await db
            .select()
            .from(grantRows)
            .where(
              and(eq(grantRows.apiKeyId, key.id), isNull(grantRows.revokedAt))
            )
        ).filter(
          (r) =>
            r.permissions.length > 0 &&
            (r.expiresAt === null || r.expiresAt.getTime() > now)
        );
        if (live.length === 0) continue; // already touches nothing
        const clipped = new Map<
          string,
          {
            row: (typeof live)[number];
            scope: GrantInput & { expiresAt: Date | null };
          }
        >();
        for (const row of live)
          for (const scope of scopesWithinLive([row], hostLive, row.expiresAt))
            clipped.set(scopeKey(scope), { row, scope });
        const before = new Set(live.map((r) => scopeKey(r)));
        const same =
          before.size === clipped.size &&
          [...clipped.keys()].every((k) => before.has(k));
        if (same) continue;
        changed++;
        if (clipped.size === 0) {
          await repo.revokeForKeys([key.id], by);
          continue;
        }
        await repo.attachMany(
          [...clipped.values()].map(({ row, scope }) => ({
            apiKeyId: key.id,
            principalUserId: row.principalUserId,
            onBehalfOf: row.onBehalfOf,
            permissions: scope.permissions,
            workspaceIds: scope.workspaceIds ?? null,
            projectIds: scope.projectIds ?? null,
            entityIds: scope.entityIds ?? null,
            expiresAt: scope.expiresAt,
            label: row.label,
            clientId: row.clientId,
            ...grantLineage(row),
            createdBy: by,
          }))
        );
      } catch (err) {
        await repo.revokeForKeys([key.id], by);
        throw err;
      }
    }
  }
  return changed;
}
