/**
 * Computed fields (0620) — the heal job.
 *
 * Most computed values are kept in the write itself (a record's own fields)
 * or at its commit (the records a write points at). What is left waits in
 * `derived_recompute` for this job: every record of a kind whose field just
 * BECAME computed (an update of a template: never recomputed inside the
 * update's transaction), a term counted until a date that is now reached (a
 * holdback released), and a recompute that failed (retried with backoff).
 * Each run works due rows in batches until none is left or the run's cap.
 */

import { db, healDerivedFields } from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "derived-fields-heal" });

export const DERIVED_FIELDS_HEAL_QUEUE = "derived-fields-heal";
/** Every minute: a released holdback leaves the balance within a minute. */
export const DERIVED_FIELDS_HEAL_CRON = "* * * * *";
const BATCH = 500;
const MAX_BATCHES_PER_RUN = 20;

export async function handleDerivedFieldsHeal(): Promise<number> {
  let total = 0;
  try {
    for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
      const n = await healDerivedFields(db, BATCH);
      total += n;
      if (n < BATCH) break;
    }
    if (total > 0) logger.info({ recomputed: total }, "Computed fields healed");
    return total;
  } catch (error) {
    logger.error({ error, recomputed: total }, "Computed fields heal failed");
    throw error;
  }
}
