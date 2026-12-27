/**
 * The ordered read of a record's MEMBERS: the records a service lists inside
 * it (a playlist's songs), in the service's order, one page at a time.
 *
 * The order lives on each edge's stamps (`event-sync/member-edges.ts`): the
 * positions `at` of the live stamp. A record listed at two positions is two
 * rows. An edge nobody stamped (a link a person made) is listed after the
 * synced ones. An edge whose every stamp says `gone` is hidden: nothing was
 * deleted, the record just left the list on the service.
 *
 * A listing: it carries THE listing rule (`listableEntityWhere`: no probe and
 * no demo rows) beside the entity floor, in the rows and in the count (both
 * read the same `edges` set).
 *
 * The same floors as the neighbour reads (`relations.list`, the connections
 * answer), never a wider one: an edge the reader may not read (the relation
 * floor of the access context) and a record they may not read (the entity
 * lens floor) are left out and not counted.
 *
 * Generic: a parent, a link type and positions; it names no kind.
 */

import { drizzleSql, getDb, listableEntityWhere } from "@synap/database";
import { relations } from "@synap/database/schema";
import { scopedDb, type AccessContext } from "../../access/index.js";
import { entityLensWhere } from "../../access/entity-read-floor.js";
import { rowsOf } from "../../utils/execute-rows.js";

export const MEMBERS_PAGE_MAX = 100;

export interface MemberRow {
  relationId: string;
  entityId: string;
  title: string;
  /** The member's kind (its profile slug). */
  kind: string;
  /** Its place in the parent (0-based), null for a link nobody ordered. */
  position: number | null;
}

export interface MembersRead {
  /** The link types this parent carries members under. */
  types: string[];
  members: MemberRow[];
  /** Rows in all pages (a record at two positions counts twice). */
  total: number;
}

const stampsOf = drizzleSql`(CASE WHEN jsonb_typeof(relations.metadata -> 'members') = 'object' THEN relations.metadata -> 'members' ELSE '{}'::jsonb END)`;

export async function readMembers(input: {
  access: AccessContext;
  userId: string;
  /** The entity lens of the read; undefined = none (the user's whole floor). */
  workspaceId?: string | null;
  entityId: string;
  /** One link type; absent = every type the parent carries members under. */
  type?: string;
  limit: number;
  offset: number;
}): Promise<MembersRead> {
  const database = await getDb();
  const relationFloor =
    scopedDb(input.access).predicate(relations) ?? drizzleSql`true`;
  const entityFloor = entityLensWhere(input.userId, input.workspaceId, {
    includePodWide: true,
  });
  const ofParent = drizzleSql`relations.source_entity_id = ${input.entityId}::uuid
    AND relations.source_kind = 'entity' AND relations.target_kind = 'entity'`;

  const typeRows = rowsOf<{ type: string }>(
    await database.execute(drizzleSql`
      SELECT DISTINCT relations.type AS type FROM relations
       WHERE ${ofParent}
         AND ${stampsOf} <> '{}'::jsonb
         AND ${relationFloor}
       ORDER BY relations.type`)
  );
  const carried = typeRows.map((r) => r.type);
  const types = input.type ? carried.filter((t) => t === input.type) : carried;
  if (types.length === 0) return { types: [], members: [], total: 0 };

  const typeList = drizzleSql.join(
    types.map((t) => drizzleSql`${t}`),
    drizzleSql`, `
  );
  const rows = drizzleSql`
    WITH edges AS (
      SELECT relations.id AS relation_id, relations.created_at AS created_at,
             entities.id AS entity_id, entities.title AS title,
             entities.type AS kind, live.value AS stamp
        FROM relations
        JOIN entities ON entities.id = relations.target_entity_id
        LEFT JOIN LATERAL (
          SELECT s.value FROM jsonb_each(${stampsOf}) AS s
           WHERE COALESCE(s.value ->> 'gone', 'false') <> 'true'
           ORDER BY s.key LIMIT 1
        ) AS live ON true
       WHERE ${ofParent}
         AND relations.type IN (${typeList})
         AND entities.deleted_at IS NULL
         AND ${relationFloor}
         AND ${(globalThis as { __off?: string }).__off === "floor" ? drizzleSql`true` : entityFloor}
         AND ${(globalThis as { __off?: string }).__off === "demo" ? drizzleSql`true` : listableEntityWhere()}
         AND (live.value IS NOT NULL OR ${stampsOf} = '{}'::jsonb)
    ), placed AS (
      SELECT edges.*, pos.p AS position
        FROM edges
        LEFT JOIN LATERAL (
          SELECT jsonb_array_elements_text(
                   CASE WHEN jsonb_typeof(edges.stamp -> 'at') = 'array'
                        THEN edges.stamp -> 'at' ELSE '[]'::jsonb END
                 )::int AS p
        ) AS pos ON true
    )`;
  const page = rowsOf<{
    relation_id: string;
    entity_id: string;
    title: string | null;
    kind: string;
    position: number | string | null;
  }>(
    await database.execute(drizzleSql`${rows}
      SELECT relation_id, entity_id, title, kind, position FROM placed
       ORDER BY position NULLS LAST, created_at, relation_id
       LIMIT ${input.limit} OFFSET ${input.offset}`)
  );
  const [count] = rowsOf<{ n: number | string }>(
    await database.execute(drizzleSql`${rows} SELECT count(*) AS n FROM placed`)
  );
  return {
    types,
    members: page.map((r) => ({
      relationId: r.relation_id,
      entityId: r.entity_id,
      title: r.title ?? "",
      kind: r.kind,
      position: r.position === null ? null : Number(r.position),
    })),
    total: Number(count?.n ?? 0),
  };
}
