/**
 * "IS AN AGENT WORKING ON THIS RIGHT NOW?" — ONE rule, every surface.
 *
 * Founder decision D1 (2026-10-04): a session is working right now when an IS
 * turn is IN FLIGHT, or when ANY session activity was recorded in the last
 * `SESSION_WORKING_WINDOW_MS`. Both facts come from the pod's liveness read
 * (`live` on `focusSessions.activity` and on `focusSessions.list` rows — one
 * server function computes both), so:
 *
 *   - the Now line's live mode (`deriveRunActivity`),
 *   - the session header / hero state mark (`sessionUnitInput`),
 *   - the session list rows' mark,
 *
 * all read THIS predicate, and a header can no longer say "working" while the
 * line beside it says the last step was hours ago.
 *
 * A RUN THAT ENDED WINS (finding 6a5973e9, 16 Dec 2026): when the session's
 * newest worker run said it ended (or was replaced) and no runner of it is
 * live, the session is NOT working, whatever the activity window says: a
 * person's message after the end, or the run's own closing posts, never read
 * as an agent at work. Only a turn in flight (a responder answering now) or a
 * runner that comes back (a live row) makes it working again. How it ended is
 * `runEndResult` (delivered, blocked, no result). A fact without `runner` (an
 * older pod) keeps the D1 reading.
 *
 * Pure: the clock is a parameter. A surface that renders the answer must also
 * re-render when it FLIPS (`workingFlipInMs`) — no new data arrives when a
 * session merely goes quiet.
 */

import { WORK_CLOCK } from "../work-clock/index.js";

/**
 * How recent the newest activity must be for a session to read as working:
 * the ladder's `live` rung.
 */
export const SESSION_WORKING_WINDOW_MS = WORK_CLOCK.live;

/** The two liveness facts the rule reads. Structural — `SessionActivityLive` fits. */
export interface SessionLiveFacts {
  /** An IS turn is running in the session's room (a recorded fact). */
  turnInFlight: boolean;
  /** The newest recorded activity; null when nothing has happened yet. */
  lastAt: Date | string | null;
  /**
   * The newest AGENT evidence of work: the needs-you rule's Working clock
   * (`lastAgentWorkAt`, `needsYouAgentWorking`), which leaves out the asking
   * itself and every human act. `lastAt` does not: an agent that asks and
   * stops, or a person approving a proposal, moves it. The card's
   * `agentAtWork` reads this one. Absent = an older pod.
   */
  lastAgentWorkAt?: Date | string | null;
  /**
   * The session's worker runs (`session_runners`): is one live now, and how
   * the newest one ended. Absent = not read (an older pod): the D1 reading
   * stands. `null` = the runners read failed: nothing is claimed from it.
   */
  runner?: SessionRunnerFacts | null;
}

/** What the session's runners say, for the working rule. */
export interface SessionRunnerFacts {
  /** A runner of this session is live now (`runnerLiveSql`, the one rule). */
  live: boolean;
  /**
   * How the session's NEWEST run ended, when it did: it said `ended` (with
   * its exit code and verdict when it said them), or it was replaced (the run
   * fence). `null` = no run ended, or none ever ran.
   */
  ended: SessionRunEnd | null;
}

/** How a worker's run ended, as the pod recorded it (0497, 0510). */
export interface SessionRunEnd {
  /** When it ended; null = not recorded. */
  at: Date | string | null;
  /** `RUN_VERDICTS` (done | blocked | failed); null = it said none. */
  verdict: string | null;
  /**
   * Why, with the verdict (0537, `X-Synap-Run-Reason`): the run's own
   * one-line reason, as it wrote it. null or absent = it said none.
   */
  reason?: string | null;
  /** Its process's exit code (text, a signal name fits); null = none said. */
  exitCode: string | null;
  /**
   * The session's declared deliverables at read time: `met` = every required
   * one that is not withdrawn is done; `unmet` = one is not; `none` = none
   * declared; null = not read.
   */
  outputs: "met" | "unmet" | "none" | null;
}

/** How an ended run reads to a person: what it left behind. */
export const RUN_END_RESULTS = ["delivered", "blocked", "no_result"] as const;
export type RunEndResult = (typeof RUN_END_RESULTS)[number];
/**
 * The status key of an ended run's words (`resolveStatusLabel`, en and fr):
 * a door hands the key, the reader resolves it in its own language.
 */
