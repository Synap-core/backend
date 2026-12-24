/**
 * The console's needs-you reads, kept live by the pod (decision 9e1e17fb,
 * founder "ok" 7 Dec 2026): `signals.count` (the nav badge, Review's
 * "showing N of M"), `signals.list` (Review, a session's Needs you) and
 * `proposals.list` refresh when what they count changes, through realtime;
 * a 5-minute poll (`NEEDS_YOU_POLL_MS`) is the fallback. Measured before on
 * the live pod: 209 `signals.count` calls in 4 h (a 60 s poll per tab),
 * p50 ~0.6 s, 139 server-seconds.
 *
 * ONE socket per tab (`useAttentionLive`, mounted once by the admin shell) to
 * the pod's `/presence` namespace. Pod admin holds the Kratos COOKIE, not a
 * token, so every connect and reconnect asks a fresh PRESENCE ticket first
 * (`realtime.presenceTicket`: 60 s, one use; `auth` is a function, which
 * socket.io calls on each attempt). The pod admits that ticket to the
 * person's OWN `user:<id>` room only, where it emits:
 *   • `notification:new`      — a proposal or an ask arrived (the bell feed);
 *   • `focus_session:updated` — a session's owed slots or status moved;
 *   • `proposal:reviewed`     — a pod-wide proposal was decided (one with a
 *     space goes to that space's room, which this socket never joins: the
 *     poll, or the page's own act, carries those).
 * Each, and every reconnect (what happened while the socket was down), asks
 * ONE refresh of the three reads through THE coalesced refresh
 * (`@synap-core/types/live`): at most one per 10 s window
 * (`ATTENTION_REFRESH_WINDOW_MS`), leading and trailing (the
 * first push refreshes at once, a burst folds into one trailing refresh, the
 * last state is never dropped), and never while one of the three reads is in
 * flight (`busy`: an invalidation would cancel and restart it).
 *
 * A socket that cannot connect is not an error on any page: the reads keep
 * their own state and the poll carries them. A refused handshake (no ticket,
 * the pod said no) is tried again later: a full-jitter pause under a ceiling
 * of 15 s doubling to 60 s, back to the first ceiling once a connection held
 * a minute (`attentionRetryDelay`).
 *
 * The pod closes the socket itself at its max age (10 min,
 * `PRESENCE_TICKET_SOCKET_MAX_AGE_MS` in `packages/realtime`), or when its
 * session ended: socket.io does not come back after a server disconnect, so
 * this reconnects at once with a FRESH ticket. A tab signed out elsewhere
 * gets none (the ticket door needs the cookie session): it stops hearing the
 * stream within the max age, and the poll carries on. A socket the pod closes
 * again within a minute of connecting reconnects on the back-off instead, so
 * a pod that keeps closing it is never asked in a loop.
 */

import {
  LIVE_REFRESH_WINDOW_MS,
  createCoalescedRefresh,
} from "@synap-core/types/live";

/** The fallback poll of every needs-you read (was 60 s before 9e1e17fb). */
export const NEEDS_YOU_POLL_MS = 300_000;

/**
 * The fastest a burst of pushes may refresh the reads: the first push at
 * once, then at most one refresh per window. 10 s, not the 1 s of
 * `LIVE_REFRESH_WINDOW_MS`: while agents work, `focus_session:updated`
 * arrives every few seconds, and the three reads take seconds each, so a
 * 1 s window kept them running back to back in every open tab (live pod,
 * 11 Dec 2026: 1,299 `signals.count` reads in one hour, 4-5 s each, which
 * slowed every other read of the pod). A count is seen at most 10 s late.
 */
export const ATTENTION_REFRESH_WINDOW_MS = 10 * LIVE_REFRESH_WINDOW_MS;

/** What the pod emits to the person's room when a needs-you count moves. */
export const ATTENTION_EVENTS = [
  "notification:new",
  "proposal:reviewed",
  "focus_session:updated",
] as const;

/** A socket closed by the pod after this long reconnects at once; sooner, on the back-off. */
export const ATTENTION_STABLE_MS = 60_000;

