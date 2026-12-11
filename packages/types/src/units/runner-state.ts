/**
 * RUNNER STATES — what a runner (one OS process of a client conversation
 * holding a session, `session_runners`, 0384) says it is doing, and the ONE
 * order those words take.
 *
 * The set is what a harness adapter may send (`X-Synap-Runner-State`, or
 * `_meta["live.synap/runnerState"]`; parsed by `parseRunnerState` in
 * `@synap/database`). `ended` is for a harness that knows its conversation
 * stopped: an ended runner is not live and says nothing about now.
 *
 * Every live word maps to ONE wait kind ({@link RUNNER_STATE_WAIT_KIND}), and
 * its KEY ORDER is the urgency order: the session-level fold
 * (`foldRunnerState`), the holder's rank and word (`session-holder.ts`) and the
 * needs-you rule (`classifyRunnerWait`) all read it. A word added to
 * {@link RUNNER_STATES} without a row there stops the build: before this
 * order, a new word fell through to the holder's live rule in silence.
 *
 * Pure and import-free at run time (types only).
 */
import type { WaitKind } from "./wait-kind.js";

/** Every word a runner may say, in the order clients document them. */
export const RUNNER_STATES = [
  "busy",
  "idle",
  "needs_permission",
  "needs_answer",
  "ended",
] as const;
export type RunnerState = (typeof RUNNER_STATES)[number];

/**
 * THE live window: a runner reads as LIVE while it was seen within this many
 * seconds and did not say `ended`. One number for the pod's SQL rule
 * (`runnerLiveSql`, @synap/database) and every client that re-reads a
 * runner's `lastSeenAt` (the session room model). A watcher that keeps
 * re-waiting is stamped every minute, a worker's run by its worker's
 * heartbeat every minute; one 90-second wait (the max) plus the gap before
 * the next fits inside it.
 */
export const RUNNER_LIVE_WINDOW_SECONDS = 150;

/** A word a LIVE runner says (an ended one says nothing about now). */
export type LiveRunnerState = Exclude<RunnerState, "ended">;

/**
 * THE order: each live word's wait kind, most urgent first.
 *   needs_permission → approval: a permission dialog waits at the terminal;
 *   needs_answer → answer: a question (or a plan to accept) waits at the
 *     terminal;
 *   busy → agent_work · idle → agent_stopped.
 * Both terminal waits are the person's move (`WAIT_KIND_BALL`), so a session
 * whose runner says either is in needs-you.
 */
export const RUNNER_STATE_WAIT_KIND = {
  needs_permission: "approval",
  needs_answer: "answer",
  busy: "agent_work",
  idle: "agent_stopped",
} as const satisfies Record<LiveRunnerState, WaitKind>;

/** The live words, most urgent first (the key order of {@link RUNNER_STATE_WAIT_KIND}). */
export const RUNNER_STATE_ORDER = Object.keys(
  RUNNER_STATE_WAIT_KIND
) as ReadonlyArray<LiveRunnerState>;

/** True when `value` is a word a runner may say. */
export function isRunnerState(value: unknown): value is RunnerState {
  return (
    typeof value === "string" &&
    (RUNNER_STATES as readonly string[]).includes(value)
  );
}

/** The wait kind a runner's word gives; `null` for `ended`, none or an unknown word. */
export function runnerStateWaitKind(
  state: string | null | undefined
): WaitKind | null {
  return state && Object.hasOwn(RUNNER_STATE_WAIT_KIND, state)
    ? RUNNER_STATE_WAIT_KIND[state as LiveRunnerState]
    : null;
}

/** A word's urgency rank (0 = most urgent); `ended`, none or unknown rank last. */
export function runnerStateRank(state: string | null | undefined): number {
  const i = RUNNER_STATE_ORDER.indexOf(state as LiveRunnerState);
  return i === -1 ? RUNNER_STATE_ORDER.length : i;
}

/**
 * How a worker's run ENDED, as its last call says (`X-Synap-Run-Verdict`,
 * recorded on its `session_runners` row, 0497), each with what it means.
 */
const RUN_VERDICT_ENDS = {
  done: "it finished its work",
  blocked: "it stopped on something only a person can clear",
  failed: "it broke, or ended badly without a verdict",
} as const;
export type RunVerdict = keyof typeof RUN_VERDICT_ENDS;
/**
 * Every verdict. Not a session or run STATUS set (the status-lists tripwire's
 * concern): it is what a worker's run says of itself as it ends, whatever
 * becomes of its session.
 */
export const RUN_VERDICTS = Object.keys(
  RUN_VERDICT_ENDS
) as ReadonlyArray<RunVerdict>;

/**
 * Which program launched a run's process, from the program half of its
 * `X-Synap-Runner` header (`synap-worker/<v>` → `worker`; 0497). Text on the
 * row, so a new launcher needs no migration; an unknown program records none.
 */
export const RUN_LAUNCHERS = ["worker", "waker", "bridge"] as const;
export type RunLauncher = (typeof RUN_LAUNCHERS)[number];
