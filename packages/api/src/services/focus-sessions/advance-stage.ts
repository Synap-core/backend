/**
 * advanceSessionStage — THE ONE DOOR for advancing a focus session's stage.
 *
 * ── The defect this exists to close ─────────────────────────────────────────
 * A playbook stage may declare `gate: { kind: "human" }` (`@synap/playbooks`,
 * `resolveStageGate`). Until this module, the gate was honoured by exactly ONE
 * of the four writers of `focus_sessions.current_stage`:
 *
 *   honoured   services/focus-sessions/update-session.ts   (MCP synap_update_session)
 *   WALKED     routers/focus-sessions.ts                   (tRPC focusSessions.update)
 *   WALKED     routers/hub-protocol/rest/focus-sessions.ts (Hub PATCH /focus-sessions/:id)
 *   WALKED     jobs/src/workers/steps/output.ts            (automation `session_update`)
 *
 * The three walkers each carried their OWN hand-copied `stage_changed` emit, and
 * the gated one carried a comment naming the other two as follow-ups. That is the
 * hand-maintained-projection shape: four copies of one rule, three of them a
 * field behind, and no instrument that could notice.
 *
 * The fix is CONSOLIDATION, not a fourth copy of the gate. Every user-initiated
 * advance calls this function; it owns change-detection, the `stage_changed`
 * side-effect and the gate. Adding a rule to a stage advance now has exactly one
 * place to land.
 *
 * ── Who is NOT a caller (and why that is correct) ───────────────────────────
 * Three classes of `current_stage` write deliberately do NOT come through here.
 * They are enumerated, with a checkable reason each, in the tripwire
 * `__tripwires__/current-stage-one-door.test.ts` — read it before adding a writer.
 *
 *   MATERIALIZATION  create-session / schedule-session / playbook-lifecycle seed
 *                    `stages[0]` at birth. Nobody "advanced into" the first
 *                    stage; gating it would pause every run the moment it starts.
 *   APPROVAL RE-APPLY  the proposal executors (`focus_session/update`,
 *                    dev-approval). A human has just answered; re-gating asks the
 *                    same person for the same advance twice.
 *   RESUME           the stage-gate executor itself never touches `current_stage`
 *                    — the stage already stands (see services/playbooks/stage-gate.ts).
 *
 * ── Why `stageWrite` is an explicit, required discriminator ─────────────────
 * Three of the four doors write the stage inside a MULTI-FIELD `UPDATE` that also
 * carries goal / progress / expectedOutputs; splitting that write out would turn
 * one statement into two and re-open the TOCTOU the outputs lock exists to close.
 * The fourth (the automation door) has no such bundled write. So the caller
 * declares which it is rather than this door guessing:
 *
 *   "caller" — the stage column was already written by the caller's own UPDATE.
 *   "door"   — nobody has written it; this door issues the single-column UPDATE.
 *
 * It is a required field, not an option with a default, so a new door cannot
 * silently inherit the wrong half of that pair.
 *
 * ── STEP = STATUS (work model L5, 2026-10-12) ───────────────────────────────
 * For a run whose subject carries the process's status, the step IS the
 * subject's status. A `"door"` advance into an UNGATED stage that declares a
 * `subjectStatus` (and is the stage that status maps back to) therefore moves
 * the SUBJECT first — through `writeStageSubjectStatus`, whose `moveStatus`
 * call is the one status door (R1, kinds and roles) — and, when that door took
 * it (`via: "status_door"`, a DECLARED lifecycle), does NOT write
 * `current_stage`: the subject's move
 * fires its event and process-sync's follow advances the run through this same
 * door (`skipSubjectWrite`), which writes the column, merges the slots and
 * emits `stage_changed`. A move that is `proposed` advances the run when the
 * person approves it. The result says so (`stageFollowsSubject`).
 *
 * Still writing `current_stage` directly, stated so nobody mistakes it for
 * done: the `"caller"` doors (their multi-field UPDATE, above), a GATED stage
 * (the gate pauses AFTER the stage stands; its pass writes the status), a
 * subject that already holds the value (no event would follow), a refused
 * subject write, and a kind with NO declared lifecycle (its legacy
 * `entities.update` fallback writes the status property; the column is then
 * written here as before). The caller doors and the gated path are pinned by
 * the shrink-only block of `__tripwires__/current-stage-one-door.test.ts` —
 * wave 5: gate executor + routers, with L7.
 */

