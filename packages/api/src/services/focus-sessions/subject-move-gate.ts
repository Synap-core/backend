/**
 * A STATUS MOVE GOES THROUGH THE STAGE GATE IT WOULD WALK (finding 8f2dee79).
 *
 * With a subject, the step IS the subject's status: moving the thing moves
 * every open session about it (process-sync's follow). Before this module the
 * status door wrote the status FIRST and the follow then entered the gated
 * stage, filing its gate AFTER the fact: the gate held the session, never the
 * thing. Live (8 Nov 2026, session 03a2bf4f, "Win a deal"): an agent moved a
 * deal draft → proposed; the move landed, the check gate of the skipped stage
 * "Write proposal" was never asked, and the human gate of "Send proposal" was
 * filed only once the status was already "proposed". `update_session
 * currentStage` refuses the very same skip.
 *
 * So an AGENT's move (the status door's `actor.kind === "agent"`) on a thing
 * that is the subject of an open session following a playbook is, for each
 * session the follow would move, checked BEFORE anything is written:
 *
 *  1. The SAME refusal as a stage advance (`refuseAgentGateBypass`, the floor
 *     the two agent session doors run): a move that would skip a gated stage,
 *     leave a stage that awaits a named approval, or move a run held at its
 *     gate is refused, and nothing is changed.
 *     So is one that finishes the thing over a step an agent skipped, whose
 *     required check has not passed (`finishProof`), wherever the run stands.
 *     A check left unproven in a step the run went through is said on the
 *     person's request instead (`unproven`).
 *  2. A move into a status owned by a HUMAN- or CHECK-gated stage is routed as
 *     the stage advance itself (`advanceSessionStage`, the one door): the
 *     session enters the stage and its gate runs as for any advance.
 *       - human gate: the run pauses and the gate proposal is filed; the status
 *         is NOT written. Approving the gate writes it (the stage-gate
 *         executor's `writeStageSubjectStatus`, as the approver).
 *       - check gate that passes: the stage stands, and the status door goes on
 *         with the move it was asked for (governed as before).
 *       - check gate that holds: the status is not written; the run pauses or
 *         returns to the stage's `onFail`, exactly as the advance does.
 *     The advance runs with `skipSubjectWrite`: the status door that called it
 *     owns the subject's write (it either makes it, or the gate's pass does).
 *  3. Anything else (an ungated stage, an `awaits` stage being entered, a
 *     backward move, a status no stage owns) is not this module's business:
 *     the move lands and the session follows it, as before.
 *
 * NOT routed, and why (decided from the code, stated so it can be overridden):
 *  - a PERSON's move (`human`): a person moving their own thing is the person
 *    deciding. That is how the gate floor treats a person's session advance
 *    (`gate-bypass-floor.ts`: "Deliberately AGENT-only") and how the follow
 *    treats a person's edit (`process-sync.ts`: "A person's own edit is their
 *    decision and is followed as written").
 *  - `system` (server code), an approved replay (governance already decided:
 *    the gate executor's own write comes back through the door this way or as
 *    the approver) and a session BIRTH move (its writer runs the session's
 *    own lifecycle and seeds the first stage, which is never gated on entry).
 */

