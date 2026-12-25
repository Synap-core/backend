/**
 * THE AGENT FLOOR on a stage gate — an agent may propose and may reject, it can
 * never approve. A stage declaring a gate holds the run until a person (human
 * gate) or the left stage's criteria (check gate) let it through; this floor
 * stops an AGENT's session update from walking around that hold.
 *
 * `focus_session.update` auto-approves for agents (`DEFAULT_AUTO_APPROVE`), and
 * the gate itself is a PAUSE applied after the stage write
 * (services/playbooks/stage-gate.ts). Nothing re-checked a held gate on the
 * NEXT write, so before this floor the same agent could
 *   - resume a gate-held session (`status: "active"`) or advance it while held;
 *   - jump over a gated stage: `applyStageGate` resolves only the stage being
 *     ENTERED, so `discover → ship` never saw `build`'s gate.
 *
 * Run by the two agent doors — the MCP `updateFocusSession` service and the
 * Hub `PATCH /focus-sessions/:id` — BEFORE their membrane and their write, so
 * the refusal goes back to the caller that tried it and nothing is stored or
 * proposed. Approval stays the one way out: the gate's executor
 * (`focus_session/playbook.stage_gate`) or a passing check
 * (`resumeCheckGateIfMet`).
 *
 * Deliberately AGENT-only (the doors call it when `agentUserId` is set). The
 * human tRPC door is unchanged: a person moving their own session is the
 * person deciding, and the gate's approval is still the door the clients show.
 * A bare (unattributed) key on the Hub stays on the human path, as everywhere
 * else in the membrane (`shouldRejectUnattributedWrite`).
 *
 * An `awaits` gate (a dev plan/deploy approval) never holds on entry — the
 * agent enters the stage and files the named proposal there, and the approval
 * executor moves the run on (`stageAfterDevGate`). So for an agent, LEAVING
 * such a stage forward is the bypass, as is jumping over it; and the legacy
 * stamps that executor once wrote when no stage named the gate
 * (`DEV_GATE_LEGACY_STAGES`; since W6 it records the approval and leaves the
 * stage) are never an agent's to set.
 *
 * A CHECK gate the move would certainly hold on is refused here too, before
 * anything is written (db6a5e17): a required criterion of the stage being
 * left that has no grade and that the gate cannot grade itself (an evidence
 * check with no evidence posted, a person's grade). Before, the stage was
 * written, the check paused the run and its `onFail` sent it back. The rule
 * "unmeasured is never passed" stays: the move waits for the grade, and a
 * criterion graded FAIL still holds through the gate as before.
 *
 * FINISHING THE RECORD (a `done` status: an invoice Paid, a question Answered)
 * needs the required checks of the steps an agent SKIPPED. The gate reads only
 * the step left, so "Send" → "Paid" opened Paid without ever asking "Awaiting
 * payment" for the payment. One rule ({@link finishProof}), whichever way in:
 * entering a step that is the done status, or whose approved work reaches it
 * (`onApproved`); passing the gate after that step; setting the record's status
 * itself (`subject-move-gate.ts`).
 *
 * Skipped is what the run's own history says (`stage_history`): a step an
 * agent's move went over and that was never entered, several small jumps
 * included. Not skipped: a step a person moved the run over, and the steps
 * before the one the run was born at.
 *
 * A step the run WENT THROUGH with a check that has not passed does not hold
 * the move (lead, 25 Dec 2026): some checks can never pass (an
 * invoice of a client with no contract), and the person decides. Their request
 * says which check is unproven, and the close still names it.
 *
 * Free, on purpose: any other forward jump, a step whose own status is `lost`
 * (dropping a thing skips its work), a record already at that status.
 * One move the pod makes by itself IS asked, as the agent's: an output
 * delivered over a skipped step's check no longer files the finish
 * (`reach-stage-status-effect.ts`), and a later grade does not retry it. The
 * finish is then asked for by the agent, or made by the person.
 */

import {
  readCriteria,
  resolveStageGate,
  stageOnApproved,
  subjectStatusOwner,
  type PlaybookStage,
  type SessionCriterion,
} from "@synap/playbooks";
import {
  db,
  focusSessions,
  eq,
  readSessionStageHistory,
  resolveStatusMoveTarget,
  type SessionStageHistoryEntry,
} from "@synap/database";
import { CHECK_GATE_METADATA_KEY } from "@synap-core/types/focus-sessions";
import { findLifecycleOption } from "@synap-core/types/lifecycle";
import { loadSessionProcess } from "@synap/jobs/utils/session-process.js";
import { readSubjectProfile } from "@synap/jobs/utils/subject-profile.js";
import { DEV_GATE_LEGACY_STAGES } from "../proposals/dev-approval.js";
import { pendingStageGate } from "./follow-playbook.js";
import { isTerminalSessionStatus } from "./session-statuses.js";

