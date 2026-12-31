/**
 * `entity_read` / `related_entities` / `claim` step executors — the workspace-
 * floored entity + relation lookups, plus the CAS claim primitive.
 */
import { grantReadClauseFor } from "@synap/database/grant-read-hook";
import {
  db,
  eq,
  and,
  or,
  isNull,
  inArray,
  entities,
  entityFacets,
  profiles,
  relations,
  automationClaims,
  drizzleSql,
  ownerPrivateVisibleWhere,
} from "@synap/database";
import type { SQL } from "@synap/database";
import { inRunSpace } from "../../utils/run-space.js";
import {
  entityQueryVisibilityWhere,
  runFacetReadWhere,
  runReadWhere,
} from "../entity-query-scope.js";
import { withNotShared } from "../../utils/not-listed.js";
import type { AutomationReadScope } from "@synap-core/types/automations";
import {
  fieldIs,
  storedFiltersWhere,
} from "../../utils/stored-filter-words.js";
import { resolveTemplate, resolveBoundValue } from "../template-resolve.js";
import type { StepContext } from "../automation-executor-types.js";

export async function executeEntityReadStep(
  data: { entityId: string },
  context: StepContext,
  workspaceId: string | null,
  viewerUserId: string,
  /** The automation's `triggerConfig.readScope` (`runReadWhere`). */
  readScope?: AutomationReadScope
): Promise<Record<string, unknown>> {
  const entityId = resolveTemplate(data.entityId, context);
  if (!entityId) throw new Error("entity_read node: entityId is required");
  const readable = await runReadWhere({
    workspaceId,
    ownerId: viewerUserId,
    readScope,
  });

  const [entity] = await db
    .select({
      id: entities.id,
      type: entities.type,
      title: entities.title,
      preview: entities.preview,
      properties: entities.properties,
      workspaceId: entities.workspaceId,
      createdAt: entities.createdAt,
      updatedAt: entities.updatedAt,
    })
    .from(entities)
    .where(and(eq(entities.id, entityId), readable))
    .limit(1);
  if (!entity)
    throw new Error(
      "entity_read node: entity is not visible in this workspace"
    );

  const facets = await db
    .select({
      id: entityFacets.id,
      slug: profiles.slug,
      status: entityFacets.status,
      properties: entityFacets.properties,
      contextEntityId: entityFacets.contextEntityId,
    })
    .from(entityFacets)
    .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
    .where(
      and(
        eq(entityFacets.entityId, entity.id),
        isNull(entityFacets.deletedAt),
        // Role facets follow the same workspace/pod lens as the entity. A
        // workspace-local role must not influence a run elsewhere in the pod.
        inRunSpace(entityFacets.workspaceId, workspaceId),
        // Workspace-local facets show within this already-authorized lens; a
        // pod-wide one is its owner's, and everybody's who reads the run.
        await runFacetReadWhere({
          workspaceId,
          ownerId: viewerUserId,
          readScope,
        })
      )
    );

  return {
    entity: {
      ...entity,
      facets,
      facetSlugs: facets.map((facet) => facet.slug),
    },
  };
}

