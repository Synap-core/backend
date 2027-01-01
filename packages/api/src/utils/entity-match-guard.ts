/**
 * The ONE question a write asks of a record it matched, when a personal
 * connection's records are being written (`services/event-sync/private-landing.ts`):
 *  - `own`: write on it, as always;
 *  - `held`: write nothing on it;
 *  - `none`: not a match; the item is created.
 *
 * The approval's create door (`entities.create`) matches by identity deep
 * inside a router call, so the guard travels beside the call, never in its
 * input (a client cannot send one).
 */
import { AsyncLocalStorage } from "node:async_hooks";

export type EntityMatchVerdict = "own" | "held" | "none";
export type EntityMatchGuard = (
  entityId: string
) => Promise<EntityMatchVerdict>;

const guards = new AsyncLocalStorage<EntityMatchGuard>();

/** Run `fn` with `guard` asked of every record `entities.create` matches. */
export function withEntityMatchGuard<T>(
  guard: EntityMatchGuard | undefined,
  fn: () => Promise<T>
): Promise<T> {
  return guard ? guards.run(guard, fn) : fn();
}

export function currentEntityMatchGuard(): EntityMatchGuard | undefined {
  return guards.getStore();
}

/** Thrown by the create door when its match is held: nothing was written on it. */
export class EntityMatchHeld extends Error {
  constructor(readonly entityId: string) {
    super("The record this matches is not written on.");
    this.name = "EntityMatchHeld";
  }
}

/** The held record an error carries (a router wraps what a procedure throws). */
export function heldRecordOf(err: unknown): string | null {
  for (let e: unknown = err, depth = 0; e && depth < 4; depth++) {
    if (e instanceof EntityMatchHeld) return e.entityId;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}
