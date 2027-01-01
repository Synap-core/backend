/**
 * ENTITY NEIGHBOURS — the entities whose STORED embedding is closest to one
 * entity's own (`entity_vectors`, cosine), offered as CANDIDATES for links.
 *
 * Founder rule: a similarity score is only a candidate list. This read never
 * proposes and never writes a link; what to link, and how, stays with the
 * caller and the governed `graph.link` door.
 *
 * Unlike the near-twin read (`duplicates/near-twin.ts`) nothing is embedded:
 * the query vector is the entity's own stored one, read in SQL by a subselect,
 * so the HNSW-friendly form `ORDER BY embedding <=> $vec LIMIT n` still holds.
 *
 * A neighbour at or above `POSSIBLE_DUPLICATE_AT` is FLAGGED, never dropped:
 * that close, it is a merge candidate, not a link candidate, and the caller
 * decides. Entities already joined to this one by a LIVE relation (either
 * direction) are left out: a link that exists is not a candidate. There is no
 * archived or merged-away marker on an entity to exclude on (none is invented
 * here); soft-deleted and non-listable (demo, probe) records are excluded.
 *
 * Visibility is the caller's: `visibility` is the access layer's predicate for
 * `entities` (`scopedDb(...).predicate(entities)`), so a neighbour the caller
 * cannot read is never returned.
 */

import {
  and,
  drizzleSql,
  entities,
  entityVectors,
  eq,
  isNull,
  listableEntityWhere,
  liveRelationWhere,
  relations,
  type db as Database,
} from "@synap/database";
import type { SQL } from "drizzle-orm";

type Db = typeof Database;

/** From this similarity a neighbour is flagged a possible duplicate (merge, not link). */
export const POSSIBLE_DUPLICATE_AT = 0.92;

export const NEIGHBOURS_DEFAULT_K = 10;
export const NEIGHBOURS_DEFAULT_MIN_SIM = 0.7;

export interface EntityNeighbour {
  id: string;
  title: string | null;
  kind: string;
  /** Cosine similarity, 0-1, three decimals. */
  similarity: number;
  possibleDuplicate: boolean;
}

export type EntityNeighboursAnswer =
  | { status: "ok"; neighbours: EntityNeighbour[] }
  | { status: "no_vector" }
  | { status: "not_found" };

/**
 * Scored rows (cosine DISTANCE, closest first) to neighbours: similarity is
 * `1 - distance` at three decimals, rows under `minSim` are dropped, at most
 * `k` are kept, and `possibleDuplicate` flags the near-identical ones.
 */
export function classifyNeighbours(
  rows: ReadonlyArray<{
    id: string;
    title: string | null;
    kind: string;
    distance: number;
  }>,
  opts: { k: number; minSim: number }
): EntityNeighbour[] {
  const out: EntityNeighbour[] = [];
  for (const r of rows) {
    const similarity = Math.round((1 - Number(r.distance)) * 1000) / 1000;
    if (similarity < opts.minSim) continue;
    out.push({
      id: r.id,
      title: r.title ?? null,
      kind: r.kind,
      similarity,
      possibleDuplicate: similarity >= POSSIBLE_DUPLICATE_AT,
    });
    if (out.length >= opts.k) break;
  }
  return out;
}

/**
 * The neighbours of `entityId`. `visibility` is the caller's read floor on
 * `entities`: an entity it hides is `not_found`, like a missing one.
 */
export async function findEntityNeighbours(
  database: Db,
  query: {
    entityId: string;
    visibility: SQL | undefined;
    k?: number;
    minSim?: number;
  }
): Promise<EntityNeighboursAnswer> {
  const { entityId, visibility } = query;
  const k = query.k ?? NEIGHBOURS_DEFAULT_K;
  const minSim = query.minSim ?? NEIGHBOURS_DEFAULT_MIN_SIM;

  const [self] = await database
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(eq(entities.id, entityId), isNull(entities.deletedAt), visibility)
    )
    .limit(1);
  if (!self) return { status: "not_found" };

  const [stored] = await database
    .select({ id: entityVectors.entityId })
    .from(entityVectors)
    .where(
      and(
        eq(entityVectors.entityId, entityId),
        drizzleSql`${entityVectors.embedding} IS NOT NULL`
      )
    )
    .limit(1);
  if (!stored) return { status: "no_vector" };

  // The entity's own stored vector, as a scalar subselect (planned once).
  const own = drizzleSql`(SELECT ${entityVectors.embedding} FROM ${entityVectors} WHERE ${entityVectors.entityId} = ${entityId}::uuid)`;
  const distance = drizzleSql<number>`${entityVectors.embedding} <=> ${own}`;
  const linked = drizzleSql`EXISTS (
    SELECT 1 FROM ${relations}
    WHERE ${liveRelationWhere()}
      AND ((${relations.sourceEntityId} = ${entityId}::uuid
            AND ${relations.targetEntityId} = ${entities.id})
        OR (${relations.targetEntityId} = ${entityId}::uuid
            AND ${relations.sourceEntityId} = ${entities.id}))
  )`;

  const rows = await database
    .select({
      id: entities.id,
      title: entities.title,
      kind: entities.type,
      distance,
    })
    .from(entityVectors)
    .innerJoin(entities, eq(entities.id, entityVectors.entityId))
    .where(
      and(
        drizzleSql`${entities.id} <> ${entityId}::uuid`,
        isNull(entities.deletedAt),
        listableEntityWhere(),
        drizzleSql`${entityVectors.embedding} IS NOT NULL`,
        drizzleSql`${distance} <= ${1 - minSim}`,
        drizzleSql`NOT ${linked}`,
        visibility
      )
    )
    .orderBy(distance)
    .limit(k);

  return {
    status: "ok",
    neighbours: classifyNeighbours(
      rows.map((r) => ({
        id: r.id,
        title: r.title ?? null,
        kind: r.kind,
        distance: Number(r.distance),
      })),
      { k, minSim }
    ),
  };
}