/** The first retry's ceiling after a refused handshake; it doubles per attempt. */
export const ATTENTION_RETRY_BASE_MS = 15_000;
/** The highest a retry's ceiling goes (review of backend#1682: about a minute). */
export const ATTENTION_RETRY_CAP_MS = 60_000;
/** The shortest pause, so a jitter draw near zero is never a tight loop. */
export const ATTENTION_RETRY_MIN_MS = 1_000;

/** The ceiling of attempt `attempt`'s pause: 15 s doubling, at most 60 s. */
export function attentionRetryCeiling(attempt: number): number {
  return Math.min(
    ATTENTION_RETRY_CAP_MS,
    ATTENTION_RETRY_BASE_MS * 2 ** Math.max(0, attempt)
  );
}

/**
 * The pause before asking again: FULL jitter, a uniform draw under the
 * attempt's ceiling (never under 1 s), so the tabs of a pod that refused them
 * all at once (a restart, a struggling backend) come back spread over the
 * window, never in lockstep. `random` is `Math.random` outside tests.
 */
export function attentionRetryDelay(
  attempt: number,
  random: () => number = Math.random
): number {
  return Math.max(
    ATTENTION_RETRY_MIN_MS,
    Math.floor(random() * attentionRetryCeiling(attempt))
  );
}

/**
 * The slice of `trpc.useUtils()` refreshed. Every member is required: a bag
 * missing one cache must not typecheck.
 */
export interface AttentionCaches {
  signals: {
    count: { invalidate: () => Promise<void> | void };
    list: { invalidate: () => Promise<void> | void };
    /** The per-project counts on Home's project cards. */
    countByProject: { invalidate: () => Promise<void> | void };
  };
  proposals: { list: { invalidate: () => Promise<void> | void } };
}

/** The tRPC paths of the four reads (`AttentionCaches`), for the in-flight check. */
export const ATTENTION_READ_PATHS: readonly (readonly [string, string])[] = [
  ["signals", "count"],
  ["signals", "list"],
  ["signals", "countByProject"],
  ["proposals", "list"],
];

/** Refresh every needs-you read once (fire and forget: a stale cache is the honest failure). */
export function invalidateAttention(caches: AttentionCaches): void {
  void caches.signals.count.invalidate();
  void caches.signals.list.invalidate();
  void caches.signals.countByProject.invalidate();
  void caches.proposals.list.invalidate();
}

type SetTimer = (fn: () => void, ms: number) => unknown;
type ClearTimer = (handle: unknown) => void;

const defaultSetTimer: SetTimer = (fn, ms) => setTimeout(fn, ms);
const defaultClearTimer: ClearTimer = (h) =>
  clearTimeout(h as ReturnType<typeof setTimeout>);

/** What socket.io hands `auth` on each connect attempt. */
type AuthCallback = (data: Record<string, unknown>) => void;

/** The slice of a socket.io client socket this uses. */
export interface AttentionSocket {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  /** False once the pod refused the handshake: socket.io does not retry. */
  readonly active: boolean;
  connect(): unknown;
  disconnect(): unknown;
}

/** Opens the socket: `io(`${url}/presence`, { path: "/socket.io/", auth })` in the page. */
export type OpenAttentionSocket = (
  auth: (cb: AuthCallback) => void
) => AttentionSocket | Promise<AttentionSocket>;

/** `realtime.presenceTicket`'s answer, as read here. */
function readTicket(answer: unknown): { userId: string; token: string } | null {
  if (!answer || typeof answer !== "object") return null;
  const a = answer as Record<string, unknown>;
  if (
    typeof a.ticket !== "string" ||
    !a.ticket.startsWith("synap_pt_") ||
    typeof a.userId !== "string" ||
    a.userId.length === 0
  )
    return null;
  return { userId: a.userId, token: a.ticket };
}

/**
 * Another read the same socket keeps live (one socket per tab): the pushes
 * that may change it, and its OWN coalesced refresh, so a busy stream of one
 * read's events never refreshes the other's at that pace. `refresh` only
 * invalidates: a read no page has mounted does not run.
 */
export interface LiveRead {
  /** The pushes that may change this read. */
  events: readonly string[];
  /** Refresh it once (an invalidation). */
  refresh: () => void;
  /** At most one refresh per window: the first push at once, a burst folded. */
  windowMs: number;
  /** Is a read of it in flight? The refresh waits for it. */
  busy?: () => boolean;
}

