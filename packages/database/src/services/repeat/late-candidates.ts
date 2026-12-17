/**
 * The past-due sweep's ONE read: repeating items still open whose due date
 * has passed, that have no next item yet.
 *
 * BOUNDED AND INDEXED (rule `read-performance`): it starts from the dated
 * index `entity_property_index (property_def_id, value_ts)` (0479), on the
 * due (or start) fields of the kinds that carry a `repeat` property only, in
 * a constant window [now − REPEAT_SWEEP_LOOKBACK_DAYS, now), then joins each
 * candidate by primary key. The "no next item" probe uses the unique index
 * of 0523. Bounds are bind parameters computed here, never `now()` in SQL.
 *
 * The window is a superset in time: whether the item has fallen due (a
 * date: its DAY has ended) is the owner's zone's question, answered per item
 * by `createNextOccurrence` (THE due rule, `isPastDueIn`). An
 * item late by more than the lookback without a next item (a rule added
 * long after its date) is left to its close: the close reactor still makes
 * its next item.
 */

import { sql } from "drizzle-orm";
import { REPEAT_PROPERTY } from "@synap-core/types/repeat";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the drizzle db handle
type AnyDb = any;

/** How far back the sweep looks (the "wide" cap of the time plan). */
export const REPEAT_SWEEP_LOOKBACK_DAYS = 31;

/** Items handled per sweep tick. */
export const REPEAT_SWEEP_BATCH = 200;

/** The statement, exported so its plan can be measured and asserted. */
export function lateRepeatCandidatesSql(args: {
  from: Date;
  to: Date;
  limit: number;
}) {
  // read-guard: `entities.id::text` is the OUTER row's key used as the probe
  // value into the expression index of 0523 on next_item (a join direction,
  // not a value compared with a key): the PK index is not the one needed here.
  return sql`
    WITH due_defs AS MATERIALIZED (
      SELECT DISTINCT pp_date.property_def_id
        FROM profile_properties pp_repeat
        JOIN property_defs pd_repeat ON pd_repeat.id = pp_repeat.property_def_id
        JOIN profile_properties pp_date ON pp_date.profile_id = pp_repeat.profile_id
        JOIN property_defs pd_date ON pd_date.id = pp_date.property_def_id
       WHERE pd_repeat.slug = ${REPEAT_PROPERTY}
         AND pp_date.temporal_role IN ('due', 'start')
         AND pd_date.value_type = 'date'
    )
    SELECT entities.id
      FROM entity_property_index
      JOIN entities ON entities.id = entity_property_index.entity_id
     WHERE entity_property_index.property_def_id IN (SELECT property_def_id FROM due_defs)
       AND entity_property_index.value_ts >= ${args.from.toISOString()}::timestamptz
       AND entity_property_index.value_ts < ${args.to.toISOString()}::timestamptz
       AND entities.deleted_at IS NULL
       AND entities.properties ? ${REPEAT_PROPERTY}
       AND (entities.status_category IS NULL OR entities.status_category NOT IN ('done', 'lost'))
       AND NOT EXISTS (
         SELECT 1 FROM entities next_item
          WHERE (next_item.system_data #>> '{repeat,previousId}') = entities.id::text
            AND (next_item.system_data #>> '{repeat,previousId}') IS NOT NULL
            AND next_item.deleted_at IS NULL)
     ORDER BY entity_property_index.value_ts
     LIMIT ${args.limit}`;
}

/** Ids of the repeating items the sweep should look at, oldest due first. */
export async function listLateRepeatCandidates(
  db: AnyDb,
  now: Date = new Date()
): Promise<string[]> {
  const from = new Date(
    now.getTime() - REPEAT_SWEEP_LOOKBACK_DAYS * 86_400_000
  );
  const res = await db.execute(
    lateRepeatCandidatesSql({ from, to: now, limit: REPEAT_SWEEP_BATCH })
  );
  const rows = Array.isArray(res)
    ? res
    : ((res as { rows?: unknown[] }).rows ?? []);
  return [...new Set((rows as Array<{ id: string }>).map((r) => String(r.id)))];
}
