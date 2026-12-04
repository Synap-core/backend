/**
 * Property Index Service
 *
 * Manages the entity_property_index table for fast queries.
 * This is a projection/index, NOT the source of truth.
 */

import {
  EntityPropertyIndexRepository,
  toIndexDate,
} from "../repositories/entity-property-index-repository.js";
import { ProfileResolutionService } from "./profile-resolution-service.js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import type { TemporalRole } from "../utils/temporal-role.js";

/**
 * Properties indexed by NAME: list filters and identity dedup read them
 * through `entity_property_index`.
 *   - `email`, `discord-handle`: identity dedup — scalar → value_text,
 *     `(property_def_id, value_text)` index.
 *   - `aliases` is intentionally NOT here. It's an array; rather than invent a
 *     multi-value index scheme, dedup gates match it via JSONB containment on
 *     the source `entities.properties->'aliases'` at query time (see
 *     entity-resolution.ts). `EntityPropertyIndexRepository.index()` would
 *     route an array to `value_jsonb`, which the (property_def_id, value_text)
 *     lookup can't hit anyway.
 *
 * Dates are NOT named here any more. The hard-coded `dueDate` / `startTime` /
 * `endTime` entries were replaced by the kind's declared TEMPORAL ROLE
 * (decision 34706bfd, migration 0474): a date property is indexed when its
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
 * THE rule for "this property of this kind is in `entity_property_index`".
 * One derivation, read by the writer (`indexEntityProperties`) and by every
 * reader that decides whether it may trust the index for a filter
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
  private indexRepo: EntityPropertyIndexRepository;
  private profileResolution: ProfileResolutionService;

  constructor(db: PostgresJsDatabase<typeof schema>) {
    this.indexRepo = new EntityPropertyIndexRepository(db);
    this.profileResolution = new ProfileResolutionService(db);
  }

  /**
   * Index the properties `isIndexedProperty` names for an entity.
   *
   * The index is a projection used for fast querying. When `workspaceId` is
   * supplied, it covers both "base" props and that workspace's overlay props.
   * Entity reads filter the same way, so the index stays coherent.
   */
  async indexEntityProperties(
    entityId: string,
    properties: Record<string, unknown>,
    profileId: string,
    workspaceId?: string | null
  ): Promise<void> {
    // Get effective properties to know which ones to index
    const effectiveProperties =
      await this.profileResolution.getEffectiveProperties(
        profileId,
        workspaceId
      );

    for (const prop of effectiveProperties) {
      if (!isIndexedProperty(prop)) continue;

      const value = properties[prop.slug];
      if (value === undefined || value === null) continue;
      // A date property holding something that is not a date has no index row.
      if (prop.valueType === "date" && !toIndexDate(value)) continue;

      try {
        await this.indexRepo.index(entityId, prop.id, value, prop.valueType);
      } catch (error) {
        // Log but don't fail - indexing is optional
        console.warn(
          `Failed to index property ${prop.slug} for entity ${entityId}:`,
          error
        );
      }
    }
  }

  /**
   * Remove all indexed properties for an entity
   */
  async removeEntityIndex(entityId: string): Promise<void> {
    await this.indexRepo.removeEntity(entityId);
  }

  /**
   * Reindex an entity (useful for backfills / property updates).
   *
   * `workspaceId` should be the lens through which the write is happening
   * — i.e. the calling workspace — so overlay props are indexed alongside
   * base props for that workspace.
   */
  async reindexEntity(
    entityId: string,
    properties: Record<string, unknown>,
    profileId: string,
    workspaceId?: string | null
  ): Promise<void> {
    // Remove existing index
    await this.removeEntityIndex(entityId);
    // Reindex through the workspace lens
    await this.indexEntityProperties(
      entityId,
      properties,
      profileId,
      workspaceId
    );
  }
}
