/**
 * The ONE writer of a record's MEMBER links: the edges from a parent record
 * (a playlist) to the records a service lists inside it (its songs), with the
 * order they are in.
 *
 * Where the order lives. An edge is one row of `relations` (one per pair and
 * type: the unique index of 0239), so a member's place is kept on the edge, in
 * `relations.metadata.members[<connection id>]`, one stamp per connection that
 * reads the parent:
 *
 *   { gen, at, made?, gone? }
 *
 *   - `gen`  the generation of the read that last stamped it. A read of a
 *            parent starts a new generation whenever its content may have
 *            changed (a new change token, an abandoned half read), so what a
 *            finished read of generation G did not stamp is no longer a member;
 *   - `at`   the positions in the parent (0-based, in the service's order): two
 *            when the same record appears twice;
 *   - `made` this connection CREATED the edge (it did not exist: not made by a
 *            person, not made by another connection);
 *   - `gone` the record left the parent on the service. A mark, never a
 *            delete: every deletion in the pod needs a person.
 *
 * Rules this file keeps (each has a test that fails without it):
 *   - an edge is never deleted, and no edge a person made is touched: a stamp
 *     is added beside it, and its removal leaves the edge as it was;
 *   - a link that was ENDED in the pod (released or voided) stays ended: it
 *     still holds the pair's one row, so it is left as it is and never made
 *     again;
 *   - a page written twice changes nothing (positions of one generation are a
 *     set);
 *   - two connections on one edge keep their own stamps and never read each
 *     other's;
 *   - a write costs one read and one update per PAGE, and one more read when
 *     something looks new (rows created apart: a new edge is a new row with its
 *     fact), never a query per member;
 *   - a new edge goes through `createEdge` (the runner's edge writer: its fact
 *     is owed, notices held), never a raw insert here.
 *
 * Generic: a parent, a link type and positions. Nothing here knows what the
 * members are.
 */

import {
  and,
  drizzleSql,
  eq,
  getDb,
  inArray,
  isNull,
  isUniqueViolation,
  not,
  type SQL,
} from "@synap/database";
import { liveRelationWhere, relations } from "@synap/database/schema";
import { rowsOf } from "../../utils/execute-rows.js";

/** The key under `relations.metadata` that holds the stamps. */
export const MEMBERS_KEY = "members";

export interface MemberStamp {
  gen: number;
  at: number[];
  made?: true;
  gone?: true;
}

/** One member of a page: the record, and where it stands in the parent (one or more positions). */
export interface PageMember {
  entityId: string;
  positions: number[];
}

/** The most positions one stamp keeps (a record listed this many times is bounded, not unbounded). */
export const MEMBER_POSITIONS_MAX = 50;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The stamp one connection left on an edge's metadata, when it is well formed. */
export function readStamp(
  metadata: unknown,
  connectionId: string
): MemberStamp | undefined {
  if (!isObject(metadata)) return undefined;
  const all = metadata[MEMBERS_KEY];
  if (!isObject(all)) return undefined;
  const raw = all[connectionId];
  if (!isObject(raw) || typeof raw.gen !== "number") return undefined;
  const at = Array.isArray(raw.at)
    ? raw.at.filter((n): n is number => Number.isInteger(n) && n >= 0)
    : [];
  return {
    gen: raw.gen,
    at,
    ...(raw.made === true ? { made: true as const } : {}),
    ...(raw.gone === true ? { gone: true as const } : {}),
  };
}

const sortedUnique = (positions: readonly number[]): number[] =>
  [...new Set(positions)].sort((a, b) => a - b).slice(0, MEMBER_POSITIONS_MAX);

/**
 * The stamp a page leaves: the same generation adds its positions to the ones
 * already there (a record on two pages, or a page read twice); a new
 * generation replaces them. A record seen again is no longer gone. `made`
 * stays what it was.
 */
export function nextStamp(
  prev: MemberStamp | undefined,
  gen: number,
  positions: readonly number[],
  made: boolean
): MemberStamp {
  const at = sortedUnique(
    prev && prev.gen === gen ? [...prev.at, ...positions] : positions
  );
  return {
    gen,
    at,
    ...(made || prev?.made ? { made: true as const } : {}),
  };
}

const sameStamp = (a: MemberStamp | undefined, b: MemberStamp): boolean =>
  !!a &&
  a.gen === b.gen &&
  a.gone !== true &&
  a.at.length === b.at.length &&
  a.at.every((n, i) => n === b.at[i]) &&
  (a.made === true) === (b.made === true);

/** Where this connection's edges of a parent live: the parent's space, or the owner's own pod-wide ones. */
function edgeScope(workspaceId: string | null, owner: string) {
  return workspaceId
    ? eq(relations.workspaceId, workspaceId)
    : and(isNull(relations.workspaceId), eq(relations.userId, owner));
}

