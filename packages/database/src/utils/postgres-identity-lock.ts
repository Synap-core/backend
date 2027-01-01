/**
 * The identity lock over Postgres advisory locks, so it holds across the api
 * and worker processes. The locks are transaction-level, taken in the given
 * order.
 *
 * A write on the caller's transaction takes them on that transaction, which
 * holds them until it ends. Any other write takes them on a transaction that
 * does nothing else: each such section keeps that one connection while its
 * queries use others, so few run at once and the rest wait here, not on a
 * connection.
 *
 * Keys are tried, never waited on inside Postgres: a wait that ran out there
 * would abort the caller's transaction.
 */
import { createLogger } from "@synap-core/core";
import { is, sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import { db } from "../client-pg.js";
import {
  IdentityLockBusyError,
  type IdentityLockOptions,
  type IdentityLockRunner,
} from "./identity-lock.js";

const logger = createLogger({ module: "identity-lock" });

const MAX_AT_ONCE = 8;
const WAIT_MS = 10_000;

interface Executor {
  execute(query: ReturnType<typeof sql>): PromiseLike<unknown>;
}

let running = 0;
const waiting: Array<() => void> = [];

/** A place among the sections that hold a connection, or none by `deadline`. */
function takePlace(deadline: number): Promise<boolean> {
  if (running < MAX_AT_ONCE) {
    running++;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(
      () => {
        waiting.splice(waiting.indexOf(wake), 1);
        resolve(false);
      },
      Math.max(0, deadline - Date.now())
    );
    waiting.push(wake);
  });
}

/** Hand the place to the next one waiting, else free it. */
function freePlace() {
  const next = waiting.shift();
  if (next) next();
  else running--;
}

async function takeKeys(
  executor: Executor,
  keys: readonly string[],
  deadline: number
): Promise<boolean> {
  for (const key of keys) {
    for (let pause = 10; ; pause = Math.min(pause * 2, 200)) {
      const result = await executor.execute(
        sql`SELECT pg_try_advisory_xact_lock(hashtext('synap:identity'), hashtext(${key})) AS got`
      );
      const rows = (
        Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
      ) as Array<{ got: boolean }>;
      if (rows[0]?.got) break;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return true;
}

/** The keys stayed taken: a job fails, a person's create goes on. */
function busy<T>(
  options: IdentityLockOptions,
  keys: readonly string[],
  fn: () => Promise<T>
): Promise<T> {
  if (options.whenBusy === "fail") throw new IdentityLockBusyError();
  // The keys name contact values: only their number is logged.
  logger.warn(
    { keys: keys.length },
    "Contact lock still taken: this write goes on without it"
  );
  return fn();
}

export function postgresIdentityLockWaiting(
  waitMs: number
): IdentityLockRunner {
  return async <T>(
    keys: readonly string[],
    fn: () => Promise<T>,
    options: IdentityLockOptions
  ): Promise<T> => {
    const deadline = Date.now() + waitMs;
    if (is(options.db, PgTransaction)) {
      const taken = await takeKeys(
        options.db as unknown as Executor,
        keys,
        deadline
      );
      return taken ? fn() : busy(options, keys, fn);
    }
    if (!(await takePlace(deadline))) return busy(options, keys, fn);
    let section: Promise<T> | undefined;
    try {
      await db.transaction(async (tx) => {
        if (await takeKeys(tx as unknown as Executor, keys, deadline)) {
          section = fn();
          await section;
        }
      });
    } catch (err) {
      if (!section) throw err;
      // The section's own failure passes on. Once it succeeds its write is
      // saved, whatever became of the lock's transaction.
      await section;
      logger.warn(
        { err },
        "The contact lock's transaction did not end cleanly"
      );
    } finally {
      freePlace();
    }
    return section ?? busy(options, keys, fn);
  };
}

export const postgresIdentityLock = postgresIdentityLockWaiting(WAIT_MS);
