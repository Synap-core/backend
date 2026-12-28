/**
 * A worker's write and the facts it owes, in one transaction.
 *
 * What the repositories announce on their own (their `events` row, a role
 * attach) waits for the commit, so a rollback says nothing. After it, those go
 * out first: a row appended under an owed fact's id is the one the delivery
 * adopts. Nothing here throws once the write is committed, so a retry never
 * repeats a write because its delivery failed: what is still owed belongs to
 * the outbox sweeper.
 */
import { db, holdNoticesUntilCommit } from "@synap/database";
import { dispatchOwed, type OwedEvent } from "@synap/events";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "owed-write" });

/** A transaction of the one database. */
export type WorkerTx = Parameters<Parameters<(typeof db)["transaction"]>[0]>[0];

/** The same transaction, for the repositories that take the database handle. */
export const asDb = (tx: WorkerTx): typeof db => tx as unknown as typeof db;

export async function commitOwedWrite<T>(
  write: (tx: WorkerTx) => Promise<{ result: T; owed: OwedEvent[] }>
): Promise<T> {
  const {
    result: { result, owed },
    release,
  } = await holdNoticesUntilCommit(() => db.transaction(write));
  try {
    await release();
  } catch (err) {
    logger.warn({ err }, "a held notice failed after its write committed");
  }
  await dispatchOwed(owed);
  return result;
}