const objectOf = (column: unknown) =>
  drizzleSql`CASE WHEN jsonb_typeof(${column}) = 'object' THEN ${column} ELSE '{}'::jsonb END`;

export interface MemberPageInput {
  parentId: string;
  type: string;
  /** The space the edges live in (the parent's); null = pod-wide (the owner's own). */
  workspaceId: string | null;
  owner: string;
  connectionId: string;
  /** The generation of the read this page belongs to. */
  gen: number;
  members: readonly PageMember[];
  /**
   * The rule's verdicts for this connection's writes to links: whether it may
   * CREATE one, and whether it may add its stamp to one that exists. A refusal
   * writes nothing for that member and is counted as held.
   */
  may: { create: () => Promise<boolean>; stamp: () => Promise<boolean> };
  /** Writes ONE new edge, with its fact (the runner's door); returns its id. */
  createEdge: (
    targetId: string,
    metadata: Record<string, unknown>
  ) => Promise<string>;
}

export interface MemberPageResult {
  /** Edges this page created. */
  created: number;
  /** Existing edges whose stamp this page wrote. */
  stamped: number;
  /** Existing edges left as they are: the stamp was already this one, or the link was ended in the pod. */
  unchanged: number;
  /** Members the rule did not let this connection write (nothing was written for them). */
  held: number;
}

/** Merge a member listed twice on one page into one entry with both positions. */
function mergedMembers(members: readonly PageMember[]): PageMember[] {
  const byId = new Map<string, number[]>();
  for (const m of members) {
    byId.set(m.entityId, [...(byId.get(m.entityId) ?? []), ...m.positions]);
  }
  return [...byId].map(([entityId, positions]) => ({
    entityId,
    positions: sortedUnique(positions),
  }));
}

/**
 * Write one page of a parent's members: ONE read of the live edges, ONE
 * update for the stamps of those, and a new edge for each that does not.
 */
export async function writeMemberPage(
  input: MemberPageInput
): Promise<MemberPageResult> {
  const result: MemberPageResult = {
    created: 0,
    stamped: 0,
    unchanged: 0,
    held: 0,
  };
  const members = mergedMembers(input.members).filter(
    (m) => m.entityId !== input.parentId
  );
  if (members.length === 0) return result;
  const database = await getDb();
  const scope = edgeScope(input.workspaceId, input.owner);

  const edgesTo = (ids: string[], state: SQL) =>
    and(
      eq(relations.sourceKind, "entity"),
      eq(relations.targetKind, "entity"),
      eq(relations.sourceEntityId, input.parentId),
      eq(relations.type, input.type),
      inArray(relations.targetEntityId, ids),
      scope,
      state
    );
  const existing = async (ids: string[]) =>
    database
      .select({
        id: relations.id,
        target: relations.targetEntityId,
        metadata: relations.metadata,
      })
      .from(relations)
      .where(edgesTo(ids, liveRelationWhere()));

  const byTarget = new Map<string, { id: string; metadata: unknown }>();
  for (const row of await existing(members.map((m) => m.entityId))) {
    if (row.target) byTarget.set(row.target, row);
  }

  const toStamp: Array<{ id: string; stamp: MemberStamp }> = [];
  const unlinked: PageMember[] = [];
  const stampOf = (m: PageMember, metadata: unknown, made: boolean) =>
    nextStamp(
      readStamp(metadata, input.connectionId),
      input.gen,
      m.positions,
      made
    );
  for (const m of members) {
    const edge = byTarget.get(m.entityId);
    if (!edge) {
      unlinked.push(m);
      continue;
    }
    const next = stampOf(m, edge.metadata, false);
    if (sameStamp(readStamp(edge.metadata, input.connectionId), next)) {
      result.unchanged += 1;
    } else {
      toStamp.push({ id: edge.id, stamp: next });
    }
  }

  if (toStamp.length > 0) {
    if (await input.may.stamp()) {
      await stampEdges(input.connectionId, toStamp);
      result.stamped += toStamp.length;
    } else {
      result.held += toStamp.length;
    }
  }

  // Only when something looks new: a pair whose link was ended keeps its row.
  const ended = new Set(
    unlinked.length === 0
      ? []
      : (
          await database
            .select({ target: relations.targetEntityId })
            .from(relations)
            .where(
              edgesTo(
                unlinked.map((m) => m.entityId),
                not(liveRelationWhere())
              )
            )
        ).map((row) => row.target)
  );
  const toCreate = unlinked.filter((m) => !ended.has(m.entityId));
  result.unchanged += unlinked.length - toCreate.length;

  if (toCreate.length > 0) {
    if (!(await input.may.create())) {
      result.held += toCreate.length;
      return result;
    }
    const raced: Array<{ id: string; stamp: MemberStamp }> = [];
    for (const m of toCreate) {
      const stamp = nextStamp(undefined, input.gen, m.positions, true);
      try {
        await input.createEdge(m.entityId, {
          [MEMBERS_KEY]: { [input.connectionId]: stamp },
        });
        result.created += 1;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // Another writer made this edge since the read: it exists now, so
        // this connection joins it (it did not make it).
        const [row] = await existing([m.entityId]);
        if (!row) throw err;
        raced.push({ id: row.id, stamp: stampOf(m, row.metadata, false) });
      }
    }
    if (raced.length > 0) {
      await stampEdges(input.connectionId, raced);
      result.stamped += raced.length;
    }
  }
  return result;
}

