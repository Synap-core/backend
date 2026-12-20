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
import {
  db,
  eq,
  and,
  or,
  asc,
  desc,
  getDb,
  eventRepository,
  RelationRepository,
  RelationDefRepository,
  ProjectMemberRepository,
  SYSTEM_RELATION_TYPES,
  inArray,
  loadFacetSlugsBatch,
  isNull,
  resolveWorkspacePlacement,
  ProposalStatus,
  isUniqueViolation,
} from "@synap/database";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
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
  proposals,
} from "@synap/database/schema";
import { scopedDb, AccessContext } from "../access/index.js";
import { RELATIONS_LIST_MAX_SOURCE_IDS } from "./list-door-limits.js";
import { entityLensWhere } from "../access/entity-read-floor.js";
import { TRPCError } from "@trpc/server";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import { resolveViewTrust } from "../services/view-trust-service.js";
import { getLinksFor } from "../services/links/links-service.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import {
  VISIBLE_TO,
  BELONGS_TO_PROJECT,
  EXPOSURE_RELATION_TYPES,
  accessScopeWhere,
  type ExposureRelationType,
} from "../utils/project-scope.js";
import { emitAiCorrection } from "../utils/ai-feedback-events.js";
import { AI_KIND } from "../lib/ai-events.js";
import { auditLog } from "../utils/audit-log.js";
import { recordDomainMutation } from "../utils/domain-mutation.js";
import { channelVisibilityWhere } from "../utils/channel-visibility.js";
import { randomUUID } from "crypto";
import { resolveFacetVisibilityScope } from "../utils/workspace-membership.js";
import {
  syncRelationToPropertyOnCreate,
  syncRelationToPropertyOnDelete,
} from "../utils/property-relation-sync.js";
import { inheritRelationWorkspaceId } from "../lib/relation-workspace-inherit.js";
import {
  isBuiltinRelationType,
  listEffectiveRelationTypes,
  readInverseLabel,
  unknownRelationTypeMessage,
} from "../utils/relation-types.js";
import {
  undeclaredLinkWarning,
  UNDECLARED_LINK_UNCHECKED_WARNING,
} from "../services/links/required-links.js";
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
import { shareResource } from "../services/sharing/share-service.js";
import { shareActorFromCtx } from "./shares.js";
import { stampAutoApprovedCreate } from "../services/proposals/stamp-materialized.js";
import {
  findDependencyEdgeByRelationReadId,
  governedDependencyLink,
  governedRemoveDependencyLink,
  writeRelationAsDependency,
  trpcCodeForDependencyRefusal,
  type GovernedLinkResult,
} from "../services/links/dependency-links.js";
import { normaliseDependencyRelation } from "@synap-core/types/connections";
import {
  filterRelationRowsByDirection,
  mergeRelationPages,
  readDependencyRelations,
  type RelationReadRow,
} from "../services/links/dependency-relation-read.js";

/**
 * `blocks` / `depends_on` are not relations any more: they are THE dependency
 * edge (`links` `blocked_by`, direction-normalised — A blocks B ⇔ B blocked_by
 * A; A depends_on B ⇔ A blocked_by B). The relation doors keep accepting the
 * two slugs so every caller (MCP `link_entities`, Hub REST, capture, composite
 * approval) keeps working, and hand them to the dependency door. The result
 * says `storedAs: "link"` so a materializer records the LINK id for undo,
 * never a relation id that names no row.
 */
function dependencyResultForRelationDoor(result: GovernedLinkResult) {
  switch (result.status) {
    case "created":
    case "exists":
      return {
        id: result.linkId ?? "",
        status: result.status,
        storedAs: "link" as const,
      };
    case "proposed":
      return { status: "proposed" as const, proposalId: result.proposalId };
    case "denied":
      throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
    case "refused":
      throw new TRPCError({
        code: trpcCodeForDependencyRefusal(result.httpStatus),
        message: result.error,
      });
    default:
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Unexpected dependency result",
      });
  }
}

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

/**
 * An unresolved endpoint id may not name a nonexistent/inaccessible entity at
 * all — it may name a PENDING PROPOSAL: `entities.create`'s governed path
 * mints `proposedEntityId` up front (stored as `data.id`, and as the
 * proposal's own `targetId`) but the id has no `entities` row until approval.
 * That is the single most common way an agent lands here, straight out of
 * `synap_create_entity`.
 *
 * Scoped to the CALLER's own proposals only (`createdBy` / `proposedByUserId`
 * = userId) — the caller already produced/holds this id, so confirming it is
 * their own pending proposal reveals nothing new about anyone else's data and
 * does not widen the existence-oracle surface below.
 */
