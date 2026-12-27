/**
 * Entities Router — shared helpers (Wave 3 router-decomposition).
 *
 * LEAF module: visibility predicates, the entity/facet response codecs, the
 * facet side-effect emitter, and the profile-count aggregator shared by
 * `entities/read.ts`, `entities/create.ts`, `entities/facets.ts`,
 * `entities/mutate.ts`, and the `entities.ts` barrel (for `get`). Never
 * imports the router itself.
 */

import { PROPOSAL_SOURCES } from "@synap-core/types/proposals";
import {
  chainCauseOf,
  type AutomationChainCause,
} from "@synap-core/types/lifecycle";
import { z } from "zod";
import {
  db,
  eq,
  and,
  or,
  isNull,
  loadFacetSlugsBatch,
  loadFacetRowsBatch,
  type FacetRowAnnotation,
  type FacetVisibilityScope,
  facetVisibilityConditions,
  drizzleSql,
  registerFacetAttachedEmitter,
  inArray,
  not,
  listableEntityWhere,
  unlistableEntityIds,
} from "@synap/database";
import { entities, profiles, entityFacets } from "@synap/database/schema";
import { type Entity } from "@synap-core/types";
import { entityToWire } from "../hub-protocol/rest/_codecs/entity.js";
import {
  emitSideEffects,
  oweEvent,
  type OwedEvent,
  type OweExecutor,
  type SideEffectPayload,
} from "@synap/events";
import { resolveFanOutOrigin } from "../../utils/fan-out-origin.js";
import {
  accessScopeWhere,
  BELONGS_TO_PROJECT,
} from "../../utils/project-scope.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";

/**
 * Merge a patch into an entity's `system_data` JSONB bag.
 *
 * `system_data` is SHARED system-managed state — `viewMode`, `bentoViewId`,
 * `onboardingScaffold`, `mergedInto`, `renderer`, … A wholesale
 * `.set({ systemData: { ...patch } })` silently destroys every key the caller
 * did not happen to know about. Every writer must go through this merge.
 *
 * A `null`/`undefined` patch value DELETES the key (clearing an override must
 * not leave a `renderer: null` tombstone that readers then have to special-case).
 *
 * Exported for the merge-preservation test; not part of the tRPC surface.
 */
export function mergeSystemData(
  current: unknown,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const base: Record<string, unknown> =
    current && typeof current === "object" && !Array.isArray(current)
      ? { ...(current as Record<string, unknown>) }
      : {};

  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) {
      delete base[key];
    } else {
      base[key] = value;
    }
  }

  return base;
}

/**
 * The SQL twin of {@link mergeSystemData}, for an UPDATE: the patch is applied
 * to the row's CURRENT `system_data` inside the statement, not to a copy read
 * earlier. A JS read-merge-write overwrites whatever another writer stored
 * between the read and the write — the media copy records `media` under a row
 * lock at any time — so a door that read `systemData`, then wrote the whole
 * object back, silently dropped a just-recorded cover. Same semantics as the
 * JS merge: `null`/`undefined` deletes the key; a non-object value is `{}`.
 */
export function systemDataPatchSql(patch: Record<string, unknown>) {
  const set: Record<string, unknown> = {};
  let expr = drizzleSql`(CASE WHEN jsonb_typeof(${entities.systemData}) = 'object' THEN ${entities.systemData} ELSE '{}'::jsonb END)`;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) {
      expr = drizzleSql`(${expr} - ${key}::text)`;
    } else {
      set[key] = value;
    }
  }
  return drizzleSql`(${expr} || ${JSON.stringify(set)}::jsonb)`;
}

/**
 * SECURITY — the accepted shape for a PER-ENTITY renderer override.
 *
 * `RendererTarget` (`@synap-core/renderer-runtime`) has 7 variants, two of which
 * (`iframe-srcdoc`, `url`) carry arbitrary, attacker-controllable content into a
 * rendering surface. The PROFILE door (`profiles.setProfileRendererOverride` →
 * `RendererRefSchema`) accepts the wider union deliberately: a profile renderer
 * is a workspace-schema-level artifact, set once by a workspace admin and
 * reviewed like a schema change.
 *
 * A PER-ENTITY renderer is a different risk class: it is set per row and is
 * reachable from every entity-shaped write path (AI capture, import, MCP), so it
 * is a far cheaper injection point. This door therefore accepts ONLY a `cell`
 * ref — a registered cell key resolved through `cellRegistry`, which cannot
 * smuggle markup or a remote origin. If a per-entity `url`/`iframe-srcdoc` is
 * ever genuinely needed it must go through a cell that owns and sandboxes it.
 *
 * `.strict()` so an extra `srcdoc`/`url` field cannot ride along into JSONB.
 *
 * Exported for the narrowing test; not part of the tRPC surface.
 */
