/**
 * The identity lock over Postgres advisory locks, so it holds across the api
 * and worker processes. The locks are transaction-level, taken in the given
 * order on a transaction that does nothing else: they go when it ends, however
 * the section ends. Each locked section keeps that one connection while its
 * queries use others, so few run at once: the rest wait here, not on a
 * connection.
 */
import { sql } from "../client-pg.js";
import type { IdentityLockRunner } from "./identity-lock.js";

const MAX_AT_ONCE = 8;
let running = 0;
const waiting: Array<() => void> = [];

export const postgresIdentityLock: IdentityLockRunner = async <T>(
  keys: readonly string[],
  fn: () => Promise<T>
): Promise<T> => {
  if (running >= MAX_AT_ONCE) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running++;
  }
  try {
    return (await sql.begin(async (tx) => {
      for (const key of keys) {
        await tx`SELECT pg_advisory_xact_lock(hashtext('synap:identity'), hashtext(${key}))`;
      }
      return fn();
    })) as unknown as T;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
};
