/**
 * Graph Router - Optimized Graph Queries
 *
 * Provides bulk endpoints for efficient graph rendering:
 * - getObjectGraph: ANY object kind + its typed neighbourhood (the one door)
 * - getSubgraph: Multiple entities with their relationships (studio graph page)
 * - getFull / getStats: whole-graph fetch + totals (studio, Eve dashboard)
 *
 * These endpoints reduce N+1 queries and improve graph view performance.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure, podProcedure } from "../trpc.js";
import {
  db,
  eq,
  and,
  or,
  inArray,
  isNull,
  isNotNull,
  desc,
  drizzleSql,
  exists,
  facetRoleExists,
  facetVisibilityConditions,
  not,
  profileSlugScopeConditionFromRows,
  loadFacetSlugsBatch,
  listableEntityWhere,
} from "@synap/database";
import {
  entities,
  entityFacets,
  entityPropertyIndex,
  propertyDefs,
  liveRelationWhere,
  relations,
} from "@synap/database/schema";
import { accessScopeWhere, projectLensWhere } from "../utils/project-scope.js";
import { workspaceLensWhere } from "../utils/user-visible-where.js";
import { AccessContext, scopedDb } from "../access/index.js";
import { grantReadPredicate } from "../access/grant-read.js";
import {
  getObjectGraph,
  connectionsToNeighbors,
  GRAPH_KINDS,
  ENTITY_BACKED,
  type GraphNeighbor,
  type GraphEnvelope,
} from "../services/object-graph/graph-service.js";
import {
  buildSystemMapEntityGraph,
  buildSystemMapOverview,
  type SystemMapEntityGraph,
  type SystemMapSemanticRelation,
  type SystemMapStructuralLink,
  type SystemMapOverview,
} from "../services/object-graph/system-map.js";
import { relationsRouter } from "./relations.js";
import { readDependencyRelations } from "../services/links/dependency-relation-read.js";
import type { LinkEndpointType } from "@synap/playbooks";
import { resolveFacetVisibilityScope } from "../utils/workspace-membership.js";
import { assertKnownProfileSlug } from "../utils/assert-known-profile-slug.js";
import {
  governedDependencyLink,
  governedRemoveDependencyLink,
  readDependencyState,
  trpcCodeForDependencyRefusal,
  type GovernedLinkResult,
} from "../services/links/dependency-links.js";
import { checkLinkEndpointsVisible } from "./hub-protocol/rest/link-endpoint-visibility.js";
import {
  DEPENDENCY_ENDPOINT_KINDS,
  WORK_LINK_TYPES,
} from "@synap-core/types/connections";

const dependencyEdgeInput = z.object({
  fromType: z.enum(DEPENDENCY_ENDPOINT_KINDS),
  fromId: z.string().uuid(),
  toType: z.enum(DEPENDENCY_ENDPOINT_KINDS),
  toId: z.string().uuid(),
  linkType: z.enum(WORK_LINK_TYPES),
});

/**
 * The create input. `criterionKey` is kept only to be REFUSED in words, never
 * dropped in silence: a session names its goal's criteria on itself
 * (`goalCriterionKeys`), not on a `serves` edge.
 */
const addDependencyInput = dependencyEdgeInput.extend({
  criterionKey: z.string().min(1).max(200).optional(),
});

/** A governed dependency result as the tRPC contract: refusals THROW. */
function governedResultOrThrow(result: GovernedLinkResult) {
  if (result.status === "denied") {
    throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
  }
  if (result.status === "refused") {
    throw new TRPCError({
      code: trpcCodeForDependencyRefusal(result.httpStatus),
      message: result.error,
    });
  }
  return result;
}

// Entity read floor for the graph's legacy bulk fetch (getSubgraph) — the ONE
// door with role-as-lens (facetLens), so it agrees with getFull and
// entities.list. A bare `eq(entities.userId)` here was owner-only and hid
// role-shared entities from co-members (absent in getSubgraph).
function graphEntityFloor(userId: string) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    facetLens: true,
  });
}

// Relations floor mirroring the `relations` VisibilityRule (access/registry.ts):
// workspace rows follow membership, NULL-workspace rows stay owner-floored — so a
// role-shared entity's edges aren't dropped when authored by a teammate.
function graphRelationsFloor(userId: string) {
  return or(
    and(
      isNotNull(relations.workspaceId),
      workspaceLensWhere(relations.workspaceId, userId)
    ),
    and(isNull(relations.workspaceId), eq(relations.userId, userId))
  )!;
}

