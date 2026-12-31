/**
 * WHEN A LINK'S END IS SOMEONE'S OWN RECORD. A record in no space that the
 * reader may not read is not there for them: neither the record, nor an edge,
 * count, activity line or live push that names it. A record in a space keeps
 * the edge rules it had (its id on an edge the reader reads, nothing else).
 *
 * The test is the entity READ floor itself (`entityReadVisibleWhere`), so a
 * pod-wide record that is shared (a role, filed for a space, a project) stays
 * linked for the people it is shared with.
 */
import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  not,
  sql,
  type SQL,
} from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { db } from "@synap/database";
import { entities } from "@synap/database/schema";
import { entityReadVisibleWhere } from "./entity-read-floor.js";

const qb = new QueryBuilder();

/**
 * `recordId` does not name a record in no space that `userId` may not read.
 * A null or unknown id passes.
 */
export function noUnreadablePersonalRecord(
  userId: string,
  recordId: unknown
): SQL {
  return not(
    exists(
      qb
        .select({ one: sql`1` })
        .from(entities)
        .where(
          and(
            eq(entities.id, sql`${recordId}`),
            isNull(entities.workspaceId),
            // `IS NOT TRUE`: a floor that evaluates to NULL is not a yes.
            sql`(${entityReadVisibleWhere(userId)}) IS NOT TRUE`
          )
        )
    )
  );
}

/**
 * The same test for ids already read: those among `recordIds` that are records
 * in no space `userId` may not read. THROWS when the read fails.
 */
export async function readUnreadablePersonalRecordIds(
  userId: string,
  recordIds: readonly string[]
): Promise<Set<string>> {
  const ids = [...new Set(recordIds)];
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        inArray(entities.id, ids),
        isNull(entities.workspaceId),
        sql`(${entityReadVisibleWhere(userId)}) IS NOT TRUE`
      )
    );
  return new Set(rows.map((r) => r.id));
}

/** Those among `recordIds` that are records in no space. THROWS. */
export async function readSpacelessRecordIds(
  recordIds: readonly string[]
): Promise<string[]> {
  const ids = [...new Set(recordIds)];
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(inArray(entities.id, ids), isNull(entities.workspaceId)));
  return rows.map((r) => r.id);
}