/**
 * Start the live refresh; returns its stop. Pure of React and of socket.io:
 * the page passes `open` (socket.io) and `askTicket` (the tRPC mutation).
 */
export function startAttentionLive(options: {
  open: OpenAttentionSocket;
  /** `realtime.presenceTicket.mutate`. */
  askTicket(): Promise<unknown>;
  caches: AttentionCaches;
  windowMs?: number;
  /** Is one of the three reads in flight? The refresh waits for it. */
  busy?: () => boolean;
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
  /** The jitter draw (tests); `Math.random` otherwise. */
  random?: () => number;
  /** Other reads this socket keeps live, each on its own refresh. */
  also?: readonly LiveRead[];
}): () => void {
  const setTimer = options.setTimer ?? defaultSetTimer;
  const clearTimer = options.clearTimer ?? defaultClearTimer;
  const random = options.random ?? Math.random;
  const refresher = createCoalescedRefresh(
    () => invalidateAttention(options.caches),
    {
      windowMs: options.windowMs ?? ATTENTION_REFRESH_WINDOW_MS,
      busy: options.busy,
      setTimer,
      clearTimer,
    }
  );
  const others = (options.also ?? []).map((read) => ({
    events: read.events,
    refresher: createCoalescedRefresh(read.refresh, {
      windowMs: read.windowMs,
      busy: read.busy,
      setTimer,
      clearTimer,
    }),
  }));
  let gone = false;
  let socket: AttentionSocket | null = null;
  let retry: unknown = null;
  let attempt = 0;
  let connectedBefore = false;
  /** When the socket last connected (for a pod-side close). */
  let connectedAt = 0;

  /** Connect again after `wait` (one pending at a time). */
  const reconnectLater = (s: AttentionSocket, wait: number) => {
    if (gone || retry !== null) return;
    retry = setTimer(() => {
      retry = null;
      if (!gone) s.connect();
    }, wait);
  };

  const auth = (cb: AuthCallback) => {
    options.askTicket().then(
      (answer) => {
        const t = readTicket(answer);
        // No usable ticket: the pod refuses this attempt, `connect_error`
        // below decides what follows.
        cb(t ?? {});
      },
      () => cb({})
    );
  };

  const wire = (s: AttentionSocket) => {
    for (const event of ATTENTION_EVENTS) {
      s.on(event, () => {
        if (!gone) refresher.request();
      });
    }
    for (const other of others) {
      for (const event of other.events) {
        s.on(event, () => {
          if (!gone) other.refresher.request();
        });
      }
    }
    s.on("connect", () => {
      if (gone) return;
      connectedAt = Date.now();
      // A reconnect: what changed while the socket was down is unknown.
      if (connectedBefore) {
        refresher.request();
        for (const other of others) other.refresher.request();
      }
      connectedBefore = true;
    });
    s.on("disconnect", (reason: unknown) => {
      if (gone) return;
      // A connection that held is a fresh start for the back-off.
      const held = Date.now() - connectedAt >= ATTENTION_STABLE_MS;
      if (held) attempt = 0;
      // Only a close by the pod (its max age, the session ended): socket.io
      // retries every other cause by itself, and our own stop is `gone`.
      if (reason !== "io server disconnect") return;
      if (held) {
        reconnectLater(s, 0);
        return;
      }
      reconnectLater(s, attentionRetryDelay(attempt, random));
      attempt += 1;
    });
    s.on("connect_error", () => {
      // Still active: a transport failure socket.io retries by itself.
      if (gone || s.active || retry !== null) return;
      reconnectLater(s, attentionRetryDelay(attempt, random));
      attempt += 1;
    });
  };

  void Promise.resolve()
    .then(() => options.open(auth))
    .then(
      (s) => {
        if (gone) {
          s.disconnect();
          return;
        }
        socket = s;
        wire(s);
        s.connect();
      },
      () => {
        // The socket client could not load: the poll carries the reads.
      }
    );

  return () => {
    gone = true;
    refresher.dispose();
    for (const other of others) other.refresher.dispose();
    if (retry !== null) clearTimer(retry);
    retry = null;
    socket?.disconnect();
    socket = null;
  };
}
