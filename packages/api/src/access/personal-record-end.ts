/**
 * WHEN A LINK'S END IS A RECORD THE READER CANNOT READ. It is not there for
 * them: neither the record, nor an edge, count, activity line or live push
 * that names it, whether it is someone's own record or one in a space they are
 * not in.
 *
 * The test is the entity READ floor of the PERSON (`entityReadVisibleWhere`,
 * asked outside the request): a key's narrower grant does not hide an edge,
 * which keeps naming that end by its id alone (`relation-ends.ts`).
 */
import {
  and,
  eq,
  exists,
  inArray,
  ne,
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { QueryBuilder, type AnyPgColumn } from "drizzle-orm/pg-core";
import { db, runOutsideRequestContext, uuidFromTextSql } from "@synap/database";
import { entities, links } from "@synap/database/schema";
import { entityReadVisibleWhere } from "./entity-read-floor.js";

const qb = new QueryBuilder();

const personFloor = (userId: string) =>
  runOutsideRequestContext(() => entityReadVisibleWhere(userId));

/**
 * `recordId` does not name a record `userId` may not read. A null or unknown
 * id passes.
 */
export function noUnreadableRecord(userId: string, recordId: unknown): SQL {
  return not(
    exists(
      qb
        .select({ one: sql`1` })
        .from(entities)
        .where(
          and(
            eq(entities.id, sql`${recordId}`),
            // `IS NOT TRUE`: a floor that evaluates to NULL is not a yes.
            sql`(${personFloor(userId)}) IS NOT TRUE`
          )
        )
    )
  );
}

/**
 * The same for both ends of a `links` row, the one asked about included: the
 * links of a record the reader cannot read are answered as those of an unknown
 * id. A caller that needs them says so by reading the table itself.
 */
export function linkEndsReadable(userId: string): SQL {
  const end = (type: AnyPgColumn, id: AnyPgColumn) =>
    or(
      ne(type, "entity"),
      noUnreadableRecord(userId, uuidFromTextSql(sql`${id}`))
    )!;
  return and(end(links.fromType, links.fromId), end(links.toType, links.toId))!;
}

/**
 * Whether any of `recordIds` is a record outside `workspaceId` (in no space,
 * or in another one), so that the space's members need not all read it. THROWS.
 */
export async function anyRecordOutsideSpace(
  recordIds: readonly string[],
  workspaceId: string
): Promise<boolean> {
  if (recordIds.length === 0) return false;
  const ids = [...new Set(recordIds)];
  const rows = await db
    .select({ workspaceId: entities.workspaceId })
    .from(entities)
    .where(inArray(entities.id, ids));
  // An id with no row is not known to be in the space.
  return (
    rows.length < ids.length || rows.some((r) => r.workspaceId !== workspaceId)
  );
}
