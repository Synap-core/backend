/**
 * The files migration 0600 moved are the first that search indexes again.
 *
 * Search keeps its own copy of a record, with the space whose people may find
 * it, and the full reindex takes as long as the pod is large. So each file the
 * migration marked (`system_data.leftSpace`) is written again by itself, first:
 * taken out, then put back as it is now, for its owner. What is done is noted on
 * the file (`leftSpace.search`). At the jobs boot (which does not wait for it),
 * and again on every tick of the bulk-index cron, until no file is left. One pass
 * ends after {@link PASS_MS}, or after {@link FAILS_IN_A_ROW} failures: a write
 * that hangs takes some 20 s to fail.
 *
 * If search answers and a file is still not written {@link LATE_AFTER_MS} after
 * it moved, the pod's health says so and tells who runs the pod
 * (`services/pod-health`, @synap/api, through {@link lateClosedFiles}). While
 * search is down, its own alert says so.
 */
import { createLogger } from "@synap-core/core";
import { and, db, drizzleSql, entities, eq } from "@synap/database";
import { checkSearchReadiness, indexingService } from "@synap/search";

const logger = createLogger({ module: "closed-files-in-search" });

const LATE_AFTER_MS = 15 * 60 * 1000;
export const PASS_MS = 60 * 1000;
export const FAILS_IN_A_ROW = 3;

let running = false;

/** The files 0600 marked and search has not written again: only files are marked. */
const waiting = and(
  drizzleSql`${entities.systemData} #>> '{leftSpace,by}' = '0600'`,
  drizzleSql`${entities.systemData} #> '{leftSpace,search}' IS NULL`
);

/** How many of them moved more than {@link LATE_AFTER_MS} ago. */
export async function lateClosedFiles(): Promise<number> {
  const before = new Date(Date.now() - LATE_AFTER_MS).toISOString();
  const [row] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(entities)
    .where(
      and(
        waiting,
        drizzleSql`(${entities.systemData} #>> '{leftSpace,at}')::timestamptz < ${before}::timestamptz`
      )
    );
  return row?.n ?? 0;
}

/** Never throws. `left` is how many files are not written again yet. */
export async function closeFilesInSearch(): Promise<{
  closed: number;
  left: number;
}> {
  let closed = 0;
  let left = 0;
  // The boot's pass may still be at it when the first tick comes.
  if (running) return { closed, left };
  running = true;
  try {
    const files = await db
      .select({ id: entities.id, deletedAt: entities.deletedAt })
      .from(entities)
      .where(waiting)
      // A few that always fail never stand in front of the others.
      .orderBy(drizzleSql`random()`);
    left = files.length;
    // `unknown`: this pod has no search engine, so no copy to close.
    if (left === 0 || (await checkSearchReadiness()).status !== "ready")
      return { closed, left };

    const end = Date.now() + PASS_MS;
    let failed = 0;
    for (const { id, deletedAt } of files) {
      if (failed === FAILS_IN_A_ROW || Date.now() >= end) break;
      try {
        // Out first. The index does not throw when it REFUSES a document, it
        // logs. This way a refused file is only missing for its owner until the
        // reindex.
        const operations = deletedAt
          ? (["delete"] as const)
          : (["delete", "upsert"] as const);
        for (const operation of operations)
          await indexingService.indexNow({
            collection: "entities",
            operation,
            documentId: id,
            timestamp: Date.now(),
          });
        await db
          .update(entities)
          .set({
            systemData: drizzleSql`jsonb_set(${entities.systemData}, '{leftSpace,search}', to_jsonb(now()))`,
            // Not an edit of the file.
            updatedAt: drizzleSql`${entities.updatedAt}`,
          })
          .where(eq(entities.id, id));
        closed += 1;
        left -= 1;
        failed = 0;
      } catch (err) {
        failed += 1;
        logger.warn({ err, id }, "a closed file is still in search: next tick");
      }
    }
    if (closed > 0)
      logger.info(
        { closed, left },
        "closed files are out of the space's search"
      );
  } catch (err) {
    logger.error(
      { err, left },
      "closed files in search: not settled, next tick"
    );
  } finally {
    running = false;
  }
  return { closed, left };
}
