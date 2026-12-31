/**
 * One creation at a time per person and contact value. A create resolves
 * identity and then inserts; two at once would both find nothing and make two
 * records. The signal index no longer stops the second one (0611), so the
 * resolve-and-insert runs under a lock.
 *
 * The lock is registered by the process that serves (`apps/api`). Without one
 * (a script, a test) `fn` runs unlocked.
 *
 * Does NOT cover: a caller that commits the insert later than `fn` returns
 * (an upsert inside the caller's own transaction).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  normalizeIdentitySignal,
  type IdentitySignal,
} from "../services/identity-resolution-service.js";

export type IdentityLockRunner = <T>(
  keys: readonly string[],
  fn: () => Promise<T>
) => Promise<T>;

let runner: IdentityLockRunner | undefined;
const held = new AsyncLocalStorage<true>();

export function registerIdentityLock(next: IdentityLockRunner | undefined) {
  runner = next;
}

export async function withIdentityLock<T>(
  userId: string,
  signals: readonly IdentitySignal[],
  fn: () => Promise<T>
): Promise<T> {
  // A door that calls another door already holds its values.
  if (!runner || signals.length === 0 || held.getStore()) return fn();
  const keys = [
    ...new Set(
      signals.map(
        (s) => `${userId} ${s.type} ${normalizeIdentitySignal(s.type, s.value)}`
      )
    ),
  ].sort();
  return runner(keys, () => held.run(true, fn));
}
