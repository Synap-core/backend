/**
 * THE search by meaning over a person's own records: the records nearest to an
 * embedding that the person may read NOW (`entityReadVisibleWhere`, the entity
 * read floor), never a deleted one. The rule and every other filter are asked
 * in the query, so the limit counts only what is answered.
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
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";

export async function nearestReadableRecords(args: {
  userId: string;
  embedding: number[];
  limit: number;
  /** A narrower ask: the space, the kinds. */
  where?: SQL;
}) {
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
