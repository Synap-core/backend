/**
 * A repository's echo, HELD until its write's transaction commits (durable
 * events W-d2, review of #2032).
 *
 * A repository built on a caller's transaction still appends its echo
 * (`emitCompleted`, `WorkspaceMemberRepository`) through the event
 * repository it was handed, and that repository writes on its OWN pool
 * connection: the echo row committed before the transaction did, the shared
 * `eventRepository` pushed it to SSE, Socket.IO and peer sync, and a rollback
 * left peers and the log holding a write that never happened. It also took a
 * second pool connection while the transaction held one.
 *
 * `holdEchoes(target)` gives the transaction a stand-in that keeps each echo.
 * After the commit the door calls `flush()`, which appends what was held
 * through `target`, so the echo reaches the same table and hooks it always
 * reached, now after the write is real. A rollback never flushes, so
 * nothing of it is written or pushed. An echo that carries its owed fact's
 * id and time (`EchoReceipt`) is flushed BEFORE `dispatchOwed`, so the
 * delivery adopts it as the fact's ONE row.
 *
 * `afterCommit(fn)` holds other post-write effects the same way (the CP
 * project-directory nudge, `triggerCpProjectSync`).
 *
 * `flush()` never throws: the write is committed, and the durable record is
 * the owed fact, which the outbox sweeper delivers whatever happens here. A
 * failed echo is logged, as a failed pool append always was.
 */

import type { SynapEvent } from "@synap-core/core";
import type { EventRecord, EventRepository } from "./event-repository.js";

export interface HeldEchoes {
  /** Hand this to every repository built on the transaction. */
  readonly repo: EventRepository;
  /** Run `fn` after the commit, in `flush()`, after the held echoes. */
  afterCommit(fn: () => void | Promise<void>): void;
  /** After the commit only: append what was held through the target, in order, then run the held effects. Never throws. */
  flush(): Promise<void>;
}

const HELD = Symbol.for("synap.heldEchoes");

/** The held set behind a stand-in repository, or null for a real one. */
export function heldEchoesOf(repo: unknown): HeldEchoes | null {
  return (
    ((repo as { [HELD]?: HeldEchoes } | null | undefined)?.[HELD] as
      HeldEchoes | undefined) ?? null
  );
}

/**
 * Run `fn` after the commit when `eventRepo` is a held stand-in, else now
 * (a repository used outside a transaction keeps its old timing).
 */
export function runAfterCommit(
  eventRepo: unknown,
  fn: () => void | Promise<void>
): void {
  const held = heldEchoesOf(eventRepo);
  if (held) held.afterCommit(fn);
  else void fn();
}

export function holdEchoes(target: EventRepository): HeldEchoes {
  const events: SynapEvent[] = [];
  const effects: Array<() => void | Promise<void>> = [];
  let flushed = false;

  const repo = {
    async append(event: SynapEvent): Promise<EventRecord> {
      // NEGATIVE CONTROL (never merge): the echo appends at once, on the
      // target's own connection, as before the review of #2032.
      if (target) return target.append(event);
      if (flushed) {
        throw new Error(
          "holdEchoes: append after flush (the transaction is over)"
        );
      }
      // Validated at the flush, by the real append: a malformed echo is then
      // logged, never a reason to fail a write that is otherwise sound. Its
      // time is pinned now: the write happened now, not at the flush.
      const timestamp = event.timestamp ?? new Date();
      events.push({ ...event, timestamp });
      return {
        id: event.id,
        timestamp,
        subjectId: event.subjectId ?? "",
        subjectType: event.subjectType ?? "",
        eventType: event.type,
        userId: event.userId,
        data: event.data as Record<string, unknown>,
        version: 1,
        source: event.source ?? "api",
      } as EventRecord;
    },
  } as unknown as EventRepository;

  const held: HeldEchoes = {
    repo,
    afterCommit(fn) {
      effects.push(fn);
    },
    async flush() {
      if (flushed) return;
      flushed = true;
      for (const event of events) {
        try {
          await target.append(event);
        } catch (err) {
          console.error("held echo append failed after commit:", {
            eventId: event.id,
            eventType: event.type,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      for (const fn of effects) {
        try {
          await fn();
        } catch (err) {
          console.error("held after-commit effect failed:", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
  };
  Object.defineProperty(repo, HELD, { value: held });
  return held;
}