/** One statement: each edge gets its connection's stamp; the other connections' stamps stay. */
async function stampEdges(
  connectionId: string,
  rows: ReadonlyArray<{ id: string; stamp: MemberStamp }>
): Promise<void> {
  const database = await getDb();
  const values = drizzleSql.join(
    rows.map(
      (r) => drizzleSql`(${r.id}::uuid, ${JSON.stringify(r.stamp)}::jsonb)`
    ),
    drizzleSql`, `
  );
  await database.execute(drizzleSql`
    UPDATE relations r
       SET metadata = jsonb_set(
             ${objectOf(drizzleSql`r.metadata`)},
             '{members}',
             COALESCE(${objectOf(drizzleSql`r.metadata`)} -> 'members', '{}'::jsonb)
               || jsonb_build_object(${connectionId}::text, v.stamp)
           )
      FROM (VALUES ${values}) AS v(id, stamp)
     WHERE r.id = v.id`);
}

/**
 * A finished read of generation `gen` is the whole truth of the parent: every
 * edge this connection stamped with ANOTHER generation is no longer a member
 * on the service. An edge this connection made is marked `gone` (hidden by the
 * page and the ordered read, kept in the pod); one it only joined (a person's,
 * or another connection's) loses this connection's stamp and is otherwise
 * left as it was. One statement; returns the number of edges touched.
 *
 * The caller proves the read was complete and unchanged; nothing here does.
 */
export async function markMembersGone(input: {
  parentId: string;
  type: string;
  workspaceId: string | null;
  owner: string;
  connectionId: string;
  gen: number;
}): Promise<number> {
  const database = await getDb();
  const scope = edgeScope(input.workspaceId, input.owner);
  const stampPath = drizzleSql`(${objectOf(drizzleSql`relations.metadata`)} -> 'members' -> ${input.connectionId}::text)`;
  const rows = rowsOf<{ id: string }>(
    await database.execute(drizzleSql`
      UPDATE relations
         SET metadata = jsonb_set(
               ${objectOf(drizzleSql`relations.metadata`)},
               '{members}',
               CASE WHEN ${stampPath} ->> 'made' = 'true'
                 THEN (${objectOf(drizzleSql`relations.metadata`)} -> 'members')
                        || jsonb_build_object(${input.connectionId}::text, ${stampPath} || '{"gone": true}'::jsonb)
                 ELSE (${objectOf(drizzleSql`relations.metadata`)} -> 'members') - ${input.connectionId}::text
               END)
       WHERE relations.source_kind = 'entity'
         AND relations.target_kind = 'entity'
         AND relations.source_entity_id = ${input.parentId}::uuid
         AND relations.type = ${input.type}
         AND ${scope}
         AND ${liveRelationWhere()}
         AND ${stampPath} IS NOT NULL
         AND (${stampPath} ->> 'gen')::bigint <> ${input.gen}
         AND COALESCE(${stampPath} ->> 'gone', 'false') <> 'true'
       RETURNING relations.id`)
  );
  return rows.length;
}

/**
 * How many places this connection's live stamps hold in a parent (a record at
 * two positions counts twice): what a read counted, for a parent read before
 * the count was kept in its progress.
 */
export async function countPlaces(input: {
  parentId: string;
  type: string;
  workspaceId: string | null;
  owner: string;
  connectionId: string;
}): Promise<number> {
  const database = await getDb();
  const stamp = drizzleSql`(${objectOf(drizzleSql`relations.metadata`)} -> 'members' -> ${input.connectionId}::text)`;
  const [row] = rowsOf<{ n: number | string }>(
    await database.execute(drizzleSql`
      SELECT COALESCE(sum(
               CASE WHEN jsonb_typeof(${stamp} -> 'at') = 'array'
                 THEN jsonb_array_length(${stamp} -> 'at') ELSE 0 END), 0) AS n
        FROM relations
       WHERE relations.source_kind = 'entity'
         AND relations.target_kind = 'entity'
         AND relations.source_entity_id = ${input.parentId}::uuid
         AND relations.type = ${input.type}
         AND ${edgeScope(input.workspaceId, input.owner)}
         AND ${liveRelationWhere()}
         AND COALESCE(${stamp} ->> 'gone', 'false') <> 'true'`)
  );
  return Number(row?.n ?? 0);
}
