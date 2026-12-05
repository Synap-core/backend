/**
 * Collection Management Service
 * Initialize and manage Typesense collections
 */

import { getTypesenseAdminClient } from "../client.js";
import {
  entitiesCollectionSchema,
  documentsCollectionSchema,
  viewsCollectionSchema,
  channelsCollectionSchema,
  agentsCollectionSchema,
  messagesCollectionSchema,
} from "../collections/index.js";
import type {
  CollectionCreateSchema,
  CollectionFieldSchema,
} from "../types/index.js";
import { markSearchIndexMissed } from "./index-missed.js";

type LiveCollection = {
  fields?: Array<{ name: string; optional?: boolean }>;
};

/**
 * The field changes that bring a live collection up to `schema`:
 * - a field the live collection lacks is ADDED, forced optional (Typesense
 *   refuses a required field on a populated collection);
 * - a field the code declares optional that the live collection still
 *   REQUIRES is dropped and re-added optional in the same update (Typesense
 *   alters a field that way; it re-indexes the field from the stored
 *   documents). A pod-wide record lacks such a field: while it stays required
 *   the import rejects that record (finding 2d40acc3, every agent).
 * Never a drop alone, never a retype. `id` (Typesense's document key, not in
 * the retrieved field list and not alterable) and `.*` are skipped.
 */
export function planFieldReconcile(
  schema: CollectionCreateSchema,
  live: LiveCollection
): {
  fields: Array<CollectionFieldSchema | { name: string; drop: true }>;
  added: string[];
  loosened: string[];
} {
  const liveByName = new Map((live.fields ?? []).map((f) => [f.name, f]));
  const fields: Array<CollectionFieldSchema | { name: string; drop: true }> =
    [];
  const added: string[] = [];
  const loosened: string[] = [];
  for (const f of schema.fields ?? []) {
    if (f.name === ".*" || f.name === "id") continue;
    const liveField = liveByName.get(f.name);
    if (!liveField) {
      fields.push({ ...f, optional: true });
      added.push(f.name);
    } else if (f.optional === true && liveField.optional !== true) {
      fields.push({ name: f.name, drop: true }, { ...f, optional: true });
      loosened.push(f.name);
    }
  }
  return { fields, added, loosened };
}

export class CollectionService {
  private schemas = [
    entitiesCollectionSchema,
    documentsCollectionSchema,
    viewsCollectionSchema,
    channelsCollectionSchema,
    agentsCollectionSchema,
    messagesCollectionSchema,
  ];

  /**
   * Initialize all collections
   */
  async initializeCollections(): Promise<void> {
    const client = getTypesenseAdminClient();

    for (const schema of this.schemas) {
      let live: Awaited<
        ReturnType<ReturnType<typeof client.collections>["retrieve"]>
      > | null = null;
      try {
        live = await client.collections(schema.name).retrieve();
      } catch {
        live = null;
      }

      if (!live) {
        // Collection doesn't exist, create it
        try {
          await client.collections().create(schema);
          console.log(`Created collection: ${schema.name}`);
        } catch (createError) {
          console.error(
            `Failed to create collection ${schema.name}:`,
            createError
          );
          throw createError;
        }
        continue;
      }

      // Collection exists — reconcile any NEW fields the schema gained since it
      // was created. Typesense will NOT index a field the live collection has
      // never heard of, so a schema field added in code (e.g. `searchAliases`)
      // stays silently inert on an existing pod until we add it here. We only
      // ADD missing fields (forced optional so it's safe on a populated
      // collection) and LOOSEN a field the code made optional
      // (`planFieldReconcile`); we never drop or retype. A backfill of existing
      // docs still needs a reindex, but new/updated docs pick up the field
      // immediately.
      await this.reconcileNewFields(schema, live);
    }
  }

  /**
   * Bring the live collection's fields up to the schema in code: add the
   * fields it lacks, and loosen a field the code made optional that the live
   * collection still requires. Never drops a field or changes a type.
   */
  private async reconcileNewFields(
    schema: (typeof this.schemas)[number],
    live: LiveCollection
  ): Promise<void> {
    const client = getTypesenseAdminClient();
    const plan = planFieldReconcile(schema, live);
    if (plan.fields.length === 0) return;

    try {
      await client.collections(schema.name).update({ fields: plan.fields });
      console.log(
        `Reconciled collection ${schema.name}: ${[
          plan.added.length ? `added [${plan.added.join(", ")}]` : "",
          plan.loosened.length
            ? `made optional [${plan.loosened.join(", ")}]`
            : "",
        ]
          .filter(Boolean)
          .join("; ")}`
      );
    } catch (updateError) {
      // Non-fatal: a failed alter must not block startup. Log loudly so the
      // missing field (and its inert search recall) is visible in boot logs.
      console.warn(
        `Failed to reconcile fields on ${schema.name}:`,
        updateError
      );
      // A field still REQUIRED makes every reindex refuse the records that
      // lack it, for good: rebuild the collection from the code's schema and
      // mark it missed, so the catch-up reindexes it once search is ready.
      // Search on it is empty for those minutes; never refused for good.
      if (plan.loosened.length > 0) await this.recreateCollection(schema);
    }
  }

  /**
   * Drop `schema`'s collection and create it again from the code's schema,
   * then mark it missed (`searchIndexMissed`) so the catch-up refills it.
   * The last resort when a live field cannot be altered in place.
   */
  private async recreateCollection(
    schema: CollectionCreateSchema
  ): Promise<void> {
    const client = getTypesenseAdminClient();
    try {
      await client.collections(schema.name).delete();
      await client.collections().create(schema);
      console.warn(
        `Recreated collection ${schema.name} from its schema; it is reindexed by the search catch-up`
      );
    } catch (err) {
      console.error(`Failed to recreate collection ${schema.name}:`, err);
    }
    try {
      // Marked even when the rebuild failed: the reindex then records the
      // refusal (pod health reads it degraded), never a silent success.
      await markSearchIndexMissed(schema.name);
    } catch (err) {
      console.error(`Could not mark ${schema.name} for a reindex:`, err);
    }
  }

  /** The schemas this service creates, one per collection. */
  collectionSchemas(): readonly CollectionCreateSchema[] {
    return this.schemas;
  }

  /**
   * Drop all collections (use with caution!)
   */
  async dropAllCollections(): Promise<void> {
    const client = getTypesenseAdminClient();

    for (const schema of this.schemas) {
      try {
        await client.collections(schema.name).delete();
        console.log(`Dropped collection: ${schema.name}`);
      } catch (error) {
        console.warn(`Failed to drop collection ${schema.name}:`, error);
      }
    }
  }

  /**
   * Get collection stats
   */
  async getCollectionStats(): Promise<Record<string, any>> {
    const client = getTypesenseAdminClient();
    const stats: Record<string, any> = {};

    for (const schema of this.schemas) {
      try {
        const collection = await client.collections(schema.name).retrieve();
        stats[schema.name] = {
          numDocuments: collection.num_documents,
          createdAt: collection.created_at,
        };
      } catch {
        stats[schema.name] = { error: "Collection not found" };
      }
    }

    return stats;
  }
}

export const collectionService = new CollectionService();
