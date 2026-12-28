import {
  db,
  and,
  eq,
  or,
  isNull,
  entities,
  entityFacets,
  personOfOwner,
  verifyPermission,
  type EntityWriteDecision,
} from "@synap/database";
import { requiredPermissionFor } from "@synap/governance-policy";
import type { AnyColumn, SQL } from "drizzle-orm";
import { runEntityVisibilityWhere } from "../workers/entity-query-scope.js";

/**
 * A run's read floor on a `workspace_id` column: its space's rows and the ones
 * in no space. A run in no space (a scheduled all-spaces run, or one a no-space
 * thing started) reads only rows in no space, never every space.
 */
export function inRunSpace(column: AnyColumn, workspaceId: string | null): SQL {
  return workspaceId
    ? or(eq(column, workspaceId), isNull(column))!
    : isNull(column);
}

/**
 * {@link inRunSpace} for records: in no space they are a person's, so the run
 * reads only those its owner may (`runEntityVisibilityWhere`).
 */
export function entityInRunSpace(
  workspaceId: string | null,
  ownerId: string
): SQL {
  return workspaceId
    ? inRunSpace(entities.workspaceId, workspaceId)
    : runEntityVisibilityWhere(null, ownerId);
}

/**
 * WHERE a run's governed writes are judged and land: the permission check, the
 * approval rules, a filed proposal and the row all take this one answer. The
 * run's space; for a run in no space, the one its automation saves to
 * (`RunChainContext.saveWorkspaceId`). Null: nowhere, and the gate refuses.
 * Never a read scope.
 */
export function runWriteSpace(
  runWorkspaceId: string | null,
  run: { saveWorkspaceId?: string | null } | undefined
): string | null {
  return runWorkspaceId ?? run?.saveWorkspaceId ?? null;
}

export type NoSpaceReach =
  | {
      ok: true;
      /** The record's kind, for profile-scoped approval rules. */
      type: string | null;
      /** Where the record lives, and stays. */
      workspaceId: string | null;
      /**
       * In no space, and the write is not to a role the save space keeps: a
       * request about it may not be filed in that space.
       */
      privateRecord: boolean;
      /** What `EntityRepository.update` may then find. */
      decided: EntityWriteDecision;
    }
  | { ok: false; reason: string };

const OUT_OF_REACH =
  "A run in no space changes only your own records that are in no space, and records of the space it saves to.";

/**
 * May a run in no space write to this record (and this role on it)? Asked
 * before the gate, so nothing is filed for a record it may never touch.
 */
export async function noSpaceRecordReach(input: {
  entityId: string;
  facetId?: string | null;
  saveWorkspaceId: string;
  ownerId: string;
}): Promise<NoSpaceReach> {
  const { entityId, facetId, saveWorkspaceId, ownerId } = input;
  const [row] = await db
    .select({
      type: entities.type,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(and(eq(entities.id, entityId), isNull(entities.deletedAt)))
    .limit(1);
  if (!row) return { ok: false, reason: `Record not found: ${entityId}.` };
  let roleOfSaveSpace = false;
  if (facetId) {
    const [facet] = await db
      .select({ workspaceId: entityFacets.workspaceId })
      .from(entityFacets)
      .where(eq(entityFacets.id, facetId))
      .limit(1);
    roleOfSaveSpace = facet?.workspaceId === saveWorkspaceId;
    if (facet?.workspaceId && facet.workspaceId !== saveWorkspaceId) {
      return {
        ok: false,
        reason: `That role is kept in another space. ${OUT_OF_REACH}`,
      };
    }
  }
  const found = {
    ok: true,
    type: row.type,
    workspaceId: row.workspaceId,
    privateRecord: row.workspaceId === null && !roleOfSaveSpace,
  };
  if (row.workspaceId === saveWorkspaceId) {
    return {
      ...found,
      ok: true,
      decided: { spaceId: saveWorkspaceId },
    };
  }
  if (row.workspaceId !== null) {
    return {
      ok: false,
      reason: `That record is kept in another space. ${OUT_OF_REACH}`,
    };
  }
  if (
    row.userId !== ownerId &&
    (await personOfOwner(db, row.userId)) !== ownerId
  ) {
    return {
      ok: false,
      reason: `That record is somebody else's. ${OUT_OF_REACH}`,
    };
  }
  return {
    ...found,
    ok: true,
    decided: { spaceId: null, ofOwner: row.userId },
  };
}

/**
 * The role and link steps of a run in no space, which run through their own
 * verbs and not the automation gate: why this one may not write, or null. The
 * owner's right in the save space is checked here, and every record it names.
 */
export async function noSpaceLinkRefusal(
  config: Record<string, unknown>,
  input: { saveWorkspaceId: string; ownerId: string }
): Promise<string | null> {
  const { saveWorkspaceId, ownerId } = input;
  const rbac = await verifyPermission({
    db,
    userId: ownerId,
    workspace: { id: saveWorkspaceId },
    requiredPermission: requiredPermissionFor("create"),
  });
  if (!rbac.allowed) return rbac.reason || "Permission denied";
  if (config.workspaceId && config.workspaceId !== saveWorkspaceId) {
    return `This step names another space. ${OUT_OF_REACH}`;
  }
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  let facetId = text(config.facetId);
  let facetEntityId: string | null = null;
  if (facetId) {
    const [facet] = await db
      .select({ entityId: entityFacets.entityId })
      .from(entityFacets)
      .where(eq(entityFacets.id, facetId))
      .limit(1);
    if (!facet) facetId = null;
    facetEntityId = facet?.entityId ?? null;
  }
  const named = [
    facetEntityId ?? text(config.entityId),
    text(config.contextEntityId),
    text(config.fromEntityId),
    text(config.toEntityId),
  ];
  for (const [index, entityId] of named.entries()) {
    if (!entityId) continue;
    const reach = await noSpaceRecordReach({
      entityId,
      facetId: index === 0 ? facetId : null,
      saveWorkspaceId,
      ownerId,
    });
    if (!reach.ok) return reach.reason;
  }
  return null;
}
