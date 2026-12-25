/**
 * SESSION NUDGES — what a session still OWES, said at the door the agent is
 * already calling.
 *
 * Measured 2026-09-25 on session 7c97c528: two days of agent work with no
 * playbook, no stage ever set, 0/5 criteria graded and progress typed by hand.
 * Nothing in the loop was refused — it was simply never asked for, because the
 * loop lived in a skill the agent had to choose to load. So the two write doors
 * an agent reliably calls on its own session (MCP `update_session`,
 * `complete_session`) now answer with what is still owed.
 *
 * READ-ONLY by contract: a nudge never blocks, never proposes, never changes
 * governance. `complete_session` closes exactly as before; the nudge only says
 * what closed ungraded. The ONE write in this module is the offer stamp
 * (`metadata.playbookOfferedAt`, see `claimPlaybookOffer`) — bookkeeping that
 * makes the playbook offer fire once, never a change to the work.
 *
 * NOTHING HERE RE-DERIVES A VERDICT. Which evaluation row is current for a
 * criterion is decided by `summarizeEvaluations` (→ `latestEvaluationPerCriterion`,
 * human wins); this module only reads that row's verdict. Ranking playbooks is
 * `matchSessionTemplate`, the same matcher the start door uses. Owed-by-the-
 * person is `isOwedSlot`, the predicate the needs-you read uses.
 */