import {
  and,
  appendSessionStageHistory,
  db,
  focusSessions,
  eq,
  sessionStageIs,
  setSessionStatus,
  type StatusMoveActor,
} from "@synap/database";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import { dispatchOwed, oweEvent } from "@synap/events";
import { createLogger } from "@synap-core/core";
import {
  resolveStageGate,
  resolveStageRef,
  stageForSubjectStatus,
} from "@synap/playbooks";
import { loadSessionProcess } from "@synap/jobs/utils/session-process.js";
import {
  refuseUndeclaredStage,
  type UndeclaredStageRefusal,
} from "@synap/jobs/utils/stage-declared.js";
import { applyStageGateOnAdvance } from "../playbooks/stage-gate.js";
import { mergeEnteredStageSlots } from "./stage-slots.js";
import {
  writeGatePassStatuses,
  writeStageSubjectStatus,
  type PersonsWord,
  type StageSubjectStatusOutcome,
} from "./stage-subject-status.js";
import { keepHeldMove } from "./session-birth.js";

import type { PlaybookRunner } from "@synap/playbooks";
import type { EnterStageResult } from "../playbooks/stage-runner.js";

const logger = createLogger({ module: "focus-sessions/advance-stage" });

/**
 * The columns this door reads off the session row as it stood BEFORE the
 * advance. Structural (not `typeof focusSessions.$inferSelect`) so the
 * @synap/jobs IoC slot can mirror it with no import across the api↔jobs cycle.
 */
export interface StageAdvanceSession {
  id: string;
  currentStage: string | null;
  workspaceId: string | null;
  projectId: string | null;
  channelId: string | null;
  playbookId: string | null;
  subjectEntityId: string | null;
}

export interface AdvanceSessionStageInput {
  /** The session row as loaded BEFORE the advance — `fromStage` is read from it. */
  session: StageAdvanceSession;
  /** The stage key being entered (`PlaybookStage.key`). */
  toStage: string;
  /**
   * The human this advance is attributed to and, when the stage gates, the human
   * who reviews the gate proposal. The session owner on every door today.
   */
  userId: string;
  /** Set when an AGENT key drove the advance, so provenance sees it. */
  agentUserId?: string | null;
  /** See the header — who wrote `focus_sessions.current_stage`. */
  stageWrite: "caller" | "door";
  /**
   * Set ONLY by this door when it returns a run to a failed check gate's
   * `onFail` stage — so that return is never itself re-routed (a target whose
   * own check also fails holds there, it does not ping-pong).
   */
  viaOnFail?: boolean;
  /**
   * A PERSON refused the gate whose stage declares this way back (process-sync,
   * `applyRejectedGateOnFail`): the one advance that may take a finished
   * subject out of its status (`subjectMoveHold`), when it still stands where
   * their request said. Never a failed check.
   */
  personRefused?: PersonsWord;
  /**
   * The advance FOLLOWS the subject (process-sync: the subject entered the
   * stage's status), so the subject already holds it — never write it back.
   * A follow that wrote back re-fired on every stale event and ping-ponged.
   */
  skipSubjectWrite?: boolean;
  /**
   * Who works the stage being entered, named for THIS entry
   * (`synap_update_session { stageRunner }`): the stage runner's first rung
   * (`enterStage`, spec 7111934d §2.4).
   */
  stageRunner?: PlaybookRunner | null;
  /**
   * COMPARE-AND-SET on `current_stage` (W6): the stage the mover READ (null:
   * none). A `"door"` write lands only while the session still stands there;
   * a session whose step moved meanwhile answers `stale` and nothing is
   * written, emitted or gated, so a manual advance and a step that advanced
   * by itself never jump two steps. A `"caller"` door checks it in its own
   * UPDATE. Absent: no check (the door's historical callers).
   */
  expectedStage?: string | null;
  /**
   * The step advances BY ITSELF (W6, `advance-if-stage-met.ts`): nobody
   * asked, so the subject moves as the `system` — never as the session's
   * owner, who decided nothing — with the move that caused it. Such a move
   * also needs the session `active` (its compare-and-set holds the status
   * too: a person's pause or a close between the plan and the write wins),
   * and writes the COLUMN FIRST, under that compare-and-set, then the
   * subject: two triggers racing for one step write it once, and only the
   * one that wrote it reports `changed` (its log row is the only one). The
   * follow that the subject's move fires finds the stage already there.
   */
  bySystem?: { cause?: TransitionCause | null };
}