export type RunEndLabelKey = `run_${RunEndResult}`;

/**
 * The session's newest run ENDED and no runner of it is live: the end it
 * recorded. `null` = a runner is live, no run ended, or the runners were not
 * (or could not be) read.
 */
export function sessionRunEnded(
  live: SessionLiveFacts | null | undefined
): SessionRunEnd | null {
  const runner = live?.runner;
  if (!runner || runner.live || !runner.ended) return null;
  return runner.ended;
}

/**
 * What an ended run left behind, in ONE order: the declared deliverables met
 * → `delivered` (they are the truth, whatever the run said); none declared
 * and the run said `done` → `delivered` (its word is all there is); the run
 * said `blocked` → `blocked`; anything else (done with a deliverable unmet,
 * failed, no verdict, replaced) → `no_result`.
 */
export function runEndResult(end: SessionRunEnd): RunEndResult {
  if (end.outputs === "met") return "delivered";
  if (end.verdict === "done" && end.outputs !== "unmet") return "delivered";
  if (end.verdict === "blocked") return "blocked";
  return "no_result";
}

function timeOf(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * THE rule. A turn in flight; else not while the newest run has ended
 * (`sessionRunEnded`); else activity no older than the window. A future
 * `lastAt` (clock skew between pod and device) counts as recent, never as
 * stale — the activity did happen.
 */
export function isSessionWorkingNow(
  live: SessionLiveFacts | null | undefined,
  now: number = Date.now()
): boolean {
  if (!live) return false;
  if (live.turnInFlight) return true;
  if (sessionRunEnded(live)) return false;
  const last = timeOf(live.lastAt);
  return last !== null && now - last <= SESSION_WORKING_WINDOW_MS;
}

/**
 * Milliseconds until the answer above flips from working to not working on
 * its own (the window lapses), or `null` when it cannot flip without new data
 * (a turn in flight, a run that ended, or already quiet). A surface schedules one re-render at
 * that instant; a poll returning identical data re-renders nothing.
 */
export function workingFlipInMs(
  live: SessionLiveFacts | null | undefined,
  now: number = Date.now()
): number | null {
  if (!live || live.turnInFlight || sessionRunEnded(live)) return null;
  const last = timeOf(live.lastAt);
  if (last === null) return null;
  const remaining = last + SESSION_WORKING_WINDOW_MS - now;
  return remaining >= 0 ? remaining + 1 : null;
}

/**
 * The session's live state in ONE word, for the doors that print it (the
 * continuation packet's `live.state`, the status read): `working` by THE rule
 * above; else `ended` when its newest run ended (`sessionRunEnded`, how:
 * `runEndResult`); else `idle`.
 */
export type SessionLiveState = "working" | "idle" | "ended";

export function sessionLiveState(
  live: SessionLiveFacts | null | undefined,
  now: number = Date.now()
): SessionLiveState {
  if (isSessionWorkingNow(live, now)) return "working";
  return sessionRunEnded(live) ? "ended" : "idle";
}

/** How the session's newest run ended, as a door prints it beside `ended`. */
export interface SessionLiveEnd {
  /** What it left behind (`runEndResult`); its words: status `run_<result>`. */
  result: RunEndResult;
  /** `RUN_VERDICTS`; null = the run said none. */
  verdict: string | null;
  /**
   * Why, with the verdict (0537): the run's own one-line reason, content as
   * it wrote it (never translated); its words: `resolveRunEndLabel`
   * ("Ended: blocked (<reason>)"). null = it said none.
   */
  reason: string | null;
  /** Its process's exit code; null = none said. */
  exitCode: string | null;
  /** When it ended (ISO); null = not recorded. */
  at: string | null;
}

/** The end `sessionLiveState` reads as `ended`; null when it is not ended. */
export function sessionLiveEnd(
  live: SessionLiveFacts | null | undefined,
  now: number = Date.now()
): SessionLiveEnd | null {
  if (sessionLiveState(live, now) !== "ended") return null;
  const end = sessionRunEnded(live)!;
  const at = timeOf(end.at);
  return {
    result: runEndResult(end),
    verdict: end.verdict,
    reason: end.reason ?? null,
    exitCode: end.exitCode,
    at: at === null ? null : new Date(at).toISOString(),
  };
}
