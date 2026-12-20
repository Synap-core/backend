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
import { sql as pgSql } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { dispatchFreshOwedEvents } from "./owed-events.js";

const logger = createLogger({ module: "outbox-owed-listener" });

/** The NOTIFY channel migration 0553's trigger writes to. */
export const OUTBOX_OWED_CHANNEL = "event_outbox_owed";

/** Heartbeat payload (the trigger only ever sends an empty one). */
const PING = "__listener_ping__";

/** A drain's ceiling: rounds of full batches in one run, so one drain never monopolises. */
const MAX_ROUNDS = 20;

/**
 * The slice of postgres.js `sql` the listener needs (PGlite is adapted to it
 * in tests): the same seam as the api's `NotifySource`
 * (utils/session-changed-listener.ts), restated because @synap/events cannot
 * import @synap/api.
 */
export interface NotifySource {
  listen(
    channel: string,
    onNotify: (payload: string) => void,
    onListen?: () => void
  ): Promise<{ unlisten: () => Promise<void> }>;
  notify(channel: string, payload: string): Promise<void>;
}

export const postgresSource: NotifySource = {
  listen: (channel, onNotify, onListen) =>
    pgSql.listen(channel, onNotify, onListen),
  notify: async (channel, payload) => {
    await pgSql`SELECT pg_notify(${channel}, ${payload})`;
  },
};

export interface OutboxOwedListenerOptions {
  source?: NotifySource;
  /** Notifies within this window become one drain. */
  debounceMs?: number;
  heartbeatMs?: number;
  /** Rows per read. */
  batchSize?: number;
  /** The drain; default `dispatchFreshOwedEvents`. */
  drain?: (limit: number) => Promise<{ listed: number; delivered: number }>;
}

export async function startOutboxOwedListener(
  opts: OutboxOwedListenerOptions = {}
): Promise<{ stop: () => Promise<void>; drainNow: () => Promise<void> }> {
  const source = opts.source ?? postgresSource;
  const debounceMs = opts.debounceMs ?? 50;
  const batchSize = opts.batchSize ?? 50;
  const drainFn = opts.drain ?? dispatchFreshOwedEvents;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let rerun = false;
  let pingOutstanding = false;
  let handle: { unlisten: () => Promise<void> } | null = null;

  const runDrain = async (): Promise<void> => {
    for (let round = 0; round < MAX_ROUNDS && !stopped; round++) {
      let delivered = 0;
      try {
        ({ delivered } = await drainFn(batchSize));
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
        }
      }
    })();
    return running;
  };

  function schedule(): void {
    if (stopped) return;
    if (running) {
      rerun = true;
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void start();
    }, debounceMs);
  }

  const onNotify = (payload: string) => {
    if (payload === PING) {
      pingOutstanding = false;
      return;
    }
    schedule();
  };

  const listen = async () => {
    try {
      handle = await source.listen(OUTBOX_OWED_CHANNEL, onNotify, () => {
        // A NOTIFY sent while no LISTEN was up is lost: one drain recovers
        // whatever was owed in that gap (the sweeper is the floor under it).
        logger.info({ channel: OUTBOX_OWED_CHANNEL }, "LISTEN established");
        schedule();
      });
    } catch (err) {
      handle = null;
      logger.warn({ err }, "event_outbox_owed: LISTEN failed; will retry");
    }
  };

  await listen();

  const heartbeat = setInterval(() => {
    void (async () => {
      if (stopped) return;
      if (pingOutstanding || !handle) {
        logger.warn("event_outbox_owed: heartbeat lost; re-listening");
        await handle?.unlisten().catch(() => undefined);
        handle = null;
        await listen();
      }
      pingOutstanding = true;
      try {
        await source.notify(OUTBOX_OWED_CHANNEL, PING);
      } catch (err) {
        logger.warn({ err }, "event_outbox_owed: heartbeat notify failed");
      }
    })();
  }, opts.heartbeatMs ?? 60_000);
  heartbeat.unref?.();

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
      clearInterval(heartbeat);
      if (timer) clearTimeout(timer);
      await running;
      await handle?.unlisten().catch(() => undefined);
    },
  };
}