export const EntityRendererRefSchema = z
  .object({
    kind: z.literal("cell"),
    cellKey: z.string().min(1).max(200),
    props: z.record(z.string(), z.unknown()).optional(),
    title: z.string().max(500).optional(),
  })
  .strict();

// The entity user floor = the canonical DATA-table resolver (`accessScopeWhere`,
// no lens): pod-personal (NULL workspace, owner-gated) OR workspace-member access
// OR exposure membership (a PROJECT member via belongs_to_project OR a CLIENT /
// guest via visible_to sees their anchor's exposed entities across workspaces).
// A READ floor: `countEntitiesByProfile` counts under it.
export function entityFloorWhere(userId: string) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
  });
}

// The entity WRITE floor — what a caller may TARGET for a mutation. It is the
// floor above minus `visible_to`: sharing a record with a project grants READ,
// never write, to anyone who reaches it only through that share (a guest, or a
// project member). Narrowing the exposure branch to `belongs_to_project` also
// drops the guest-anchor branch entirely (guests only ever hold `visible_to`),
// and a project editor keeps writing the project's own filed entities.
export function entityWriteVisibleWhere(userId: string) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    exposureRelationTypes: [BELONGS_TO_PROJECT],
  });
}

// The entity READ floors (`entityReadVisibleWhere`, `entityLensWhere`) live in
// `access/entity-read-floor.ts` so services read them without reaching into a
// router; re-exported here for the routers that import them from this file.
export {
  entityReadVisibleWhere,
  entityLensWhere,
} from "../../access/entity-read-floor.js";

/**
 * Standard entity shape for API responses.
 *
 * Uses `entityToWire` (the single canonical entity codec used by Hub Protocol REST)
 * to normalize properties / systemData / profileSlug, then layers on the file fields
 * the existing tRPC consumers expect. Keeping the wrapper preserves the long-standing
 * `Entity` shape (`type` field instead of `profileSlug`) plus the explicit null
 * file fields, while routing the source-of-truth normalization through the codec.
 */
export function toApiEntity(
  entity: any,
  facetSlugs?: string[],
  facets?: FacetRowAnnotation[]
): Entity {
  // Defer to the canonical codec for shape normalization. We then spread the
  // original DB row over the result so any tRPC-only fields (profileId, version,
  // deletedAt, etc.) that don't exist on the wire shape are preserved verbatim
  // for the Entity Zod schema.
  const wire = entityToWire(entity);
  return {
    ...entity,
    profileSlug: wire.profileSlug,
    type: wire.type,
    properties: wire.properties,
    systemData: wire.systemData ?? {},
    fileUrl: null,
    filePath: null,
    fileSize: null,
    fileType: null,
    checksum: null,
    // Kind + Facets: role "hats" the entity wears. Only attached when the caller
    // batch-resolved them (via toApiEntitiesWithFacets) and the entity has ≥1.
    ...(facetSlugs && facetSlugs.length > 0 ? { facetSlugs } : {}),
    // Rich facet rows (slug + overlay properties/status). Only attached when the
    // caller opted in (via toApiEntitiesWithFacetRows) and the entity has ≥1 —
    // so the default response shape is untouched.
    ...(facets && facets.length > 0 ? { facets } : {}),
  } as Entity;
}

/**
 * Map a page of entity rows to API entities WITH their role-facet hats
 * (`facetSlugs`), resolved in ONE batched facet load for the whole page — never
 * N+1. The lightest annotation: role slugs only, so a list/search card can chip
 * the hats (display name / color come from the profile catalog it already
 * holds). Rows wearing no role simply carry no `facetSlugs`.
 */
export async function toApiEntitiesWithFacets(
  rows: any[],
  visibility: FacetVisibilityScope
): Promise<Entity[]> {
  if (rows.length === 0) return [];
  const slugsById = await loadFacetSlugsBatch(
    db,
    rows.map((r) => r.id),
    visibility
  );
  return rows.map((r) => toApiEntity(r, slugsById.get(r.id)));
}

