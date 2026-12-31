/**
 * One creation at a time per person and contact value. A create resolves
 * identity and then inserts; two at once would both find nothing and make two
 * records. The signal index no longer stops the second one (0611), so the
 * resolve-and-insert runs under a lock.
 *
 * The lock is registered by the process that serves (`apps/api`). Without one
 * (a script, a test) `fn` runs unlocked. It is held while `fn` runs.
 *
 * One section per async chain: a door reached from inside a locked section
 * runs in it, takes no key and waits for no place, so a section can never wait
 * for itself.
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
/** The section this async chain runs in; closed once it ends. */
const held = new AsyncLocalStorage<{ open: boolean }>();

export function registerIdentityLock(next: IdentityLockRunner | undefined) {
  runner = next;
}

export async function withIdentityLock<T>(
  userId: string,
  signals: readonly IdentitySignal[],
  fn: () => Promise<T>
): Promise<T> {
  // A door that calls another door is already in a section. Work started there
  // and still running after it ended is in none.
  if (!runner || signals.length === 0 || held.getStore()?.open) return fn();
  const keys = [
    ...new Set(
      signals.map(
        (s) => `${userId} ${s.type} ${normalizeIdentitySignal(s.type, s.value)}`
      )
    ),
  ].sort();
  return runner(keys, () => {
    const section = { open: true };
    return held.run(section, async () => {
      try {
        return await fn();
      } finally {
        section.open = false;
      }
    });
  });
}