import {
  db,
  focusSessions,
  and,
  eq,
  inArray,
  desc,
  drizzleSql,
} from "@synap/database";
import type { FocusSession } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import { createHash } from "node:crypto";
import {
  CHECK_GATE_METADATA_KEY,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import {
  attachSessionVerdicts,
  loadSessionEvaluationSummary,
  type SessionEvaluationSummary,
} from "./evaluations/record.js";
import {
  matchSessionTemplate,
  type PlaybookCandidate,
} from "./match-session-template.js";
import { isOwedSlot } from "./owed-outputs.js";
import {
  isOpenAgentSlot,
  type ContinuationNextMove,
} from "./continuation-packet.js";
import { IN_FLIGHT_SESSION_STATUSES } from "./session-statuses.js";
import { mergeSessionMetadata } from "./session-metadata.js";
import { attachNextMove } from "./session-path-sections.js";
import { openLink } from "../../utils/deep-links.js";

const logger = createLogger({ module: "focus-sessions/session-nudges" });

/** How many playbook candidates ride on a nudge — cheap, never the full list. */
export const NUDGE_PLAYBOOK_CANDIDATES_MAX = 3;

/** The metadata key that records the playbook offer was made (once). */
export const PLAYBOOK_OFFERED_AT_KEY = "playbookOfferedAt";

/**
 * The metadata key that records the `readyToClose` nudge was made, as the
 * fingerprint of the outputs it was made for: said ONCE per set of outputs,
 * and re-armed when they change (rv-be-needs S6).
 */
export const READY_TO_CLOSE_NUDGED_FOR_KEY = "readyToCloseNudgedFor";

export type NudgePhase = "update" | "complete";

/** The fields of a session row the nudges read. */
export type NudgeSessionLike = Pick<
  FocusSession,
  | "playbookId"
  | "origin"
  | "currentStage"
  | "stages"
  | "expectedOutputs"
  | "metadata"
> & {
  /** Read by the check-gate nudge (W6); a caller without it gets no "held" line. */
  status?: FocusSession["status"];
};

export interface SessionNudges {
  /** Declared criteria with no pass/fail verdict yet (keys). */
  ungradedCriteria?: string[];
  /** The session declares no criteria — "done" can only be announced. */
  noCriteria?: true;
  /**
   * The session has stages and `currentStage` is unset, or (at complete) it
   * never reached the last one. Absent for a session with no stages — a
   * stageless playbook keeps `currentStage` NULL by design.
   */
  stage?: {
    state: "unset" | "not_final";
    current: string | null;
    stages: string[];
  };
  /**
   * The last CHECK gate's verdict (`metadata.checkGate`, `stage-gate.ts`):
   * the stage it judged, what failed, and the gate's own reason — for an
   * owed output, which slot to deliver and how (W6). `held`: the session is
   * paused on it and resumes by itself once that is met; otherwise its
   * `onFail` sent the run back (`sentBackTo`), and the agent advances again.
   */
  heldByCheck?: {
    stageKey: string;
    fromStage: string;
    failing: string[];
    held: boolean;
    sentBackTo?: string;
  };
  /** Outputs handed to the person (`owner: 'human'`) still pending. */
  owedByPerson?: number;
  /**
   * Labels of outputs the PERSON ANSWERED (`answer-slot.ts`) that are still
   * open on the agent — the answer is waiting to be acted on.
   */
  answered?: string[];
  /** Ranked playbooks for a session born without one — offered once. */
  playbookCandidates?: PlaybookCandidate[];
  /**
   * F4 (plan v5): the session's next move is `ready_to_close` — THE next-move
   * rule (`deriveNextMove`, read through `attachNextMove`): everything it
   * declared is produced, every required criterion passes, nothing is owed or
   * pending, no sub-session is open. The agent grades and closes (plan
   * aac47c4a, Q7.3); it is never closed for it. The person-facing move stays
   * the person's (`actor: "user"`, founder decision 2026-09-20).
   */
  readyToClose?: { reason: string };
  /** One imperative line per nudge above, in the same order. */
  hints: string[];
}

/** A nudge read that failed — never folded into "nothing owed". */
export interface SessionNudgesUnavailable {
  status: "unavailable";
}

function stageKeys(stages: unknown): string[] {
  if (!Array.isArray(stages)) return [];
  return stages
    .map((s) => (s as { key?: unknown } | null)?.key)
    .filter((k): k is string => typeof k === "string" && k.length > 0);
}

function readSlots(raw: unknown): ExpectedOutput[] {
  return Array.isArray(raw) ? (raw as ExpectedOutput[]) : [];
}

/**
 * Pure: should THIS session be offered the pod's playbooks? It was born
 * without one (not a playbook run, nothing followed) and was never offered.
 */
export function shouldOfferPlaybooks(session: NudgeSessionLike): boolean {
  if (session.playbookId || session.origin === "playbook") return false;
  const meta = (session.metadata ?? {}) as Record<string, unknown>;
  return meta[PLAYBOOK_OFFERED_AT_KEY] === undefined;
}

/**
 * Pure: what the session still owes. `undefined` when nothing is owed — the
 * door then OMITS the field (absence says zero).
 */
export function computeSessionNudges(input: {
  session: NudgeSessionLike;
  evaluation: Pick<SessionEvaluationSummary, "criteria" | "evaluations"> &
    Partial<Pick<SessionEvaluationSummary, "verdict">>;
  phase: NudgePhase;
  playbookCandidates?: PlaybookCandidate[];
  /** The session's next move as THE rule derived it — see `readyToClose`. */
  nextMove?: Pick<ContinuationNextMove, "kind" | "reason">;
}): SessionNudges | undefined {
  const { session, evaluation, phase } = input;
  const out: SessionNudges = { hints: [] };

  // The CURRENT row per criterion is the shared summary's decision; a row that
  // says `unmeasured` is not a grade.
  const current = new Map(
    evaluation.evaluations.map((e) => [e.criterionKey, e.verdict])
  );
  if (evaluation.criteria.length === 0) {
    out.noCriteria = true;
    out.hints.push(
      "No criteria: propose 2–5 binary ones with update_session `criteria` so done can be checked, not announced."
    );
  } else {
    const ungraded = evaluation.criteria
      .map((c) => c.key)
      .filter((k) => {
        const v = current.get(k);
        return v !== "pass" && v !== "fail";
      });
    if (ungraded.length > 0) {
      out.ungradedCriteria = ungraded;
      out.hints.push(
        phase === "complete"
          ? `Closed with ${ungraded.length} ungraded criteri${ungraded.length === 1 ? "on" : "a"} — grade them now with evaluate_session and real evidence.`
          : `${ungraded.length} criteri${ungraded.length === 1 ? "on" : "a"} ungraded — grade with evaluate_session and real evidence before saying done. One only the person can check goes to them as an act task the criterion names by \`outputKey\`: their "I did this" grades it.`
      );
    }
  }

  const stages = stageKeys(session.stages);
  if (stages.length > 0) {
    const cur = session.currentStage ?? null;
    if (cur === null) {
      out.stage = { state: "unset", current: null, stages };
      out.hints.push(
        `currentStage is unset — set it to the phase you are in (${stages.join(" → ")}).`
      );
    } else if (phase === "complete" && cur !== stages[stages.length - 1]) {
      out.stage = { state: "not_final", current: cur, stages };
      out.hints.push(
        `Closed at stage "${cur}", not the last ("${stages[stages.length - 1]}") — advance currentStage as the work moves.`
      );
    }
  }

  // A check gate's hold: its reason names the slot to deliver and how.
  const held = (session.metadata as Record<string, unknown> | null)?.[
    CHECK_GATE_METADATA_KEY
  ] as
    | {
        stageKey?: unknown;
        fromStage?: unknown;
        failing?: unknown;
        reason?: unknown;
      }
    | undefined;
  if (
    phase === "update" &&
    typeof held?.stageKey === "string" &&
    typeof held.fromStage === "string"
  ) {
    const failing = Array.isArray(held.failing)
      ? held.failing.filter((k): k is string => typeof k === "string")
      : [];
    // Paused on the gate's stage: the gate holds it. On another stage: its
    // `onFail` sent the run back there (the record stays, it says why).
    const paused =
      session.status === "paused" && session.currentStage === held.stageKey;
    // A record the run has since passed (it stands after the gate's stage)
    // says nothing about now.
    const order = stageKeys(session.stages);
    const at = session.currentStage ? order.indexOf(session.currentStage) : -1;
    const backTo =
      !paused && at >= 0 && at < order.indexOf(held.stageKey)
        ? session.currentStage!
        : undefined;
    const why =
      typeof held.reason === "string" && held.reason
        ? held.reason
        : `The check of "${held.fromStage}" did not pass: ${failing.join(", ")}.`;
    if (paused || backTo) {
      out.heldByCheck = {
        stageKey: held.stageKey,
        fromStage: held.fromStage,
        failing,
        held: paused,
        ...(backTo ? { sentBackTo: backTo } : {}),
      };
      out.hints.push(
        paused
          ? `${why} The session resumes at "${held.stageKey}" by itself once that is met.`
          : `${why} Its check sent the run back to "${backTo}": once that is met, advance to "${held.stageKey}" again.`
      );
    }
  }

  // Answered and back with the agent, not yet delivered or claimed — the same
  // open-agent-slot rule the continuation packet's `aiCanDo` uses.
  const answered = readSlots(session.expectedOutputs)
    .filter((s) => !!s?.answer && isOpenAgentSlot(s))
    .map((s) => s.label);
  if (answered.length > 0) {
    out.answered = answered;
    out.hints.push(
      `The person answered ${answered.length === 1 ? `"${answered[0]}"` : `${answered.length} outputs`} — read the answer (get_session aiCanDo) and continue.`
    );
  }

  const slots = readSlots(session.expectedOutputs);
  const owed = slots.filter((s) => isOwedSlot(s, slots)).length;
  if (owed > 0) {
    out.owedByPerson = owed;
    out.hints.push(
      phase === "complete"
        ? `Closed with ${owed} output${owed === 1 ? "" : "s"} still owed by the person — nothing retires ${owed === 1 ? "it" : "them"}: withdraw or hand over each one (see leftOwed).`
        : `${owed} output${owed === 1 ? " is" : "s are"} owed by the person — ask them in the session room (post_message to session.channelId).`
    );
  }

  if (input.playbookCandidates && input.playbookCandidates.length > 0) {
    out.playbookCandidates = input.playbookCandidates.slice(
      0,
      NUDGE_PLAYBOOK_CANDIDATES_MAX
    );
    out.hints.push(
      "No playbook: if one of playbookCandidates fits, follow it with update_session `followPlaybookId`. Offered once."
    );
  }

  if (phase === "update" && input.nextMove?.kind === "ready_to_close") {
    out.readyToClose = { reason: input.nextMove.reason };
    // Ready means every REQUIRED criterion passes, so what is still ungraded
    // here is optional.
    const ready =
      evaluation.criteria.length > 0
        ? "Every outcome is produced, every required criterion passes and nothing is owed"
        : "Every outcome is produced and nothing is owed";
    out.hints.push(
      out.ungradedCriteria
        ? `${ready}: grade the optional criteria above with evaluate_session, then close with complete_session (if a person worked in it, ask them in its room first).`
        : `${ready}: close with complete_session (if a person worked in it, ask them in its room first). If more work remains, declare it instead.`
    );
  }

  // Retrospective, at close only. Text, never a write. Read off the shared
  // verdict (`verdict.state`), not re-derived: "passing" = every REQUIRED
  // criterion passes, "failing" = a required one failed.
  if (phase === "complete") {
    const bound = !!session.playbookId || session.origin === "playbook";
    // No verdict given ⇒ no retrospective hint (never guessed).
    const state = evaluation.verdict?.state;
    if (bound && state === "failing") {
      out.hints.push(
        "A required criterion failed under a playbook: if its stage lessons caused it or would have prevented it, propose the patch with synap_update_playbook."
      );
    }
    if (state === "passing") {
      if (!bound) {
        out.hints.push(
          "Will this work repeat? If yes, synap_promote_session_to_playbook turns this session into a playbook; if not, ignore this."
        );
      }
      out.hints.push(
        "Capture what you learned that stays true: synap_ask first, then synap_capture (knowledge)."
      );
    }
  }

  return out.hints.length > 0 ? out : undefined;
}

/**
 * Pure pre-check before the next-move read: only a session with at least one
 * live declared slot, none of them still open on the agent and none owed by
 * the person, can read `ready_to_close` — so the batch read runs only then.
 */
export function mayBeReadyToClose(session: NudgeSessionLike): boolean {
  const slots = readSlots(session.expectedOutputs);
  return (
    slots.some((s) => s?.retiredAt == null) &&
    !slots.some((s) => isOpenAgentSlot(s)) &&
    !slots.some((s) => isOwedSlot(s, slots))
  );
}

/**
 * Stamp the offer ONCE. Atomic: only the call that flips the key wins, so two
 * concurrent updates never both carry the candidates. Owner-floored.
 */
export async function claimPlaybookOffer(
  sessionId: string,
  userId: string
): Promise<boolean> {
  const won = await db
    .update(focusSessions)
    .set({
      metadata: mergeSessionMetadata({
        [PLAYBOOK_OFFERED_AT_KEY]: new Date().toISOString(),
      }),
    })
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.userId, userId),
        drizzleSql`NOT (coalesce(${focusSessions.metadata}, '{}'::jsonb) ? ${PLAYBOOK_OFFERED_AT_KEY})`
      )
    )
    .returning({ id: focusSessions.id });
  return won.length > 0;
}