/**
 * Rich sibling of {@link toApiEntitiesWithFacets}: annotates a page with the
 * FULL facet rows (`facets` — slug + overlay `properties`/`status`) in ONE
 * batched load, for callers that opted in via `includeFacets: true`.
 *
 * Emits `facetSlugs` TOO, derived from the very same rows: the opt-in is purely
 * ADDITIVE, so a page that asks for the overlay still feeds the six consumers
 * that read the cheap slug annotation (role chips, graph adapters,
 * view-renderer, …). `loadFacetRowsBatch` is the same join under the same lens
 * as `loadFacetSlugsBatch`, so the derived slugs are identical to what the
 * default path would have produced — the opt-in only ADDS `facets`.
 */
export async function toApiEntitiesWithFacetRows(
  rows: any[],
  visibility: FacetVisibilityScope
): Promise<Entity[]> {
  if (rows.length === 0) return [];
  const facetsById = await loadFacetRowsBatch(
    db,
    rows.map((r) => r.id),
    visibility
  );
  return rows.map((r) => {
    const facets = facetsById.get(r.id);
    return toApiEntity(
      r,
      facets?.map((f) => f.slug),
      facets
    );
  });
}

// ── Built-in per-profile bento templates ──────────────────────────────────
// Provide richer defaults than the generic 3-widget layout for common profiles.
// Workspace settings (profileEntityBentoTemplates) override these.
export const DEFAULT_ENTITY_BENTO_TEMPLATES: Record<
  string,
  Array<Record<string, unknown>>
> = {
  event: [
    {
      id: "entity-header",
      kind: "widget",
      widgetType: "entity-header",
      pos: { x: 0, y: 0, w: 12, h: 2 },
    },
    {
      id: "entity-props",
      kind: "widget",
      widgetType: "entity-properties",
      pos: { x: 0, y: 2, w: 4, h: 6 },
    },
    {
      id: "linked-notes",
      kind: "widget",
      widgetType: "entity-links",
      pos: { x: 4, y: 2, w: 4, h: 6 },
      config: { profileSlug: "note", title: "Notes" },
    },
    {
      id: "linked-tasks",
      kind: "widget",
      widgetType: "entity-links",
      pos: { x: 8, y: 2, w: 4, h: 6 },
      config: { profileSlug: "task", title: "Tasks" },
    },
    {
      id: "linked-docs",
      kind: "widget",
      widgetType: "entity-links",
      pos: { x: 0, y: 8, w: 6, h: 4 },
      config: { profileSlug: "file", title: "Documents" },
    },
    {
      id: "all-links",
      kind: "widget",
      widgetType: "entity-links",
      pos: { x: 6, y: 8, w: 6, h: 4 },
    },
  ],
  project: [
    {
      id: "entity-header",
      kind: "widget",
      widgetType: "entity-header",
      pos: { x: 0, y: 0, w: 12, h: 2 },
    },
    {
      id: "entity-props",
      kind: "widget",
      widgetType: "entity-properties",
      pos: { x: 0, y: 2, w: 4, h: 6 },
    },
    {
      id: "linked-tasks",
      kind: "widget",
      widgetType: "entity-links",
      pos: { x: 4, y: 2, w: 8, h: 6 },
      config: { profileSlug: "task", title: "Tasks" },
    },
    {
      id: "linked-notes",
      kind: "widget",
      widgetType: "entity-links",
      pos: { x: 0, y: 8, w: 6, h: 4 },
      config: { profileSlug: "note", title: "Notes" },
    },
    {
      id: "linked-docs",
      kind: "widget",
      widgetType: "entity-links",
      pos: { x: 6, y: 8, w: 6, h: 4 },
      config: { profileSlug: "file", title: "Documents" },
    },
  ],
};

/**
 * Source-of-action enum shared by the facet mutations. Mirrors the entity
 * create/update enums so Hub / CLI / connector provenance flows through the
 * governance gate unchanged (`source` is audit-only; it never gates auth).
 */
export const FACET_SOURCE_ENUM = z.enum(PROPOSAL_SOURCES).optional();

/**
 * Automation chain-tracking context, mirroring `SideEffectPayload["automationContext"]`.
 * Accepted as an optional input field on the facet doors so an automation-triggered
 * facet write threads its chainDepth into the cycle guard instead of restarting at 0.
 * Pinned to `AutomationChainCause` both ways at compile time below.
 */
