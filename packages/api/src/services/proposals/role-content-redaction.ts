/**
 * A CHANGE TO A ROLE'S FIELDS, READ BY SOMEBODY WHO MAY NOT READ THE ROLE.
 *
 * The receipt of such a change holds the fields' words, new and old (the undo
 * record, `stampFacetUpdate`). It is filed in the role's space; a role shared
 * between spaces has none, so its receipt lies where the change was made. Its
 * readers are not the role's readers. So the words are shown only to who may
 * read the role NOW: the record that wears it, and the role itself by the rule
 * that shows its fields on that record (`facetVisibilityConditions`). Anybody
 * else reads that a field was changed.
 *
 * ALLOWLIST, like its neighbours in `session-content-redaction.ts`, the one
 * function every reading door goes through: a key added tomorrow is withheld.
 */
import {
  and,
  db,
  eq,
  facetVisibilityConditions,
  inArray,
} from "@synap/database";
import { entities, entityFacets } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { canWriteFacet } from "../../utils/facet-write-gate.js";
import { spaceToWorkFrom } from "../../utils/record-write-rule.js";
import { roleRowInKeyReach } from "../../utils/role-write-grant.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";

export const ROLE_FIELD_CHANGED =
  "A field of a role was changed. You cannot read that role, so its words are not shown.";

export const ROLE_NOT_YOURS_TO_CHANGE =
  "This would change a role you may not change, so it was not undone. Ask the person who gave the role, or an admin.";

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

/** The role a row changes, in a receipt (flat) or a request (`data.data`). */
export function changedRoleId(row: {
  targetType: string;
  data: unknown;
}): string | null {
  if (row.targetType !== "facet" && row.targetType !== "entity_facet")
    return null;
  const data = object(row.data);
  const id = object(data.data).facetId ?? data.facetId;
  return typeof id === "string" && isUuid(id) ? id.toLowerCase() : null;
}

/** What stays of the words: which role of which record, and that it changed. */
export function withoutRoleWords(
  data: unknown,
  keep: (record: Record<string, unknown>) => Record<string, unknown>
): Record<string, unknown> {
  const record = object(data);
  const ids = (from: Record<string, unknown>) => ({
    ...(from.entityId !== undefined ? { entityId: from.entityId } : {}),
    ...(from.facetId !== undefined ? { facetId: from.facetId } : {}),
  });
  return {
    ...keep(record),
    ...ids(record),
    ...(record.data !== undefined ? { data: ids(object(record.data)) } : {}),
    reasoning: ROLE_FIELD_CHANGED,
  };
}

/** Of `ids`, the roles `userId` may read now, on a record they may read. */
async function readableRoleIds(
  ids: readonly string[],
  userId: string
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const readable = await db
    .select({ id: entityFacets.id })
    .from(entityFacets)
    .innerJoin(entities, eq(entities.id, entityFacets.entityId))
    .where(
      and(
        inArray(entityFacets.id, [...new Set(ids)]),
        ...facetVisibilityConditions(await resolveFacetVisibilityScope(userId)),
        entityReadVisibleWhere(userId)
      )
    );
  return new Set(readable.map((r) => r.id));
}

/** Of `rows`, those that change a role `userId` may not read now. */
export async function rowsOfUnreadableRoles<
  R extends { targetType: string; data: unknown },
>(rows: readonly R[], userId: string): Promise<ReadonlySet<R>> {
  const candidates = rows.flatMap((row) => {
    const role = changedRoleId(row);
    return role ? [{ row, role }] : [];
  });
  const reads = await readableRoleIds(
    candidates.map((c) => c.role),
    userId
  );
  return new Set(
    candidates.filter((c) => !reads.has(c.role)).map((c) => c.row)
  );
}

/**
 * Why `userId` may not undo a change to a role's fields, or null. To decide in
 * the receipt's space is not to change the role: the undo writes the role, so
 * it asks what the door that changes one asks (`updateFacet`), and its reply
 * names the words, so they must be theirs to read. A role that is gone for
 * good is left to the undo, which says so.
 */
export async function roleUndoRefusal(
  proposalData: unknown,
  userId: string
): Promise<string | null> {
  const diffs = object(object(proposalData).materialized).propertyDiffs;
  const ids = (Array.isArray(diffs) ? diffs : []).flatMap((diff) => {
    const id = object(diff).facetId;
    return typeof id === "string" && isUuid(id) ? [id.toLowerCase()] : [];
  });
  if (ids.length === 0) return null;
  const roles = await db
    .select({
      id: entityFacets.id,
      entityId: entityFacets.entityId,
      userId: entityFacets.userId,
      workspaceId: entityFacets.workspaceId,
    })
    .from(entityFacets)
    .where(inArray(entityFacets.id, ids));
  const reads = await readableRoleIds(ids, userId);
  for (const role of roles) {
    if (!reads.has(role.id)) return ROLE_FIELD_CHANGED;
    // A lead or a client: also from a space that uses it, as `updateFacet`.
    const theirs =
      (await canWriteFacet(role, userId)) ||
      (await spaceToWorkFrom(
        role.entityId,
        userId,
        "role.change",
        null,
        role.id
      )) !== null;
    if (!theirs || !(await roleRowInKeyReach(role.id)))
      return ROLE_NOT_YOURS_TO_CHANGE;
  }
  return null;
}