/** The fingerprint of a session's outputs — what the ready nudge is stamped for. */
export function outputsFingerprint(expectedOutputs: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(readSlots(expectedOutputs)))
    .digest("hex")
    .slice(0, 16);
}

/**
 * Stamp the `readyToClose` nudge ONCE for these outputs. Atomic like
 * {@link claimPlaybookOffer}: only the call that writes a NEW fingerprint
 * wins, so the nudge repeats only after the outputs changed. Owner-floored.
 */
export async function claimReadyToCloseNudge(
  sessionId: string,
  userId: string,
  fingerprint: string
): Promise<boolean> {
  const won = await db
    .update(focusSessions)
    .set({
      metadata: mergeSessionMetadata({
        [READY_TO_CLOSE_NUDGED_FOR_KEY]: fingerprint,
      }),
    })
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.userId, userId),
        drizzleSql`coalesce(${focusSessions.metadata} ->> ${READY_TO_CLOSE_NUDGED_FOR_KEY}, '') <> ${fingerprint}`
      )
    )
    .returning({ id: focusSessions.id });
  return won.length > 0;
}

/**
 * The door-side loader: read the evaluation summary (the shared read), rank
 * playbooks when an offer is due (update only), and compute. A failed read is
 * `unavailable`, never "nothing owed" — and never a thrown error: a nudge must
 * not fail the write it rides on.
 */