export const AUTOMATION_CONTEXT_INPUT = z
  .object({
    automationRunId: z.string(),
    automationId: z.string(),
    chainDepth: z.number(),
    rootRunId: z.string().optional(),
    chainAutomationIds: z.array(z.string()).optional(),
    unverified: z.literal(true).optional(),
  })
  .optional();

type _AutomationContextInput = NonNullable<
  z.infer<typeof AUTOMATION_CONTEXT_INPUT>
>;
type _AutomationContextInputIsTheRecord = [
  _AutomationContextInput,
  AutomationChainCause,
] extends [AutomationChainCause, _AutomationContextInput]
  ? true
  : never;
const _automationContextInputIsTheRecord: _AutomationContextInputIsTheRecord = true;
void _automationContextInputIsTheRecord;

/**
 * Bounded-concurrency guard for the fire-and-forget `registerIdentitySignals`
 * calls below. entities.create/update never await signal registration (it
 * must not add latency to the normal single-capture path), but a bulk import
 * fans out one entities.create call per row via createCaller — with nothing
 * capping it, N rows means N concurrent inserts piling onto the pool at once.
 * Cap in-flight signal writes; anything past the cap queues instead of firing
 * immediately, so single-capture latency (well under the cap) is unaffected.
 */
const MAX_INFLIGHT_SIGNAL_WRITES = 25;
let inFlightSignalWrites = 0;
const signalWriteQueue: Array<() => void> = [];

/** `task`'s value is not read: a signal write is fire-and-forget (it may say how many it wrote). */
export function runSignalWrite(task: () => Promise<unknown>): void {
  const start = () => {
    inFlightSignalWrites++;
    // Promise.resolve().then(task): a synchronous throw from task() would
    // otherwise skip .finally() and leak the counter — 25 leaks and every
    // future signal write queues forever.
    Promise.resolve()
      .then(task)
      .catch(() => {})
      .finally(() => {
        inFlightSignalWrites--;
        signalWriteQueue.shift()?.();
      });
  };
  if (inFlightSignalWrites < MAX_INFLIGHT_SIGNAL_WRITES) {
    start();
  } else {
    signalWriteQueue.push(start);
  }
}

/** Look up a role-profile's slug for facet emit payloads (best-effort). */
export async function resolveFacetProfileSlug(
  profileId: string
): Promise<string | undefined> {
  const row = await db.query.profiles.findFirst({
    where: eq(profiles.id, profileId),
    columns: { slug: true },
  });
  return row?.slug ?? undefined;
}

/** What a role change says, beside the rows it wrote. */
export interface FacetChange {
  action: "attach" | "update" | "detach";
  entityId: string;
  facetId: string;
  profileSlug?: string;
  status?: string | null;
  changedKeys?: string[];
  userId: string;
  agentUserId?: string | null;
  workspaceId: string | null;
  sessionId?: string | null;
  /** Parent entity title — threaded through so proposal/notification cards read human-friendly text. */
  entityTitle?: string | null;
  contextEntityTitle?: string | null;
  /** Automation chain tracking — mirrors entity mutations so the cycle guard sees the true chainDepth. */
  automationContext?: SideEffectPayload["automationContext"];
  /** Resolved by the caller (`resolveFanOutOrigin`), before its transaction. */
  origin?: SideEffectPayload["origin"];
  /** The bulk run (import / capture apply) this attach belongs to — `data.batchId`. */
  batchId?: string | null;
  /**
   * The facet itself is pod-wide (a shared role, no workspace) and
   * `workspaceId` is only the lens it was written from. Rides the facet fact
   * only (`SideEffectPayload.podWideSubject`): the matcher then also matches
   * it in every space the actor can reach, not only that lens.
   */
  podWideSubject?: boolean;
}

function facetFactData(c: FacetChange): Record<string, unknown> {
  return {
    entityId: c.entityId,
    facetId: c.facetId,
    ...(c.profileSlug ? { profileSlug: c.profileSlug } : {}),
    ...(c.status !== undefined && c.status !== null
      ? { status: c.status }
      : {}),
    ...(c.changedKeys && c.changedKeys.length > 0
      ? { changedKeys: c.changedKeys }
      : {}),
    ...(c.batchId ? { batchId: c.batchId } : {}),
    ...(c.entityTitle ? { entityTitle: c.entityTitle } : {}),
    ...(c.contextEntityTitle
      ? { contextEntityTitle: c.contextEntityTitle }
      : {}),
  };
}

