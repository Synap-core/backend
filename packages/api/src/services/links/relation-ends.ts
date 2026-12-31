/**
 * The graph a pod app reads in one call: each edge's two ends named
 * (`GET /relations?includeEnds=true`), and each listed row's own links
 * (`GET /entities?includeRelations=true`).
 *
 * VISIBILITY — never more than the caller could read on its own:
 *  - an edge passes the caller's `relations` rule (`scopedDb`, the key's grant
 *    ANDed), and a dependency edge the `links` rule with both ends on the floor
 *    (`readDependencyRelations`), as `GET /relations` reads them;
 *  - an END is named (title, kind) only when the caller may read that entity
 *    by itself: `entityReadVisibleWhere`, the predicate `GET /entities/{id}`
 *    reads through (`accessScopeWhere`, which ANDs the key's grant). An edge
 *    whose end the PERSON cannot read is not returned at all (the `relations`
 *    rule); one whose end only the KEY's grant excludes keeps that end's id
 *    and gains nothing else: no title, no kind.
 *
 * A failed read throws (the route answers 500), never an empty map that would
 * draw every end as unreadable or every row as unlinked.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  entities,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  profiles,
  relations,
  liveRelationWhere,
} from "@synap/database";
import { isRelationDependencyType } from "@synap-core/types/connections";
import { AccessContext, scopedDb } from "../../access/index.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { readDependencyRelations } from "./dependency-relation-read.js";

/** An edge end the caller may read: its id, title and kind (profile slug). */
export interface ReadableEnd {
  id: string;
  title: string | null;
  kind: string;
}

/**
 * One end of an edge as the wire carries it: `{ id, title, kind }` when the
 * caller may read that entity, `{ id }` alone when it may not. `kind` present
 * ⇔ readable (every entity has a kind; a title may be null).
 */
export type RelationEnd = ReadableEnd | { id: string };

/**
 * The entities among `ids` the caller may read by themselves, with their title
 * and kind, in ONE read. Deleted entities and ids the caller cannot read are
 * absent from the map.
 */
export async function loadReadableEnds(
  userId: string,
  ids: readonly string[]
): Promise<Map<string, ReadableEnd>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const out = new Map<string, ReadableEnd>();
  if (unique.length === 0) return out;
  const rows = await db
    .select({
      id: entities.id,
      title: entities.title,
      type: entities.type,
      profileSlug: profiles.slug,
    })
    .from(entities)
    .leftJoin(profiles, eq(profiles.id, entities.profileId))
    .where(
      and(
        inArray(entities.id, unique),
        isNull(entities.deletedAt),
        entityReadVisibleWhere(userId)
      )
    );
  for (const r of rows) {
    out.set(r.id, {
      id: r.id,
      title: r.title ?? null,
      // The kind is the profile's slug; `type` is the legacy copy of it, read
      // only when the row has no profile (the lean list's rule).
      kind: r.profileSlug ?? r.type,
    });
  }
  return out;
}

/** The wire form of one end: named when readable, its id alone otherwise. */
export function endOf(
  id: string,
  readable: ReadonlyMap<string, ReadableEnd>
): RelationEnd {
  return readable.get(id) ?? { id };
}

/** The most links one listed row carries (`GET /entities?includeRelations=true`). */
export const MAX_RELATIONS_PER_ROW = 25;

/** At most this many relation types in one `relationTypes` filter. */
export const MAX_RELATION_TYPE_FILTER = 20;

/** One link of a listed row: the edge, its direction, and the other end. */
export interface RowLink {
  /** The edge id (a relation id, or a dependency link id): `DELETE /relations/{id}` takes either. */
  id: string;
  type: string;
  /** `outgoing` = the row is the source; `incoming` = the row is the target. */
  direction: "outgoing" | "incoming";
  other: RelationEnd;
  createdAt: string;
}

/** A row's links: newest first, capped; `truncated` when more exist. */
export interface RowLinks {
  links: RowLink[];
  truncated: boolean;
}

interface RawEdge {
  id: string;
  anchorId: string;
  otherId: string;
  type: string;
  createdAt: Date | string;
  direction: "outgoing" | "incoming";
}

/**
 * Per anchor, its newest `take` relation rows on one side, in ONE statement
 * (`row_number()` per anchor): a row with many links costs `take` rows, never
 * all of them. Only entity↔entity edges (a cell end has no entity id).
 */