export async function loadSessionNudges(p: {
  session: FocusSession;
  phase: NudgePhase;
  userId: string;
  agentUserId?: string | null;
}): Promise<SessionNudges | SessionNudgesUnavailable | undefined> {
  let evaluation: SessionEvaluationSummary;
  try {
    evaluation = await loadSessionEvaluationSummary(p.session);
  } catch {
    return { status: "unavailable" };
  }
  let playbookCandidates: PlaybookCandidate[] | undefined;
  if (p.phase === "update" && shouldOfferPlaybooks(p.session)) {
    try {
      const ranked = await matchSessionTemplate({
        userId: p.userId,
        agentUserId: p.agentUserId ?? undefined,
        workspaceId: p.session.workspaceId,
        title: p.session.title,
        goal: p.session.goal,
        excludeGoalTemplates: true,
        subjectEntityId: p.session.subjectEntityId,
      });
      // Nothing matched: no stamp, so a later update (new words) may still
      // match. Something matched: offer it only if THIS call won the stamp.
      if (
        ranked.candidates.length > 0 &&
        (await claimPlaybookOffer(p.session.id, p.userId))
      ) {
        playbookCandidates = ranked.candidates.slice(
          0,
          NUDGE_PLAYBOOK_CANDIDATES_MAX
        );
      }
    } catch {
      // The offer is a courtesy; the owed criteria/stage nudges still stand.
    }
  }
  // F4: the next move, by THE rule, only when it could be `ready_to_close`.
  // A failed read omits the nudge (a courtesy), never claims "ready". Said
  // once per set of outputs (`claimReadyToCloseNudge`); orient's loose end
  // keeps listing the session until it is closed.
  let nextMove: Pick<ContinuationNextMove, "kind" | "reason"> | undefined;
  if (p.phase === "update" && mayBeReadyToClose(p.session)) {
    try {
      const [row] = await attachNextMove([p.session], { userId: p.userId });
      nextMove = row?.nextMove;
      if (
        nextMove?.kind === "ready_to_close" &&
        !(await claimReadyToCloseNudge(
          p.session.id,
          p.userId,
          outputsFingerprint(p.session.expectedOutputs)
        ))
      ) {
        nextMove = undefined;
      }
    } catch (err) {
      // The owed criteria/stage nudges still stand.
      logger.warn(
        { err, sessionId: p.session.id },
        "session nudges: ready_to_close NOT checked — no nudge"
      );
    }
  }
  return computeSessionNudges({
    session: p.session,
    evaluation,
    phase: p.phase,
    playbookCandidates,
    nextMove,
  });
}