async function findOwnPendingEntityProposals(
  database: typeof db,
  userId: string,
  entityIds: readonly string[]
): Promise<Map<string, string>> {
  if (entityIds.length === 0) return new Map();
  const rows = await database.query.proposals.findMany({
    where: and(
      eq(proposals.targetType, "entity"),
      inArray(proposals.targetId, [...entityIds]),
      eq(proposals.status, ProposalStatus.PENDING),
      or(
        eq(proposals.createdBy, userId),
        eq(proposals.proposedByUserId, userId)
      )
    ),
    columns: { id: true, targetId: true },
  });
  return new Map(rows.map((row) => [row.targetId, row.id]));
}

/**
 * Resolve relation endpoints through the canonical entity access floor before
 * an edge is placed or written. A relation can inherit a shared workspace from
 * one endpoint, so accepting a private pod-wide endpoint here would otherwise
 * expose its identifier and relation metadata to every workspace member.
 *
 * A missing id and an id that exists but is private to someone else
 * intentionally produce the SAME wording for each other — naming which case
 * applies would make this writer an existence oracle for private data. What
 * this DOES say, safely: which side (source/target) failed — the caller
 * already supplied both ids, so that's not new information — and, when the
 * id matches one of the CALLER'S OWN pending proposals, that concrete fact
 * (see {@link findOwnPendingEntityProposals}).
 */
export async function resolveVisibleRelationEndpoints(
  database: typeof db,
  userId: string,
  endpointIds: readonly string[]
): Promise<Array<{ id: string; workspaceId: string | null }>> {
  const uniqueIds = [...new Set(endpointIds)];
  const endpointRows = await database.query.entities.findMany({
    where: and(
      inArray(entities.id, uniqueIds),
      isNull(entities.deletedAt),
      accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId,
      })
    ),
    columns: { id: true, workspaceId: true },
  });

  const foundIds = new Set(endpointRows.map((endpoint) => endpoint.id));
  const missingIds = uniqueIds.filter((id) => !foundIds.has(id));
  if (missingIds.length > 0) {
    // Positional labels — the only caller (relations.create) always passes
    // [sourceEntityId, targetEntityId] in that order.
    const labelFor = (id: string): string =>
      endpointIds
        .map((endpointId, index) =>
          endpointId === id ? (index === 0 ? "source" : "target") : undefined
        )
        .filter((label): label is "source" | "target" => label !== undefined)
        .join("/") || "endpoint";

    const ownProposals = await findOwnPendingEntityProposals(
      database,
      userId,
      missingIds
    );

    const details = missingIds.map((id) => {
      const proposalId = ownProposals.get(id);
      if (proposalId) {
        return `${labelFor(id)} entity ${id} is not live yet — it is your pending proposal ${proposalId}; approve it first, or create both the entity and this edge in one reviewable call via synap_capture (entities + relations)`;
      }
      return `${labelFor(id)} entity ${id} is unavailable (it may not exist, or may not be visible to you)`;
    });

    throw new TRPCError({
      code: "NOT_FOUND",
      message: `One or more relation endpoints are unavailable: ${details.join("; ")}`,
    });
  }

  return endpointRows;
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

/**
 * EVERY member of `EXPOSURE_RELATION_TYPES` is rejected by the generic relation
 * doors — not just `visible_to`. Both members widen the access floor IDENTICALLY
 * through `exposureMemberWhere`, so minting either edge GRANTS access, and
 * `relation.create` is in `DEFAULT_AUTO_APPROVE` — an agent's exposure edge would
 * auto-execute. `belongs_to_project` was rejected by neither guard; it did not
 * leak only because `resolveVisibleRelationEndpoints` resolves both endpoints
 * against `entities` and post-0151 projects are TABLE ROWS, so a project id
 * fails endpoint resolution. That is an ID-SPACE ACCIDENT, not a guard: mirror
 * projects back into `entities` (or pass a project that also has an entity row)
 * and it evaporates with no test failing.
 *
 * The set is IMPORTED, never re-listed here, and the door map is keyed by
 * `ExposureRelationType` so adding a third exposure type fails TYPECHECK until
 * its sanctioned writer is named.
 */
/** Throw the FORBIDDEN rejection when `type` is an exposure edge. `refusedDoor`
 * names the generic door being refused, so each call site keeps its own message. */
