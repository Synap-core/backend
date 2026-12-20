/**
 * ONE LISTEN with a retry and a heartbeat, shared by every push listener
 * (outbox-owed-listener.ts, job-arrival.ts): the pollers-vs-push plan's seam.
 *
 * A NOTIFY sent while no LISTEN is up is lost, and postgres.js can drop a
 * LISTEN without saying so. So: a failed first LISTEN is retried by the
 * heartbeat; the heartbeat NOTIFYs a ping on the channel every `heartbeatMs`
 * and, when the previous ping never came back (or there is no handle), logs
 * loudly and LISTENs again; `onListen` runs on every (re)LISTEN so the caller
 * can recover what the gap lost. The callers' own floor (a sweeper, a slow
 * poll) stays under all of it.
 */
import { sql as pgSql } from "@synap/database";

/**
 * The slice of postgres.js `sql` a listener needs (PGlite is adapted to it in
 * tests): the same seam as the api's `NotifySource`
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

/** Heartbeat payload; a listener never sees it. */
export const LISTENER_PING = "__listener_ping__";

interface Log {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface NotifyListenerOptions {
  channel: string;
  source: NotifySource;
  onNotify: (payload: string) => void;
  /** Every (re)LISTEN: a NOTIFY in the gap before it was lost. */
  onListen: () => void;
  heartbeatMs?: number;
  log: Log;
}

export async function listenWithHeartbeat(
  opts: NotifyListenerOptions
): Promise<{ stop: () => Promise<void> }> {
  const { channel, source, log } = opts;
  let stopped = false;
  let pingOutstanding = false;
  let handle: { unlisten: () => Promise<void> } | null = null;

  const listen = async () => {
    try {
      handle = await source.listen(
        channel,
        (payload) => {
          if (payload === LISTENER_PING) {
            pingOutstanding = false;
            return;
          }
          opts.onNotify(payload);
        },
        () => {
          log.info({ channel }, "LISTEN established");
          opts.onListen();
        }
      );
    } catch (err) {
      handle = null;
      log.error({ err, channel }, "LISTEN failed; will retry at the heartbeat");
    }
  };

  await listen();

  const heartbeat = setInterval(() => {
    void (async () => {
      if (stopped) return;
      if (pingOutstanding || !handle) {
        log.warn({ channel }, "heartbeat lost; re-listening");
        await handle?.unlisten().catch(() => undefined);
        handle = null;
        pingOutstanding = false;
        await listen();
      }
      pingOutstanding = true;
      try {
        await source.notify(channel, LISTENER_PING);
      } catch (err) {
        log.warn({ err, channel }, "heartbeat notify failed");
      }
    })();
  }, opts.heartbeatMs ?? 60_000);
  heartbeat.unref?.();

  return {
    stop: async () => {
      stopped = true;
      clearInterval(heartbeat);
      await handle?.unlisten().catch(() => undefined);
    },
  };
}
