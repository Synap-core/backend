/**
 * Relations Router — Semantic Graph Relations
 *
 * Manages TYPED GRAPH EDGES between entities (the `relations` table).
 * These are SEMANTIC / EMERGENT relationships — not predefined by profile schemas.
 *
 * ── Two connection systems in Synap ──────────────────────────────────────────
 *
 * 1. STRUCTURAL LINKS (entity_id properties)
 *    - Defined in profile schemas as properties with `valueType: "entity_id"`
 *    - Part of the entity's core data model (e.g. Task.assignee, Deal.contact)
 *    - Schema-first, form-based, one-directional
 *    - How templates wire things together
 *
 * 2. SEMANTIC RELATIONS (this router — `relations` table)
 *    - Created on the fly: by users, AI, or automations
 *    - Not tied to any profile schema
 *    - Bi-directional, traversable, support metadata
 *    - Power the knowledge graph view
 *    - Types come from `relation_defs` (workspace-scoped, DB-driven)
 *
 * Use `getConnections()` to fetch BOTH systems unified in one response.
 *
 * @see /docs/docs/concepts/entity-connections.md — full architecture guide
 *
 * Procedures:
 * - listTypes()       - All relation types available in this workspace
 * - get()             - Semantic relations for an entity
 * - getRelated()      - Resolved entity objects that are related
 * - getStats()        - Relation count statistics
 * - getConnections()  - UNIFIED: graph + property links + thread references
 * - create()          - Create a new semantic relation
 * - update()          - Update relation metadata (by ID or by source+target+type)
 * - delete()          - Delete a semantic relation
 */

import { z } from "zod";
import { router, protectedProcedure, credentialProcedure } from "../trpc.js";
import { doorMeta } from "../access/door-rule.js";
import {
  db,
  eq,
  and,
  or,
  asc,
  desc,
  getDb,
  RelationRepository,
  RelationDefRepository,
  SYSTEM_RELATION_TYPES,
  inArray,
  loadFacetSlugsBatch,
  isNull,
} from "@synap/database";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
  liveRelationWhere,
  relations,
  relationDefs,
  entities,
  entityPropertyIndex,
  propertyDefs,
  channelContextItems,
  ChannelContextObjectType,
  channels,
  focusSessions,
  projectMembers,
  projects,
} from "@synap/database/schema";
import { scopedDb, AccessContext } from "../access/index.js";
import { RELATIONS_LIST_MAX_SOURCE_IDS } from "./list-door-limits.js";
import {
  MEMBERS_PAGE_MAX,
  readMembers,
} from "../services/links/member-read.js";
import { entityLensWhere } from "../access/entity-read-floor.js";
import { TRPCError } from "@trpc/server";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import { getLinksFor } from "../services/links/links-service.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { VISIBLE_TO, BELONGS_TO_PROJECT } from "../utils/project-scope.js";
import { emitAiCorrection } from "../utils/ai-feedback-events.js";
import { AI_KIND } from "../lib/ai-events.js";
import { auditLog } from "../utils/audit-log.js";
import { addProjectMemberOwing } from "../services/project-member-fact.js";
import { PROJECT_VIEWER_NOTE } from "../services/team-roles.js";
import { resolveFanOutOrigin } from "../utils/fan-out-origin.js";
import { commitEntityWrite } from "../services/entities/entity-fact.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { channelVisibilityWhere } from "../utils/channel-visibility.js";
import { resolveFacetVisibilityScope } from "../utils/workspace-membership.js";
import { syncRelationToPropertyOnDelete } from "../utils/property-relation-sync.js";
import { inheritRelationWorkspaceId } from "../lib/relation-workspace-inherit.js";
import { readInverseLabel } from "../utils/relation-types.js";
import {
  createRelationOwing,
  rejectExposureEdge,
  resolveVisibleRelationEndpoints,
  writeRelation,
} from "../services/links/relation-writer.js";
import {
  filterUnavailableEntityConnections,
  structuralNeighbor,
  type EntityConnection,
} from "../services/object-graph/entity-connections.js";
import {
  rosterReadFor,
  sessionReadableWhere,
} from "../access/session-visibility.js";
import { assertAnchorAdmin } from "../services/sharing/anchor-admin.js";
import { assertMayGiveProjectSeat } from "../services/team-roles.js";
import { shareResource } from "../services/sharing/share-service.js";
import { shareActorFromCtx } from "./shares.js";
import {
  findDependencyEdgeByRelationReadId,
  governedRemoveDependencyLink,
  writeRelationAsDependency,
  trpcCodeForDependencyRefusal,
} from "../services/links/dependency-links.js";
import {
  filterRelationRowsByDirection,
  mergeRelationPages,
  readDependencyRelations,
  type RelationReadRow,
} from "../services/links/dependency-relation-read.js";

/**
 * Direction schema for relation queries
 */
const DirectionSchema = z.enum(["source", "target", "both"]).default("both");

/**
 * A neighbour is read through the entity READ floor (`entityLensWhere`): the
 * floor every entity read uses, with its role and home-space branches, so a
 * pod-wide person or company that wears a role in the lens space (or is filed
 * for it) is a neighbour there, as `GET /entities?workspaceId=` lists it (a
 * pod-scope kind keeps its pod-wide rows under a lens: `includePodWide`).
 * Without them a workspace lens dropped every pod-wide neighbour, for a member
 * and for an app alike (CRM G17). A key's grant still bounds the read: the
 * floor ANDs `grantReadPredicate`, so an app gets only what `GET /entities/:id`
 * gives it.
 */
function entityConnectionVisibilityWhere(
  userId: string,
  workspaceId?: string | null
) {
  return entityLensWhere(userId, workspaceId, { includePodWide: true });
}

/**
 * Relation reads are shared inside a workspace, but pod-wide relations remain
 * private to their author. Keep the lens derivation in one place so list,
 * traversal, and statistics cannot accidentally disagree. An explicit input
 * lens wins; otherwise the active workspace narrows the caller's user floor.
 */
function relationReadAccess(
  ctx: {
    userId?: string | null;
    agentUserId?: string | null;
    isHubProtocol?: boolean;
    workspaceId?: string | null;
    projectId?: string | null;
  },
  workspaceId?: string | null
) {
  const workspaceLens =
    workspaceId !== undefined ? workspaceId : (ctx.workspaceId ?? undefined);
  return AccessContext.from(ctx)
    .withLens(workspaceLens)
    .withProjectLens(ctx.projectId ?? undefined);
}

/** Channels have their own visibility rules because a NULL workspace is private. */
function channelConnectionVisibilityWhere(
  userId: string,
  workspaceId?: string | null
) {
  if (workspaceId === undefined) return channelVisibilityWhere(userId);
  if (workspaceId === null) {
    return and(isNull(channels.workspaceId), eq(channels.userId, userId));
  }
  return and(
    eq(channels.workspaceId, workspaceId),
    channelVisibilityWhere(userId)
  );
}

/**
 * The channels among `channelIds` the caller may read, by the channel read
 * floor (`channelConnectionVisibilityWhere`), in ONE read for every candidate
 * of a connections answer, and no read at all when there is none. The floor is
 * a ~400-parameter predicate that Postgres plans on every call (45-60 ms of
 * planning per statement on a live pod, for under 1 ms of execution), so it is
 * planned once per answer instead of once per channel source.
 *
 * It is the canonical floor (own, member, shared type in a space the caller
 * belongs to), never owner-only, so the graph shows the same channels
 * `get_entity`'s linkedChannels does (`/channels`, `channelVisibilityWhere`).
 *
 * Each source reads at most `limit` candidates before this floor, so a hidden
 * channel among them leaves the answer shorter than `limit` rather than
 * reaching further down that source.
 */
