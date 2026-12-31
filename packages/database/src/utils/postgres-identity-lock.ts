/**
 * The identity lock over Postgres advisory locks, so it holds across the api
 * and worker processes. Each locked section keeps one connection for the lock
 * while its queries use others, so few run at once: the rest wait here, not on
 * a connection.
 */
import { withAdvisoryLocks } from "../advisory-lock.js";
import type { IdentityLockRunner } from "./identity-lock.js";

const MAX_AT_ONCE = 8;
let running = 0;
const waiting: Array<() => void> = [];

export const postgresIdentityLock: IdentityLockRunner = async (keys, fn) => {
  if (running >= MAX_AT_ONCE) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running++;
  }
  try {
    return await withAdvisoryLocks("synap:identity", keys, fn);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
};