/**
 * The System Map follows Library's active-lens policy: a specific workspace
 * shows its rows only unless the caller explicitly asks to include pod-wide
 * entities. This is the same data-table resolver used by entity lists, with
 * the role-as-lens branch needed for Kind + Facets clusters.
 */
function systemMapEntityScope(
  userId: string,
  workspaceLens: string | null | undefined,
  includePodWide: boolean
) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    workspaceLens,
    facetLens: true,
    includeGlobalsInLens: includePodWide,
  });
}

function systemMapWorkspaceLens(
  inputWorkspaceId: string | null | undefined,
  contextWorkspaceId: string | null | undefined,
  allData: boolean
) {
  // `null` is a deliberate globals-only lens in Synap. Library's All data
  // mode therefore needs an explicit user-wide request, not a null lens.
  if (allData) return undefined;
  return inputWorkspaceId !== undefined
    ? inputWorkspaceId
    : (contextWorkspaceId ?? undefined);
}

/**
 * Structural links are meaningful only through the active effective-property
 * lens. In All data there is no single workspace overlay, so only base defs
 * participate; a focused workspace can add only its own overlay defs.
 */
function systemMapPropertyDefScope(workspaceLens: string | null | undefined) {
  return workspaceLens
    ? or(
        isNull(propertyDefs.workspaceId),
        eq(propertyDefs.workspaceId, workspaceLens)
      )
    : isNull(propertyDefs.workspaceId);
}

/**
 * PROJECT rung of the System Map lens. Projects are a cross-cutting DATA scope
 * (instances), not a lens-config axis: membership rides the `belongs_to_project`
 * relation over `entities`, so the narrow is the existing `projectLensWhere`
 * preset — never a new predicate. PURE narrow, ANDed with the workspace/pod
 * floor `systemMapEntityScope` already imposes; it can only remove rows.
 * Also carries THE listing rule (`listableEntityWhere`: no probe rows, no
 * demo rows unless this project lens is set — the lens is the demo toggle),
 * so every System Map count and cluster agrees with `entities.list`.
 */
function systemMapProjectScope(projectId: string | undefined) {
  const listable = listableEntityWhere({ projectLens: projectId });
  return projectId
    ? and(projectLensWhere(entities.id, projectId), listable)
    : listable;
}

/**
 * `resolveFacetVisibilityScope` confirms an explicit workspace lens by
 * returning it as `workspaceId`; `allowedWorkspaceIds` is reserved for
 * identity-wide (no-lens) reads. Keep this assertion at the System Map door
 * so an arbitrary input workspace can never select another workspace's rows
 * or property-definition overlays.
 */
function assertSystemMapWorkspaceLensAccess(
  workspaceLens: string | null | undefined,
  facetVisibilityScope: Awaited<ReturnType<typeof resolveFacetVisibilityScope>>
) {
  if (
    typeof workspaceLens === "string" &&
    facetVisibilityScope.workspaceId !== workspaceLens
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Workspace is not available in this map lens",
    });
  }
}

/**
 * System Map kinds are primary-kind cluster ids emitted by the overview, not
 * polymorphic profile-slug filters. Roles are deliberately a separate facet
 * predicate (`systemMapRoleScope`) so a role never masquerades as a kind.
 */
function systemMapKindScope(kind: string) {
  return drizzleSql`${entities.type} = ${kind}`;
}

/**
 * Role filtering uses the same facet read door as role annotation. `null` is
 * intentionally "no visible roles", not "no facet rows at all": an invisible
 * role is not evidence for filtering an entity out of the caller's map.
 */