export interface GateBypassFloorInput {
  /** The session row as loaded BEFORE the write. */
  session: {
    id: string;
    status: string | null;
    currentStage: string | null;
    playbookId: string | null;
    metadata: unknown;
  };
  /** The status the write asks for, if any. */
  toStatus?: string;
  /** The stage the write asks for, if any. */
  toStage?: string;
}

/**
 * The refusal reason, or `null` when the write may proceed. Never writes.
 */
export async function refuseAgentGateBypass(
  input: GateBypassFloorInput
): Promise<string | null> {
  const { session, toStatus, toStage } = input;
  const movesStage =
    toStage !== undefined && toStage !== (session.currentStage ?? null);

  // HELD: a paused session with an open gate (the gate's own markers —
  // `pendingStageGate` reads both). Pausing again is a no-op and closing goes
  // through the close door's own governance; anything else resumes it.
  if (session.status === "paused") {
    const held = await pendingStageGate(session);
    if (held) {
      const resumes =
        toStatus !== undefined &&
        toStatus !== "paused" &&
        !isTerminalSessionStatus(toStatus);
      if (resumes || movesStage) {
        if (held === "human") {
          return "A stage gate on this session is waiting for a person's approval — an agent cannot resume or advance it. Nothing was changed. The run resumes when the gate proposal is approved.";
        }
        // The gate's own words for its hold (`metadata.checkGate.reason`):
        // when the AI judge could not run, they say so and how the owner
        // moves it on, instead of reading as a check the work failed.
        const reason = checkGateReason(session.metadata);
        return reason
          ? `A stage check on this session holds — an agent cannot resume or advance it. Nothing was changed. ${reason}`
          : "A stage check on this session has not passed yet — an agent cannot resume or advance it. Nothing was changed. The run resumes when the left stage's required criteria pass.";
      }
    }
  }

  if (!movesStage) return null;
  if ((Object.values(DEV_GATE_LEGACY_STAGES) as string[]).includes(toStage!)) {
    return `"${toStage}" is the stamp a person's dev approval once wrote — an agent cannot set it. Nothing was changed. File the approval and wait for the person to approve it.`;
  }
  const { leaving, skipped } = await gatedStagesPassed(session, toStage!);
  if (leaving) {
    const gate = resolveStageGate(leaving);
    const type = gate?.kind === "awaits" ? gate.proposalType : "its approval";
    return `Stage "${leaving.name ?? leaving.key}" waits for ${type} — its approval moves the run on, an agent cannot. Nothing was changed.`;
  }
  if (skipped.length > 0) {
    const names = skipped.map((s) => `"${s.name ?? s.key}"`).join(", ");
    return `Moving to "${toStage}" would skip the gated stage ${names}. Nothing was changed. Advance into it first — its gate decides whether the run goes on.`;
  }
  return (
    (await finishProof(session, { toStage: toStage! })).refusal ??
    (await ungradedEntryCheck(session, toStage!))
  );
}

/** The reason a check gate recorded for its hold, when it recorded one. */
function checkGateReason(metadata: unknown): string | null {
  const record = (metadata as Record<string, unknown> | null)?.[
    CHECK_GATE_METADATA_KEY
  ];
  const reason = (record as { reason?: unknown } | null)?.reason;
  return typeof reason === "string" && reason.trim() ? reason.trim() : null;
}

/**
 * The refusal when `toStage`'s CHECK gate would hold only for want of a
 * grade the gate cannot give (header), naming what to grade; else null.
 */
