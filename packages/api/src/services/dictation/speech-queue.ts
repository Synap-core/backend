/**
 * The line in front of the pod's own speech engine. The engine writes down ONE
 * clip at a time and answers 503 `busy` to a second (`pod-engine-client.ts`),
 * so a second dictation, or a double press, used to fail at once. This
 * process now keeps the clips in line instead, in two lanes:
 *
 *   instant  a person is waiting (dictation). The default.
 *   pack     stored media (a meeting's long recordings, `transcribeStoredMedia`):
 *            nobody is watching, so it may wait for minutes.
 *
 * One job runs at a time per process (the engine's single slot). When it
 * ends, the next job is an `instant` one if any waits, else the OLDEST `pack`
 * one; equals keep first-in-first-out. A running job is never interrupted, so
 * a short dictation waits at most for the clip already running, never for the
 * whole pack behind it.
 *
 * A waiting job is bounded: past its lane's wait, or when its lane is full, it
 * is turned away (`ran: false`) and the caller answers `engine_busy`, exactly
 * as the engine's own busy answer. The engine may still answer busy (another
 * process, a caller outside this line): that stays the caller's fallback.
 *
 * In memory, per process: the pod runs one API process beside one engine. A
 * restart drops the line, and every waiter's request dies with it.
 */

export type SpeechLane = "instant" | "pack";

/**
 * How long a job may wait for its turn. Instant: a person is looking at a
 * microphone, and one clip already running is bounded by
 * `POD_TRANSCRIBE_TIMEOUT_MS` (60 s) yet usually lasts a few seconds, so a few
 * seconds of patience covers a double press without a spinner that never ends;
 * past it the cloud fallback (or a clear "busy") serves better. Pack: nobody
 * waits on it, and several clips of a pack may be ahead, so it gets minutes.
 */
export const SPEECH_WAIT_MS: Record<SpeechLane, number> = {
  instant: 4_000,
  pack: 5 * 60_000,
};

/**
 * How many jobs may wait per lane (the running one is not counted). Instant is
 * small: more than a handful of dictations queued at once is not one person's
 * double press, and each would wait its whole bound for nothing. Pack is
 * larger: a long meeting is many clips handed over together.
 */
export const SPEECH_QUEUE_DEPTH: Record<SpeechLane, number> = {
  instant: 4,
  pack: 32,
};

/**
 * How many jobs ONE caller may have waiting per lane, when the caller names
 * itself (`run`'s `caller`: the transcribe door passes the person). The deep
 * lane is shared with the pod's own stored media, so one person sending clips
 * fills only a few of its places; their next clip is turned away as busy.
 */
export const SPEECH_CALLER_DEPTH: Record<SpeechLane, number> = {
  instant: 4,
  pack: 4,
};

export type LaneResult<T> = { ran: true; value: T } | { ran: false };

interface Waiter {
  caller?: string;
  start: () => void;
  expire: () => void;
}

export interface SpeechQueueLimits {
  waitMs: Record<SpeechLane, number>;
  depth: Record<SpeechLane, number>;
  /** Per caller that names itself; absent = no per-caller bound. */
  callerDepth?: Record<SpeechLane, number>;
}

export function createSpeechQueue(
  limits: SpeechQueueLimits = {
    waitMs: SPEECH_WAIT_MS,
    depth: SPEECH_QUEUE_DEPTH,
    callerDepth: SPEECH_CALLER_DEPTH,
  }
) {
  const waiting: Record<SpeechLane, Waiter[]> = { instant: [], pack: [] };
  let running = false;

  /** Hand the slot to the next job: instant first, else the oldest pack. */
  function next(): void {
    const waiter = waiting.instant.shift() ?? waiting.pack.shift();
    if (!waiter) {
      running = false;
      return;
    }
    waiter.start(); // the slot stays taken: `running` remains true
  }

  /**
   * Run `job` when the engine's slot is free. `ran: false` = turned away
   * (lane full, the caller's own share of it full, or waited past its bound).
   * A thrown job releases the slot and rethrows. A cancelled wait rejects
   * with the signal's reason.
   */
  async function run<T>(
    lane: SpeechLane,
    job: () => Promise<T>,
    options: { signal?: AbortSignal; caller?: string } = {}
  ): Promise<LaneResult<T>> {
    const { signal, caller } = options;
    signal?.throwIfAborted();

    if (running) {
      if (waiting[lane].length >= limits.depth[lane]) return { ran: false };
      const callerDepth = limits.callerDepth?.[lane];
      if (
        caller !== undefined &&
        callerDepth !== undefined &&
        waiting[lane].filter((w) => w.caller === caller).length >= callerDepth
      )
        return { ran: false };
      const turn = await new Promise<"go" | "expired">((resolve, reject) => {
        const waiter: Waiter = {
          caller,
          start: () => {
            cleanup();
            resolve("go");
          },
          expire: () => {
            cleanup();
            resolve("expired");
          },
        };
        const timer = setTimeout(() => {
          remove();
          waiter.expire();
        }, limits.waitMs[lane]);
        const onAbort = () => {
          remove();
          cleanup();
          reject(signal?.reason);
        };
        function remove() {
          const i = waiting[lane].indexOf(waiter);
          if (i >= 0) waiting[lane].splice(i, 1);
        }
        function cleanup() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        waiting[lane].push(waiter);
      });
      if (turn === "expired") return { ran: false };
    } else {
      running = true;
    }

    try {
      return { ran: true, value: await job() };
    } finally {
      next();
    }
  }

  return {
    run,
    /** For tests and diagnostics: who is in line, and is the slot taken. */
    snapshot: () => ({
      running,
      instant: waiting.instant.length,
      pack: waiting.pack.length,
    }),
  };
}

/** The process's one line, matching the engine's one slot. */
export const podSpeechQueue = createSpeechQueue();