function parentRefreshData(c: FacetChange): Record<string, unknown> {
  return {
    facetChange: true,
    facetAction: c.action,
    facetId: c.facetId,
    ...(c.entityTitle ? { entityTitle: c.entityTitle } : {}),
  };
}

/**
 * Owe what a role change says, in the transaction that made it:
 *
 *   1. the facet's own fact (`entity_facet.<action>`): webhooks, and the rules
 *      on a role;
 *   2. a REFRESH of its entity (`entity.update`, no log row): the reactors are
 *      the ones an `entities.update` reaches, so the entity's search document
 *      and vector, and the rules on that entity, reflect the role.
 *
 * Returns both, the facet's first; deliver them after the commit.
 */
export async function oweFacetFacts(
  tx: OweExecutor,
  c: FacetChange
): Promise<[facet: OwedEvent, refresh: OwedEvent]> {
  // The chain leaves this door as THE cause record (reactions plan R2); the
  // input keeps its older names.
  const cause = chainCauseOf({ automationContext: c.automationContext });
  const base = {
    userId: c.userId,
    agentUserId: c.agentUserId ?? null,
    sessionId: c.sessionId ?? null,
    ...(cause ? { cause } : {}),
    ...(c.origin ? { origin: c.origin } : {}),
  };
  const facet = await oweEvent(tx, {
    ...base,
    subjectType: "entity_facet",
    action:
      c.action === "attach"
        ? "attach"
        : c.action === "update"
          ? "update"
          : "detach",
    subjectId: c.facetId,
    workspaceId: c.workspaceId,
    data: facetFactData(c),
    podWideSubject: c.podWideSubject,
    delivery: "full",
  });
  const refresh = await oweEvent(tx, {
    ...base,
    subjectType: "entity",
    action: "update",
    subjectId: c.entityId,
    workspaceId: c.workspaceId,
    data: { ...parentRefreshData(c), profileSlug: c.profileSlug },
    refresh: true,
    delivery: "full",
  });
  return [facet, refresh];
}

/**
 * The same two for an ATTACH, emitted and not owed. The facet door
 * (`FacetRepository.attach`, @synap/database) announces a new role after its
 * insert and hands no transaction to its emitter, so there is none to owe in.
 */
function emitFacetAttached(
  c: Omit<FacetChange, "action" | "origin"> & {
    origin?: SideEffectPayload["origin"];
    /** The proposal that authorized the attach: a sync import's makes it `sync`. */
    proposalId?: string | null;
  }
): void {
  const change: FacetChange = { ...c, action: "attach" };
  // Not awaited: the announcement can run inside its caller's open transaction.
  void resolveFanOutOrigin({
    subjectType: "entity_facet",
    origin: c.origin,
    proposalId: c.proposalId,
  }).then((origin) => {
    const cause = chainCauseOf({ automationContext: c.automationContext });
    const common = {
      userId: c.userId,
      sessionId: c.sessionId ?? null,
      ...(cause ? { cause } : {}),
      ...(origin ? { origin } : {}),
    };
    emitSideEffects({
      ...common,
      subjectType: "entity_facet",
      action: "attach",
      subjectId: c.facetId,
      workspaceId: c.workspaceId,
      data: facetFactData(change),
      ...(c.podWideSubject ? { podWideSubject: true } : {}),
    });
    emitSideEffects({
      ...common,
      subjectType: "entity",
      action: "update",
      subjectId: c.entityId,
      workspaceId: c.workspaceId,
      data: { ...parentRefreshData(change), profileSlug: c.profileSlug },
    });
  });
}

/**
 * THE attach announcement, wired into the facet door at boot
 * (`registerFacetAttachedEmitter`, @synap/database): every NEW facet row —
 * whichever path attached it (this router, capture/sync upsert, the role
 * adapter of a create, merge, the team bridge, the materializer) — fans out
 * as `entity_facet.attach` + the parent refresh, exactly once. A role's
 * `created` activator fires on it (R1).
 */