export async function executeRelatedEntitiesStep(
  data: {
    entityId: string;
    direction?: "outbound" | "inbound" | "both";
    relationTypes?: string[];
    propertyEquals?: Record<string, unknown>;
    propertyAnyEquals?: Record<string, unknown[]>;
    excludeEntityId?: string;
    limit?: number;
  },
  context: StepContext,
  workspaceId: string | null,
  ownerId: string,
  /** The automation's `triggerConfig.readScope` (`runReadWhere`). */
  readScope?: AutomationReadScope
): Promise<Record<string, unknown>> {
  const entityId = resolveTemplate(data.entityId, context);
  if (!entityId) throw new Error("related_entities node: entityId is required");
  const direction = data.direction ?? "both";
  const limit = Math.min(Math.max(Number(data.limit ?? 50), 1), 100);
  const endpointPredicate =
    direction === "outbound"
      ? eq(relations.sourceEntityId, entityId)
      : direction === "inbound"
        ? eq(relations.targetEntityId, entityId)
        : or(
            eq(relations.sourceEntityId, entityId),
            eq(relations.targetEntityId, entityId)
          );
  const relationRows = await db
    .select({
      id: relations.id,
      type: relations.type,
      sourceEntityId: relations.sourceEntityId,
      targetEntityId: relations.targetEntityId,
      metadata: relations.metadata,
    })
    .from(relations)
    .where(
      and(
        endpointPredicate,
        inRunSpace(relations.workspaceId, workspaceId),
        data.relationTypes?.length
          ? inArray(relations.type, data.relationTypes)
          : undefined,
        grantReadClauseFor(relations.id, ownerId)
      )
    )
    .limit(limit);
  const relatedIds = [
    ...new Set(
      relationRows
        .map((relation) =>
          relation.sourceEntityId === entityId
            ? relation.targetEntityId
            : relation.sourceEntityId
        )
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const excludedEntityId = data.excludeEntityId
    ? String(resolveTemplate(data.excludeEntityId, context) ?? "")
    : "";
  const visibleRelatedIds = excludedEntityId
    ? relatedIds.filter((id) => id !== excludedEntityId)
    : relatedIds;
  if (visibleRelatedIds.length === 0)
    return { entities: [], relations: [], count: 0 };

  const readable = await runReadWhere({ workspaceId, ownerId, readScope });
  const conditions: SQL[] = [inArray(entities.id, visibleRelatedIds)];
  const equals = Object.entries(data.propertyEquals ?? {}).map(([key, raw]) =>
    fieldIs(key, resolveBoundValue(raw, context))
  );
  if (equals.length > 0)
    conditions.push(await storedFiltersWhere({ stored: equals }));
  const anyPropertyMatches = await Promise.all(
    Object.entries(data.propertyAnyEquals ?? {}).flatMap(([key, rawValues]) =>
      rawValues.map((raw) =>
        storedFiltersWhere({
          stored: [fieldIs(key, resolveBoundValue(raw, context))],
        })
      )
    )
  );
  if (anyPropertyMatches.length > 0)
    conditions.push(or(...anyPropertyMatches)!);
  // What its owner reads where the run looks that the run leaves out, for
  // its owner alone (`countNotShared`, for the `query` step).
  const [notShared] = workspaceId
    ? await db
        .select({ n: drizzleSql<number>`count(*)::int` })
        .from(entities)
        .where(
          and(
            ...conditions,
            entityQueryVisibilityWhere({ workspaceId, ownerId }),
            ownerPrivateVisibleWhere(
              entities.workspaceId,
              entities.userId,
              ownerId
            ),
            drizzleSql`(${readable}) is not true`
          )
        )
    : [];
  conditions.push(readable);
  const related = await db
    .select({
      id: entities.id,
      type: entities.type,
      title: entities.title,
      preview: entities.preview,
      properties: entities.properties,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(and(...conditions))
    .limit(limit);
  // A link may name a record the run does not read: leave it out. In no
  // space, one its owner cannot read; in a space, one not everybody there
  // reads (`runReadWhere`).
  const reached = workspaceId
    ? new Set(
        (
          await db
            .select({ id: entities.id })
            .from(entities)
            .where(and(inArray(entities.id, relatedIds), readable))
        ).map((r) => r.id)
      )
    : new Set(related.map((e) => e.id));
  const shown = relationRows.filter((r) => {
    const other =
      r.sourceEntityId === entityId ? r.targetEntityId : r.sourceEntityId;
    return reached.has(other ?? "") || (workspaceId !== null && !other);
  });
  return withNotShared(
    { entities: related, relations: shown, count: related.length },
    Number(notShared?.n ?? 0)
  );
}

/**
 * Atomically reserve a durable key for the current run. It is intentionally a
 * domain-agnostic primitive: templates decide what the key means; the Pod only
 * guarantees one winner and makes retries by that same run safe.
 */
export async function executeClaimStep(
  data: { namespace: string; key: string },
  context: StepContext,
  workspaceId: string | null,
  runId: string
): Promise<Record<string, unknown>> {
  const namespace = String(
    resolveTemplate(data.namespace, context) ?? ""
  ).trim();
  const claimKey = String(resolveTemplate(data.key, context) ?? "").trim();
  if (!namespace || !claimKey) {
    throw new Error("claim node requires a non-empty namespace and key");
  }

  const [inserted] = await db
    .insert(automationClaims)
    .values({ workspaceId, namespace, claimKey, ownerRunId: runId })
    .onConflictDoNothing()
    .returning({ id: automationClaims.id });
  if (inserted)
    return { claimed: true, claimId: inserted.id, ownerRunId: runId };

  const [existing] = await db
    .select({
      id: automationClaims.id,
      ownerRunId: automationClaims.ownerRunId,
    })
    .from(automationClaims)
    .where(
      and(
        eq(automationClaims.namespace, namespace),
        eq(automationClaims.claimKey, claimKey),
        inRunSpace(automationClaims.workspaceId, workspaceId)
      )
    )
    .limit(1);
  if (!existing)
    throw new Error("claim node could not read the conflicting claim");
  // A restarted delivery of the winning run keeps its original decision.
  return {
    claimed: existing.ownerRunId === runId,
    claimId: existing.id,
    ownerRunId: existing.ownerRunId,
  };
}
