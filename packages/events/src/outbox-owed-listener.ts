/**
 * Outbox owed listener — the ONE push dispatcher of owed facts (pollers-vs-push
 * plan b14ac588, step 5, decision D2).
 *
 * Migration 0553 puts an AFTER INSERT statement trigger on `event_outbox` that
 * NOTIFYs `event_outbox_owed` (empty payload, sent at COMMIT, folded to one per
 * transaction). This module LISTENs on it and drains the rows owed and never
 * yet tried (`dispatchFreshOwedEvents`), so a fact owed inside a SQL statement
 * (`transitionProposal` and its ~161 call sites) is delivered right after its
 * transaction commits instead of waiting for the sweeper's grace and clock.
 *
 * Safe beside the other deliverers: the delivery is `dispatchOwed`'s, whose
 * claim (a lease, taken in one UPDATE) lets exactly one of an inline dispatch,
 * this listener (on any instance) and the sweeper deliver a row. Coalesced:
 * notifies inside `debounceMs` become one drain; a notify during a drain
 * schedules exactly one more. Bounded: `batchSize` rows per read, a round that delivered
 * anything drains again (the next row of a subject becomes listable only
 * once the one before it is delivered).
 *
 * The sweeper stays the safety net: a NOTIFY sent while no LISTEN was up is
 * lost, so every (re)LISTEN drains once (the wake-all of the api's session-changed-
 * listener, utils/session-changed-listener.ts, whose seam this reuses), and the heartbeat re-establishes a LISTEN postgres.js dropped.
 */
import { createLogger } from "@synap-core/core";
import { windowMs } from "@synap-core/types/time";
import { dispatchFreshOwedEvents } from "./owed-events.js";
import {
  listenWithHeartbeat,
  postgresSource,
  type NotifySource,
} from "./notify-listener.js";

// The seam lives in notify-listener.ts; re-exported for its existing readers.
export { postgresSource, type NotifySource };

const logger = createLogger({ module: "outbox-owed-listener" });

/** The NOTIFY channel migration 0553's trigger writes to. */
export const OUTBOX_OWED_CHANNEL = "event_outbox_owed";

/** A drain's ceiling: rounds of full batches in one run, so one drain never monopolises. */
const MAX_ROUNDS = 20;

export interface OutboxOwedListenerOptions {
  source?: NotifySource;
  /** Notifies within this window become one drain. */
  debounceMs?: number;
  heartbeatMs?: number;
  /** Rows per read. */
  batchSize?: number;
  /** The drain; default `dispatchFreshOwedEvents`. */
  drain?: (limit: number) => Promise<{
    listed: number;
    delivered: number;
    /** ms until a row too young to list comes of age (re-armed on it). */
    ripensInMs?: number | null;
  }>;
}

export async function startOutboxOwedListener(
  opts: OutboxOwedListenerOptions = {}
): Promise<{ stop: () => Promise<void>; drainNow: () => Promise<void> }> {
  const source = opts.source ?? postgresSource;
  const debounceMs = opts.debounceMs ?? windowMs("notifyDebounce");
  const batchSize = opts.batchSize ?? 50;
  const drainFn = opts.drain ?? dispatchFreshOwedEvents;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let rerun = false;
  /** Set by a drain that left a too-young row: when to look again. */
  let retryIn: number | null = null;

  const runDrain = async (): Promise<void> => {
    retryIn = null;
    for (let round = 0; round < MAX_ROUNDS && !stopped; round++) {
      let delivered = 0;
      try {
        const out = await drainFn(batchSize);
        delivered = out.delivered;
        // A row younger than the age floor (the door's inline dispatch gets
        // that head start) is ours once it comes of age: wake for it, never
        // leave it to the sweeper.
        if (delivered === 0 && out.ripensInMs != null) {
          retryIn = out.ripensInMs + debounceMs;
        }
      } catch (err) {
        // Never throws: what stays owed is the sweeper's.
        logger.warn({ err }, "outbox owed drain failed — left for the sweeper");
        return;
      }
      // The list only holds rows whose subject turn has come: a transaction
      // owing x then y on ONE subject lists x first, and y only after x is
      // delivered. So go on while a round delivered anything, not only while
      // the batch was full.
      if (delivered === 0) return;
    }
    // A backlog beyond the rounds: continue on the next turn, not never.
    schedule();
  };

  const start = (): Promise<void> => {
    running = (async () => {
      try {
        await runDrain();
      } finally {
        running = null;
        if (rerun && !stopped) {
          rerun = false;
          schedule();
        } else if (retryIn != null && !stopped) {
          schedule(retryIn);
        }
      }
    })();
    return running;
  };

  function schedule(delayMs = debounceMs): void {
    if (stopped) return;
    if (running) {
      rerun = true;
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void start();
    }, delayMs);
  }

  const listener = await listenWithHeartbeat({
    channel: OUTBOX_OWED_CHANNEL,
    source,
    heartbeatMs: opts.heartbeatMs,
    log: logger,
    onNotify: () => schedule(),
    // A NOTIFY sent while no LISTEN was up is lost: one drain recovers
    // whatever was owed in that gap (the sweeper is the floor under it).
    onListen: () => schedule(),
  });

  return {
    drainNow: async () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await (running ?? start());
    },
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      await running;
      await listener.stop();
    },
  };
}