async function ungradedEntryCheck(
  session: GateBypassFloorInput["session"],
  toStage: string
): Promise<string | null> {
  const fromStage = session.currentStage ?? null;
  if (!fromStage) return null;
  const proc = await loadSessionProcess({
    sessionId: session.id,
    playbookId: session.playbookId,
  });
  const entered = proc?.stages.find((s) => s?.key === toStage);
  if (resolveStageGate(entered)?.kind !== "check") return null;
  const [row] = await db
    .select({ userId: focusSessions.userId, criteria: focusSessions.criteria })
    .from(focusSessions)
    .where(eq(focusSessions.id, session.id))
    .limit(1);
  if (!row) return null;
  const left = readCriteria(row.criteria).filter(
    (c) =>
      c.stageKey === fromStage &&
      c.required !== false &&
      (c.check.kind === "evidence" || c.check.kind === "human")
  );
  if (left.length === 0) return null;
  const graded = await verdictsOf(session.id, row);
  const ungraded = left.filter((c) => !graded.has(c.key));
  if (ungraded.length === 0) return null;
  const what = ungraded.map(howToGrade).join(", ");
  const name = entered?.name ?? toStage;
  return `Stage "${name}" checks "${fromStage}" on entry, and ${ungraded.length === 1 ? "this criterion has" : "these criteria have"} no grade yet: ${what}. Nothing was changed. Grade ${ungraded.length === 1 ? "it" : "them"}, then move again.`;
}

/** The current verdict per criterion of a session. */
async function verdictsOf(
  sessionId: string,
  row: { userId: string; criteria: unknown }
): Promise<Map<string, string>> {
  const { listSessionEvaluations, summarizeEvaluations } =
    await import("./evaluations/record.js");
  const { evaluations } = summarizeEvaluations(
    row.criteria,
    await listSessionEvaluations({ sessionId, userId: row.userId })
  );
  return new Map(evaluations.map((e) => [e.criterionKey, e.verdict]));
}

/** A criterion by key, with how it gets its grade. */
function howToGrade(c: SessionCriterion): string {
  if (c.check.kind === "evidence")
    return `"${c.key}" (post evidence \`${c.check.evidenceKey ?? c.key}\` with synap_evaluate_session)`;
  return c.check.kind === "human"
    ? `"${c.key}" (the person grades it)`
    : `"${c.key}" (synap_evaluate_session grades it once the run has reached its step)`;
}

/**
 * The steps before `end` an agent took the run over and nobody went through
 * since: its own moves in the history, plus the one it asks for now. PURE.
 */
export function skippedSteps(
  stages: readonly PlaybookStage[],
  history: readonly SessionStageHistoryEntry[],
  from: number,
  end: number
): Set<string> {
  const at = (key: string | null | undefined) =>
    key ? stages.findIndex((s) => s?.key === key) : -1;
  const over = (a: number, b: number) =>
    stages.slice(a + 1, Math.max(a + 1, b)).map((s) => s.key);
  const skipped = new Set<string>(over(from, end));
  for (const e of history) {
    // `actor` is the agent's id when an agent drove it, else the person's.
    if (e.actor !== e.userId)
      for (const key of over(at(e.fromStage), at(e.stageKey))) skipped.add(key);
  }
  for (const e of history) skipped.delete(e.stageKey);
  for (const key of [...skipped]) if (at(key) >= end) skipped.delete(key);
  if (from >= 0) skipped.delete(stages[from]!.key);
  return skipped;
}

/**
 * What a move that would FINISH the session's record says about the required
 * criteria that have not passed (header):
 *  - `refusal`: some belong to a step an agent skipped;
 *  - `note`: they all belong to steps the run went through. One line for the
 *    person's request.
 * Neither when the move finishes nothing, or everything passed. `toStage`: the
 * run enters that step. `toStatus`: the record's status is set.
 */
