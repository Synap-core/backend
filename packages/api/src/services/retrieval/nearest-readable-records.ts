/**
 * THE search by meaning over a person's own records: the records nearest to an
 * embedding that the person may read NOW (`entityReadVisibleWhere`, the entity
 * read floor) and every list shows (`listableEntityWhere`), never a deleted
 * one. The rules and every other filter are asked in the query, so the limit
 * counts only what is answered.
 *
 * Read through the vector index first. An index scan hands over a fixed number
 * of nearest rows (`hnsw.ef_search`) and the filters apply to those, so a page
 * may come back short of rows further away that match. A short page is
 * therefore read again in exact order, which no index serves and nothing
 * shortens. Works on every pgvector version.
 */
import {
  and,
  db,
  drizzleSql,
  entities,
  entityVectors,
  eq,
  isNull,
  listableEntityWhere,
  or,
  profileSlugScopeCondition,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";

export interface NearestReadableRecord {
  id: string;
  type: string;
  title: string | null;
  preview: string | null;
  createdAt: Date;
  fileUrl: string | null;
  similarity: number;
}

export async function nearestReadableRecords(args: {
  userId: string;
  embedding: number[];
  limit: number;
  /** Only records of these kinds, or wearing these roles. */
  kinds?: readonly string[];
  /** A narrower ask: the space. */
  where?: SQL;
}): Promise<NearestReadableRecord[]> {
  if (args.kinds?.length === 0) return [];
  const facets = await resolveFacetVisibilityScope(args.userId, undefined);
  const ofKinds = await Promise.all(
    (args.kinds ?? []).map((kind) =>
      profileSlugScopeCondition(db, kind, facets)
    )
  );
  const vec = `[${args.embedding.join(",")}]`;
  const distance = drizzleSql<number>`${entityVectors.embedding} <=> ${vec}::vector`;
  const read = (order: SQL) =>
    db
      .select({
        id: entities.id,
        type: entities.type,
        title: entities.title,
        preview: entities.preview,
        createdAt: entities.createdAt,
        fileUrl: entityVectors.fileUrl,
        distance,
      })
      .from(entityVectors)
      .innerJoin(entities, eq(entities.id, entityVectors.entityId))
      .where(
        and(
          eq(entityVectors.userId, args.userId),
          isNull(entities.deletedAt),
          entityReadVisibleWhere(args.userId),
          listableEntityWhere(),
          or(...ofKinds),
          args.where
        )
      )
      .orderBy(order)
      .limit(args.limit);

  let rows = await read(distance);
  if (rows.length < args.limit)
    rows = await read(drizzleSql`(${distance}) + 0`);
  return rows.map(({ distance: d, ...row }) => ({
    ...row,
    similarity: 1 - Number(d),
  }));
}
