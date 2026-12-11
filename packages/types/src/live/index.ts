/**
 * THE coalesced refresh: how a live surface turns a stream of pod pushes into
 * cache refreshes. One primitive for every host (pod admin, app-bases,
 * browser), pure of React, TanStack and socket.io: the host passes what to
 * refresh (`fire`) and how to ask whether a read of it is in flight (`busy`).
 *
 * The shape (founder, guardrails wave, 10 Dec 2026: "one push invalidates
 * pod-wide reads at most once per window, never while a read is in flight"):
 *   - LEADING: the first push refreshes at once;
 *   - TRAILING: every push inside the window folds into ONE refresh when it
 *     closes, so the last state is never dropped;
 *   - IN FLIGHT: a refresh is never fired while `busy()` says a read of it is
 *     running. An invalidation then cancels the read and starts it again
 *     (TanStack's `cancelRefetch`), and a read slower than the window never
 *     finishes: the desktop re-read the 1.1 MB work graph 454 times in 31
 *     minutes that way (finding 4d658ace). The request is kept and looked at
 *     again one window later.
 *
 * Measured after the browser's own copy of this shape (browser 0fbfa57a):
 * 17 work-graph reads in 4.6 h on the founder's pod (10 Dec 2026), against
 * 454 in 31 min before.
 */

/** The window of a light read class (one object's reads, a list, a badge). */
export const LIVE_REFRESH_WINDOW_MS = 1_000;

/** The window of a pod-wide read (the work graph, the goals): never faster. */
export const POD_WIDE_REFRESH_WINDOW_MS = 15_000;

type SetTimer = (fn: () => void, ms: number) => unknown;
type ClearTimer = (handle: unknown) => void;

export interface CoalescedRefreshOptions {
  /** The window: at most one refresh per window. */
  windowMs: number;
  /** Is a read of what `fire` refreshes in flight? Default: never. */
  busy?: () => boolean;
  /** A window closed with nothing to fold: the refresh is idle again. */
  onIdle?: () => void;
  /** Timers (tests); `setTimeout` / `clearTimeout` otherwise. */
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
}

export interface CoalescedRefresh {
  /** A push arrived: refresh now, or fold into the window's trailing refresh. */
  request(): void;
  /** Stop: nothing fires after this. */
  dispose(): void;
}

/**
 * ONE coalesced refresh: leading + trailing over `windowMs`, held while
 * `busy()`. At most one `fire` per window; a request made during a window or
 * a read is never dropped, only folded.
 */
export function createCoalescedRefresh(
  fire: () => void,
  options: CoalescedRefreshOptions
): CoalescedRefresh {
  const { windowMs } = options;
  const busy = options.busy ?? (() => false);
  const setTimer: SetTimer =
    options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer: ClearTimer =
    options.clearTimer ??
    ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let pending = false;
  let disposed = false;

  const arm = (): void => {
    timer = setTimer(() => {
      timer = null;
      if (disposed) return;
      if (!pending) {
        options.onIdle?.();
        return;
      }
      // Still reading: keep the request and look again one window later.
      if (busy()) {
        arm();
        return;
      }
      pending = false;
      fire();
      arm();
    }, windowMs);
  };

  return {
    request() {
      if (disposed) return;
      if (timer !== null || busy()) {
        pending = true;
        if (timer === null) arm();
        return;
      }
      fire();
      arm();
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      pending = false;
    },
  };
}