import {
  db,
  focusSessions,
  and,
  eq,
  inArray,
  isNotNull,
} from "@synap/database";
import {
  resolveStageGate,
  stageForSubjectStatus,
  type PlaybookStage,
} from "@synap/playbooks";
import { loadSessionProcess } from "@synap/jobs/utils/session-process.js";
import { IN_FLIGHT_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { finishProof, refuseAgentGateBypass } from "./gate-bypass-floor.js";
import {
  advanceSessionStage,
  type StageAdvanceSession,
} from "./advance-stage.js";

/** What another person's run lets out: that it is there, nothing of it. */
const FOREIGN_UNPROVEN = "Another run about this record has unproven checks.";
const FOREIGN_REFUSAL =
  "Another person's run about this record does not allow it yet. Nothing was changed. A person can make this move by hand.";

/** The open session row the plan reads, and the advance needs. */
interface FollowingSession extends StageAdvanceSession {
  userId: string;
  status: string;
  metadata: unknown;
}

/** One session whose follow would ENTER a human- or check-gated stage. */
export interface GatedStageEntry {
  session: FollowingSession;
  stage: PlaybookStage;
}

export type SubjectMoveGatePlan =
  | { kind: "none"; unproven?: string }
  | { kind: "refused"; sessionId: string; reason: string }
  | { kind: "enter"; entries: GatedStageEntry[]; unproven?: string };

/**
 * READ ONLY: what the stage gates of the open sessions about this thing say
 * about moving its `property` to `to`. Writes nothing; the caller decides,
 * then calls {@link enterGatedStages} for an `enter` plan.
 */
export async function planSubjectMoveGates(input: {
  entityId: string;
  /** The ROLE whose status moves (a facet move), or null for the kind's. */
  role: string | null;
  property: string;
  to: string;
  /** Who moves it (an agent's person). Only their own runs are quoted. */
  userId: string;
}): Promise<SubjectMoveGatePlan> {
  const sessions: FollowingSession[] = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      status: focusSessions.status,
      metadata: focusSessions.metadata,
      currentStage: focusSessions.currentStage,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
      channelId: focusSessions.channelId,
      playbookId: focusSessions.playbookId,
      subjectEntityId: focusSessions.subjectEntityId,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.subjectEntityId, input.entityId),
        inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
        isNotNull(focusSessions.playbookId)
      )
    );

  const entries: GatedStageEntry[] = [];
  const notes = new Set<string>();
  for (const session of sessions) {
    const proc = await loadSessionProcess({
      sessionId: session.id,
      playbookId: session.playbookId,
    });
    // Exactly the sessions process-sync's follow would move for this move.
    if (!proc?.statusProperty || proc.statusProperty !== input.property)
      continue;
    if (input.role && proc.profileSlug && proc.profileSlug !== input.role)
      continue;
    // Where the follow would land the run (D2): the stage `to` enters, or the
    // one after the stage whose approved work reaches `to` — so an agent
    // reaching a status passes through the NEXT stage's gate.
    const toStage = stageForSubjectStatus(proc.stages, input.to);
    if (!toStage) continue;
    const keys = proc.stages.map((s) => s?.key);
    const from =
      session.currentStage === null ? -1 : keys.indexOf(session.currentStage);
    const proof = await finishProof(session, { toStatus: input.to });
    // Every open run about the thing is asked, another person's too: theirs is
    // private (its owner's and roster's), so its steps and checks are never
    // quoted, neither to this agent nor on this person's request.
    const own = session.userId === input.userId;
    if (proof.note) notes.add(own ? proof.note : FOREIGN_UNPROVEN);
    // The run already stands there, or past it: no step is entered, so no
    // gate is asked. A step skipped on the way there still is.
    if (keys.indexOf(toStage) <= from && proof.refusal) {
      return {
        kind: "refused",
        sessionId: session.id,
        reason: `${input.property} was not moved to "${input.to}". ${own ? proof.refusal : FOREIGN_REFUSAL}`,
      };
    }
    if (toStage === session.currentStage) continue;
    // A backward move is followed back, never gated (gates guard entry).
    if (session.currentStage !== null && keys.indexOf(toStage) < from) continue;

    const refusal =
      (await refuseAgentGateBypass({ session, toStage })) ?? proof.refusal;
    if (refusal) {
      return {
        kind: "refused",
        sessionId: session.id,
        reason: own
          ? `Moving ${input.property} to "${input.to}" moves a session about this thing to stage "${stageName(proc.stages, toStage)}". ${refusal}`
          : `${input.property} was not moved to "${input.to}". ${FOREIGN_REFUSAL}`,
      };
    }
    const stage = proc.stages.find((s) => s?.key === toStage);
    const gate = resolveStageGate(stage);
    if (stage && gate && gate.kind !== "awaits") {
      entries.push({ session, stage });
    }
  }
  const unproven = notes.size > 0 ? { unproven: [...notes].join(" ") } : {};
  return entries.length > 0
    ? { kind: "enter", entries, ...unproven }
    : { kind: "none", ...unproven };
}

export type GatedStageOutcome =
  | {
      kind: "gate_filed";
      sessionId: string;
      stageKey: string;
      proposalId: string;
      proposalType: string;
    }
  | { kind: "held"; sessionId: string; reason: string }
  | { kind: "passed" };

/**
 * Enter each gated stage through THE advance door (the subject's write stays
 * with the caller: `skipSubjectWrite`). The first human gate filed or check
 * held is what the move answers; a check that passes lets the move go on.
 */
export async function enterGatedStages(input: {
  entries: GatedStageEntry[];
  property: string;
  to: string;
  agentUserId: string | null;
}): Promise<GatedStageOutcome> {
  let filed: GatedStageOutcome | null = null;
  let held: GatedStageOutcome | null = null;
  for (const { session, stage } of input.entries) {
    const res = await advanceSessionStage({
      session,
      toStage: stage.key,
      // The session owner reviews the gate, as for every advance.
      userId: session.userId,
      agentUserId: input.agentUserId,
      stageWrite: "door",
      skipSubjectWrite: true,
    });
    if (res.proposalId && res.proposalType) {
      filed ??= {
        kind: "gate_filed",
        sessionId: session.id,
        stageKey: stage.key,
        proposalId: res.proposalId,
        proposalType: res.proposalType,
      };
    } else if (res.check && !res.check.passed) {
      const name = stage.name ?? stage.key;
      const then = res.onFail
        ? ` The session went back to stage "${res.onFail.toStage}".`
        : " The session waits until the check passes.";
      // A check whose AI judge could not run did not FAIL: it holds, and its
      // reason says why and how the owner moves it on. Calling it "did not
      // pass" told the agent the work was judged wanting when nothing was
      // judged at all.
      const verdict =
        res.check.notJudged && res.check.reason
          ? `whose check holds: ${res.check.reason}`
          : `whose check did not pass (${res.check.failing.join(", ")}).`;
      held ??= {
        kind: "held",
        sessionId: session.id,
        reason: `Moving ${input.property} to "${input.to}" enters stage "${name}", ${verdict} The status was not moved.${then}`,
      };
    }
  }
  return filed ?? held ?? { kind: "passed" };
}

function stageName(stages: readonly PlaybookStage[], key: string): string {
  const stage = stages.find((s) => s?.key === key);
  return stage?.name ?? key;
}