export function registerFacetAttachEmitter(): void {
  // Synchronous on purpose: the door can announce from INSIDE its caller's
  // transaction (the team-person bridge at boot), and an awaited read of the
  // global `db` there runs on another pool connection — which a single-session
  // database (PGlite / pglite-socket, the desktop pod) never serves while the
  // transaction is open, so boot wedged forever. The slug rides the event.
  registerFacetAttachedEmitter(({ facet, profileSlug, userId, context }) => {
    emitFacetAttached({
      entityId: facet.entityId,
      facetId: facet.id,
      profileSlug,
      status: facet.status,
      userId,
      workspaceId: facet.workspaceId ?? context?.fallbackWorkspaceId ?? null,
      // A pod-wide role (`client`, `lead` with no workspace) attached from a
      // space: the fallback above is only the lens it came from. Flagged, the
      // matcher also fires the rules of every other space the actor reaches —
      // an Operations « Onboard a client » activator on a client attached from
      // the CRM. A space-bound facet keeps its own space only.
      podWideSubject: facet.workspaceId == null,
      sessionId: context?.sessionId ?? null,
      entityTitle: context?.entityTitle ?? null,
      contextEntityTitle: context?.contextEntityTitle ?? null,
      automationContext:
        context?.automationContext as SideEffectPayload["automationContext"],
      origin: context?.origin,
      proposalId: context?.proposalId ?? null,
      batchId: context?.batchId ?? null,
    });
  });
}

/**
 * Count entities grouped by profile slug, under the caller's floor.
 *
 * ONE implementation behind BOTH altitudes (`countByProfile`, workspace-scoped,
 * and `countByProfileAll`, pod-capable) so a badge can never tell two stories:
 *
 *  - FLOOR (always applied): the canonical entity floor `entityFloorWhere`
 *    (`accessScopeWhere`, no lens) — a NULL-workspace row is OWNER-private, a
 *    workspace row needs membership/exposure. Plain `userVisibleWhere` is
 *    owner-BLIND on the NULL branch and would leak other users' pod-personal
 *    rows at pod altitude; that is why this never hand-rolls a predicate.
 *  - LENS (`workspaceId`): NARROWS the floor to that workspace + pod-wide
 *    (NULL-workspace) rows. It is ANDed with the floor, so an unverified
 *    caller-supplied workspaceId can never widen what the caller already sees.
 *    Omitted ⇒ the whole floor (every visible workspace + globals).
 *
 * The facet pass exists because a profile converted from a primary kind into an
 * attachable role no longer matches `entities.type` — its entities now carry it
 * as a live facet, so the kind count is 0 for that slug. Counting DISTINCT
 * entities per role-profile slug under the SAME lens keeps a role profile's
 * badge truthful after conversion. That pass goes through
 * `resolveFacetVisibilityScope` (which INTERSECTS an explicit lens with the
 * caller's access) + `facetVisibilityConditions`, the shared facet-read
 * predicate — `facetVisibilityConditions` does no membership check of its own.
 */
export async function countEntitiesByProfile(opts: {
  userId: string;
  workspaceId: string | null;
}): Promise<Record<string, number>> {
  const { userId, workspaceId } = opts;

  const entityFloor = entityFloorWhere(userId);
  const entityScope = workspaceId
    ? and(
        entityFloor,
        or(eq(entities.workspaceId, workspaceId), isNull(entities.workspaceId))
      )
    : entityFloor;

  const rows = await db
    .select({
      profileSlug: entities.type,
      count: drizzleSql<number>`cast(count(*) as integer)`,
    })
    .from(entities)
    // THE listing rule: counts leave probe and demo (sample-project) rows out.
    .where(and(entityScope, isNull(entities.deletedAt), listableEntityWhere()))
    .groupBy(entities.type);

  const counts: Record<string, number> = {};
  for (const row of rows) {
    if (row.profileSlug) {
      counts[row.profileSlug] = row.count;
    }
  }

  const facetVisibilityScope = await resolveFacetVisibilityScope(
    userId,
    workspaceId ?? undefined
  );

  const facetRows = await db
    .select({
      profileSlug: profiles.slug,
      count: drizzleSql<number>`cast(count(distinct ${entityFacets.entityId}) as integer)`,
    })
    .from(entityFacets)
    .innerJoin(profiles, eq(entityFacets.profileId, profiles.id))
    .where(
      and(
        isNull(entityFacets.deletedAt),
        ...facetVisibilityConditions(facetVisibilityScope),
        // Same listing rule for the role half (its FROM is not `entities`).
        not(inArray(entityFacets.entityId, unlistableEntityIds()))
      )
    )
    .groupBy(profiles.slug);

  for (const row of facetRows) {
    if (row.profileSlug) {
      counts[row.profileSlug] = (counts[row.profileSlug] ?? 0) + row.count;
    }
  }

  return counts;
}