/** Open sessions read before reporting "at least N". */
export const SESSIONS_OWING_GRADE_READ_CAP = 10;

export interface SessionsOwingGrade {
  count: number;
  /** True when the read cap was hit — "at least this many". */
  countIsLowerBound: boolean;
  /** Open sessions the caller OWNS (any agent working for them), any kind. */
  lens: "owned-open";
  items: Array<{
    id: string;
    title: string;
    ungraded: number;
    link: string;
  }>;
}

/**
 * orient's `sessionsOwingGrade`: open sessions this user owns (any kind — a
 * playbook run declares criteria as much as ad-hoc work does) that declare
 * criteria and hold at least one without a pass/fail verdict. Reads
 * the newest `SESSIONS_OWING_GRADE_READ_CAP` sessions WITH criteria, grades
 * them through the shared batch verdict (one query), keeps the owing ones.
 * Throws on a failed read — the caller reports `unavailable`.
 */
export async function listSessionsOwingGrade(
  userId: string
): Promise<SessionsOwingGrade> {
  const rows = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      title: focusSessions.title,
      goal: focusSessions.goal,
      criteria: focusSessions.criteria,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
        drizzleSql`(CASE WHEN jsonb_typeof(${focusSessions.criteria}) = 'array' THEN jsonb_array_length(${focusSessions.criteria}) ELSE 0 END) > 0`
      )
    )
    // SESSION-KIND-LENS-EXEMPT: a count + id/title summary for orient, never a page of session rows — every open kind that declares criteria owes its grade.
    .orderBy(desc(focusSessions.updatedAt))
    .limit(SESSIONS_OWING_GRADE_READ_CAP);
  const graded = await attachSessionVerdicts(rows);
  const owing = graded.filter((r) => (r.verdict?.unmeasured ?? 0) > 0);
  return {
    count: owing.length,
    countIsLowerBound: rows.length >= SESSIONS_OWING_GRADE_READ_CAP,
    lens: "owned-open",
    items: owing.map((r) => ({
      id: r.id,
      title: resolveSessionTitle(r),
      ungraded: r.verdict!.unmeasured,
      link: openLink(r.id),
    })),
  };
}