async function newestRelationEdges(
  access: AccessContext,
  side: "source" | "target",
  ids: readonly string[],
  types: readonly string[] | undefined,
  take: number
): Promise<RawEdge[]> {
  const anchor =
    side === "source" ? relations.sourceEntityId : relations.targetEntityId;
  const other =
    side === "source" ? relations.targetEntityId : relations.sourceEntityId;
  const ranked = db
    .select({
      id: relations.id,
      anchorId: drizzleSql<string>`${anchor}`.as("anchor_id"),
      otherId: drizzleSql<string>`${other}`.as("other_id"),
      type: relations.type,
      createdAt: relations.createdAt,
      rn: drizzleSql<number>`row_number() over (partition by ${anchor} order by ${relations.createdAt} desc, ${relations.id} desc)`.as(
        "rn"
      ),
    })
    .from(relations)
    .where(
      and(
        inArray(anchor, [...ids]),
        isNotNull(other),
        types ? inArray(relations.type, [...types]) : undefined,
        scopedDb(access).predicate(relations),
        liveRelationWhere()
      )
    )
    .as("ranked");
  const rows = await db
    .select({
      id: ranked.id,
      anchorId: ranked.anchorId,
      otherId: ranked.otherId,
      type: ranked.type,
      createdAt: ranked.createdAt,
    })
    .from(ranked)
    .where(lte(ranked.rn, take))
    .orderBy(desc(ranked.createdAt), desc(ranked.id));
  const direction =
    side === "source" ? ("outgoing" as const) : ("incoming" as const);
  return rows.map((r) => ({ ...r, direction }));
}

const instant = (v: Date | string) => new Date(v).getTime();

/**
 * Each of `entityIds`' links — both directions, relation rows and dependency
 * edges alike — newest first, at most `perRow` per row, in a bounded number of
 * reads for the whole page (never one per row). `types` narrows to those
 * relation slugs. Every row asked is in the map (an unlinked row has none).
 */
export async function loadRowLinks(
  userId: string,
  entityIds: readonly string[],
  opts: { types?: readonly string[]; perRow?: number } = {}
): Promise<Map<string, RowLinks>> {
  const ids = [...new Set(entityIds.filter(Boolean))];
  const perRow = opts.perRow ?? MAX_RELATIONS_PER_ROW;
  const out = new Map<string, RowLinks>();
  if (ids.length === 0) return out;
  const types = opts.types && opts.types.length > 0 ? opts.types : undefined;
  const access = AccessContext.operator({ userId });
  // One more than the cap per side, so a cut row is known to be cut.
  const take = perRow + 1;

  const wantsDependencies = !types || types.some(isRelationDependencyType);
  const [outgoing, incoming, dependencies] = await Promise.all([
    newestRelationEdges(access, "source", ids, types, take),
    newestRelationEdges(access, "target", ids, types, take),
    wantsDependencies
      ? readDependencyRelations({
          access,
          touching: { entityIds: ids, mode: "either" },
        })
      : Promise.resolve([]),
  ]);

  const asked = new Set(ids);
  const edges: RawEdge[] = [...outgoing, ...incoming];
  for (const d of dependencies) {
    if (types && !types.includes(d.type)) continue;
    const source = d.sourceEntityId;
    const target = d.targetEntityId;
    if (!source || !target) continue;
    if (asked.has(source)) {
      edges.push({
        id: d.id,
        anchorId: source,
        otherId: target,
        type: d.type,
        createdAt: d.createdAt,
        direction: "outgoing",
      });
    }
    if (asked.has(target)) {
      edges.push({
        id: d.id,
        anchorId: target,
        otherId: source,
        type: d.type,
        createdAt: d.createdAt,
        direction: "incoming",
      });
    }
  }

  const byRow = new Map<string, RawEdge[]>();
  for (const e of edges) {
    const list = byRow.get(e.anchorId) ?? [];
    list.push(e);
    byRow.set(e.anchorId, list);
  }
  const kept = new Map<string, RawEdge[]>();
  const cut = new Set<string>();
  for (const [rowId, list] of byRow) {
    list.sort(
      (a, b) =>
        instant(b.createdAt) - instant(a.createdAt) ||
        (b.id < a.id ? -1 : b.id > a.id ? 1 : 0)
    );
    if (list.length > perRow) cut.add(rowId);
    kept.set(rowId, list.slice(0, perRow));
  }

  const readable = await loadReadableEnds(
    userId,
    [...kept.values()].flatMap((list) => list.map((e) => e.otherId))
  );
  for (const rowId of ids) {
    const list = kept.get(rowId) ?? [];
    out.set(rowId, {
      links: list.map((e) => ({
        id: e.id,
        type: e.type,
        direction: e.direction,
        other: endOf(e.otherId, readable),
        createdAt: new Date(e.createdAt).toISOString(),
      })),
      truncated: cut.has(rowId),
    });
  }
  return out;
}

/** `a,b,,c` → `["a","b","c"]`, deduplicated; `undefined` when absent or empty. */
export function parseCommaList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const list = [
    ...new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
  return list.length > 0 ? list : undefined;
}