async function readVisibleConnectionChannels(
  userId: string,
  workspaceId: string | null | undefined,
  channelIds: readonly string[]
) {
  const ids = [...new Set(channelIds)];
  if (ids.length === 0) return new Map<string, VisibleConnectionChannel>();
  const rows: VisibleConnectionChannel[] = await db
    .select({
      id: channels.id,
      title: channels.title,
      channelType: channels.channelType,
      workspaceId: channels.workspaceId,
      createdAt: channels.createdAt,
    })
    .from(channels)
    .where(
      and(
        inArray(channels.id, ids),
        channelConnectionVisibilityWhere(userId, workspaceId)
      )
    )
    .limit(ids.length);
  return new Map(rows.map((row) => [row.id, row]));
}

type VisibleConnectionChannel = Pick<
  typeof channels.$inferSelect,
  "id" | "title" | "channelType" | "workspaceId" | "createdAt"
>;

function focusSessionConnectionVisibilityWhere(workspaceId?: string | null) {
  if (workspaceId === undefined) return undefined;
  return workspaceId === null
    ? isNull(focusSessions.workspaceId)
    : eq(focusSessions.workspaceId, workspaceId);
}

// Moved to the one relation-vocabulary module; re-exported for existing importers.
export { IMPACT_RELATION_TYPES } from "../utils/relation-types.js";
// Moved to THE relation writer (the door's endpoint floor); re-exported for
// existing importers.
export { resolveVisibleRelationEndpoints } from "../services/links/relation-writer.js";

/**
 * Refuse removing (deleting or retyping away) a `visible_to` edge through a
 * generic relation door: that edge is the exposure a `resource_shares` row
 * describes, and only the unshare door (`shares.unshare`) keeps the two in step.
 * `belongs_to_project` is NOT refused here: unfiling an entity from a project is
 * an ordinary relation delete.
 */
function rejectExposureEdgeRemoval(type: string, refusedDoor: string): void {
  if (type !== VISIBLE_TO) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: `${type} is an exposure edge — remove it with shares.unshare, not ${refusedDoor}.`,
  });
}

/**
 * One entity's dependency edges as relation rows, filtered like the relation
 * half of the same read (direction on the RELATION reading, slug, limit).
 */
async function readEntityDependencyRelations(
  access: AccessContext,
  input: {
    entityId: string;
    type?: string;
    direction: "source" | "target" | "both";
    limit: number;
  }
): Promise<RelationReadRow[]> {
  const rows = await readDependencyRelations({
    access,
    touching: { entityIds: [input.entityId], mode: "either" },
    type: input.type,
  });
  return filterRelationRowsByDirection(
    rows,
    input.entityId,
    input.direction
  ).slice(0, input.limit);
}

