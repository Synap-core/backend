/**
 * One creation at a time per person and contact value. A create resolves
 * identity and then inserts; two at once would both find nothing and make two
 * records. The signal index no longer stops the second one (0611), so the
 * resolve-and-insert runs under a lock.
 *
 * The lock is registered by the process that serves (`apps/api`). Without one
 * (a script, a test) `fn` runs unlocked. The keys are held while `fn` runs;
 * when the write runs on the caller's transaction (`db`), that transaction
 * holds them until it ends, so the next one reads a committed record.
 *
 * No wait is without end. When the keys stay taken, a person's create goes on
 * without them and a job (`whenBusy: "fail"`) gets `IdentityLockBusyError`.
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

export interface IdentityLockOptions {
  /** The handle the write runs on. */
  db?: unknown;
  /** What happens when the keys stay taken. Default `proceed`. */
  whenBusy?: "proceed" | "fail";
}

export class IdentityLockBusyError extends Error {
  constructor() {
    super("Another write of this contact is still running. Try again.");
    this.name = "IdentityLockBusyError";
  }
}

export type IdentityLockRunner = <T>(
  keys: readonly string[],
  fn: () => Promise<T>,
  options: IdentityLockOptions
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
  fn: () => Promise<T>,
  options: IdentityLockOptions = {}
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
  return runner(
    keys,
    () => {
      const section = { open: true };
      return held.run(section, async () => {
        try {
          return await fn();
        } finally {
          section.open = false;
        }
      });
    },
    options
  );
}
