/**
 * Re-enqueue `entity-embedding` jobs: one per live entity with no row in
 * `entity_vectors` (or, with `all`, one per live entity), through the
 * canonical pg-boss queue, the same one door the per-entity CRUD reactors
 * use. The worker owns text building, the IS call and the upsert.
 *
 * Recovery tool: a failed pg-boss job exhausts its retries and never
 * self-heals, and an entity written while the queue was not started never got
 * a job at all (the fal bookmark backfill, finding 838195e4). Re-running this
 * re-enqueues exactly the entities left vector-less.
 *
 * The caller starts the queue (`startBoss`) before and stops it after:
 * a pg-boss that was never started fails every send ("Cannot destructure
 * property 'rows'"). Used by `scripts/index-existing-entities.ts` (a checkout)
 * and `@synap/api`'s `enqueue-entity-embeddings-cli.ts` (the pod image).
 */

import { and, db, entities, entityVectors, eq, isNull } from "@synap/database";
import { getBoss } from "@synap/events";

export const ENTITY_EMBEDDING_QUEUE = "entity-embedding";
/** Same per-entity debounce as the CRUD reactors: a run that overlaps live
 *  traffic cannot double-enqueue the same row. */
export const ENTITY_EMBEDDING_SINGLETON_SECONDS = 30;

type Send = (
  name: string,
  data: { entityId: string; userId: string },
  options: { singletonKey: string; singletonSeconds: number }
) => Promise<unknown>;

export interface EnqueueEntityEmbeddingsOptions {
  /** Every live entity, not only the vector-less ones. */
  all?: boolean;
  /** Called every 200 sends. */
  onProgress?: (enqueued: number, total: number) => void;
  /** The queue send; defaults to the started pg-boss singleton. */
  send?: Send;
}

export interface EnqueueEntityEmbeddingsResult {
  found: number;
  enqueued: number;
}

export async function enqueueEntityEmbeddings(
  options: EnqueueEntityEmbeddingsOptions = {}
): Promise<EnqueueEntityEmbeddingsResult> {
  const live = isNull(entities.deletedAt);
  const rows = await db
    .select({ id: entities.id, userId: entities.userId })
    .from(entities)
    .leftJoin(entityVectors, eq(entityVectors.entityId, entities.id))
    .where(options.all ? live : and(live, isNull(entityVectors.entityId)));

  const send: Send =
    options.send ??
    ((name, data, sendOptions) => getBoss().send(name, data, sendOptions));

  let enqueued = 0;
  for (const row of rows) {
    await send(
      ENTITY_EMBEDDING_QUEUE,
      { entityId: row.id, userId: row.userId },
      {
        singletonKey: `${ENTITY_EMBEDDING_QUEUE}:${row.id}`,
        singletonSeconds: ENTITY_EMBEDDING_SINGLETON_SECONDS,
      }
    );
    enqueued++;
    if (enqueued % 200 === 0) options.onProgress?.(enqueued, rows.length);
  }
  return { found: rows.length, enqueued };
}