export const relationsRouter = router({
  /**
   * List all semantic relations in the current workspace.
   *
   * Used for bulk loading the knowledge graph, exports, and workspace-level
   * relation summaries. For per-entity traversal use get() / getRelated().
   */
  list: protectedProcedure
    .input(
      z.object({
        type: z.string().optional(),
        /**
         * Only the edges whose SOURCE is one of these things: the links of a
         * page of rows in one call instead of one call per row. Narrows the
         * same floor, never widens it.
         */
        sourceIds: z
          .array(z.string().uuid())
          .min(1)
          .max(RELATIONS_LIST_MAX_SOURCE_IDS)
          .optional(),
        /**
         * Only the edges whose TARGET is one of these things (their incoming
         * links). With `sourceIds` too, an edge matching either set: both
         * with the same ids = every edge touching them. Narrows, never widens.
         */
        targetIds: z
          .array(z.string().uuid())
          .min(1)
          .max(RELATIONS_LIST_MAX_SOURCE_IDS)
          .optional(),
        /** Explicit read lens; omitted uses the active workspace header. */
        workspaceId: z.string().uuid().nullable().optional(),
        limit: z.number().min(1).max(500).default(100),
        offset: z.number().min(0).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      // A caller can only narrow the generic shared-relation floor. `null`
      // explicitly selects their own pod-wide relations; omitted means the
      // active workspace (or the complete user floor when no header exists).
      const access = relationReadAccess(ctx, input.workspaceId);
      // The page is over the UNION of relation rows and dependency edges (one
      // total order), so each source is read up to `offset + limit` and the
      // merge slices the page — a dependency never shifts or drops a relation.
      const window = input.offset + input.limit;
      const sources = input.sourceIds ? new Set(input.sourceIds) : null;
      const targets = input.targetIds ? new Set(input.targetIds) : null;
      // An edge is kept when its source is asked OR its target is asked.
      const endsAsked = sources || targets;
      const keepsEdge = (r: {
        sourceEntityId: string | null;
        targetEntityId: string | null;
      }) =>
        (sources !== null &&
          r.sourceEntityId !== null &&
          sources.has(r.sourceEntityId)) ||
        (targets !== null &&
          r.targetEntityId !== null &&
          targets.has(r.targetEntityId));
      const [relationRows, dependencyRows] = await Promise.all([
        scopedDb(access).findMany<typeof relations.$inferSelect>(relations, {
          where: and(
            input.type ? eq(relations.type, input.type) : undefined,
            endsAsked
              ? or(
                  sources
                    ? inArray(relations.sourceEntityId, [...sources])
                    : undefined,
                  targets
                    ? inArray(relations.targetEntityId, [...targets])
                    : undefined
                )
              : undefined,
            liveRelationWhere()
          ),
          // `id` is the unique tiebreak, and it is NOT optional. Postgres gives no
          // stable order across separate LIMIT/OFFSET queries when the sort key
          // ties, and bulk writes (seeding, import, agent link runs) share
          // `created_at` to the millisecond — so a tied order can SKIP a row
          // between pages, not merely repeat it. A skipped relation makes a
          // paginating caller believe it holds a complete snapshot when it does
          // not; the whiteboard then treats the absence as "deleted elsewhere"
          // and removes that relation's projected arrow. Do not drop this.
          orderBy: [desc(relations.createdAt), desc(relations.id)],
          limit: window,
        }),
        // A dependency's SOURCE side follows its relation reading (blocks or
        // depends_on), not the link's `from`: read the edges touching the
        // asked things (bounded by them, so not windowed in SQL) and keep the
        // ones whose source (or target) is one of them.
        endsAsked
          ? readDependencyRelations({
              access,
              type: input.type,
              touching: {
                entityIds: [...(sources ?? []), ...(targets ?? [])],
                mode: "either",
              },
            }).then((rows) => rows.filter(keepsEdge))
          : readDependencyRelations({
              access,
              type: input.type,
              limit: window,
            }),
      ]);

      return {
        relations: mergeRelationPages<RelationReadRow>(
          relationRows,
          dependencyRows,
          input.offset,
          input.limit
        ),
      };
    }),

  /**
   * The MEMBERS of one record, in the order a service lists them (a playlist's
   * songs): one page, each member at each of its positions, a link nobody
   * ordered after the ordered ones, a link whose members left the list on the
   * service left out. `types` names the link types the record carries members
   * under (the page keeps them out of its general connections); `announced` and
   * `filling` say how far the source is in reading them. The same
   * floors as `list`: an edge or a record the caller may not read is neither
   * shown nor counted.
   */
  members: protectedProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        /** Explicit read lens; omitted uses the active workspace header. */
        workspaceId: z.string().uuid().nullable().optional(),
        /** A link type the page means, read beside the types found (a list made by hand). */
        type: z.string().min(1).max(100).optional(),
        limit: z.number().int().min(1).max(MEMBERS_PAGE_MAX).default(50),
        offset: z.number().int().min(0).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      const access = relationReadAccess(ctx, input.workspaceId);
      return readMembers({
        type: input.type,
        access,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        entityId: input.entityId,
        limit: input.limit,
        offset: input.offset,
      });
    }),

  /**
   * List all available relation types with metadata
   *
   * Returns all relation definitions from the workspace's relation_defs table.
   * Default types (assigned_to, depends_on, etc.) are seeded during workspace creation.
   */
  listTypes: protectedProcedure.query(async ({ ctx }) => {
    // Pod-wide-by-default: relation_defs is the registered substrate `workspace`
    // rule (includeGlobalsInLens) — an active workspace → its defs + pod-wide
    // base defs; no workspace → the floor (all member workspaces' defs + base
    // defs) instead of the old empty list. `?? undefined` = the full floor.
    const defs = await scopedDb(
      AccessContext.from(ctx).withLens(ctx.workspaceId ?? undefined)
    ).findMany<typeof relationDefs.$inferSelect>(relationDefs, {
      orderBy: [asc(relationDefs.slug)],
    });

    const types = defs.map((def) => ({
      type: def.slug,
      label: def.displayName,
      // Read from the TARGET's side ("Employs" for works_at) — stored on the
      // def, and the one word the connections rule needs for incoming edges.
      inverseLabel: readInverseLabel(def.uiHints),
      description: def.description ?? "",
      directionality: def.isDirectional
        ? ("unidirectional" as const)
        : ("bidirectional" as const),
      category:
        ((def.uiHints as Record<string, unknown>)?.category as string) ??
        ("custom" as const),
      source: "workspace" as const,
    }));

    return { types };
  }),

  /**
   * Get relations for an entity
   *
   * Returns relationship records (not the related entities themselves).
   * Use getRelated() to get the actual entities.
   */
  get: protectedProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        type: z.string().optional(),
        direction: DirectionSchema,
        limit: z.number().min(1).max(100).default(50),
      })
    )
    .query(async ({ input, ctx }) => {
      const access = relationReadAccess(ctx);
      // Build where clause based on direction
      let whereClause;

      if (input.direction === "both") {
        whereClause = and(
          or(
            eq(relations.sourceEntityId, input.entityId),
            eq(relations.targetEntityId, input.entityId)
          ),
          input.type ? eq(relations.type, input.type) : undefined
        );
      } else if (input.direction === "source") {
        whereClause = and(
          eq(relations.sourceEntityId, input.entityId),
          input.type ? eq(relations.type, input.type) : undefined
        );
      } else {
        whereClause = and(
          eq(relations.targetEntityId, input.entityId),
          input.type ? eq(relations.type, input.type) : undefined
        );
      }

      const [results, dependencyRows] = await Promise.all([
        scopedDb(access).findMany<typeof relations.$inferSelect>(relations, {
          where: and(whereClause, liveRelationWhere()),
          orderBy: [desc(relations.createdAt)],
          limit: input.limit,
        }),
        readEntityDependencyRelations(access, input),
      ]);

      return {
        relations: mergeRelationPages<RelationReadRow>(
          results,
          dependencyRows,
          0,
          input.limit
        ),
      };
    }),

  /**
   * Get related entities
   *
   * Returns the actual entity objects that are related,
   * not just the relationship records.
   */
  getRelated: protectedProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        type: z.string().optional(),
        direction: DirectionSchema,
        limit: z.number().min(1).max(100).default(50),
      })
    )
    .query(async ({ input, ctx }) => {
      const access = relationReadAccess(ctx);
      // Get relations first
      let relationRecords;

      if (input.direction === "both") {
        relationRecords = await scopedDb(access).findMany<
          typeof relations.$inferSelect
        >(relations, {
          where: and(
            or(
              eq(relations.sourceEntityId, input.entityId),
              eq(relations.targetEntityId, input.entityId)
            ),
            input.type ? eq(relations.type, input.type) : undefined,
            liveRelationWhere()
          ),
          orderBy: [desc(relations.createdAt)],
          limit: input.limit,
        });
      } else if (input.direction === "source") {
        relationRecords = await scopedDb(access).findMany<
          typeof relations.$inferSelect
        >(relations, {
          where: and(
            eq(relations.sourceEntityId, input.entityId),
            input.type ? eq(relations.type, input.type) : undefined,
            liveRelationWhere()
          ),
          orderBy: [desc(relations.createdAt)],
          limit: input.limit,
        });
      } else {
        relationRecords = await scopedDb(access).findMany<
          typeof relations.$inferSelect
        >(relations, {
          where: and(
            eq(relations.targetEntityId, input.entityId),
            input.type ? eq(relations.type, input.type) : undefined,
            liveRelationWhere()
          ),
          orderBy: [desc(relations.createdAt)],
          limit: input.limit,
        });
      }

      // Dependencies are links now; they are still this entity's relations.
      relationRecords = mergeRelationPages<RelationReadRow>(
        relationRecords,
        await readEntityDependencyRelations(access, input),
        0,
        input.limit
      );

      // Extract entity IDs (the "other" entity in each relation).
      // Polymorphic endpoints: a cell endpoint has a NULL entity id — skip it
      // here (this is an entity-centric read).
      const relatedEntityIds = relationRecords
        .map((rel) =>
          rel.sourceEntityId === input.entityId
            ? rel.targetEntityId
            : rel.sourceEntityId
        )
        .filter((id): id is string => id !== null);

      // UNIFIED GRAPH (Option-3 bridge): an entity's neighbours include both
      // entity DATA edges (`relations`) AND config/runtime edges (`links`) where
      // it is an endpoint — e.g. a knowledge entity `--about--> tool`. Surface
      // the config-links alongside the related entities so the detail "related"
      // panel reads ONE neighbour list. Additive: `entities` is unchanged for
      // existing consumers; `configLinks` is the new config-graph slice.
      const configLinks = await getLinksFor(
        ctx.userId,
        "entity",
        input.entityId
      );

      if (relatedEntityIds.length === 0) {
        return { entities: [], configLinks };
      }

      // Fetch the actual entities
      const relatedEntities = await scopedDb(access).findMany<
        typeof entities.$inferSelect
      >(entities, {
        where: and(or(...relatedEntityIds.map((id) => eq(entities.id, id)))),
      });

      return { entities: relatedEntities, configLinks };
    }),

  /**
   * Get relation statistics for an entity
   */
  getStats: protectedProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
      })
    )
    .query(async ({ input, ctx }) => {
      const relationVisibility = scopedDb(relationReadAccess(ctx)).predicate(
        relations
      );
      // Use SQL COUNT to avoid loading all rows into memory
      const countByType = async (direction: "source" | "target") => {
        const col =
          direction === "source"
            ? relations.sourceEntityId
            : relations.targetEntityId;
        const rows = await db
          .select({ type: relations.type })
          .from(relations)
          .where(
            and(
              eq(col, input.entityId),
              relationVisibility,
              liveRelationWhere()
            )
          );
        const counts: Record<string, number> = {};
        for (const r of rows) {
          counts[r.type] = (counts[r.type] ?? 0) + 1;
        }
        return counts;
      };

      const [outCounts, inCounts, dependencyRows] = await Promise.all([
        countByType("source"),
        countByType("target"),
        readDependencyRelations({
          access: relationReadAccess(ctx),
          touching: { entityIds: [input.entityId], mode: "either" },
        }),
      ]);
      // Dependencies are links now; count them on their relation reading.
      for (const r of dependencyRows) {
        const side = r.sourceEntityId === input.entityId ? outCounts : inCounts;
        side[r.type] = (side[r.type] ?? 0) + 1;
      }

      const byType: Record<string, number> = {};
      let outgoingCount = 0;
      let incomingCount = 0;

      for (const [t, c] of Object.entries(outCounts)) {
        byType[t] = (byType[t] ?? 0) + c;
        outgoingCount += c;
      }
      for (const [t, c] of Object.entries(inCounts)) {
        byType[t] = (byType[t] ?? 0) + c;
        incomingCount += c;
      }

      return {
        total: outgoingCount + incomingCount,
        outgoing: outgoingCount,
        incoming: incomingCount,
        byType,
      };
    }),

  /**
   * Create a new relation between entities
   */
  /**
   * Expose an entity to an anchor (chantier α P2) — the SANCTIONED, anchor-admin-
   * gated writer of the `visible_to` exposure edge. This is the ONLY path that may
   * create `visible_to` (relations.create rejects it). The edge makes `entityId`
   * visible to members of `anchorId` via the exposure floor (`exposureMemberWhere`).
   * AuthZ: caller must be able to WRITE the exposed entity AND ADMINISTER the anchor
   * (both gated on the LOADED rows, never request-supplied ids).
   *
   * THE ANCHOR IS A `projects` ROW (Sites W2 id-space fix). The floor keys on
   * `project_members.project_id` → `projects.id`; since 0151 a project created by
   * `ProjectRepository.create` has NO entity twin, so the old `entities` lookup
   * could never target a modern project (NOT_FOUND) and only reached legacy twins.
   * A pod-personal (NULL-workspace) project is still refused as an anchor.
   * Sites W2 S3: now a thin alias of `services/sharing/share-service.ts`.
   */
  exposeToAnchor: credentialProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        anchorId: z.string().uuid(),
      })
    )
    .mutation(({ input, ctx }) =>
      // A THIN ALIAS of the share core (Sites W2 S3): a GUEST share of an
      // entity with the anchor project. Same authz (write the entity,
      // administer the anchor, pod-personal anchors refused), same policy,
      // same gate (`share/create`, ADMIN-floored — an agent always proposes),
      // same idempotency. No rule lives here.
      shareResource(shareActorFromCtx(ctx), {
        resourceType: "entity",
        resourceId: input.entityId,
        anchorProjectId: input.anchorId,
        audience: "guest",
      })
    ),

  /**
   * Grant a user membership of an anchor (chantier α P2, GO-LIVE control #1)
   * — the gated writer of `project_members`. The anchor MUST be a `projects` row:
   * `project_members.project_id` FKs to `projects(id)` (post-0151 distinct id
   * spaces), so an entity-id anchor is rejected with a typed error instead of a
   * runtime FK violation. AuthZ: only someone who can ADMINISTER
   * the anchor may grant membership on it (else a user could add themselves to an
   * arbitrary anchor and read its exposed set). For a CLIENT principal: grant
   * membership on the client anchor and do NOT add them to the workspace — the
   * exposure floor then scopes their reads to that anchor's exposed entities only.
   */
  grantAnchorMembership: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "projects", field: "anchorId" },
      })
    )
    .input(
      z.object({
        anchorId: z.string().uuid(),
        userId: z.string().uuid(),
        // `guest` (Sites W2): sees only what is explicitly shared with the
        // project (`visible_to`), never edits, and reads no pod-level data.
        // Nobody chose: Member, who takes part; Viewer only when it is chosen.
        role: z
          .enum(["owner", "editor", "member", "viewer", "guest"])
          .default("member"),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();
      // Resolve the anchor from the PROJECTS table — NOT entities. Post-0151
      // `projects.id` is a distinct id space and `project_members.project_id`
      // FKs to `projects(id)`, so a membership grant on an entity-id anchor
      // would violate the FK at insert time. Until entity anchors get their
      // own membership store, only project anchors can carry members.
      const [anchorRow] = await database
        .select({
          id: projects.id,
          workspaceId: projects.workspaceId,
          userId: projects.userId,
        })
        .from(projects)
        .where(eq(projects.id, input.anchorId))
        .limit(1);
      if (!anchorRow) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Anchor must be a project; entity anchors are not yet supported (no project found for the given anchor id).",
        });
      }
      if (!anchorRow.workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Anchor project must be workspace-scoped",
        });
      }

      // AuthZ (control #1) — gate on the LOADED anchor row: only an admin of the
      // anchor may grant membership on it.
      await assertAnchorAdmin(database, ctx.userId, anchorRow);

      // Idempotent: a re-grant of an existing membership is a benign, expected
      // event (re-invite/retry) — return the existing row instead of 500-ing on
      // the (project_id, user_id) unique constraint. Placed AFTER the authz gate
      // so it never leaks membership existence to a non-admin caller.
      const [existingMember] = await database
        .select({ id: projectMembers.id })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, input.anchorId),
            eq(projectMembers.userId, input.userId)
          )
        )
        .limit(1);
      if (existingMember) {
        return { status: "exists" as const, memberId: existingMember.id };
      }

      // Never more than the actor holds here. Asked again if this waits for a
      // yes (`projectMember/create`, proposals/executors/catch-all.ts).
      await assertMayGiveProjectSeat(ctx.userId, anchorRow.id, input.role);

      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: anchorRow.workspaceId,
        subjectType: "projectMember",
        action: "create",
        data: {
          projectId: input.anchorId,
          userId: input.userId,
          role: input.role,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        // Governed/agent path: the proposal materializes via the materializer
        // worker's `projectMember/create` case (writes the grant on approval).
        return { status: "proposed" as const, proposalId: perm.proposalId };
      }

      // The seat and its `projectMember.create` fact commit together; the log
      // row is the fact's one events row.
      const member = await addProjectMemberOwing({
        member: {
          projectId: input.anchorId,
          userId: input.userId,
          role: input.role,
        },
        actingUserId: ctx.userId,
        workspaceId: anchorRow.workspaceId,
        auditData: {
          anchorId: input.anchorId,
          grantedUserId: input.userId,
          role: input.role,
        },
      });
      return {
        status: "created" as const,
        memberId: member.id,
        // Said to whoever gives it: a role on a project only limits further.
        ...(input.role === "viewer" ? { note: PROJECT_VIEWER_NOTE } : {}),
      };
    }),

  create: protectedProcedure
    .input(
      z.object({
        sourceEntityId: z.string().uuid(),
        targetEntityId: z.string().uuid(),
        // Accept both built-in relation types and workspace-defined custom types
        type: z.string().min(1),
        metadata: z.record(z.string(), z.any()).optional(),
        workspaceId: z.string().uuid().optional(),
        /**
         * Host-stamped framed-view identity (NOT a trust assertion), as on
         * `entities.create` / `update`: trust is re-resolved server-side via
         * `resolveViewTrust()`, and an untrusted view's edge proposes
         * (clients audit F2). Absent → legacy behavior.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().optional(),
          })
          .optional(),
      })
    )
    // The body is THE relation writer's door path (services/links/
    // relation-writer.ts): type check, D4 placement, declared-kind warning,
    // governance, idempotent insert, undo receipt, reverse sync, domain
    // mutation. The property sync writes through the same function.
    .mutation(({ input, ctx }) =>
      writeRelation({
        via: "relations.create",
        input,
        caller: {
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          agentUserId: ctx.agentUserId,
          governanceProposalId: ctx.governanceProposalId,
          sessionId: ctx.sessionId,
          origin: ctx.origin,
        },
      })
    ),

  /**
   * Get all connections for an entity across the complete local graph:
   *
   * 1. **Semantic graph relations** (`relations` table) — typed graph edges
   *    created manually, by AI, or via the whiteboard.
   *
   * 2. **Structural property links** (`entity_property_index`) — inbound and
   *    outbound `entity_id` properties from the profile schema.
   *
   * 3. **Channel connections** — channels that touched or are about the entity.
   *
   * 4. **Focus sessions** — sessions whose subject is this entity.
   *
   * Use this endpoint to build a unified "Connections" panel on an entity card
   * or to traverse the full knowledge graph around any entity.
   */
  getConnections: protectedProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        /** Maximum items per source (default 50) */
        limit: z.number().min(1).max(200).default(50),
        /** Explicit role-visibility lens. Omit for the complete user floor. */
        workspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const relationAccess = relationReadAccess(ctx, input.workspaceId);
      const facetVisibilityScope = await resolveFacetVisibilityScope(
        ctx.userId,
        input.workspaceId
      );
      const [
        graphRelations,
        propertyLinks,
        channelLinkCandidates,
        contextChannelCandidates,
        subjectSessions,
      ] = await Promise.all([
        // ── 1. Semantic graph relations (+ dependency edges, read as relations)
        Promise.all([
          scopedDb(relationAccess).findMany<typeof relations.$inferSelect>(
            relations,
            {
              where: and(
                or(
                  eq(relations.sourceEntityId, input.entityId),
                  eq(relations.targetEntityId, input.entityId)
                ),
                liveRelationWhere()
              ),
              orderBy: [desc(relations.createdAt)],
              limit: input.limit,
            }
          ),
          readEntityDependencyRelations(relationAccess, {
            entityId: input.entityId,
            direction: "both",
            limit: input.limit,
          }),
        ]).then(([rows, dependencyRows]) =>
          mergeRelationPages<RelationReadRow>(
            rows,
            dependencyRows,
            0,
            input.limit
          )
        ),

        // ── 2. Structural property links (both directions via index) ────────
        // Find entity_id properties pointing TO this entity and properties ON
        // this entity that point elsewhere. The source entity is joined here so
        // deleted/inaccessible inbound rows never become graph neighbours.
        db
          .select({
            sourceEntityId: entityPropertyIndex.entityId,
            targetEntityId: entityPropertyIndex.valueEntityId,
            propertyDefId: entityPropertyIndex.propertyDefId,
            propertySlug: propertyDefs.slug,
            propertyUiHints: propertyDefs.uiHints,
          })
          .from(entityPropertyIndex)
          .innerJoin(entities, eq(entityPropertyIndex.entityId, entities.id))
          .innerJoin(
            propertyDefs,
            eq(entityPropertyIndex.propertyDefId, propertyDefs.id)
          )
          .where(
            and(
              isNull(entities.deletedAt),
              entityConnectionVisibilityWhere(ctx.userId, input.workspaceId),
              or(
                eq(entityPropertyIndex.entityId, input.entityId),
                eq(entityPropertyIndex.valueEntityId, input.entityId)
              )
            )
          )
          .limit(input.limit),

        // ── 3. Channel connections (candidates, keys only) ──────────────────
        // The channel read floor is applied ONCE to the candidates of 3 and 4
        // together, below (`readVisibleConnectionChannels`).
        db
          .select({
            channelId: channelContextItems.channelId,
            relationshipType: channelContextItems.relationshipType,
            createdAt: channelContextItems.createdAt,
          })
          .from(channelContextItems)
          .where(
            and(
              eq(channelContextItems.objectId, input.entityId),
              eq(
                channelContextItems.objectType,
                ChannelContextObjectType.ENTITY
              ),
              eq(channelContextItems.userId, ctx.userId)
            )
          )
          .orderBy(desc(channelContextItems.createdAt))
          .limit(input.limit),

        // ── 4. Channels whose context IS this entity (candidates) ───────────
        // channels.contextObjectId = entityId: the channel opened ON the entity
        // detail page (contextObjectType='entity'). Distinct from
        // channel_context_items (messages that touched the entity). Uses the
        // channels_context_idx index on (contextObjectType, contextObjectId).
        db
          .select({ id: channels.id })
          .from(channels)
          .where(
            and(
              eq(channels.contextObjectType, "entity"),
              eq(channels.contextObjectId, input.entityId)
            )
          )
          .orderBy(desc(channels.createdAt))
          .limit(input.limit),

        // ── 5. Focus sessions anchored to this entity ────────────────────────
        // focus_sessions.subjectEntityId = entityId: sessions started with this
        // entity as the subject spine. Uses idx_focus_sessions_subject_entity_id.
        db.query.focusSessions.findMany({
          where: and(
            eq(focusSessions.subjectEntityId, input.entityId),
            sessionReadableWhere({
              userId: ctx.userId,
              roster: rosterReadFor(ctx),
            }),
            focusSessionConnectionVisibilityWhere(input.workspaceId)
          ),
          orderBy: (fs, { desc }) => [desc(fs.startedAt)],
          limit: input.limit,
        }),
      ]);

      // Collect all entity IDs we need to resolve
      const entityIdsToFetch = new Set<string>();

      for (const rel of graphRelations) {
        const otherId =
          rel.sourceEntityId === input.entityId
            ? rel.targetEntityId
            : rel.sourceEntityId;
        // Polymorphic endpoints: skip cell endpoints (NULL entity id).
        if (otherId !== null) entityIdsToFetch.add(otherId);
      }
      for (const link of propertyLinks) {
        if (link.targetEntityId !== null) {
          entityIdsToFetch.add(link.sourceEntityId);
          entityIdsToFetch.add(link.targetEntityId);
        }
      }

      // Fetch all referenced entities in one query, plus their live facet
      // (Kind + Facets) slugs — one batched join, not N+1 — so graph neighbors
      // built from this connection set carry real subtypes (see
      // graph-service.ts connectionsToNeighbors, which reads entity.facetSlugs).
      type ConnectedEntity = typeof entities.$inferSelect & {
        facetSlugs?: string[];
      };
      const entityMap = new Map<string, ConnectedEntity>();
      const loadEntities = async () => {
        if (entityIdsToFetch.size === 0) return;
        const fetched = await db.query.entities.findMany({
          where: and(
            inArray(entities.id, [...entityIdsToFetch]),
            isNull(entities.deletedAt),
            entityConnectionVisibilityWhere(ctx.userId, input.workspaceId)
          ),
        });
        const facetSlugsByEntity = await loadFacetSlugsBatch(
          db,
          fetched.map((e) => e.id),
          facetVisibilityScope
        );
        for (const e of fetched) {
          entityMap.set(e.id, {
            ...e,
            facetSlugs: facetSlugsByEntity.get(e.id) ?? [],
          });
        }
      };
      const [visibleChannels] = await Promise.all([
        readVisibleConnectionChannels(ctx.userId, input.workspaceId, [
          ...channelLinkCandidates.map((ci) => ci.channelId),
          ...contextChannelCandidates.map((ch) => ch.id),
        ]),
        loadEntities(),
      ]);

      // ── Shape the result ──────────────────────────────────────────────────

      const connections: EntityConnection[] = [];

      for (const rel of graphRelations) {
        const isOutgoing = rel.sourceEntityId === input.entityId;
        const otherId = isOutgoing ? rel.targetEntityId : rel.sourceEntityId;
        // Polymorphic endpoints: skip cell endpoints (NULL entity id) in this
        // entity-centric connections view.
        if (otherId === null) continue;
        connections.push({
          entityId: otherId,
          entity: entityMap.get(otherId) ?? null,
          label: rel.type,
          direction: isOutgoing ? "outgoing" : "incoming",
          source: "graph",
          relationId: rel.id,
          relationType: rel.type,
          ...(rel.storedAs ? { storedAs: rel.storedAs } : {}),
          createdAt: rel.createdAt,
        });
      }

      for (const link of propertyLinks) {
        const structural = structuralNeighbor(
          input.entityId,
          link.sourceEntityId,
          link.targetEntityId
        );
        if (!structural) continue;
        const uiHints = (link.propertyUiHints ?? {}) as Record<string, unknown>;
        const propertyLabel =
          (uiHints.label as string | undefined) ?? link.propertySlug ?? "link";
        connections.push({
          entityId: structural.entityId,
          entity: entityMap.get(structural.entityId) ?? null,
          label: propertyLabel,
          direction: structural.direction,
          source: "property",
          propertySlug: link.propertySlug ?? undefined,
          propertyLabel,
          createdAt: null,
        });
      }

      for (const ci of channelLinkCandidates) {
        const ch = visibleChannels.get(ci.channelId);
        if (!ch) continue;
        connections.push({
          entityId: ci.channelId,
          entity: null,
          label: ch.title ?? ci.relationshipType,
          direction: "incoming",
          source: "thread",
          channelId: ci.channelId,
          channelRelationshipType: ci.relationshipType,
          channelTitle: ch.title,
          channelWorkspaceId: ch.workspaceId,
          createdAt: ci.createdAt,
        });
      }

      for (const candidate of contextChannelCandidates) {
        const ch = visibleChannels.get(candidate.id);
        if (!ch) continue;
        connections.push({
          entityId: ch.id,
          entity: null,
          label: ch.title ?? ch.channelType,
          direction: "incoming",
          source: "context_channel",
          channelId: ch.id,
          channelTitle: ch.title,
          channelWorkspaceId: ch.workspaceId,
          createdAt: ch.createdAt,
        });
      }

      for (const fs of subjectSessions) {
        connections.push({
          entityId: fs.id,
          entity: null,
          label: resolveSessionTitle(fs) || fs.goal,
          direction: "incoming",
          source: "focus_session",
          focusSessionId: fs.id,
          focusSessionGoal: fs.goal,
          focusSessionStatus: fs.status,
          focusSessionWorkspaceId: fs.workspaceId,
          createdAt: fs.createdAt,
        });
      }

      const visibleConnections =
        filterUnavailableEntityConnections(connections);

      return {
        connections: visibleConnections,
        counts: {
          total: visibleConnections.length,
          graph: visibleConnections.filter((c) => c.source === "graph").length,
          structural: visibleConnections.filter((c) => c.source === "property")
            .length,
          threads: visibleConnections.filter((c) => c.source === "thread")
            .length,
          contextChannels: visibleConnections.filter(
            (c) => c.source === "context_channel"
          ).length,
          focusSessions: visibleConnections.filter(
            (c) => c.source === "focus_session"
          ).length,
        },
      };
    }),

  /**
   * Update a relation's metadata (and optionally its type).
   *
   * Identify the relation either by its ID or by the (sourceEntityId, targetEntityId, type)
   * triple — the triple form is used by Relay's campaign contact pipeline where the
   * caller doesn't have the relation ID at hand.
   *
   * Only metadata and type are updatable. The source/target/workspace are immutable.
   */
  update: protectedProcedure
    .input(
      z
        .object({
          // Identify by ID
          id: z.string().uuid().optional(),
          // OR identify by triple (source + target + type) — at least one form required
          sourceEntityId: z.string().uuid().optional(),
          targetEntityId: z.string().uuid().optional(),
          // Fields to update
          type: z.string().min(1).optional(),
          metadata: z.record(z.string(), z.any()).optional(),
          workspaceId: z.string().uuid().optional(),
        })
        .refine(
          (v) => v.id || (v.sourceEntityId && v.targetEntityId),
          "Provide either id or (sourceEntityId + targetEntityId)"
        )
    )
    .mutation(async ({ input, ctx }) => {
      const effectiveWorkspaceId =
        input.workspaceId || ctx.workspaceId || undefined;

      const database = await getDb();

      // Resolve relation ID if not provided directly
      let relationId = input.id;
      if (!relationId) {
        // D4: a (source,target,type) triple resolves to ONE canonical edge —
        // its placement is a function of the endpoints, not of the ambient
        // workspace. Filtering by effectiveWorkspaceId here made a pod-wide
        // edge (workspaceId NULL, e.g. between two pod-wide entities)
        // unresolvable from any workspace context, throwing NOT_FOUND on an
        // edge that plainly exists. Matches the id-less conflict-recovery
        // lookup on the single-create door above, which never filtered by
        // workspace either. The block below still gates the write on the
        // row's REAL workspace once resolved.
        const existing = await database.query.relations.findFirst({
          where: and(
            eq(relations.sourceEntityId, input.sourceEntityId!),
            eq(relations.targetEntityId, input.targetEntityId!),
            ...(input.type ? [eq(relations.type, input.type)] : []),
            liveRelationWhere()
          ),
          columns: { id: true },
        });

        if (!existing) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Relation not found",
          });
        }
        relationId = existing.id;
      }

      // Gate on the relation's REAL workspace — the perm check below keys off
      // the request workspaceId, which doesn't pin the relation row.
      const relRow = await database.query.relations.findFirst({
        where: and(eq(relations.id, relationId), liveRelationWhere()),
        columns: { workspaceId: true, type: true },
      });
      if (!relRow) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Relation not found",
        });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: relRow.workspaceId,
      });

      // A retype can mint an exposure edge (e.g. `belongs_to_project` →
      // `visible_to` hands the record to every guest of the project) or silently
      // drop one. Both directions belong to the share/unshare doors, which run
      // the anchor-admin check and the exposure policy; refuse BEFORE the
      // permission check so no proposal is ever filed for either.
      if (input.type !== undefined) {
        rejectExposureEdge(input.type, "relations.update");
        rejectExposureEdgeRemoval(relRow.type, "relations.update");
      }

      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: effectiveWorkspaceId,
        // The key's grant is checked on the edge's stored workspace (S7).
        grantWorkspaceId: relRow.workspaceId ?? null,
        subjectType: "relation",
        action: "update",
        // Widened (gate-payload sufficiency): `{ id }` described NO change — an
        // approved relation-update proposal had nothing to apply. Carry the two
        // patch fields `relationRepo.update` reads below (`type`, `metadata`);
        // `undefined` keys drop at serialization, preserving the "only patch
        // what was sent" semantics of the direct path.
        data: {
          id: relationId,
          type: input.type,
          metadata: input.metadata,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return { status: "proposed" as const, proposalId: perm.proposalId };
      }

      // 2. Update
      const updateData: { type?: string; metadata?: Record<string, unknown> } =
        {};
      if (input.type !== undefined) updateData.type = input.type;
      if (input.metadata !== undefined) updateData.metadata = input.metadata;
      const updateId = relationId;
      const updateOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        subjectType: "relation",
      });
      // The change and its fact commit together (durable events).
      const updated = await commitEntityWrite(database, async (tx, events) => {
        const row = await new RelationRepository(tx, events).update(
          updateId,
          updateData as Parameters<RelationRepository["update"]>[1],
          ctx.userId
        );
        const owed = await oweEvent(tx, {
          subjectType: "relation",
          action: "update",
          subjectId: updateId,
          userId: ctx.userId,
          agentUserId: ctx.agentUserId ?? null,
          workspaceId: effectiveWorkspaceId ?? null,
          sessionId: ctx.sessionId ?? null,
          ...(updateOrigin ? { origin: updateOrigin } : {}),
          data: {
            relationType: row.type,
            fromEntityId: row.sourceEntityId,
            toEntityId: row.targetEntityId,
          },
          delivery: "full",
        });
        return { row, owed };
      });
      await updated.afterCommit();
      const { row: relation, owed } = updated.result;

      // 3. The log row takes the owed id, so the delivery adopts it.
      await auditLog({
        subjectType: "relation",
        action: "update",
        phase: "completed",
        subjectId: relationId,
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: effectiveWorkspaceId,
        sessionId: ctx.sessionId ?? undefined,
        proposalId: ctx.governanceProposalId,
        data: { metadata: input.metadata, type: input.type },
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return { id: relation.id, status: "updated" as const };
    }),

  /**
   * Delete a relation
   */
  delete: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Resolve workspace ID: prefer explicit input, fall back to context header
      const effectiveWorkspaceId =
        input.workspaceId || ctx.workspaceId || undefined;

      const database = await getDb();

      // 1. Snapshot the relation BEFORE the permission check. The proposal
      // carries the endpoints (so a pending unlink can name what it removes:
      // "Unlink A from B"), and approval HARD-deletes the row, so they cannot
      // be recovered afterwards. The same snapshot feeds reverse sync below.
      // Floored before it reaches the payload: a caller who cannot write the
      // relation's workspace gets no endpoint ids back through a proposal.
      const relationToDelete = await database.query.relations.findFirst({
        where: and(eq(relations.id, input.id), liveRelationWhere()),
        columns: {
          sourceEntityId: true,
          targetEntityId: true,
          type: true,
          workspaceId: true,
        },
      });
      if (!relationToDelete) {
        // A dependency read as a relation carries the LINK id (or, for an
        // edge 0301 moved, the old relation id): remove it on the link door.
        const edge = await findDependencyEdgeByRelationReadId(input.id);
        if (edge) {
          const removed = await governedRemoveDependencyLink({
            edge,
            userId: ctx.userId,
            agentUserId: ctx.agentUserId ?? undefined,
            approvedProposalId: ctx.governanceProposalId ?? undefined,
            requestWorkspaceId: effectiveWorkspaceId ?? null,
            sessionId: ctx.sessionId ?? undefined,
            door: "relations.delete (dependency)",
          });
          switch (removed.status) {
            case "removed":
            case "absent":
              return { status: "deleted" as const, storedAs: "link" as const };
            case "proposed":
              return {
                status: "proposed" as const,
                proposalId: removed.proposalId,
              };
            case "denied":
              throw new TRPCError({
                code: "FORBIDDEN",
                message: removed.reason,
              });
            case "refused":
              throw new TRPCError({
                code: trpcCodeForDependencyRefusal(removed.httpStatus),
                message: removed.error,
              });
            default:
              throw new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: "Unexpected dependency result",
              });
          }
        }
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Relation not found",
        });
      }
      // Gate on the relation's REAL workspace (request workspaceId doesn't pin it).
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: relationToDelete.workspaceId,
      });
      rejectExposureEdgeRemoval(relationToDelete.type, "relations.delete");

      // 2. Permission check. `id` stays the executor's key
      // (`executors/entity.ts` `relation/delete`); the endpoints are display.
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: effectiveWorkspaceId,
        // The key's grant is checked on the edge's stored workspace (S7).
        grantWorkspaceId: relationToDelete.workspaceId ?? null,
        subjectType: "relation",
        action: "delete",
        data: {
          id: input.id,
          sourceEntityId: relationToDelete.sourceEntityId,
          targetEntityId: relationToDelete.targetEntityId,
          type: relationToDelete.type,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return { status: "proposed" as const, proposalId: perm.proposalId };
      }

      // 3. Direct DB operation
      const deleteOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        subjectType: "relation",
      });
      // The delete and its fact commit together (durable events).
      const deleted = await commitEntityWrite(database, async (tx, events) => {
        await new RelationRepository(tx, events).delete(input.id, ctx.userId);
        return oweEvent(tx, {
          subjectType: "relation",
          action: "delete",
          subjectId: input.id,
          userId: ctx.userId,
          agentUserId: ctx.agentUserId ?? null,
          workspaceId: effectiveWorkspaceId ?? null,
          sessionId: ctx.sessionId ?? null,
          ...(deleteOrigin ? { origin: deleteOrigin } : {}),
          data: {
            relationType: relationToDelete.type,
            fromEntityId: relationToDelete.sourceEntityId,
            toEntityId: relationToDelete.targetEntityId,
          },
          delivery: "full",
        });
      });
      await deleted.afterCommit();
      const owed = deleted.result;

      // Feedback signal (project dimension) — a human unfiled an entity from a
      // project that an AI project-placement decision had chosen. Join key is the
      // source entity's correlationId (the decision's id). Best-effort + swallow-
      // never-throw (mirrors the entity-reroute correction) — never fail the
      // delete. Discriminated by `dim: "project"` + AI_KIND.PROJECT so the future
      // shared reader can filter it apart from workspace (route) corrections.
      if (
        relationToDelete.type === BELONGS_TO_PROJECT &&
        relationToDelete.sourceEntityId
      ) {
        try {
          const sourceEntity = await database.query.entities.findFirst({
            where: eq(entities.id, relationToDelete.sourceEntityId),
            columns: { correlationId: true },
          });
          if (sourceEntity?.correlationId) {
            await emitAiCorrection({
              action: "unfile",
              userId: ctx.userId,
              subjectId: relationToDelete.sourceEntityId,
              workspaceId: relationToDelete.workspaceId,
              data: {
                kind: AI_KIND.PROJECT,
                dim: "project",
                entityId: relationToDelete.sourceEntityId,
                fromProjectId: relationToDelete.targetEntityId,
                correlationId: sourceEntity.correlationId,
              },
            });
          }
        } catch (err) {
          console.warn(
            "[relations.delete] ai_correction (project) emit failed (delete preserved):",
            err
          );
        }
      }

      // 2b. Reverse-sync: if this relation type maps to a property, auto-clear it.
      // Only entity↔entity relations map to entity_id properties — skip when an
      // endpoint is a cell (NULL entity id).
      if (
        relationToDelete &&
        effectiveWorkspaceId &&
        relationToDelete.sourceEntityId !== null &&
        relationToDelete.targetEntityId !== null
      ) {
        syncRelationToPropertyOnDelete(
          relationToDelete.sourceEntityId,
          relationToDelete.targetEntityId,
          relationToDelete.type,
          effectiveWorkspaceId
        ).catch((err) => {
          console.warn(
            "[relations.delete] Relation→property reverse sync failed:",
            err
          );
        });
      }

      // 3. The log row takes the owed id, so the delivery adopts it.
      await auditLog({
        subjectType: "relation",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: effectiveWorkspaceId,
        sessionId: ctx.sessionId ?? undefined,
        proposalId: ctx.governanceProposalId,
        data: { id: input.id },
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return {
        status: "deleted" as const,
      };
    }),

  /**
   * Trigger a one-time backfill job that creates relation rows
   * for existing entity_id property values with relationDefId mappings.
   */
  backfill: protectedProcedure
    .input(z.object({ workspaceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      // Gate membership of the target workspace before enqueuing a
      // workspace-wide backfill job.
      const database = await getDb();
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: input.workspaceId,
      });

      const { getBoss } = await import("@synap/jobs");

      const boss = getBoss();
      const jobId = await boss.send("relation-backfill", {
        workspaceId: input.workspaceId,
        userId: ctx.userId,
      });

      return { jobId };
    }),

  /**
   * Batch create relations in a single call.
   *
   * Auto-creates missing relation definitions on the fly (workspace-scoped).
   * Entities are referenced by UUID.
   *
   * Idempotent: relations with the same (sourceEntityId, targetEntityId, type)
   * in the same workspace are skipped, not duplicated.
   */
  batchCreate: protectedProcedure
    .input(
      z.object({
        relations: z.array(
          z.object({
            sourceEntityId: z.string().uuid(),
            targetEntityId: z.string().uuid(),
            type: z.string().min(1),
            metadata: z.record(z.string(), z.unknown()).optional(),
            /** If the relation type doesn't exist as a def, create it with these hints */
            typeHints: z
              .object({
                displayName: z.string().optional(),
                description: z.string().optional(),
                isDirectional: z.boolean().optional(),
                uiHints: z.record(z.string(), z.unknown()).optional(),
              })
              .optional(),
          })
        ),
      })
    )
    .output(
      z.object({
        created: z.number(),
        skipped: z.number(),
        relationDefsCreated: z.number(),
        errors: z.array(
          z.object({
            sourceEntityId: z.string(),
            targetEntityId: z.string(),
            type: z.string(),
            error: z.string(),
          })
        ),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Exposure edges are NOT freely creatable here either — reject the WHOLE
      // `EXPOSURE_RELATION_TYPES` set on TYPE ALONE, before any workspace gate,
      // endpoint resolution or relation-def auto-create. It used to sit lower
      // (after endpoint resolution), which made the refusal depend on the
      // post-0151 id-space accident that keeps project ids out of `entities`.
      for (const rel of input.relations) {
        rejectExposureEdge(rel.type, "relations.batchCreate");
      }

      const effectiveWorkspaceId = ctx.workspaceId;
      if (!effectiveWorkspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "workspaceId is required (set X-Workspace-Id header)",
        });
      }

      const database = await getDb();
      // Gate membership of the target (header) workspace before writing
      // relations + auto-creating relation defs into it.
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: effectiveWorkspaceId,
      });
      const endpointIds = Array.from(
        new Set(
          input.relations.flatMap((relation) => [
            relation.sourceEntityId,
            relation.targetEntityId,
          ])
        )
      );
      // Validate every endpoint before this batch can create a relation
      // definition or materialize an edge. The shared error prevents a caller
      // from distinguishing a private endpoint from a nonexistent one.
      const endpointRows = await resolveVisibleRelationEndpoints(
        database,
        ctx.userId,
        endpointIds
      );
      const relDefRepo = new RelationDefRepository(database);

      // 1. Ensure all relation definitions exist (auto-create missing ones)
      const existingDefs = await relDefRepo.list(effectiveWorkspaceId);
      const existingDefSlugs = new Set(existingDefs.map((d) => d.slug));
      const systemTypes = new Set(SYSTEM_RELATION_TYPES as readonly string[]);
      let relationDefsCreated = 0;

      for (const rel of input.relations) {
        if (systemTypes.has(rel.type)) continue;
        if (existingDefSlugs.has(rel.type)) continue;

        // Create the relation def
        const hints = rel.typeHints ?? {};
        await relDefRepo.create({
          slug: rel.type,
          displayName: hints.displayName ?? rel.type.replace(/_/g, " "),
          description: hints.description,
          workspaceId: effectiveWorkspaceId,
          userId: ctx.userId,
          uiHints: hints.uiHints,
          isDirectional: hints.isDirectional ?? true,
        });
        existingDefSlugs.add(rel.type);
        relationDefsCreated++;
      }

      // D4: an edge's placement is a function of its endpoints, not of who's
      // asking — so idempotency (and creation, below) must NOT filter/stamp
      // by the ambient workspace alone. Batch-load every endpoint's scope
      // once, mirroring the single-create door's inheritRelationWorkspaceId
      // usage, so bulk and single create place the SAME (source,target,type)
      // edge identically (I3) instead of reintroducing the four-door bug on
      // this door. This also matches the single-create conflict-recovery
      // lookup a few lines up, which already resolves existence by
      // (source,target,type) alone, no workspaceId filter.
      const endpointWorkspaceById = new Map(
        endpointRows.map((e) => [e.id, e.workspaceId])
      );

      // 2. Check for existing relations (idempotency)
      const existingRelations = await database.query.relations.findMany({
        where: and(
          inArray(
            relations.type,
            input.relations.map((r) => r.type)
          ),
          liveRelationWhere()
        ),
        columns: {
          id: true,
          sourceEntityId: true,
          targetEntityId: true,
          type: true,
        },
      });

      const existingRelKeys = new Set<string>();
      for (const r of existingRelations) {
        existingRelKeys.add(
          `${r.sourceEntityId}:${r.targetEntityId}:${r.type}`
        );
      }

      // 3. Create missing relations
      let created = 0;
      let skipped = 0;
      const errors: Array<{
        sourceEntityId: string;
        targetEntityId: string;
        type: string;
        error: string;
      }> = [];

      for (const rel of input.relations) {
        const key = `${rel.sourceEntityId}:${rel.targetEntityId}:${rel.type}`;

        if (existingRelKeys.has(key)) {
          skipped++;
          continue;
        }

        try {
          // `blocks` / `depends_on` ⇒ THE dependency edge, under this door's
          // own (workspace-write) contract — see `dependencyResultForRelationDoor`.
          const asDependency = await writeRelationAsDependency({
            type: rel.type,
            sourceEntityId: rel.sourceEntityId,
            targetEntityId: rel.targetEntityId,
            userId: ctx.userId,
            metadata: rel.metadata,
            attribution: {
              agentUserId: ctx.agentUserId,
              proposalId: ctx.governanceProposalId,
              sessionId: ctx.sessionId,
            },
          });
          if (asDependency) {
            if (asDependency.inserted > 0) created++;
            else skipped++;
            continue;
          }
          const relationWorkspaceId = inheritRelationWorkspaceId(
            [
              endpointWorkspaceById.get(rel.sourceEntityId) ?? null,
              endpointWorkspaceById.get(rel.targetEntityId) ?? null,
            ],
            effectiveWorkspaceId
          );
          // Each edge and its `relation.create` fact commit together. The
          // origin is the door's own (a sync's import keeps the reactors'
          // skip rules).
          await createRelationOwing(
            {
              sourceEntityId: rel.sourceEntityId,
              targetEntityId: rel.targetEntityId,
              type: rel.type,
              workspaceId: relationWorkspaceId,
              userId: ctx.userId,
              metadata: rel.metadata,
              // Provenance (Wave B3) — bulk import is the door an agent is most
              // likely to come through, so it is the LAST place the actor may
              // be dropped.
              agentUserId: ctx.agentUserId ?? undefined,
              sourceProposalId: ctx.governanceProposalId,
            },
            {
              actingUserId: ctx.userId,
              agentUserId: ctx.agentUserId ?? null,
              sessionId: ctx.sessionId ?? null,
              origin: ctx.origin,
              proposalId: ctx.governanceProposalId,
            }
          );
          created++;
        } catch (err) {
          errors.push({
            sourceEntityId: rel.sourceEntityId,
            targetEntityId: rel.targetEntityId,
            type: rel.type,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return { created, skipped, relationDefsCreated, errors };
    }),
});
