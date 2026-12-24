/**
 * What a HOLD RESUME owes after the move (status-flow W4) — the follow-ups the
 * api's own doors run after the same move, which the resume job in
 * @synap/jobs cannot import (`@synap/api` depends on it). apps/api registers
 * this into the job's slot at boot (`registerHoldResumeFollowUp`):
 *  - a goal: its judgement notices refresh, as `applyTrackStatus` does;
 *  - a session resumed from `stale`: its stale playbook runs go back to
 *    running, as `reviveStaleSession` does;
 *  - a session whose step waited on tools: the step is checked again
 *    (`recheckStageTools`, the stage runner);
 *
 * A session whose hold ASKED to wake on its resume (`hold.wake`) is woken by
 * its hold's wake Wait (`wake_session`, bound with the pause in
 * `bindHoldWaits`), never from here: this follow-up runs after the resume
 * commits, at most once, and a crash in between lost the wake.
 * {@link holdWakeInput} is what that Wait tells the agent: why it resumed and
 * what it waited on; a hold on a dev fact says WHICH fact ended it
 * (`holdEndedNote`): a merge or a close in one line; a red run with its page,
 * and where it broke (failing job, step, log tail) fenced as untrusted data.
 */
import type { RecordedHold } from "@synap-core/types/lifecycle";
import { holdEndedNote, type HoldEnded } from "@synap-core/types";
import { refreshGoalJudgements } from "../tracks/goal-review-notice.js";
import { reviveStaleRuns } from "../focus-sessions/revive-stale-session.js";
import type { WakeSessionHolderInput } from "../focus-sessions/wake-session-holder.js";

export async function holdResumeFollowUp(resumed: {
  subjectType: string;
  subjectId: string;
  from: string;
}): Promise<void> {
  if (resumed.subjectType === "track") {
    await refreshGoalJudgements(resumed.subjectId);
  } else if (
    resumed.subjectType === "focus_session" &&
    resumed.from === "stale"
  ) {
    await reviveStaleRuns(resumed.subjectId);
  }
  // A session whose step waited on tools (its install request was answered):
  // the step is checked again (`recheckStageTools`, never throws).
  if (resumed.subjectType === "focus_session") {
    const { recheckStageTools } = await import("../playbooks/stage-runner.js");
    await recheckStageTools(resumed.subjectId);
  }
}

/** What the pauser said it waited on, as one line of data for the woken agent. */
function waitedOnLine(
  hold: Pick<RecordedHold, "on" | "ref" | "reason" | "until">
): string | null {
  const parts = [
    `waited on: ${hold.on}${hold.ref ? ` (${hold.ref})` : ""}`,
    hold.until && "moves" in hold.until
      ? `until: ${hold.until.moves}${hold.until.to ? ` reaches ${hold.until.to}` : ""}`
      : hold.until && "date" in hold.until
        ? `until: ${hold.until.date}`
        : null,
    hold.reason ? `why: ${hold.reason}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join("\n") : null;
}

/**
 * What a hold's wake tells the session's holder (`wakeSessionHolder`'s
 * input): the pod's line (it resumed, why, and what ended a dev hold), what
 * the pauser said it waited on, and a failed run's log as fenced evidence.
 * One resume of one pause is one operation: `idempotencyKey` is the hold
 * Wait's (`hold-resume-wake:<transition that recorded the hold>`).
 */
export function holdWakeInput(p: {
  sessionId: string;
  hold: Pick<RecordedHold, "on" | "ref" | "reason" | "until">;
  idempotencyKey: string;
  /** Why it resumed, as the resume move recorded it (what moved). */
  reason: string | null;
  ended?: HoldEnded | null;
}): WakeSessionHolderInput {
  // What ended a dev hold: the pod's line, and the failed run's log as data.
  const note = p.ended ? holdEndedNote(p.ended) : null;
  return {
    sessionId: p.sessionId,
    reason: [
      `This session resumed. ${p.reason?.trim() || "What it waited on is over."}`,
      note?.line,
    ]
      .filter(Boolean)
      .join(" "),
    context: waitedOnLine(p.hold),
    ...(note?.untrusted
      ? {
          evidence: {
            text: note.untrusted,
            source: "the failed run log",
          },
        }
      : {}),
    idempotencyKey: p.idempotencyKey,
  };
}