function rejectExposureEdge(type: string, refusedDoor: string): void {
  if (!(EXPOSURE_RELATION_TYPES as readonly string[]).includes(type)) return;
  // The door map is built HERE, on the rejection path — NOT at module scope. A
  // module-level computed-key record reads VISIBLE_TO / BELONGS_TO_PROJECT at
  // IMPORT time, which crashes every suite that totally mocks
  // `utils/project-scope.js` (relations.get-connections.test.ts does exactly
  // that). It is still typed `Record<ExposureRelationType, string>`, so a third
  // exposure type FAILS TYPECHECK until its sanctioned writer is named here.
  const doors: Record<ExposureRelationType, string> = {
    [VISIBLE_TO]: "relations.exposeToAnchor (anchor-admin gated)",
    // Name a door the CALLER can reach: an agent sees this message, and an
    // internal function name sent it searching (ticket 2ef2fbeb).
    [BELONGS_TO_PROJECT]:
      "synap_file_into_project (tRPC projects.fileEntities) — the project-membership door, which verifies the project exists and is visible",
  };
  throw new TRPCError({
    code: "FORBIDDEN",
    message: `${type} is an exposure edge — use ${doors[type as ExposureRelationType]}, not ${refusedDoor}.`,
  });
}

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
              : undefined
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
          where: whereClause,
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
            input.type ? eq(relations.type, input.type) : undefined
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
            input.type ? eq(relations.type, input.type) : undefined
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
            input.type ? eq(relations.type, input.type) : undefined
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
          .where(and(eq(col, input.entityId), relationVisibility));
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
    .input(
      z.object({
        anchorId: z.string().uuid(),
        userId: z.string().uuid(),
        // `guest` (Sites W2): sees only what is explicitly shared with the
        // project (`visible_to`), never edits, and reads no pod-level data.
        // The default stays `viewer` until the share doors (S3) decide it.
        role: z.enum(["owner", "editor", "viewer", "guest"]).default("viewer"),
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

      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const memberRepo = new ProjectMemberRepository(database, eventRepo);
      const member = await memberRepo.add(
        {
          projectId: input.anchorId,
          userId: input.userId,
          role: input.role,
        },
        ctx.userId
      );
      auditLog({
        subjectType: "projectMember",
        action: "create",
        phase: "completed",
        subjectId: member.id,
        userId: ctx.userId,
        workspaceId: anchorRow.workspaceId,
        data: {
          anchorId: input.anchorId,
          grantedUserId: input.userId,
          role: input.role,
        },
      });
      return { status: "created" as const, memberId: member.id };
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
    .mutation(async ({ input, ctx }) => {
      // Framed-view trust, resolved SERVER-SIDE (never from the request body),
      // before either branch below so neither can skip it.
      const issuer = input.viewContext
        ? await resolveViewTrust(
            input.viewContext,
            ctx.userId,
            input.workspaceId || ctx.workspaceId || null
          )
        : undefined;
      // Exposure edges are NOT freely creatable — an exposure edge grants
      // cross-anchor visibility and MUST go through its sanctioned writer. The
      // rejected set is the WHOLE `EXPOSURE_RELATION_TYPES` whitelist, imported,
      // not `visible_to` alone (see `rejectExposureEdge` above).
      rejectExposureEdge(input.type, "relations.create");

      // `blocks` / `depends_on` ⇒ THE dependency edge (see
      // `dependencyResultForRelationDoor`). Same governance contract as below:
      // an agent write proposes; the APPROVAL path (`governanceProposalId`)
      // is already decided and is not re-gated.
      const dependency = normaliseDependencyRelation(
        input.type,
        input.sourceEntityId,
        input.targetEntityId
      );
      if (dependency) {
        return dependencyResultForRelationDoor(
          await governedDependencyLink({
            edge: {
              fromType: "entity",
              fromId: dependency.fromId,
              toType: "entity",
              toId: dependency.toId,
              linkType: dependency.linkType,
            },
            userId: ctx.userId,
            agentUserId: ctx.agentUserId ?? undefined,
            approvedProposalId: ctx.governanceProposalId ?? undefined,
            requestWorkspaceId: input.workspaceId || ctx.workspaceId || null,
            sessionId: ctx.sessionId ?? undefined,
            // Provenance: which relation slug the caller asked for.
            metadata: { ...(input.metadata ?? {}), relationType: input.type },
            door: "relations.create (dependency)",
            ...(issuer ? { issuer } : {}),
          })
        );
      }
      const id = randomUUID();
      // Resolve the GOVERNANCE workspace: prefer explicit input, then the context
      // header. When neither is supplied, DERIVE it from the two endpoints via the
      // one door (rung 4 — relational gravity) instead of demanding a workspace.
      // A pod-wide result (null) is valid: both endpoints are pod-wide, so the
      // edge is a pod-personal write (checkPermissionOrPropose auto-grants it) and
      // the D4 placement below inherits the same pod-wide lens. The resolver floors
      // every candidate on the caller's membership, so a derived workspace is one
      // the caller belongs to.
      let effectiveWorkspaceId: string | null =
        input.workspaceId || ctx.workspaceId || null;
      if (!effectiveWorkspaceId) {
        const deriveDb = await getDb();
        const placement = await resolveWorkspacePlacement(deriveDb, {
          userId: ctx.userId,
          relatedEntityIds: [input.sourceEntityId, input.targetEntityId],
          ambientWorkspaceId: null,
        });
        effectiveWorkspaceId = placement.workspaceId;
      }

      // Validate type: must be a system/impact built-in OR a workspace-defined
      // relation def. Impact built-ins (e.g. same_subject) need no workspace def
      // so auto-connect can run on any workspace.
      if (!isBuiltinRelationType(input.type)) {
        const database = await getDb();
        const relDefRepo = new RelationDefRepository(database);
        const def = await relDefRepo.getBySlug(
          input.type,
          effectiveWorkspaceId
        );
        if (!def) {
          // Name the slug AND the valid ones for this lens, so the caller (and
          // every `relationsFailed[]` entry that carries this message) can fix
          // the edge without a second discovery round-trip.
          const valid = await listEffectiveRelationTypes(
            database,
            effectiveWorkspaceId
          );
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: unknownRelationTypeMessage(
              input.type,
              valid.map((t) => t.slug)
            ),
          });
        }
      }

      // D4: the edge INHERITS its endpoints' lens — this is data PLACEMENT, kept
      // orthogonal to governance (`effectiveWorkspaceId` still gates the write +
      // stamps the audit/side-effects). Resolved ONCE, here, so the proposal
      // persists it (I3) and the materializer reads `data.workspaceId` back
      // verbatim — the auto-approved and proposal-gated paths place identically.
      const placementDb = await getDb();
      const endpointRows = await resolveVisibleRelationEndpoints(
        placementDb,
        ctx.userId,
        [input.sourceEntityId, input.targetEntityId]
      );
      const relationWorkspaceId = inheritRelationWorkspaceId(
        endpointRows.map((e) => e.workspaceId),
        effectiveWorkspaceId
      );

      // D3.3: an edge whose kind pair no template declares WARNS, never
      // refuses (`undeclaredLinkWarning`). Read only once both endpoints have
      // passed the caller's floor above. Built-ins carry no declaration. A
      // failed read is said, never folded into "declared".
      const warnings: string[] = [];
      if (!isBuiltinRelationType(input.type)) {
        try {
          const warning = await undeclaredLinkWarning({
            type: input.type,
            sourceEntityId: input.sourceEntityId,
            targetEntityId: input.targetEntityId,
            database: placementDb,
          });
          if (warning) warnings.push(warning);
        } catch (err) {
          console.warn("[relations.create] declared-link check failed:", err);
          warnings.push(UNDECLARED_LINK_UNCHECKED_WARNING);
        }
      }
      const warningsReply = warnings.length ? { warnings } : {};

      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: effectiveWorkspaceId,
        // The key's grant is checked where the edge LANDS (its endpoints'
        // lens; pod-wide = null), not the workspace the caller named (S7).
        grantWorkspaceId: relationWorkspaceId,
        subjectType: "relation",
        action: "create",
        // An untrusted framed view's edge proposes (clients audit F2).
        ...(issuer ? { issuer } : {}),
        // Attribute to the acting agent so the write routes through the
        // governance membrane (propose) instead of auto-applying as the
        // operator. Without this the caller context carries agentUserId but the
        // gate never sees it — which silently made agent-created relations
        // (e.g. the same_subject auto-connect on capture) operator-owned.
        //
        // ⚠️ EXCEPT on the APPROVAL path. `applyProposalApproval` builds a
        // composite caller that now carries `agentUserId` (the agent that
        // authored the proposal) so the row and event can be stamped with the
        // real actor. Feeding that same id to THIS gate would re-gate a write
        // the human already approved: `relation.create` is not in
        // DEFAULT_AUTO_APPROVE, so the ladder falls to `propose` and the door
        // returns `{ status: "proposed" }` instead of creating the edge —
        // silently, because `createRelationsFromRefs` does not throw on it.
        // `governanceProposalId` is the internal channel only that caller sets
        // (declared on `Context`, never wire-supplied — see its docblock).
        // `entities/create.ts` and `facets.ts` reach the same outcome by
        // keeping their gate on `input.agentUserId`, which the composite caller
        // never sets; this door has no such input, so it reads the channel.
        agentUserId: ctx.governanceProposalId
          ? undefined
          : (ctx.agentUserId ?? undefined),
        // Group a link/relation proposal under the agent's active run session.
        sessionId: ctx.sessionId ?? undefined,
        data: {
          id,
          // No `title`: an edge has no name of its own. The read names it by
          // its endpoints (`sourceLabel`/`targetLabel`, `objectRefs`); the old
          // "<id8> --type--> <id8>" string reached the card as raw ids.
          sourceEntityId: input.sourceEntityId,
          targetEntityId: input.targetEntityId,
          type: input.type,
          // Carry the edge metadata through the governance membrane — the
          // materializer reads `data.metadata` back verbatim, so omitting it
          // made an approved proposal materialize an edge with `{}`.
          metadata: input.metadata,
          // I3: persist the resolved D4 placement (may be an explicit null for a
          // pod-wide edge) so materializeRelation reads it back verbatim via
          // resolveMaterializedRelationWorkspaceId — auto-approved + proposal-
          // gated relations place identically.
          resolvedWorkspaceId: relationWorkspaceId,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          ...warningsReply,
        };
      }

      // 2. Direct DB operation
      const database = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const relationRepo = new RelationRepository(database, eventRepo);

      let relation: { id: string };
      try {
        relation = await relationRepo.create(
          {
            id,
            sourceEntityId: input.sourceEntityId,
            targetEntityId: input.targetEntityId,
            type: input.type,
            workspaceId: relationWorkspaceId,
            userId: ctx.userId,
            metadata: input.metadata,
            // Provenance (Wave B3) — the ACTOR survives into the edge, exactly
            // as it does for the entity rows this edge connects. The repository
            // has stamped all five columns since B3
            // (repositories/relation-repository.ts:81-87) and this router has
            // held `ctx.agentUserId` since the governance-gate fix above, but
            // never forwarded it: EVERY agent-authored relation was written
            // `created_by_kind = 'human'`, `agent_user_id = NULL`. An approved
            // capture graph therefore landed with the approver's name on the
            // edges even once the nodes named the agent.
            // `governanceProposalId` is the internal composite-caller channel
            // `applyProposalApproval` sets (same narrow typed read as
            // entities/create.ts) — it recovers the approver via
            // `proposals.reviewedBy`.
            agentUserId: ctx.agentUserId ?? undefined,
            sourceProposalId: ctx.governanceProposalId,
          },
          ctx.userId
        );
      } catch (err) {
        // Idempotency: uniquely-indexed edges (e.g. belongs_to_project) must not
        // 500 on a re-link. On a unique violation, return the existing edge
        // instead of throwing — re-filing an entity into a project is a no-op.
        if (isUniqueViolation(err)) {
          // Match the SAME key the index conflicted on (migration 0239), not just
          // the (source,target,type) triple — otherwise we hand the caller back a
          // row they may not even be allowed to see.
          //
          // Two regimes, mirroring access/registry.ts (`nullWorkspaceMeans:
          // "ownerPrivate"`):
          //   · workspace-scoped → the edge is one shared workspace fact; key on
          //     the workspace.
          //   · pod-wide         → the edge is OWNER-PRIVATE; key on the owner.
          //     Without the userId predicate this would return another user's
          //     relation id — an existence oracle across the owner floor.
          const existing = await database.query.relations.findFirst({
            where: and(
              eq(relations.sourceEntityId, input.sourceEntityId),
              eq(relations.targetEntityId, input.targetEntityId),
              eq(relations.type, input.type),
              relationWorkspaceId
                ? eq(relations.workspaceId, relationWorkspaceId)
                : and(
                    isNull(relations.workspaceId),
                    eq(relations.userId, ctx.userId)
                  )
            ),
          });
          if (existing) {
            // The gate already minted this call's receipt: it created nothing.
            await stampAutoApprovedCreate({
              receiptId:
                "granted" in perm ? perm.autoApprovedProposalId : undefined,
              record: {},
              door: "relations.create (existing edge)",
              database,
            });
            return { id: existing.id, status: "exists" as const };
          }
        }
        throw err;
      }

      // Undo record for an AUTO-APPROVED create — the edge actually written,
      // read off the row (see `stampAutoApprovedCreate`).
      await stampAutoApprovedCreate({
        receiptId: "granted" in perm ? perm.autoApprovedProposalId : undefined,
        record: { relationIds: [relation.id] },
        door: "relations.create",
        database,
      });

      // 2b. Reverse-sync: if this relation type maps to an entity_id property, auto-set it
      syncRelationToPropertyOnCreate(
        input.sourceEntityId,
        input.targetEntityId,
        input.type,
        effectiveWorkspaceId
      ).catch((err) => {
        console.warn(
          "[relations.create] Relation→property reverse sync failed:",
          err
        );
      });

      // 3. Log + side-effects — ONE door (recordDomainMutation). The log and the
      // automation fan-out use different key names for the same edge, so both
      // payloads are passed explicitly (logData vs data).
      void recordDomainMutation({
        subjectType: "relation",
        action: "create",
        subjectId: relation.id,
        userId: ctx.userId,
        // Actor attribution on the event spine — the sibling of the row-level
        // provenance stamped above, and the same field `entities.create`'s
        // `recordDomainMutation` already passes. Omitting it here made the two
        // doors disagree about who created a graph the agent wrote in one pass.
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: effectiveWorkspaceId,
        // Temporal spine (0241) — which session produced this edge. The value
        // is the SAME verified handle this router already passes to the graph
        // link above; it now also reaches `events.session_id`.
        sessionId: ctx.sessionId ?? undefined,
        // Sync-origin fan-out — see entities.create.
        origin: ctx.origin,
        // The proposal that authorized this edge (composite approval). Stamps
        // `events.proposal_id`, and lets `recordDomainMutation` derive
        // origin "sync" for an approved connection-sync import — the same
        // linkage `entities.create` already passes.
        proposalId: ctx.governanceProposalId,
        logData: {
          sourceEntityId: input.sourceEntityId,
          targetEntityId: input.targetEntityId,
          type: input.type,
        },
        data: {
          relationType: input.type,
          fromEntityId: input.sourceEntityId,
          toEntityId: input.targetEntityId,
        },
      });

      return {
        id: relation.id,
        status: "created" as const,
        ...warningsReply,
      };
    }),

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
                )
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
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const relationRepo = new RelationRepository(database, eventRepo);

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
            ...(input.type ? [eq(relations.type, input.type)] : [])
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
        where: eq(relations.id, relationId),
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
      const relation = await relationRepo.update(
        relationId,
        updateData as Parameters<typeof relationRepo.update>[1],
        ctx.userId
      );

      // 3. Log + side-effects — ONE door (recordDomainMutation).
      void recordDomainMutation({
        subjectType: "relation",
        action: "update",
        subjectId: relationId,
        userId: ctx.userId,
        // Actor attribution — the sibling of the `create` stamp below. Found by
        // the tripwire that loops EVERY `recordDomainMutation(` by name: the
        // original fix carried the actor onto relation CREATE only, so an agent
        // editing an edge still wrote a human-attributed event.
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: effectiveWorkspaceId,
        sessionId: ctx.sessionId ?? undefined,
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        logData: { metadata: input.metadata, type: input.type },
        data: {
          relationType: relation.type,
          fromEntityId: relation.sourceEntityId,
          toEntityId: relation.targetEntityId,
        },
      });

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
        where: eq(relations.id, input.id),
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
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const relationRepo = new RelationRepository(database, eventRepo);

      await relationRepo.delete(input.id, ctx.userId);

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

      // 3. Log + side-effects — ONE door (recordDomainMutation).
      void recordDomainMutation({
        subjectType: "relation",
        action: "delete",
        subjectId: input.id,
        userId: ctx.userId,
        // Actor attribution — see the `update` sibling above. A delete is the
        // one an audit most needs to attribute correctly.
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: effectiveWorkspaceId,
        sessionId: ctx.sessionId ?? undefined,
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        logData: { id: input.id },
        data: {
          relationType: relationToDelete?.type,
          fromEntityId: relationToDelete?.sourceEntityId,
          toEntityId: relationToDelete?.targetEntityId,
        },
      });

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
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const relationRepo = new RelationRepository(database, eventRepo);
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
        where: inArray(
          relations.type,
          input.relations.map((r) => r.type)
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
          await relationRepo.create(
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
            ctx.userId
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
