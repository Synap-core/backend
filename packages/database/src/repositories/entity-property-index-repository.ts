/**
 * Entity Property Index Repository
 *
 * Handles indexing entity properties for fast queries.
 * This is a projection/index, NOT the source of truth.
 */

import { eq, and } from "drizzle-orm";
import {
  entityPropertyIndex,
  type EntityPropertyIndex,
  type NewEntityPropertyIndex,
} from "../schema/entity-property-index.js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";

/**
 * A stored date value as the index holds it, or null when it is not a date.
 * Properties arrive from JSON, so a date is a STRING: handing it to the
 * `timestamp` column as-is threw in drizzle's `toISOString()` and every date
 * index write was dropped by the caller's catch. The same acceptance as the
 * SQL backfill's `synap_try_timestamptz` (0477): a leading `YYYY-MM-DD`, or a
 * `Date`.
 */
export function toIndexDate(value: unknown): Date | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) {
    return null;
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export class EntityPropertyIndexRepository {
  constructor(private db: PostgresJsDatabase<typeof schema>) {}

  /**
   * Index a property value for an entity
   */
  async index(
    entityId: string,
    propertyDefId: string,
    value: unknown,
    valueType: string
  ): Promise<EntityPropertyIndex> {
    const indexData: Partial<NewEntityPropertyIndex> = {
      entityId,
      propertyDefId,
      // Clear all value columns first
      valueText: null,
      valueNum: null,
      valueBool: null,
      valueTs: null,
      valueEntityId: null,
      valueJsonb: null,
    };

    // Set the appropriate value column based on type
    switch (valueType) {
      case "string":
        indexData.valueText = value as string;
        break;
      case "number":
        indexData.valueNum = String(value as number); // Numeric column stores as string
        break;
      case "boolean":
        indexData.valueBool = value as boolean;
        break;
      case "date":
        indexData.valueTs = toIndexDate(value);
        break;
      case "entity_id":
        // Store as both text and UUID for flexibility
        indexData.valueText = value as string;
        indexData.valueEntityId = value as string;
        break;
      case "array":
      case "object":
        indexData.valueJsonb = value as Record<string, unknown>;
        break;
      default:
        // Fallback to JSONB
        indexData.valueJsonb = value as Record<string, unknown>;
    }

    const [indexed] = await this.db
      .insert(entityPropertyIndex)
      .values(indexData as NewEntityPropertyIndex)
      .onConflictDoUpdate({
        target: [
          entityPropertyIndex.entityId,
          entityPropertyIndex.propertyDefId,
        ],
        set: indexData,
      })
      .returning();

    return indexed;
  }

  /**
   * Remove all indexed properties for an entity
   */
  async removeEntity(entityId: string): Promise<void> {
    await this.db
      .delete(entityPropertyIndex)
      .where(eq(entityPropertyIndex.entityId, entityId));
  }

  /**
   * Remove a specific property index
   */
  async remove(entityId: string, propertyDefId: string): Promise<void> {
    await this.db
      .delete(entityPropertyIndex)
      .where(
        and(
          eq(entityPropertyIndex.entityId, entityId),
          eq(entityPropertyIndex.propertyDefId, propertyDefId)
        )
      );
  }
}