export async function finishProof(
  session: Pick<
    GateBypassFloorInput["session"],
    "id" | "currentStage" | "playbookId"
  >,
  move: { toStage: string } | { toStatus: string }
): Promise<{ refusal: string | null; note: string | null }> {
  const nothing = { refusal: null, note: null };
  const proc = await loadSessionProcess({
    sessionId: session.id,
    playbookId: session.playbookId,
  });
  if (!proc?.statusProperty) return nothing;
  const { stages } = proc;
  const at = (key: string | null | undefined) =>
    key ? stages.findIndex((s) => s?.key === key) : -1;
  const from = at(session.currentStage);

  const [row] = await db
    .select({
      userId: focusSessions.userId,
      criteria: focusSessions.criteria,
      stageHistory: focusSessions.stageHistory,
      subjectEntityId: focusSessions.subjectEntityId,
      workspaceId: focusSessions.workspaceId,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, session.id))
    .limit(1);
  if (!row?.subjectEntityId) return nothing;

  // The values this move can reach, and the step they end at.
  let reaches: Array<string | null>;
  let end: number;
  let droppedAs: string | undefined;
  if ("toStatus" in move) {
    const owner = subjectStatusOwner(stages, move.toStatus);
    if (!owner) return nothing;
    reaches = [move.toStatus];
    // Reached by the step's approved work: that work's checks count too.
    end = at(owner.ownerKey) + (owner.via === "reach" ? 1 : 0);
  } else {
    end = at(move.toStage);
    if (end === -1) return nothing;
    const entered = stages[end];
    droppedAs = entered?.subjectStatus?.trim();
    reaches = [
      droppedAs || null,
      resolveStageGate(entered) ? stageOnApproved(stages[from]) : null,
      ...[entered, ...stages.slice(from + 1, end)].map(stageOnApproved),
    ];
  }
  const before = new Set(stages.slice(0, end).map((s) => s?.key));
  const required = readCriteria(row.criteria).filter(
    (c) => !!c.stageKey && before.has(c.stageKey) && c.required !== false
  );
  if (!reaches.some(Boolean) || required.length === 0) return nothing;

  const profile = proc.profileSlug
    ? await readSubjectProfile(proc.profileSlug, row.workspaceId)
    : null;
  const subject = await resolveStatusMoveTarget(db, {
    entityId: row.subjectEntityId,
    ...(profile?.profileKind === "role" ? { role: proc.profileSlug } : {}),
    workspaceId: row.workspaceId,
  });
  if (!subject.ok) return nothing;
  const { lifecycle, current } = subject.target;
  const categoryOf = (v: string | null | undefined) =>
    findLifecycleOption(lifecycle, v)?.category;
  if (categoryOf(droppedAs) === "lost") return nothing;
  if (!reaches.some((v) => v !== current && categoryOf(v) === "done"))
    return nothing;

  const verdicts = await verdictsOf(session.id, row);
  const unproven = required.filter((c) => verdicts.get(c.key) !== "pass");
  if (unproven.length === 0) return nothing;
  const skipped = skippedSteps(
    stages,
    readSessionStageHistory(row.stageHistory),
    from,
    end
  );
  const overSkipped = unproven.filter((c) => skipped.has(c.stageKey!));
  if (overSkipped.length === 0) {
    const said = unproven.map((c) => `"${clip(c.statement)}"`).join("; ");
    return {
      refusal: null,
      note: `${unproven.length === 1 ? "One check is" : `${unproven.length} checks are`} unproven: ${said}.`,
    };
  }
  const steps = stages
    .filter((s) => overSkipped.some((c) => c.stageKey === s?.key))
    .map((s) => `"${s.name ?? s.key}"`)
    .join(", ");
  return {
    refusal: `This can finish the record, and it skips ${steps}, whose required checks have not passed: ${overSkipped.map(howToGrade).join(", ")}. Nothing was changed. Go through the skipped step or prove its check, then move again; a person can make this move by hand.`,
    note: null,
  };
}

/** A check's statement, short enough for one line of a request. */
const clip = (s: string): string => {
  const t = s.trim().replace(/\s+/g, " ").replace(/\.$/, "");
  return t.length > 120 ? `${t.slice(0, 119)}…` : t;
};

/**
 * What a FORWARD move from the current stage to `toStage` walks past, read from
 * the definition the gate itself is judged by (the run's frozen snapshot, then
 * the playbook — `loadSessionProcess`, the same precedence as
 * `resolveStageGateForSession`):
 *   - `leaving`  the current stage, when its gate AWAITS a named approval;
 *   - `skipped`  every gated stage strictly between (any gate kind).
 * A backward move, an unknown target or a session with no stages passes
 * nothing. A current stage that is not in the list counts as "before the first
 * stage" — fail-closed.
 */
async function gatedStagesPassed(
  session: GateBypassFloorInput["session"],
  toStage: string
): Promise<{ leaving?: PlaybookStage; skipped: PlaybookStage[] }> {
  const proc = await loadSessionProcess({
    sessionId: session.id,
    playbookId: session.playbookId,
  });
  if (!proc) return { skipped: [] };
  const keys = proc.stages.map((s) => s?.key);
  const to = keys.indexOf(toStage);
  if (to === -1) return { skipped: [] };
  const from = session.currentStage ? keys.indexOf(session.currentStage) : -1;
  if (to <= from) return { skipped: [] };
  const current = from >= 0 ? proc.stages[from] : undefined;
  return {
    ...(resolveStageGate(current)?.kind === "awaits"
      ? { leaving: current }
      : {}),
    skipped: proc.stages
      .slice(from + 1, to)
      .filter((stage) => resolveStageGate(stage) !== undefined),
  };
}