async function systemMapRoleScope(
  role: string | null | undefined,
  facetVisibilityScope: Awaited<ReturnType<typeof resolveFacetVisibilityScope>>
) {
  if (role === undefined) return undefined;

  if (role !== null) {
    const roleProfiles = await assertKnownProfileSlug(db, role);
    const roleProfileIds = roleProfiles
      .filter((profile) => profile.profileKind === "role")
      .map((profile) => profile.id);
    if (roleProfileIds.length === 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Profile "${role}" is a kind, not an attachable role`,
      });
    }
    return facetRoleExists(db, roleProfileIds, facetVisibilityScope);
  }

  return not(
    exists(
      db
        .select({ one: drizzleSql`1` })
        .from(entityFacets)
        .where(
          and(
            eq(entityFacets.entityId, entities.id),
            isNull(entityFacets.deletedAt),
            ...facetVisibilityConditions(facetVisibilityScope)
          )
        )
    )
  );
}

/**
 * The System Map overview (`getSystemMapOverview`), read as `ctx`'s viewer.
 * `inSpaces` narrows it to things and relations homed in these spaces: the
 * frame door's project lens read by a caller whose key is bound to a space or
 * granted some (the project's spaces that caller reads, as `graph.skeleton`
 * reads them), so the read is never wider than the caller's single-space
 * read. A pure narrow, ANDed with the floor: it can only remove rows.
 */
export async function readSystemMapOverview(
  ctx: {
    userId: string;
    workspaceId?: string | null;
    agentUserId?: string | null;
    isHubProtocol?: boolean;
  },
  input: {
    workspaceId?: string | null;
    allData: boolean;
    includePodWide: boolean;
    projectId?: string;
  },
  inSpaces?: readonly string[]
): Promise<SystemMapOverview> {
  const workspaceLens = systemMapWorkspaceLens(
    input.workspaceId,
    ctx.workspaceId,
    input.allData
  );
  const facetVisibilityScope = await resolveFacetVisibilityScope(
    ctx.userId,
    workspaceLens
  );
  assertSystemMapWorkspaceLensAccess(workspaceLens, facetVisibilityScope);
  const entityRows = await db.query.entities.findMany({
    where: and(
      isNull(entities.deletedAt),
      systemMapEntityScope(ctx.userId, workspaceLens, input.includePodWide),
      systemMapProjectScope(input.projectId),
      inSpaces ? inArray(entities.workspaceId, [...inSpaces]) : undefined
    ),
    columns: { id: true, type: true },
  });

  if (entityRows.length === 0) {
    return buildSystemMapOverview({
      entities: [],
      facetSlugsByEntity: new Map(),
      semanticRelations: [],
      structuralLinks: [],
    });
  }

  const entityIds = entityRows.map((entity) => entity.id);
  const [facetSlugsByEntity, semanticRelations, structuralLinks] =
    await Promise.all([
      loadFacetSlugsBatch(db, entityIds, facetVisibilityScope),
      // Reuse the relations registry's canonical visibility rule. It has
      // the important asymmetry: workspace edges follow membership, while
      // pod-wide edges remain author-private.
      scopedDb(AccessContext.from(ctx).withLens(workspaceLens)).findMany<
        typeof relations.$inferSelect
      >(relations, {
        where: and(
          inArray(relations.sourceEntityId, entityIds),
          inArray(relations.targetEntityId, entityIds),
          inSpaces ? inArray(relations.workspaceId, [...inSpaces]) : undefined,
          liveRelationWhere()
        ),
        columns: {
          sourceEntityId: true,
          targetEntityId: true,
          type: true,
        },
      }),
      // entity_property_index is a projection of schema-defined entity_id
      // links. Both ids must already be visible nodes, matching the graph
      // relation anti-dangling rule above.
      db
        .select({
          sourceEntityId: entityPropertyIndex.entityId,
          targetEntityId: entityPropertyIndex.valueEntityId,
          propertySlug: propertyDefs.slug,
        })
        .from(entityPropertyIndex)
        .innerJoin(
          propertyDefs,
          eq(entityPropertyIndex.propertyDefId, propertyDefs.id)
        )
        .where(
          and(
            isNotNull(entityPropertyIndex.valueEntityId),
            inArray(entityPropertyIndex.entityId, entityIds),
            inArray(entityPropertyIndex.valueEntityId, entityIds),
            systemMapPropertyDefScope(workspaceLens)
          )
        ),
    ]);

  return buildSystemMapOverview({
    entities: entityRows,
    facetSlugsByEntity,
    semanticRelations,
    structuralLinks,
  });
}

export const graphRouter = router({
  /**
   * A compact, truthful overview of the visible entity graph for Library's
   * System Map. This reads and aggregates the complete server-side lens — it
   * never derives counts or bundles from a paginated entities.list response.
   *
   * Semantic relations come from `relations`; structural links come from the
   * indexed entity_id-property projection. The two sources remain distinct so
   * clients never mistake schema wiring for an emergent graph relationship.
   */
  getSystemMapOverview: podProcedure
    .input(
      z.object({
        /** Explicit lens; omitted uses the caller's active workspace. */
        workspaceId: z.string().uuid().nullable().optional(),
        /** Deliberately bypass the active workspace lens for Library All data. */
        allData: z.boolean().default(false),
        /** Opt into the active workspace + pod-wide entity union. */
        includePodWide: z.boolean().default(false),
        /** Optional project narrow — the cross-cutting data lens (pure narrow). */
        projectId: z.string().uuid().optional(),
      })
    )
    .query(({ input, ctx }) => readSystemMapOverview(ctx, input)),

  /**
   * Lazy, paginated detail for one System Map kind cluster. Unlike the overview
   * aggregate, this intentionally pages entity previews for an expanded cluster.
   */
  getSystemMapKindDrilldown: podProcedure
    .input(
      z.object({
        kind: z.string().min(1),
        /** undefined = every entity, string = visible role, null = no visible roles. */
        role: z.string().min(1).nullable().optional(),
        workspaceId: z.string().uuid().nullable().optional(),
        allData: z.boolean().default(false),
        includePodWide: z.boolean().default(false),
        /** Optional project narrow — the cross-cutting data lens (pure narrow). */
        projectId: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(100).default(50),
        offset: z.number().int().min(0).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      const workspaceLens = systemMapWorkspaceLens(
        input.workspaceId,
        ctx.workspaceId,
        input.allData
      );
      const facetVisibilityScope = await resolveFacetVisibilityScope(
        ctx.userId,
        workspaceLens
      );
      assertSystemMapWorkspaceLensAccess(workspaceLens, facetVisibilityScope);
      const roleScope = await systemMapRoleScope(
        input.role,
        facetVisibilityScope
      );
      const where = and(
        isNull(entities.deletedAt),
        systemMapKindScope(input.kind),
        roleScope,
        systemMapEntityScope(ctx.userId, workspaceLens, input.includePodWide),
        systemMapProjectScope(input.projectId)
      );
      const [items, totalRows] = await Promise.all([
        db.query.entities.findMany({
          where,
          columns: {
            id: true,
            type: true,
            title: true,
            preview: true,
            workspaceId: true,
          },
          orderBy: [desc(entities.updatedAt)],
          limit: input.limit,
          offset: input.offset,
        }),
        db
          .select({ count: drizzleSql<number>`count(*)::int` })
          .from(entities)
          .where(where),
      ]);
      const facetSlugsByEntity = await loadFacetSlugsBatch(
        db,
        items.map((item) => item.id),
        facetVisibilityScope
      );
      const total = totalRows[0]?.count ?? 0;
      const hasMore = input.offset + items.length < total;
      const truncationReason = hasMore
        ? "node_limit"
        : input.offset > 0
          ? "offset"
          : null;

      return {
        items: items.map((item) => ({
          ...item,
          facetSlugs: facetSlugsByEntity.get(item.id) ?? [],
        })),
        total,
        pagination: {
          limit: input.limit,
          offset: input.offset,
          hasMore,
        },
        complete: truncationReason === null,
        truncationReason,
      };
    }),

  /**
   * A bounded raw entity graph for force-directed renderers. This is separate
   * from the aggregate overview: its edges are individual rows/projection
   * links, and every endpoint is one of the returned, visibility-scoped nodes.
   */
  getSystemMapEntityGraph: podProcedure
    .input(
      z.object({
        /** Optional kind narrow; omit for the full visible System Map lens. */
        kind: z.string().min(1).optional(),
        /** undefined = every entity, string = visible role, null = no visible roles. */
        role: z.string().min(1).nullable().optional(),
        workspaceId: z.string().uuid().nullable().optional(),
        allData: z.boolean().default(false),
        includePodWide: z.boolean().default(false),
        /** Optional project narrow — the cross-cutting data lens (pure narrow). */
        projectId: z.string().uuid().optional(),
        /** Hard cap keeps force-graph payloads bounded even for large pods. */
        limit: z.number().int().min(1).max(250).default(150),
        offset: z.number().int().min(0).default(0),
        /**
         * Cap applied independently to semantic and structural edge sources so
         * neither provenance class can starve the other.
         */
        edgeLimit: z.number().int().min(1).max(2_000).default(1_000),
      })
    )
    .query(async ({ input, ctx }): Promise<SystemMapEntityGraph> => {
      const workspaceLens = systemMapWorkspaceLens(
        input.workspaceId,
        ctx.workspaceId,
        input.allData
      );
      const facetVisibilityScope = await resolveFacetVisibilityScope(
        ctx.userId,
        workspaceLens
      );
      assertSystemMapWorkspaceLensAccess(workspaceLens, facetVisibilityScope);

      const roleScope = await systemMapRoleScope(
        input.role,
        facetVisibilityScope
      );
      const where = and(
        isNull(entities.deletedAt),
        input.kind ? systemMapKindScope(input.kind) : undefined,
        roleScope,
        systemMapEntityScope(ctx.userId, workspaceLens, input.includePodWide),
        systemMapProjectScope(input.projectId)
      );
      const [entityRows, totalRows] = await Promise.all([
        db.query.entities.findMany({
          where,
          columns: {
            id: true,
            type: true,
            title: true,
            preview: true,
            workspaceId: true,
          },
          orderBy: [desc(entities.updatedAt)],
          limit: input.limit,
          offset: input.offset,
        }),
        db
          .select({ count: drizzleSql<number>`count(*)::int` })
          .from(entities)
          .where(where),
      ]);
      const entityIds = entityRows.map((entity) => entity.id);
      const relationAccess = scopedDb(
        AccessContext.from(ctx).withLens(workspaceLens)
      );
      const semanticWhere = and(
        inArray(relations.sourceEntityId, entityIds),
        inArray(relations.targetEntityId, entityIds)
      );
      const structuralWhere = and(
        isNotNull(entityPropertyIndex.valueEntityId),
        inArray(entityPropertyIndex.entityId, entityIds),
        inArray(entityPropertyIndex.valueEntityId, entityIds),
        systemMapPropertyDefScope(workspaceLens)
      );
      const [
        facetSlugsByEntity,
        semanticRelations,
        structuralLinks,
        semanticRelationTotalRows,
        structuralLinkTotalRows,
      ] = await Promise.all([
        loadFacetSlugsBatch(db, entityIds, facetVisibilityScope),
        entityIds.length === 0
          ? Promise.resolve([] as SystemMapSemanticRelation[])
          : relationAccess.findMany<typeof relations.$inferSelect>(relations, {
              where: and(semanticWhere, liveRelationWhere()),
              columns: {
                sourceEntityId: true,
                targetEntityId: true,
                type: true,
              },
              orderBy: [desc(relations.createdAt)],
              limit: input.edgeLimit,
            }),
        entityIds.length === 0
          ? Promise.resolve([] as SystemMapStructuralLink[])
          : db
              .select({
                sourceEntityId: entityPropertyIndex.entityId,
                targetEntityId: entityPropertyIndex.valueEntityId,
                propertySlug: propertyDefs.slug,
              })
              .from(entityPropertyIndex)
              .innerJoin(
                propertyDefs,
                eq(entityPropertyIndex.propertyDefId, propertyDefs.id)
              )
              .where(structuralWhere)
              .orderBy(
                entityPropertyIndex.entityId,
                entityPropertyIndex.propertyDefId
              )
              .limit(input.edgeLimit),
        entityIds.length === 0
          ? Promise.resolve([{ count: 0 }])
          : db
              .select({ count: drizzleSql<number>`count(*)::int` })
              .from(relations)
              .where(
                and(
                  semanticWhere,
                  relationAccess.predicate(relations),
                  liveRelationWhere()
                )
              ),
        entityIds.length === 0
          ? Promise.resolve([{ count: 0 }])
          : db
              .select({ count: drizzleSql<number>`count(*)::int` })
              .from(entityPropertyIndex)
              .innerJoin(
                propertyDefs,
                eq(entityPropertyIndex.propertyDefId, propertyDefs.id)
              )
              .where(structuralWhere),
      ]);

      return buildSystemMapEntityGraph({
        entities: entityRows,
        facetSlugsByEntity,
        semanticRelations,
        structuralLinks,
        total: totalRows[0]?.count ?? 0,
        limit: input.limit,
        offset: input.offset,
        semanticRelationsTotal: semanticRelationTotalRows[0]?.count ?? 0,
        structuralLinksTotal: structuralLinkTotalRows[0]?.count ?? 0,
      });
    }),

  /**
   * THE unified graph envelope — fetch ANY object kind + its typed neighbourhood
   * (links graph for every kind, + relations/property/channel data graph for
   * entity-backed kinds). The tRPC twin of `GET /graph/:type/:id` and the MCP
   * `synap_get_graph` tool: all three share `getObjectGraph` so the browser, the
   * agent, and external REST see the SAME graph. This is the UI's door to the
   * "graph by default" envelope (the legacy getSubgraph below stays for the
   * studio force-graph page's bulk fetch; `getNode` was deleted 2026-10-05 —
   * zero callers in any repo, this envelope is its replacement).
   */
  getObjectGraph: podProcedure
    .input(
      z.object({
        /** Object kind to focus on (entity, session, playbook, tool, …). */
        type: z.enum(GRAPH_KINDS).default("entity"),
        /** The object's id (uuid or kind short-id). */
        id: z.string(),
        /**
         * Rendering/property lens for the entity-data fold. Object access is by
         * id; workspaceId only narrows the relations/property/channel half.
         */
        workspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .query(async ({ input, ctx }): Promise<GraphEnvelope> => {
      // Entity-data half (relations + property + channel) — only for
      // entity-backed kinds, folded via the SAME getConnections the entity
      // detail page uses. We hold the real tRPC ctx, so call the relations
      // router directly (no hub-scope translation needed).
      let extra: GraphNeighbor[] = [];
      if (ENTITY_BACKED.has(input.type)) {
        const relCaller = relationsRouter.createCaller(ctx);
        const conns = await relCaller.getConnections({
          entityId: input.id,
          limit: 100,
          workspaceId: input.workspaceId,
        });
        extra = connectionsToNeighbors(conns.connections);
      }
      const envelope = await getObjectGraph(
        ctx.userId,
        input.type as LinkEndpointType,
        input.id,
        extra,
        input.workspaceId
      );
      // A table-backed id that hydrated to nothing with no visible edges is
      // genuinely unknown / invisible — surface not-found instead of a phantom
      // node named by its own UUID.
      if (!envelope.found) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No ${input.type} with id '${input.id}'`,
        });
      }
      return envelope;
    }),

  /**
   * Get multiple entities with their relationships
   * Useful for rendering a filtered subgraph
   *
   * @example
   * const subgraph = await synap.graph.getSubgraph.query({
   *   entityIds: ['123', '456', '789'],
   * });
   */
  getSubgraph: protectedProcedure
    .input(
      z.object({
        entityIds: z.array(z.string().uuid()).min(1).max(100),
        includeInternalRelations: z.boolean().default(true),
        includeExternalRelations: z.boolean().default(false),
      })
    )
    .query(async ({ input, ctx }) => {
      // 1. Fetch all requested entities
      const fetchedEntities = await db.query.entities.findMany({
        where: and(
          graphEntityFloor(ctx.userId),
          inArray(entities.id, input.entityIds)
        ),
      });

      if (!input.includeInternalRelations && !input.includeExternalRelations) {
        return { entities: fetchedEntities, relations: [] };
      }

      // 2. Fetch relations — around the records the caller READ above, never
      // the ids it asked for: an edge to a record its floor or its grant (a
      // key's, a team role's) hides would name that record.
      const readIds = fetchedEntities.map((e) => e.id);
      if (readIds.length === 0)
        return { entities: fetchedEntities, relations: [] };
      let relationWhere;

      if (input.includeInternalRelations && !input.includeExternalRelations) {
        // Only relations where BOTH entities are in the set
        relationWhere = and(
          graphRelationsFloor(ctx.userId),
          grantReadPredicate(relations, ctx.userId),
          inArray(relations.sourceEntityId, readIds),
          inArray(relations.targetEntityId, readIds)
        );
      } else {
        // Relations where at least ONE entity is in the set
        relationWhere = and(
          graphRelationsFloor(ctx.userId),
          grantReadPredicate(relations, ctx.userId),
          or(
            inArray(relations.sourceEntityId, readIds),
            inArray(relations.targetEntityId, readIds)
          )
        );
      }

      const [fetchedRelations, dependencyRelations] = await Promise.all([
        db.query.relations.findMany({
          where: and(relationWhere, liveRelationWhere()),
          orderBy: [desc(relations.createdAt)],
        }),
        // Dependencies are links now; the graph still draws them.
        readDependencyRelations({
          access: AccessContext.from(ctx),
          touching: {
            entityIds: readIds,
            mode: input.includeExternalRelations ? "either" : "both",
          },
        }),
      ]);

      return {
        entities: fetchedEntities,
        relations: [...fetchedRelations, ...dependencyRelations],
      };
    }),

  /**
   * Fetch all entities + relations in one query — no ID list required.
   * Replaces the entities.list → getSubgraph two-step for full-graph views.
   */
  getFull: podProcedure
    .input(
      z.object({
        profileSlug: z.string().optional(),
        limit: z.number().int().min(1).max(2000).default(500),
      })
    )
    .query(async ({ input, ctx }) => {
      const facetVisibilityScope = await resolveFacetVisibilityScope(
        ctx.userId
      );
      // Fail closed on a slug that names no profile in this pod — otherwise the
      // predicate's row-blind kind branch yields an empty graph that looks
      // identical to a genuinely empty one (see assertKnownProfileSlug).
      const slugRows = input.profileSlug
        ? await assertKnownProfileSlug(db, input.profileSlug)
        : undefined;
      const entityRows = await db.query.entities.findMany({
        where: and(
          // The one-door floor (not bare userVisibleWhere, which admitted ANY
          // workspace_id IS NULL row regardless of owner — a cross-user leak of
          // other users' pod-wide entities). accessScopeWhere owner-gates the NULL
          // branch AND adds role-as-lens (facetLens) so a member sees pod-wide
          // entities role-attached to their workspaces.
          accessScopeWhere({
            workspaceIdColumn: entities.workspaceId,
            entityIdColumn: entities.id,
            ownerColumn: entities.userId,
            userId: ctx.userId,
            facetLens: true,
          }),
          isNull(entities.deletedAt),
          // THE listing rule: the whole-graph node list leaves probe and demo
          // (sample-project) rows out.
          listableEntityWhere(),
          // Polymorphic (Kind + Facets): role slugs match via facet EXISTS
          // across all the user's workspaces (undefined lens + owner floor).
          // Built from the rows the assert above already resolved — one lookup.
          input.profileSlug && slugRows
            ? profileSlugScopeConditionFromRows(
                db,
                input.profileSlug,
                slugRows,
                {
                  ...facetVisibilityScope,
                }
              )
            : undefined
        ),
        columns: {
          id: true,
          type: true,
          title: true,
          preview: true,
          workspaceId: true,
        },
        limit: input.limit,
        orderBy: [desc(entities.updatedAt)],
      });

      if (entityRows.length === 0) {
        return { entities: [], relations: [] };
      }

      const ids = entityRows.map((e) => e.id);
      const relationRows = await db.query.relations.findMany({
        where: and(
          // Same floor as the `relations` VisibilityRule (access/registry.ts):
          // workspace-scoped relations follow membership (collaboration data),
          // pod-wide (NULL-workspace) relations stay owner-floored (no
          // collaborative boundary). A bare `eq(userId, ctx.userId)` here was
          // owner-only and rendered role-shared entities as DISCONNECTED nodes
          // whenever the connecting relation was authored by a teammate.
          or(
            and(
              isNotNull(relations.workspaceId),
              workspaceLensWhere(relations.workspaceId, ctx.userId)
            ),
            and(isNull(relations.workspaceId), eq(relations.userId, ctx.userId))
          ),
          // BOTH endpoints must be in the visible node set — a link is NOT a
          // permission. With `or(...)` an edge whose OTHER endpoint failed the
          // floor was still returned, leaking that hidden entity's id + the
          // relation type as a dangling edge to a node the payload never
          // includes. Harmless for a broad-floor teammate (the other end is
          // usually visible too), a real leak for an exposure-only guest.
          // `and(...)` renders only edges between two entities the viewer can
          // already see — "showcase only the entities that belong".
          and(
            inArray(relations.sourceEntityId, ids),
            inArray(relations.targetEntityId, ids)
          ),
          liveRelationWhere()
        ),
      });

      // Dependencies are links now; both ends in the node set, as above.
      const dependencyRelations = await readDependencyRelations({
        access: AccessContext.from(ctx),
        touching: { entityIds: ids, mode: "both" },
      });

      const facetSlugsByEntity = await loadFacetSlugsBatch(
        db,
        ids,
        facetVisibilityScope
      );
      return {
        entities: entityRows.map((entity) => ({
          ...entity,
          facetSlugs: facetSlugsByEntity.get(entity.id) ?? [],
        })),
        relations: [...relationRows, ...dependencyRelations],
      };
    }),

  /**
   * Get graph statistics for an entity or entire graph
   *
   * NOTE: unlike `getFull` above, the entity/relation counts here stay
   * owner-scoped (`eq(userId, ctx.userId)`) rather than membership-floored.
   * That's a deferred product decision (should workspace-shared stats count
   * teammates' rows too?), not part of the getFull disconnected-node fix —
   * left unchanged intentionally.
   */
  getStats: protectedProcedure
    .input(
      z.object({
        entityId: z.string().uuid().optional(),
        entityType: z.string().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      if (input.entityId) {
        // Stats for specific entity
        const relCount = await db
          .select()
          .from(relations)
          .where(
            and(
              eq(relations.userId, ctx.userId),
              or(
                eq(relations.sourceEntityId, input.entityId),
                eq(relations.targetEntityId, input.entityId)
              ),
              liveRelationWhere()
            )
          );

        return {
          entityId: input.entityId,
          relationCount: relCount.length,
          outgoing: relCount.filter((r) => r.sourceEntityId === input.entityId)
            .length,
          incoming: relCount.filter((r) => r.targetEntityId === input.entityId)
            .length,
        };
      }

      // Global stats
      const facetVisibilityScope = await resolveFacetVisibilityScope(
        ctx.userId
      );
      // Same fail-closed rule as getFull above.
      const typeRows = input.entityType
        ? await assertKnownProfileSlug(db, input.entityType)
        : undefined;
      const allEntities = await db.query.entities.findMany({
        where: and(
          eq(entities.userId, ctx.userId),
          // THE listing rule: global stats count no probe or demo rows.
          listableEntityWhere(),
          // Polymorphic (Kind + Facets) — same routing as getFull above, built
          // from the rows the assert already resolved.
          input.entityType && typeRows
            ? profileSlugScopeConditionFromRows(
                db,
                input.entityType,
                typeRows,
                {
                  ...facetVisibilityScope,
                }
              )
            : undefined
        ),
      });

      const allRelations = await db.query.relations.findMany({
        where: and(eq(relations.userId, ctx.userId), liveRelationWhere()),
      });

      const typeDistribution: Record<string, number> = {};
      allEntities.forEach((e) => {
        typeDistribution[e.type] = (typeDistribution[e.type] || 0) + 1;
      });

      const relationTypeDistribution: Record<string, number> = {};
      allRelations.forEach((r) => {
        relationTypeDistribution[r.type] =
          (relationTypeDistribution[r.type] || 0) + 1;
      });

      return {
        totalEntities: allEntities.length,
        totalRelations: allRelations.length,
        entityTypeDistribution: typeDistribution,
        relationTypeDistribution,
        averageRelationsPerEntity:
          allEntities.length > 0 ? allRelations.length / allEntities.length : 0,
      };
    }),

  // ── THE dependency edge (links `blocked_by` / `replaces`), human door ──────
  //
  // `X --blocked_by--> Y` across units of work (session · entity · track);
  // `A --replaces--> B` = "this step replaces that one". Written through the
  // ONE governed door (`services/links/dependency-links.ts`): endpoint floor,
  // `checkPermissionOrPropose` (`link/create` | `link/delete`, in the blocked
  // end's workspace), the one store write, `link.*.completed` events. The
  // node neighbourhood already DRAWS these edges (Blocked by / Blocks /
  // Replaces / Replaced by); this is how a person adds or drops one.

  /**
   * Declare a dependency (or a replacement) between two units of work, or
   * that a session or a sub-goal SERVES a goal (`serves`, not a dependency).
   */
  addDependency: protectedProcedure
    .input(addDependencyInput)
    .mutation(async ({ ctx, input: { criterionKey, ...edge } }) =>
      governedResultOrThrow(
        await governedDependencyLink({
          edge,
          ...(criterionKey !== undefined ? { metadata: { criterionKey } } : {}),
          userId: ctx.userId,
          agentUserId: ctx.agentUserId ?? undefined,
          requestWorkspaceId: ctx.workspaceId ?? null,
          sessionId: ctx.sessionId ?? undefined,
          door: "graph.addDependency",
        })
      )
    ),

  /** Drop a dependency (or replacement) edge. Reports whether one was there. */
  removeDependency: protectedProcedure
    .input(dependencyEdgeInput)
    .mutation(async ({ ctx, input }) =>
      governedResultOrThrow(
        await governedRemoveDependencyLink({
          edge: input,
          userId: ctx.userId,
          agentUserId: ctx.agentUserId ?? undefined,
          requestWorkspaceId: ctx.workspaceId ?? null,
          sessionId: ctx.sessionId ?? undefined,
          door: "graph.removeDependency",
        })
      )
    ),

  /**
   * Is this unit of work blocked right now, and by what — DERIVED, for any
   * dependency kind (`deriveOpenBlockers`: a blocker clears by its own kind's
   * status; a replaced blocker is followed to its replacement). A blocker the
   * caller cannot see is still listed (`hidden: true`, no name). The focus
   * itself must be visible, or this is NOT_FOUND.
   */
  dependencyState: protectedProcedure
    .input(
      z.object({
        kind: z.enum(DEPENDENCY_ENDPOINT_KINDS),
        id: z.string().uuid(),
      })
    )
    .query(async ({ ctx, input }) => {
      const refusal = await checkLinkEndpointsVisible(
        {
          fromType: input.kind,
          fromId: input.id,
          toType: input.kind,
          toId: input.id,
        },
        ctx.userId,
        ctx.workspaceId ?? null
      );
      if (refusal) {
        throw new TRPCError({ code: "NOT_FOUND", message: refusal.error });
      }
      return readDependencyState(input, ctx.userId);
    }),
});