export interface AdvanceSessionStageResult {
  /** False when `toStage` equals the stage the session was already on. */
  changed: boolean;
  /**
   * The `expectedStage` no longer held: the session's step moved meanwhile.
   * Nothing was written; re-read it and decide again.
   */
  stale?: {
    expectedStage: string | null;
    currentStage: string | null;
    /** Set when the session stood in another status than `active` (`bySystem`). */
    status?: string;
  };
  /** True when the stage entered declares a gate (human or check). */
  gated: boolean;
  /**
   * True only when the session row was actually flipped to `paused` by the gate.
   * Names what the UPDATE returned, never that the gate code reached its end —
   * a session a human already paused, or one that closed mid-advance, is not
   * dragged back into a state it left.
   */
  paused: boolean;
  proposalId?: string;
  proposalType?: string;
  /**
   * A `check` gate's outcome: whether the left stage's required criteria pass,
   * and which do not. Present only when the stage entered is check-gated.
   */
  check?: {
    passed: boolean;
    failing: string[];
    /**
     * Held only because the AI judge could not run (`CheckMeasure.notJudged`):
     * nothing failed. `reason` then says why in words and how the owner moves
     * it on, so a door that reports the hold does not call it a failed check.
     */
    notJudged?: true;
    /** Why the check held, in words, when the gate said (`CheckGateResult.reason`). */
    reason?: string;
  };
  /**
   * The forward half of stage ↔ subject status: what happened to the entered
   * stage's `subjectStatus` (written / proposed / skipped + why / failed).
   * Absent when the stage was held by its gate (the gate's pass writes it) and
   * when the advance followed the subject (`skipSubjectWrite`).
   */
  subjectStatus?: StageSubjectStatusOutcome;
  /**
   * The stage LEFT reached its `onApproved` because the entered stage's check
   * gate passed on this advance (approval signal 2, decision D2), written
   * BEFORE `subjectStatus`. Absent when nothing was reached.
   */
  subjectReached?: StageSubjectStatusOutcome;
  /** Set when a failed check gate returned the run to its `onFail` stage. */
  onFail?: { toStage: string };
  /**
   * STEP = STATUS: the subject was moved (or its move proposed) and this door
   * did NOT write `current_stage` — the follow writes it when the move lands.
   * See the header.
   */
  stageFollowsSubject?: true;
  /**
   * The entered stage's declared `expectedOutputs` merged into the session's
   * slots (`stage-slots.ts`): the labels added, or why the merge failed.
   * Absent when the stage declares none.
   */
  stageSlots?: { added: string[] } | { error: string };
  /**
   * The move was REFUSED: `toStage` is not a stage the session's process
   * declares (`stage-declared.ts`). Nothing was written, emitted or gated;
   * `changed` is false. A session with no stages is never refused.
   */
  refused?: UndeclaredStageRefusal;
  /**
   * The stage runner's report (`enterStage`): who works the stage entered,
   * and whether it waits on tools. Absent while a gate holds the stage (its
   * pass enters it) and on a subject-first move (the follow enters it).
   */
  stageRun?: EnterStageResult;
}

/**
 * Enter the stage that now stands and runs (no gate holds it): THE stage
 * runner (`services/playbooks/stage-runner.ts`). Never throws.
 */
async function enterStandingStage(
  input: AdvanceSessionStageInput
): Promise<EnterStageResult> {
  const { enterStage } = await import("../playbooks/stage-runner.js");
  return enterStage({
    sessionId: input.session.id,
    stageKey: input.toStage,
    cause: {
      kind: "advance",
      stageRunner: input.stageRunner ?? null,
      agentUserId: input.agentUserId ?? null,
    },
  });
}

