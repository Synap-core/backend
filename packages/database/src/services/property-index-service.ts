/**
 * Property Index Service
 *
 * `entity_property_index` is a projection of `entities.properties`, NOT the
 * source of truth, and the DATABASE keeps it (migration 0479): an AFTER
 * INSERT / UPDATE trigger on `entities` calls `synap_index_entity(id)` in the
 * same statement, so every writer (the repository, a conversion, a raw-SQL
 * calendar sync) keeps it, read-after-write sees the record, and a concurrent
 * update cannot leave an older value (the entity row lock serializes them).
 * No code writes the index (the guard `property-index-one-writer`).
 *
 * This file keeps the RULE in TypeScript for the readers that must agree with
 * the writer (`PropertyMergingService` decides whether a filter may trust the
 * index): `isIndexedProperty` mirrors `synap_property_is_indexed`, pinned
 * equal by `property-index-trigger.pglite.test.ts`.
 */

import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import type { TemporalRole } from "../utils/temporal-role.js";

/**
 * Properties indexed by NAME: list filters and identity dedup read them
 * through `entity_property_index`. Mirrored in `synap_property_is_indexed`
 * (migration 0479), the rule the database writes by.
 *   - `email`, `discord-handle`: identity dedup — scalar → value_text,
 *     `(property_def_id, value_text)` index.
 *   - `aliases` is intentionally NOT here. It's an array; rather than invent a
 *     multi-value index scheme, dedup gates match it via JSONB containment on
 *     the source `entities.properties->'aliases'` at query time (see
 *     entity-resolution.ts). The writer would route an array to
 *     `value_jsonb`, which the (property_def_id, value_text) lookup can't
 *     hit anyway.
 *
 * Dates are NOT named here any more. The hard-coded `dueDate` / `startTime` /
 * `endTime` entries were replaced by the kind's declared TEMPORAL ROLE
 * (decision 34706bfd, migration 0477): a date property is indexed when its
 * kind says it is when the record happens.
 */
export const INDEXED_PROPERTY_SLUGS: readonly string[] = [
  "title",
  "status",
  "priority",
  "assignee",
  "email",
  "discord-handle",
];

/**
 * THE rule for "this property of this kind is in `entity_property_index`",
 * as `synap_property_is_indexed` (the writer, in the database) says it, read
 * by every reader that decides whether it may trust the index for a filter
 * (`PropertyMergingService`), so the two never disagree — the reader used to
 * guess it from a `SELECT DISTINCT` over the whole index.
 */
export function isIndexedProperty(prop: {
  slug: string;
  valueType: string;
  temporalRole?: TemporalRole | null;
}): boolean {
  if (prop.temporalRole && prop.valueType === "date") return true;
  return INDEXED_PROPERTY_SLUGS.includes(prop.slug);
}

export class PropertyIndexService {
  constructor(private db: PostgresJsDatabase<typeof schema>) {}

  /**
   * Recompute an entity's index rows from its own row, through the one door
   * the trigger uses (`synap_index_entity`). For an operator rebuild of a
   * drifted index; a write never needs it.
   */
  async reindexEntity(entityId: string): Promise<void> {
    await this.db.execute(sql`SELECT synap_index_entity(${entityId}::uuid)`);
  }
}