const UNCHANGED: AdvanceSessionStageResult = {
  changed: false,
  gated: false,
  paused: false,
};

/**
 * Advance a session into `toStage`: write the stage (when the caller has not),
 * emit `focus_session.stage_changed`, then resolve and apply the human gate.
 *
 * A no-op when the stage did not actually move — the resolver is only consulted
 * on a real transition, so an ungated or stageless run costs nothing.
 *
 * ORDER IS LOAD-BEARING. The gate runs AFTER the stage write and AFTER the emit:
 * the gate is a PAUSE, not a veto (services/playbooks/stage-gate.ts explains
 * why at length). The stage stands; the run is simply not running until a person
 * answers, and approval is then a one-field state change rather than a replay of
 * a stale patch.
 */
export async function advanceSessionStage(
  input: AdvanceSessionStageInput
): Promise<AdvanceSessionStageResult> {
  const { session, toStage, userId } = input;
  const fromStage = session.currentStage ?? null;

  if (toStage === fromStage) return UNCHANGED;

  // DECLARED STAGES ONLY (finding 8c08b138): a run with stages moves between
  // the keys its process names, whoever drives the advance (an automation
  // reaching this door through the jobs slot, process-sync, a person). Before
  // any write. The "caller" doors ask the same rule before their own UPDATE,
  // so for them this never fires; it is the floor that holds if one forgets.
  const refused = await refuseUndeclaredStage(session, toStage);
  if (refused) {
    if (input.stageWrite === "caller") {
      logger.error(
        { sessionId: session.id, toStage },
        "a caller door wrote a stage its process does not declare before asking refuseUndeclaredStage"
      );
    }
    return { ...UNCHANGED, refused };
  }

  // COMPARE-AND-SET (W6): read before the subject leads, so a stale mover
  // moves nothing; the column write below holds it again.
  if (input.expectedStage !== undefined && input.stageWrite === "door") {
    const stale = await staleStage(
      session.id,
      input.expectedStage,
      !!input.bySystem
    );
    if (stale) return { ...UNCHANGED, stale };
  }

  // STEP = STATUS (see the header): the subject moves, the run follows it.
  // Not for a step that advanced by itself: its column is written first
  // (`bySystem`).
  let subjectFirst: StageSubjectStatusOutcome | undefined;
  if (
    input.stageWrite === "door" &&
    !input.skipSubjectWrite &&
    !input.bySystem
  ) {
    subjectFirst = await moveSubjectFirst(input);
    if (
      (subjectFirst?.status === "written" ||
        subjectFirst?.status === "proposed") &&
      subjectFirst.via === "status_door"
    ) {
      return {
        changed: true,
        gated: false,
        paused: false,
        subjectStatus: subjectFirst,
        stageFollowsSubject: true,
      };
    }
  }

  // THE STAGE LEDGER (0382): one entry per move that lands, in the write that
  // sets the column. A "door" write carries it in its own UPDATE; a "caller"
  // door already wrote `current_stage` in its multi-field UPDATE, so the entry
  // is appended only while the stage it entered still stands (a racing
  // advance appends its own). The subject-first return above appends nothing:
  // process-sync's follow comes back through here and writes it once.
  const move = {
    fromStage,
    toStage,
    userId,
    agentUserId: input.agentUserId ?? null,
    via: "advance" as const,
    ...(input.bySystem
      ? {
          bySystem: {
            transitionId: input.bySystem.cause?.transitionId ?? null,
          },
        }
      : {}),
  };
  const stageChangedData = {
    sessionId: session.id,
    subjectId: session.subjectEntityId,
    playbookId: session.playbookId,
    fromStage,
    toStage,
    workspaceId: session.workspaceId,
    userId,
  };
  // The move's `stage_changed` event is OWED in the transaction that writes
  // the stage (durable-events plan E2, FULL delivery): it commits iff the
  // move does, and the sweeper delivers it if the dispatch below is lost.
  const owed = await db.transaction(async (tx) => {
    if (input.stageWrite === "door") {
      const written = await tx
        .update(focusSessions)
        .set({
          currentStage: toStage,
          stageHistory: appendSessionStageHistory(move),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(focusSessions.id, session.id),
            input.expectedStage === undefined
              ? undefined
              : sessionStageIs(input.expectedStage),
            input.bySystem ? eq(focusSessions.status, "active") : undefined
          )
        )
        .returning({ id: focusSessions.id });
      // A stale expectation moved nothing: nothing is owed.
      if (written.length === 0 && input.expectedStage !== undefined) {
        return null;
      }
    } else {
      await tx
        .update(focusSessions)
        .set({ stageHistory: appendSessionStageHistory(move) })
        .where(
          and(
            eq(focusSessions.id, session.id),
            eq(focusSessions.currentStage, toStage)
          )
        );
    }
    return oweEvent(tx, {
      subjectType: "focus_session",
      action: "stage_changed",
      subjectId: session.id,
      userId,
      workspaceId: session.workspaceId,
      sessionId: session.id,
      agentUserId: input.agentUserId ?? null,
      data: stageChangedData,
      // The chain this move came with (a reaction's, `bySystem`): a rule
      // that hears this fact counts one link deeper, so a fact rule that
      // re-advances on its own fact stops at the depth cap. A person's or an
      // agent's own advance starts a chain (none).
      cause: input.bySystem?.cause ?? null,
      delivery: "full",
    });
  });
  if (owed === null && input.expectedStage !== undefined) {
    const stale = await staleStage(
      session.id,
      input.expectedStage,
      !!input.bySystem
    );
    return { ...UNCHANGED, ...(stale ? { stale } : {}) };
  }

  // The stage is ENTERED: what it owes becomes the session's slots, gated or
  // not (a gate holds the run, not the stage's deliverables). After the stage
  // write, under the session row lock — the caller's own multi-field UPDATE
  // has landed. A failed merge never undoes the advance; it is reported.
  const stageSlots = await mergeStageSlotsOnEntry(
    session,
    toStage,
    !!input.agentUserId
  );

  // The owed fact's delivery (its `events` row, then every reactor once).
  // Not awaited, as the fan-out never was: a slow reactor must not hold the
  // advance that already landed. It never throws, and the sweeper delivers
  // what it misses.
  if (owed) void dispatchOwed(owed);

  const gate = await applyStageGateOnAdvance({
    sessionId: session.id,
    userId,
    agentUserId: input.agentUserId ?? null,
    workspaceId: session.workspaceId,
    projectId: session.projectId,
    channelId: session.channelId,
    playbookId: session.playbookId,
    subjectEntityId: session.subjectEntityId,
    toStage,
    fromStage,
  });

  // An UNGATED stage writes its `subjectStatus` on entry; a GATED stage writes
  // it when its gate passes (a check that passes now, a check resumed later by
  // `resumeCheckGateIfMet`, a human gate on approval) — never while it holds.
  // A gate's pass ALSO reaches the stage left's `onApproved`, first (D2,
  // `writeGatePassStatuses`); an ungated entry approves nothing.
  const rethrowFault = input.bySystem ? { rethrowFault: true } : {};
  const writeSubject = (): Promise<StageSubjectStatusOutcome> | undefined =>
    input.skipSubjectWrite
      ? undefined
      : // Already attempted (subject-first) — report it, never write twice.
        subjectFirst
        ? Promise.resolve(subjectFirst)
        : writeStageSubjectStatus({
            session,
            toStage,
            userId,
            agentUserId: input.agentUserId ?? null,
            ...(input.personRefused
              ? { personsWord: input.personRefused }
              : {}),
            ...subjectMover(input),
            ...rethrowFault,
          });

  // A step that advanced by itself has its job to try again: its stage starts,
  // then a fault of the subject's write is thrown, and the retry writes it
  // (`planSubjectLeftBehind`). Any other mover is told in the reply.
  const orStartThenThrow = async <T>(write: () => T | Promise<T>) => {
    try {
      return await write();
    } catch (err) {
      await enterStandingStage(input);
      throw err;
    }
  };
  const slots = stageSlots ? { stageSlots } : {};

  if (!gate) {
    const subjectStatus = await orStartThenThrow(writeSubject);
    // A refusal the record no longer stands for moved nothing: the step says so.
    if (input.personRefused) await keepHeldMove(session.id, subjectStatus);
    const stageRun = await enterStandingStage(input);
    return {
      changed: true,
      gated: false,
      paused: false,
      ...(subjectStatus ? { subjectStatus } : {}),
      ...slots,
      stageRun,
    };
  }

  if (gate.kind === "check") {
    const result: AdvanceSessionStageResult = {
      changed: true,
      gated: true,
      paused: gate.paused,
      check: {
        passed: gate.passed,
        failing: gate.failing,
        ...(gate.notJudged ? { notJudged: true as const } : {}),
        ...(gate.reason ? { reason: gate.reason } : {}),
      },
      ...slots,
    };
    if (!gate.paused) {
      // The check judged the stage LEFT and it passed: that stage's
      // `onApproved` is reached first, then the entered status (D2).
      if (!input.skipSubjectWrite && !subjectFirst) {
        const pass = await orStartThenThrow(() =>
          writeGatePassStatuses({
            session,
            gatedStage: toStage,
            fromStage,
            userId,
            agentUserId: input.agentUserId ?? null,
            // The way back may be a checked step: the refusal still counts there.
            ...(input.personRefused
              ? { personsWord: input.personRefused }
              : {}),
            ...subjectMover(input),
            ...rethrowFault,
          })
        );
        if (pass.reached) result.subjectReached = pass.reached;
        result.subjectStatus = pass.entered;
        if (input.personRefused) await keepHeldMove(session.id, pass.entered);
      } else {
        const subjectStatus = await orStartThenThrow(writeSubject);
        if (subjectStatus) result.subjectStatus = subjectStatus;
      }
      result.stageRun = await enterStandingStage(input);
      return result;
    }
    // A HOLDING check gate whose stage declares `onFail` returns the run there
    // (un-paused, through this same door) instead of leaving it parked. The
    // hold's `metadata.checkGate` record stays — it is why the run went back.
    // Not when the AI judge could not run (`notJudged`): nothing failed, so
    // the run stays held at the gate until the owner grades or a later
    // evaluation passes (founder, 20 Nov 2026: hold, never send back).
    if (!input.viaOnFail && !gate.notJudged) {
      const back = await returnToOnFailStage({ ...input, fromStage });
      if (back) result.onFail = { toStage: back };
    }
    return result;
  }

  // A human gate HOLDS the stage until a person answers: the subject status is
  // written on approval (`playbook-stage-gate.ts` executor), not here.
  return {
    changed: true,
    gated: true,
    paused: gate.paused,
    proposalId: gate.proposalId,
    proposalType: gate.proposalType,
    ...slots,
  };
}

/**
 * Who moves the subject when the step advanced by itself: the `system`, with
 * the move that caused it (`bySystem`). Otherwise nothing: the writer moves
 * it as the agent or the person who advanced.
 */
function subjectMover(input: AdvanceSessionStageInput): {
  actor?: StatusMoveActor;
  cause?: TransitionCause;
} {
  if (!input.bySystem) return {};
  return {
    actor: { kind: "system", userId: input.userId },
    ...(input.bySystem.cause ? { cause: input.bySystem.cause } : {}),
  };
}

/**
 * Where the session stands when it is not where the mover read it (`expected`
 * stage, and `active` for the system's move); else null.
 */
async function staleStage(
  sessionId: string,
  expected: string | null,
  needsActive: boolean
): Promise<AdvanceSessionStageResult["stale"] | null> {
  const [row] = await db
    .select({
      currentStage: focusSessions.currentStage,
      status: focusSessions.status,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!row) return null;
  const currentStage = row.currentStage ?? null;
  if (currentStage !== expected)
    return { expectedStage: expected, currentStage };
  return needsActive && row.status !== "active"
    ? { expectedStage: expected, currentStage, status: row.status as string }
    : null;
}

/**
 * The status in which an entered stage moves the subject first: a RUNNING
 * session. Not `paused` (a held run moves nothing), and not `forming` — a
 * planned step has not started (P1, 21 Nov 2026).
 */
const SUBJECT_LEADS_STATUS = "active";

/**
 * STEP = STATUS: when the entered stage is one the subject's status leads,
 * write the subject FIRST and return its outcome; `undefined` when this
 * advance is not one (it then writes the column as before). A fault throws,
 * before anything moved: the stage never goes on without its subject.
 */
async function moveSubjectFirst(
  input: AdvanceSessionStageInput
): Promise<StageSubjectStatusOutcome | undefined> {
  const { session, toStage } = input;
  if (!session.subjectEntityId) return undefined;
  const proc = await loadSessionProcess({
    sessionId: session.id,
    playbookId: session.playbookId,
  });
  if (!proc?.statusProperty) return undefined;
  const stage = proc.stages.find((s) => s?.key === toStage);
  const value =
    typeof stage?.subjectStatus === "string" ? stage.subjectStatus.trim() : "";
  if (!stage || !value) return undefined;
  // A gated stage keeps "the stage stands, the gate pauses" (stage-gate.ts).
  if (resolveStageGate(stage)) return undefined;
  // The follow lands on the FIRST stage declaring the value; only when that
  // is this stage does the subject lead to exactly here.
  if (stageForSubjectStatus(proc.stages, value) !== toStage) return undefined;
  // The follow only moves an in-flight run.
  const [row] = await db
    .select({ status: focusSessions.status })
    .from(focusSessions)
    .where(eq(focusSessions.id, session.id))
    .limit(1);
  if (!row || row.status !== SUBJECT_LEADS_STATUS) return undefined;
  return await writeStageSubjectStatus({
    session,
    toStage,
    userId: input.userId,
    agentUserId: input.agentUserId ?? null,
    ...(input.personRefused ? { personsWord: input.personRefused } : {}),
    ...subjectMover(input),
    rethrowFault: true,
  });
}

/** {@link mergeEnteredStageSlots} over the run's own stages; never throws. */
async function mergeStageSlotsOnEntry(
  session: StageAdvanceSession,
  toStage: string,
  byAgent: boolean
): Promise<AdvanceSessionStageResult["stageSlots"]> {
  try {
    const proc = await loadSessionProcess({
      sessionId: session.id,
      playbookId: session.playbookId,
    });
    if (!proc) return undefined;
    const r = await mergeEnteredStageSlots({
      sessionId: session.id,
      stageKey: toStage,
      stages: proc.stages,
      byAgent,
    });
    return r.added.length > 0 ? r : undefined;
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id, toStage },
      "stage slots merge failed (the advance stands)"
    );
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The `onFail` return for a check gate that held: resolve the entered stage's
 * `onFail.toStage` (key or name), un-pause the run (guarded on `paused`), and
 * advance it there through THIS door with `viaOnFail` set. Returns the stage it
 * went to, or null when the stage declares no (resolvable) `onFail`. Also the
 * re-graded AI hold's way back (`ai-held-gate.ts`): a check that held while AI
 * was out and really fails once it is back goes where a fresh fail goes.
 */
export async function returnToOnFailStage(
  input: AdvanceSessionStageInput & { fromStage: string | null }
): Promise<string | null> {
  const { session, toStage } = input;
  const proc = await loadSessionProcess({
    sessionId: session.id,
    playbookId: session.playbookId,
  });
  if (!proc) return null;
  const stage = proc.stages.find((s) => s?.key === toStage);
  const target = resolveStageRef(proc.stages, stage?.onFail?.toStage);
  if (!target || target === toStage) return null;
  // The gate's own return: the system's move.
  const { rows: resumed } = await setSessionStatus(db, {
    sessionId: session.id,
    from: "paused",
    to: "active",
    actor: { kind: "system", userId: input.userId },
    reason: `Its check gate held: back to stage "${target}".`,
    set: { updatedAt: new Date() },
  });
  if (resumed.length === 0) return null;
  await advanceSessionStage({
    session: { ...session, currentStage: toStage },
    toStage: target,
    userId: input.userId,
    agentUserId: input.agentUserId ?? null,
    stageWrite: "door",
    viaOnFail: true,
  });
  return target;
}
