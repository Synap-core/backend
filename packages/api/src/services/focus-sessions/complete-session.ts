/**
 * completeFocusSession — lifecycle close for a focus session.
 *
 * THE ONE CLOSE DOOR. Every terminal exit — `closed`, `cancelled`, `failed`,
 * from any surface — runs through here: MCP `synap_complete_session`,
 * session-recap, triage discard, and (since `routers/focus-sessions.ts`'s update
 * funnels a terminal `status` into this service) the tRPC and Hub REST doors
 * too. The dual path those two used to take is CLOSED; the older note here that
 * said otherwise outlived the fix and is corrected.
 *
 * Closes running playbook_run, stamps the terminal status + report, expires the
 * session-bound ephemeral proposals, emits the close event, and returns a
 * **proposal pack** (pending proposals for this session).
 *
 * ── WHAT HAPPENS TO OWED SLOTS ──────────────────────────────────────────────
 * A slot handed to the human (`owner: 'human'`) OUTLIVES the session on
 * `closed`, `failed` and `stale`: the work was declared, the session ended, and
 * somebody still has to do it. `listOwedSlots` reads them back regardless of
 * session status precisely so they cannot be lost by closing the window they
 * were declared in.
 *
 * `cancelled` is the one exit that ends the obligation — the work is not
 * happening — and it STAMPS them (`retiredAt` + `retiredReason`) rather than
 * deleting them. A receipt, like `delegatedAt` / `returnedAt`: the slot, its
 * blocker and its `owedSince` stay readable, the stamp is reversible, and
 * deletion would be the only irreversible operation in this subsystem.
 *
 * `stale` never reaches this door at all (it is not a terminal status; the
 * focus-session reaper stamps it directly), so its slots survive. That is the
 * INTENDED outcome and it is now stated rather than left to accident: a session
 * the reaper gave up on is the strongest case there is for the human still
 * owing what they said they would do.
 *
 * One kind of owed slot does end on `closed` / `failed` too (founder,
 * 2026-10-26): a `confirm` / `choose` ask is the AGENT's need, and it
 * is stamped `session_ended` (`retirementForClose`). An `act`, `provide` or
 * `form` ask, or a slot with no ask, is the person's deliverable and stays owed.
 *
 * ── WHAT HAPPENS TO ROOM QUESTIONS ──────────────────────────────────────────
 * Every exit stamps the room's still-open agent questions `closed:
 * session_ended` (never deleted): they leave needs-you and no later reply in
 * the room reads as their answer. A room another session that has not ended
 * still uses is left alone: its questions may be that work's. Before that, an
 * AGENT closing as `closed` / `failed` must say what becomes of each question
 * IT asked (`questionDispositions`), or the close is refused with the list:
 * an agent that walks away from its own questions leaves the person answering
 * into a void. A person's close, a cancel and the reapers are never refused.
 */
import { filerWord, readableOrFiledFor } from "../proposals/filer-view.js";
import {
  db,
  focusSessions,
  messages,
  playbookRuns,
  proposals,
  ProposalStatus,
  eq,
  ne,
  notInArray,
  and,
  asc,
  desc,
  drizzleSql,
  liveRunStatusWhere,
  playbooks,
  workspaces,
  stampOpenWorkerTargets,
  closeOpenRoomQuestions,
  openRoomQuestionIds,
  openRoomQuestionConditions,
  isNotSlotCopy,
  setSessionStatus,
  setRunStatus,
  oweSlotTransitions,
  workUnitActorOf,
  type WorkUnitActor,
  isAnothersPersonalRequest,
} from "@synap/database";
import { WORKER_TARGET_REASONS } from "@synap-core/types/workers";
import {
  isDeliverableOutstanding,
  LIVE_RUN_STATUSES,
} from "@synap-core/types/units";
import { ASK_LIMITS } from "@synap-core/types/ask";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import type { FocusSession } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import { retirementForClose } from "./owed-outputs.js";
import {
  readRoomPostMeta,
  questionShortId,
  type CloseQuestionDisposition,
} from "../messaging/room-post-kind.js";
import { settleSessionNeedsYou } from "./notify-needs-you.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
  WORKSPACE_MEMBERSHIP_MISS,
} from "../../utils/permission-check.js";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { projectRoomAsksNow } from "./room-projector.js";
import { expireSessionEphemerals } from "../proposals/expire-lapsed-proposals.js";
import {
  FOCUS_SESSION_SUBJECT_TYPE,
  FOCUS_SESSION_CLOSE_ACTION,
} from "./close-event.js";
import {
  isTerminalSessionStatus,
  SESSION_STATUSES,
  TERMINAL_SESSION_STATUSES,
} from "./session-statuses.js";
import {
  stopSessionWork,
  cancelRecordMetadataSql,
  type SessionCancelRecord,
} from "./cancel-session.js";
import {
  sessionClosedAs,
  type SessionVerdict,
} from "@synap-core/types/focus-sessions";
import { loadSessionEvaluationSummary } from "./evaluations/record.js";
import {
  boundReason,
  closedNotDoneItems,
  describeWaiting,
  hasOpenRequiredWork,
  hasWaiting,
  loadOpenRequiredWork,
  notDoneAtCloseError,
  ungradedAtClose,
  ungradedLine,
  type ClosedNotDoneRecord,
  type WaitingAtClose,
} from "./close-not-done.js";
import { sessionNameField } from "./session-update-goal.js";
import {
  NOT_TAKEN_REPORT_KEY,
  type NotTakenRecord,
} from "./session-closed-as.js";
import { createLogger } from "@synap-core/core";
import {
  isPinnedStrategy,
  metadataAfterUnpin,
  shouldDropPin,
} from "../playbooks/pinned-subject.js";
import { settleParentAutomationRunFromChild } from "@synap/jobs";
import { sessionGrantWorkspaceId } from "../../access/session-counted-spaces.js";
import { FOLLOWED_VIA_METADATA_KEY } from "./follow-markers.js";
import { goalCriteriaNotPassedLine } from "../tracks/goal-copies.js";
import { leaveUnreadableRequestsUnnamed } from "../proposals/record-gate.js";
import { openLink } from "../../utils/deep-links.js";

const logger = createLogger({ module: "complete-focus-session" });

/** The error a run carries when its session closed as `failed`. */
export const SESSION_FAILED_RUN_ERROR = "The session closed as failed.";

export interface CompleteFocusSessionParams {
  sessionId: string;
  userId: string;
  /**
   * The move that caused this close (a reaction, a Wait): recorded on the
   * session's transition, its retired slots' transitions AND its owed
   * `closed` fact, so a rule that hears the fact counts one link deeper.
   * Absent: the close starts a chain.
   */
  cause?: TransitionCause | null;
  agentUserId?: string;
  /** Short human-readable outcome — surfaced in session lists. */
  summary?: string;
  verificationReport?: Record<string, unknown> | null;
  /**
   * Which terminal state the session lands in. `closed` is the ordinary
   * completion; `cancelled` / `failed` are the same lifecycle exit with a
   * different verdict. ONE door for all three: every exit expires the
   * session-bound ephemerals and emits the close event, so a session that is
   * cancelled through the ordinary update door can no longer leave its drafts
   * alive and its dependents unblocked in silence.
   */
  terminalStatus?: "closed" | "cancelled" | "failed";
  /** Why it was cancelled — kept on `metadata.run.cancel`. Ignored unless `cancelled`. */
  cancelReason?: string;
  /**
   * The closing AGENT's reason for closing `closed` while required work it
   * can still move is open (`close-not-done.ts`). Without it such a close is
   * refused (NOT_DONE); with it the close goes through, the reason is posted
   * as one line in the session room, and it is recorded, with what was still
   * open, on `verification_report.closedNotDone`, in the close event and on
   * the result. Trimmed and clipped to 1000 characters; blank is no reason.
   * Read only with `agentUserId` and `terminalStatus: "closed"`.
   */
  notDoneReason?: string;
  /**
   * The closing AGENT's word on each question it asked in the room that is
   * still open. Required for every one of them on an agent's `closed` /
   * `failed` close (else {@link openQuestionsAtCloseError}); read only with
   * `agentUserId`.
   */
  questionDispositions?: CloseQuestionDisposition[];
  /**
   * The approval of an agent's PROPOSED close (the `focus_session/update`
   * executor): the agent whose `questionDispositions` ride on the proposal.
   * Its word on its own questions is applied as if it had closed directly;
   * it governs nothing (the person's approval already did) and refuses
   * nothing — a question it did not cover closes with the session.
   */
  approvedCloseOf?: string;
  /**
   * Who the session's transition names. Default: the agent when
   * `agentUserId` is set, else the person; the jobs closer slot (the reapers,
   * a run's end) passes the system.
   */
  actor?: WorkUnitActor;
  /**
   * The step is SKIPPED: an arm of a decision that chose another option (P5,
   * `decision-arms.ts`). Recorded on `verification_report.notTaken`, which
   * the dependency rule reads as `skipped` (it holds none of its
   * dependents). Read only on a `cancelled` close by the system actor; a
   * caller-sent report never carries it.
   */
  notTaken?: NotTakenRecord;
}

/** One of the closing agent's still-open questions, as the refusal lists it. */
export interface OpenQuestionAtClose {
  messageId: string;
  /** `Q-` + the first 8 characters of the message id — how agents show it in chat. */
  shortId: string;
  text: string;
  slotLabel: string | null;
}

export const OPEN_QUESTIONS_AT_CLOSE = "OPEN_QUESTIONS" as const;

/** Longest question text quoted back in the refusal sentence. */
const QUESTION_QUOTE_MAX = 120;

function clipText(s: string, max: number): string {
  const t = s.trim().replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * The refusal an agent's close gets while it leaves its own questions open.
 * The sentence carries the list, so a door that only forwards `message` still
 * tells the agent what to settle and how.
 */
export function openQuestionsAtCloseError(
  questions: OpenQuestionAtClose[]
): Error & {
  code: typeof OPEN_QUESTIONS_AT_CLOSE;
  openQuestions: OpenQuestionAtClose[];
} {
  const list = questions
    .map(
      (q) =>
        `${q.shortId} (messageId ${q.messageId}): "${clipText(q.text, QUESTION_QUOTE_MAX)}"`
    )
    .join("; ");
  return Object.assign(
    new Error(
      `Not closed: ${questions.length} question(s) you asked the person in this session's room are still open — ${list}. ` +
        "Settle each: relay the person's exact words (relay_answer), or close through the complete door with " +
        "questionDispositions (withdrawn with a note / keep_as_owed)."
    ),
    { code: OPEN_QUESTIONS_AT_CLOSE, openQuestions: questions }
  );
}

/**
 * The refusal body every close door answers {@link openQuestionsAtCloseError}
 * with (Hub `/complete`, Hub PATCH to a terminal status, MCP
 * `synap_complete_session`): one shape, whichever door the agent closed by.
 */
export function openQuestionsRefusal(
  err: Error & {
    code: typeof OPEN_QUESTIONS_AT_CLOSE;
    openQuestions: OpenQuestionAtClose[];
  }
): {
  status: "refused";
  reasonCode: typeof OPEN_QUESTIONS_AT_CLOSE;
  error: string;
  openQuestions: OpenQuestionAtClose[];
} {
  return {
    status: "refused",
    reasonCode: err.code,
    error: err.message,
    openQuestions: err.openQuestions,
  };
}

export function isOpenQuestionsAtCloseError(err: unknown): err is Error & {
  code: typeof OPEN_QUESTIONS_AT_CLOSE;
  openQuestions: OpenQuestionAtClose[];
} {
  return (
    err instanceof Error &&
    (err as { code?: unknown }).code === OPEN_QUESTIONS_AT_CLOSE
  );
}

/**
 * Match the agent's dispositions to its open questions. Pure. `uncovered` is
 * what the refusal lists; a disposition naming no open question of this agent
 * (answered meanwhile, someone else's, a typo) is counted, never applied.
 */
function planQuestionDispositions(
  open: readonly OpenQuestionAtClose[],
  dispositions: readonly CloseQuestionDisposition[] = []
): {
  uncovered: OpenQuestionAtClose[];
  withdrawn: Array<{ question: OpenQuestionAtClose; note?: string }>;
  keep: OpenQuestionAtClose[];
  unmatched: number;
} {
  const byId = new Map(open.map((q) => [q.messageId, q]));
  const decided = new Map<string, CloseQuestionDisposition>();
  let unmatched = 0;
  for (const d of dispositions) {
    if (byId.has(d.messageId)) decided.set(d.messageId, d);
    else unmatched += 1;
  }
  const withdrawn: Array<{ question: OpenQuestionAtClose; note?: string }> = [];
  const keep: OpenQuestionAtClose[] = [];
  const uncovered: OpenQuestionAtClose[] = [];
  for (const q of open) {
    const d = decided.get(q.messageId);
    if (d?.disposition === "withdrawn") {
      // The stamp's bound (`QuestionClosedSchema.note`).
      const note = d.note?.trim().slice(0, ASK_LIMITS.promptMaxChars);
      withdrawn.push({ question: q, ...(note ? { note } : {}) });
    } else if (d?.disposition === "keep_as_owed") keep.push(q);
    // No word, or a word that is neither: never read as "keep".
    else uncovered.push(q);
  }
  return { uncovered, withdrawn, keep, unmatched };
}

/**
 * Does another session that has not ended still use this room? Then the
 * room's open questions are not this session's to settle: the close neither
 * stamps them nor refuses over them (the guard migration 0358 applied to the
 * sessions that ended before the rule).
 */
async function roomUsedByAnotherLiveSession(
  channelId: string,
  sessionId: string
): Promise<boolean> {
  const [other] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.channelId, channelId),
        ne(focusSessions.id, sessionId),
        notInArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES])
      )
    )
    .limit(1);
  return !!other;
}

/** The agent's own still-open questions in a room, oldest first. */
async function loadAgentOpenQuestions(
  channelId: string,
  agentUserId: string
): Promise<OpenQuestionAtClose[]> {
  const rows = await db
    .select({
      id: messages.id,
      content: messages.content,
      metadata: messages.metadata,
    })
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channelId),
        eq(messages.routedTeammateId, agentUserId),
        ...openRoomQuestionConditions(messages),
        isNotSlotCopy(messages)
      )
    )
    .orderBy(asc(messages.timestamp))
    .limit(100);
  return rows.map((r) => ({
    messageId: r.id,
    shortId: questionShortId(r.id),
    text: r.content,
    slotLabel: readRoomPostMeta(r.metadata)?.slotLabel ?? null,
  }));
}

/** The slot `why` ceiling (`room-question-slot.ts`). */
const KEPT_WHY_MAX = 500;
/** A new slot's label: the question's first words. */
const KEPT_LABEL_MAX = 120;
/**
 * What a question kept owed past its session's close unblocks (decision E):
 * the session is over, so the answer only goes back to the agent that asked.
 */
const KEPT_QUESTION_UNBLOCKS = "The answer goes back to the agent that asked";

/**
 * Hand a question the agent keeps owed to the person, through the slot doors
 * that already do it: a question about a slot re-files on THAT slot
 * (`fileRoomQuestionOnSlot`, the block door); a slotless one becomes a new
 * human slot (`updateFocusSession` `addOutput`, governed like any agent
 * declaration). Returns the slot's stored label, or why it could not.
 */
async function keepQuestionOwed(p: {
  sessionId: string;
  channelId: string;
  userId: string;
  agentUserId: string;
  question: OpenQuestionAtClose;
}): Promise<{ label: string } | { warning: string }> {
  const { question } = p;
  const why = clipText(question.text, KEPT_WHY_MAX);
  if (question.slotLabel) {
    const { fileRoomQuestionOnSlot } = await import("./room-question-slot.js");
    const filed = await fileRoomQuestionOnSlot({
      channelId: p.channelId,
      slotLabel: question.slotLabel,
      question: question.text,
      unblocks: KEPT_QUESTION_UNBLOCKS,
      agentUserId: p.agentUserId,
      userId: p.userId,
    });
    if (filed.status === "blocked") return { label: filed.expectedLabel };
    if (filed.status === "already_done") {
      return {
        warning: `${question.shortId}: its slot "${question.slotLabel}" is already delivered, so nothing is left owed.`,
      };
    }
    if (filed.status !== "unknown_label") {
      return {
        warning: `${question.shortId} could not be kept owed (${filed.status}); it was closed with the session.`,
      };
    }
    // The slot it named is gone: keep it as a new slot, like a slotless one.
  }
  const label = clipText(question.text.split("\n")[0] ?? "", KEPT_LABEL_MAX);
  const { updateFocusSession } = await import("./update-session.js");
  const added = await updateFocusSession({
    sessionId: p.sessionId,
    userId: p.userId,
    agentUserId: p.agentUserId,
    addOutput: {
      kind: "decision",
      label: label || question.shortId,
      owner: "human",
      blockedReason: "decision",
      why,
      unblocks: KEPT_QUESTION_UNBLOCKS,
    },
  });
  if (added.status === "updated") return { label: label || question.shortId };
  if (added.status === "proposed") {
    return {
      warning: `${question.shortId}: keeping it owed was proposed for review (proposal ${added.proposalId}); the question closed with the session and the slot lands when that is approved.`,
    };
  }
  return {
    warning: `${question.shortId} could not be kept owed (${added.status === "denied" ? added.reason : added.status}); it was closed with the session.`,
  };
}

export type ProposalPackItem = {
  id: string;
  status: string;
  proposalType: string | null;
  summary: string | null;
  workspaceId: string | null;
  createdAt: Date | null;
};

export type CompleteFocusSessionResult = {
  session: FocusSession;
  /** Pending proposals attributed to this session (review pack). */
  pendingProposals: ProposalPackItem[];
  counts: {
    pending: number;
    /** expectedOutputs still status !== done (warn only — does not block close). */
    unfinishedOutputs: number;
    /**
     * Ephemeral proposals retired because this session closed — bound to it and
     * no longer answerable. Reported so the close is never a silent retirement.
     */
    expiredEphemerals: number;
    /**
     * Owed (human-owned, not-done) outputs RETIRED by this close: every one on
     * `cancelled`; only the `confirm` / `choose` asks on `closed` / `failed`
     * (`retirementForClose`).
     */
    retiredSlots: number;
    /** Room questions still open at the end, stamped `closed: session_ended`. */
    closedQuestions: number;
  };
  warnings: string[];
  /** `cancelled` only: what was stopped, what will finish, what already applied. */
  cancel?: SessionCancelRecord;
  /**
   * The session's grade against its criteria at close. A person's close is
   * never blocked by it (unmet required criteria close FLAGGED: a warning +
   * this); an agent's `closed` is (`close-not-done.ts`), unless it named why.
   */
  verdict?: SessionVerdict;
  /** An agent closed `closed` with required work open, and said why. */
  closedNotDone?: ClosedNotDoneRecord;
  /**
   * An agent's `closed`: required items not done that did not hold the close
   * because they wait on someone else (the person's check or review, a
   * pending proposal, a delegate). Absent when there were none.
   */
  waiting?: WaitingAtClose;
};

/**
 * The report this close writes: the caller's, with any `closedNotDone` or
 * `notTaken` it sent dropped (this door alone writes them: a sent `notTaken`
 * would free the step's dependents), plus the door's own records. An
 * explicit `null` (clear the report) stays `null`.
 */
export function withoutCallerCloseRecord(
  report: Record<string, unknown> | null | undefined,
  closedNotDone: ClosedNotDoneRecord | undefined,
  notTaken?: NotTakenRecord
): Record<string, unknown> | null | undefined {
  if (report === null) return null;
  const own = {
    ...(closedNotDone ? { closedNotDone } : {}),
    ...(notTaken ? { [NOT_TAKEN_REPORT_KEY]: notTaken } : {}),
  };
  if (report === undefined)
    return Object.keys(own).length > 0 ? own : undefined;
  const rest = { ...report };
  delete rest.closedNotDone;
  delete rest[NOT_TAKEN_REPORT_KEY];
  return { ...rest, ...own };
}

/**
 * The `verification_report` write for a close. MERGES (shallow) into whatever
 * is stored instead of replacing it: the CLI writes `codeQuality` into the
 * report mid-session, and a close that carried only a summary used to erase
 * it. An explicit `null` report still CLEARS. Returns `undefined` when the
 * close has nothing to say about the report.
 */
export function closeReportPatch(args: {
  summary?: string;
  verificationReport?: Record<string, unknown> | null;
  unfinishedOutputs: number;
}): Record<string, unknown> | null | undefined {
  const { summary, verificationReport, unfinishedOutputs } = args;
  if (verificationReport === null) return null;
  const patch = {
    ...(summary !== undefined ? { summary } : {}),
    ...(verificationReport ?? {}),
    ...(unfinishedOutputs > 0 ? { unfinishedOutputs } : {}),
  };
  return Object.keys(patch).length > 0 ? patch : undefined;
}

function packItem(row: typeof proposals.$inferSelect): ProposalPackItem {
  const data = (row.data ?? {}) as Record<string, unknown>;
  const summary =
    typeof data.summary === "string"
      ? data.summary
      : typeof data.targetName === "string"
        ? data.targetName
        : null;
  return {
    id: row.id,
    status: row.status,
    proposalType: row.proposalType ?? null,
    summary,
    workspaceId: row.workspaceId ?? null,
    createdAt: row.createdAt ?? null,
  };
}

export async function completeFocusSession(
  params: CompleteFocusSessionParams
): Promise<CompleteFocusSessionResult | null> {
  const { sessionId, summary, terminalStatus = "closed" } = params;

  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, sessionId),
      eq(focusSessions.userId, params.userId)
    ),
  });
  if (!session) return null;

  // Already-terminal guard lives HERE, in the one close door, not in each
  // caller: a second close would re-run the membrane, re-stamp `closedAt` and
  // re-emit the close event (the unblock reactor is idempotent by group key,
  // the automation matcher is not). Return the row as it stands, no side
  // effects — the caller asked for a closed session and has one.
  if (isTerminalSessionStatus(session.status)) {
    return {
      session: session as FocusSession,
      pendingProposals: [],
      counts: {
        pending: 0,
        unfinishedOutputs: 0,
        expiredEphemerals: 0,
        retiredSlots: 0,
        closedQuestions: 0,
      },
      warnings: [],
    };
  }

  // THE AGENT'S OWN QUESTIONS, before governance: a refused close files no
  // proposal and changes nothing. A cancel is exempt — abandoning the work is
  // the disposition — and so is every close no agent made.
  const questionsOf = params.agentUserId ?? params.approvedCloseOf;
  const roomShared = session.channelId
    ? await roomUsedByAnotherLiveSession(session.channelId, sessionId)
    : false;
  const agentQuestions =
    questionsOf && session.channelId && terminalStatus !== "cancelled"
      ? planQuestionDispositions(
          await loadAgentOpenQuestions(session.channelId, questionsOf),
          params.questionDispositions
        )
      : null;
  if (
    params.agentUserId &&
    !roomShared &&
    agentQuestions &&
    agentQuestions.uncovered.length > 0
  ) {
    throw openQuestionsAtCloseError(agentQuestions.uncovered);
  }

  // "DONE" IS CHECKED, NOT CLAIMED (F11, `close-not-done.ts`), also before
  // governance: an agent's `closed` while a required criterion does not pass
  // or a required agent-owned outcome is open is refused, unless it names
  // why. A person's close, an approval and an automatic close are never
  // checked (they carry no `agentUserId`).
  let closedNotDone: ClosedNotDoneRecord | undefined;
  let waitingAtClose: WaitingAtClose | undefined;
  let gradedAfterClose: string[] | undefined;
  if (params.agentUserId && terminalStatus === "closed") {
    const openWork = await loadOpenRequiredWork(session);
    if (hasWaiting(openWork)) waitingAtClose = openWork.waiting;
    // Set on every agent's close, empty too: it says whose rule grades it.
    gradedAfterClose = openWork.gradedAfterClose ?? [];
    if (hasOpenRequiredWork(openWork)) {
      const reason = boundReason(params.notDoneReason);
      if (!reason) throw notDoneAtCloseError(openWork);
      closedNotDone = {
        criteria: openWork.criteria,
        outcomes: openWork.outcomes,
        owedByPerson: openWork.owedByPerson,
        unreadMessages: openWork.unreadMessages,
        reason,
        by: params.agentUserId,
        at: new Date().toISOString(),
      };
    }
  }
  // `closedNotDone` is written by this door only: a caller-sent one is
  // dropped. An explicit `null` report (clear it) is honoured as sent; the
  // record then lives in the room line, the close event and the result.
  // A skip (P5) is the system's, on a cancel only (`decision-arms.ts`).
  const notTaken =
    terminalStatus === "cancelled" && params.actor?.kind === "system"
      ? params.notTaken
      : undefined;
  const verificationReport = withoutCallerCloseRecord(
    params.verificationReport,
    closedNotDone,
    notTaken
  );

  // Lifecycle close must not be blocked by session forceProposeWrites (pack mode).
  // ignoreSessionForcePropose keeps auto-approve / execute path for complete only.
  // When a proposal is still required, gate data carries goal + summary so the
  // proposal card and focus_session/update executor can complete the session.
  const perm = await checkPermissionOrPropose({
    userId: params.userId,
    agentUserId: params.agentUserId,
    workspaceId: session.workspaceId,
    // The key's grant: a project-only session counts in its project's spaces
    // (`session-counted-spaces.ts`); governance stays at its home.
    grantWorkspaceId: await sessionGrantWorkspaceId(session, {
      subjectType: "focus_session",
      action: "update",
      data: { id: sessionId },
    }),
    // Attribute + honor pack-mode escape: stamp would force-propose without
    // ignoreSessionForcePropose; both must be set for lifecycle complete.
    sessionId,
    subjectType: "focus_session",
    action: "update",
    source: "intelligence",
    data: {
      id: sessionId,
      status: terminalStatus,
      goal: session.goal,
      ...sessionNameField(session),
      previousStatus: session.status,
      ...(summary !== undefined ? { sessionSummary: summary } : {}),
      ...(verificationReport != null ? { verificationReport } : {}),
      // A proposed close carries the agent's word on its own questions, so
      // the approval applies it (`approvedCloseOf`) instead of dropping it.
      ...(params.agentUserId && params.questionDispositions?.length
        ? { questionDispositions: params.questionDispositions }
        : {}),
    },
    ignoreSessionForcePropose: true,
  });

  // The pod's own close (a reaper, a sweep) must not leave a session open
  // forever because its space no longer exists. ONLY that case: in a space that
  // exists, a removed member stays refused, because the membership rung returns
  // before the space's governance rules, and the close event reaches its
  // automations.
  const orphanedSystemClose =
    "denied" in perm &&
    perm.denied &&
    perm.reason === WORKSPACE_MEMBERSHIP_MISS &&
    params.actor?.kind === "system" &&
    !params.agentUserId &&
    !!session.workspaceId &&
    !(await db.query.workspaces.findFirst({
      where: eq(workspaces.id, session.workspaceId),
      columns: { id: true },
    }));

  if ("denied" in perm && perm.denied && !orphanedSystemClose) {
    throw Object.assign(new Error(perm.reason), { code: "FORBIDDEN" });
  }
  if ("proposalId" in perm) {
    // Hub REST surfaces proposalId/summary/review*; human approve runs
    // focus_session/update which reuses completeFocusSession (no agentUserId).
    throw Object.assign(
      new Error(
        proposedMessageFor(
          perm.proposalType,
          "Session completion proposed for review — approval required"
        )
      ),
      {
        code: "FORBIDDEN",
        proposalId: perm.proposalId,
        proposalType: perm.proposalType,
        summary: perm.summary,
        reasoning: perm.reasoning,
        reviewPath: perm.reviewPath,
        reviewUrl: perm.reviewUrl,
      }
    );
  }

  const [run] = await db
    .select()
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, sessionId),
        // LIVE, not just `running`: a run the reaper parked as
        // `waiting_on_you` must still finish when its session does.
        liveRunStatusWhere(playbookRuns.status)
      )
    )
    .limit(1);

  // `keep_as_owed`, through the slot doors, before the close takes the row
  // lock: the slots it hands over are then in the array the retirement reads,
  // and `keep` exempts them by label.
  const warnings: string[] = [];
  const keep = new Set<string>();
  if (agentQuestions && questionsOf && session.channelId) {
    for (const question of agentQuestions.keep) {
      const kept = await keepQuestionOwed({
        sessionId,
        channelId: session.channelId,
        userId: params.userId,
        agentUserId: questionsOf,
        question,
      });
      if ("label" in kept) keep.add(kept.label);
      else warnings.push(kept.warning);
    }
    if (agentQuestions.unmatched > 0) {
      warnings.push(
        `${agentQuestions.unmatched} question disposition(s) named no open question of yours in this room — ignored.`
      );
    }
  }

  if (run) {
    // The run's terminal status FOLLOWS how the session closed. Stamping
    // `completed` on a failed/cancelled close hid the failure from the parent
    // automation run (the settle helper only reacts to a `failed` child).
    const runStatus =
      terminalStatus === "failed"
        ? "failed"
        : terminalStatus === "cancelled"
          ? "cancelled"
          : "completed";
    // COMPARE-AND-SET: the run was read LIVE above, but a turn's end, the
    // reaper or a cancel can settle it between that read and this write. Its
    // verdict then stands (a run that completed is not re-stamped `cancelled`
    // by a late close), and nothing is settled again.
    const { rows: ended } = await setRunStatus(db, {
      runId: run.id,
      from: LIVE_RUN_STATUSES,
      to: runStatus,
      // The same mover as the session's own close.
      actor: params.actor ?? workUnitActorOf(params.userId, params.agentUserId),
      reason: `Its session was ${terminalStatus}.`,
      set: {
        completedAt: new Date(),
        error: runStatus === "failed" ? SESSION_FAILED_RUN_ERROR : null,
      },
    });
    if (ended.length > 0) {
      // The parent automation run settles from its children (never throws).
      await settleParentAutomationRunFromChild({ playbookRunId: run.id });
    } else {
      logger.info(
        { sessionId, runId: run.id, wanted: runStatus },
        "complete-session: the run was settled by another writer first; its verdict stands"
      );
    }
  }

  // THE owed floor (`isDeliverableOutstanding`): a retired or OPTIONAL slot is
  // owed by nobody, so it is no reason to warn.
  const unfinishedOutputs = (
    (session.expectedOutputs as ExpectedOutput[] | null) ?? []
  ).filter((o) => isDeliverableOutstanding(o)).length;

  // The close retires slots (see the header: all of them on cancel, the
  // agent's confirm/choose asks otherwise). Stamped, never deleted. Computed
  // inside the update's own transaction, from a ROW-LOCKED read, and only there.
  //
  // WHY NOT FROM `session` ABOVE. That row was loaded BEFORE the governance
  // membrane, which is an await of unbounded duration (it can hit the policy
  // engine and write a proposal). `expectedOutputs` is JSONB written WHOLESALE
  // by five other doors — attest, satisfy, delegate, return, the update merge —
  // every one of which takes `FOR UPDATE` precisely because a stale read here is
  // a lost write. This one did not, and it does not merely lose the retirement:
  // it writes the WHOLE array back, so an attestation landing during the
  // membrane was silently reverted, receipt and all.
  let retiredSlots = 0;
  let closedQuestions = 0;

  if (closedNotDone) {
    warnings.push(
      `Closed with required work still open (${closedNotDoneItems(closedNotDone)}), for the reason you gave: "${closedNotDone.reason}".`
    );
  }
  const ungraded = ungradedLine(
    { criteria: closedNotDone?.criteria ?? [], gradedAfterClose },
    openLink(sessionId)
  );
  if (ungraded) warnings.push(ungraded);
  const waitingLine = waitingAtClose ? describeWaiting(waitingAtClose) : null;
  if (waitingLine) warnings.push(waitingLine);

  if (unfinishedOutputs > 0) {
    warnings.push(
      `${unfinishedOutputs} expected output(s) still not marked done — session closed anyway (warn-only).`
    );
  }

  // CANCEL IS CANCEL (cancel-session.ts): the INTENT commits with the status —
  // only now, after the gate let the cancel through (a proposed cancel stops
  // nothing). The stop itself runs after the commit, holding no lock.
  let cancel: SessionCancelRecord | undefined =
    terminalStatus === "cancelled"
      ? {
          at: new Date().toISOString(),
          by: params.agentUserId ?? params.userId,
          ...(params.cancelReason ? { reason: params.cancelReason } : {}),
          state: "stopping",
          stopped: [],
          notStoppable: [],
          notLinked: [],
          stopFailed: [],
          finished: [],
        }
      : undefined;

  const reportPatch = closeReportPatch({
    summary,
    verificationReport,
    unfinishedOutputs,
  });

  // The close's event (plan E2): owed in the transaction below, with the
  // data it carries. Its grade is read HERE, outside the transaction: a read
  // on the pool from inside it would hold the row lock for a second
  // connection (and, on a one-connection database, wait on itself).
  const grades = await loadSessionEvaluationSummary(session);
  const closeVerdict = grades.verdict;
  let closeOwed: OwedEvent | undefined;
  const updated = await db.transaction(async (tx) => {
    // Every exit may retire a slot now, so every exit reads the array under
    // the lock it writes it with.
    const [locked] = await tx
      .select({ expectedOutputs: focusSessions.expectedOutputs })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .for("update");
    const lockedOutputs: ExpectedOutput[] = Array.isArray(
      locked?.expectedOutputs
    )
      ? (locked.expectedOutputs as ExpectedOutput[])
      : [];
    const retirement = retirementForClose(
      lockedOutputs,
      terminalStatus,
      new Date(),
      keep
    );
    retiredSlots = retirement?.retiredSlots ?? 0;

    // The room's questions end with the session, in the same transaction as
    // the status: a session is never terminal over an open question. The
    // agent's withdrawals first (its note is the record), then whatever is
    // still open — the questions it kept owed included: their slot carries
    // them on now.
    if (session.channelId) {
      const at = new Date().toISOString();
      for (const { question, note } of agentQuestions?.withdrawn ?? []) {
        await closeOpenRoomQuestions(tx, {
          channelId: session.channelId,
          messageIds: [question.messageId],
          askedBy: questionsOf,
          closed: {
            reason: "withdrawn",
            at,
            ...(questionsOf ? { by: questionsOf } : {}),
            ...(note ? { note } : {}),
          },
        });
      }
      // A slot's card closes from the slot (room projector, after commit);
      // only a question about no slot is closed here. Both are counted.
      if (!roomShared) {
        closedQuestions = (
          await openRoomQuestionIds(tx, { channelId: session.channelId })
        ).length;
        await closeOpenRoomQuestions(tx, {
          channelId: session.channelId,
          slotless: true,
          closed: { reason: "session_ended", at },
        });
      }
    }

    // The one session status write, from whatever it stands at (the row is
    // locked above; the already-terminal guard ran on the load): the close
    // owes its transition beside the `focus_session.closed` event below.
    const { rows } = await setSessionStatus(tx, {
      sessionId,
      from: SESSION_STATUSES,
      to: terminalStatus,
      actor: params.actor ?? workUnitActorOf(params.userId, params.agentUserId),
      reason: params.cancelReason ?? null,
      cause: params.cause ?? null,
      set: {
        closedAt: new Date(),
        ...(retirement ? { expectedOutputs: retirement.outputs } : {}),
        ...(cancel ? { metadata: cancelRecordMetadataSql(cancel) } : {}),
        ...(reportPatch === null
          ? { verificationReport: null }
          : reportPatch
            ? {
                // Shallow merge in SQL, inside this UPDATE, so a report written
                // since the load above is merged into, never overwritten.
                verificationReport: drizzleSql`(CASE WHEN jsonb_typeof(${focusSessions.verificationReport}) = 'object' THEN ${focusSessions.verificationReport} ELSE '{}'::jsonb END) || ${JSON.stringify(reportPatch)}::jsonb`,
              }
            : {}),
      },
    });
    // The slots the close retired moved (→ retired): owed in the close's own
    // transaction. Nothing when the close retired none.
    if (retirement && rows.length > 0) {
      await oweSlotTransitions(tx, {
        sessionId,
        before: lockedOutputs,
        after: retirement.outputs,
        actor:
          params.actor ?? workUnitActorOf(params.userId, params.agentUserId),
        reason: `Its session was ${terminalStatus}.`,
        cause: params.cause ?? null,
      });
    }
    // THE CLOSE EVENT is OWED here, in the close's own transaction
    // (durable-events plan E2, FULL delivery): it commits iff the close does.
    // The one owed fact is BOTH halves: its delivery appends the ONE `events`
    // history row (through the shared repository, so its hooks run) and only
    // then fans out to every reactor; the sweeper delivers it if the dispatch
    // after commit is lost. Its data is the close as it now stands, with the
    // grade read before the transaction (the close changes neither the
    // criteria nor their evaluations).
    const closed = rows[0];
    // No row moved (the session is gone): nothing is closed, so nothing
    // above commits either (its questions stay open) and no fact is owed.
    if (!closed) {
      throw new Error(
        `Focus session ${sessionId} was not closed: no row moved`
      );
    }
    closeOwed = await oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action: FOCUS_SESSION_CLOSE_ACTION,
      subjectId: closed.id,
      userId: params.userId,
      workspaceId: closed.workspaceId,
      sessionId: closed.id,
      agentUserId: params.agentUserId ?? null,
      source: params.agentUserId ? "intelligence" : "api",
      data: closeEventDataOf(closed, {
        userId: params.userId,
        summary,
        verdict: closeVerdict,
        closedNotDone,
        gradedAfterClose,
      }),
      cause: params.cause ?? null,
      delivery: "full",
    });
    return closed;
  });

  // A successful close drops this subject from that playbook's pin list.
  // Cancel and fail keep it. The already-terminal guard above returned
  // before any write, and a proposal threw before this transaction, so
  // neither of those unpins. The close has committed: a failed unpin is
  // logged and does not roll it back. Version is not bumped — the list is
  // metadata, not the definition.
  if (shouldDropPin(terminalStatus) && updated) {
    await unpinClosedSubject({
      playbookId: session.playbookId,
      subjectEntityId: session.subjectEntityId,
    });
  }

  // A stage worker's targets the session never settled are `skipped` /
  // `session_closed` — "unfinished" is a mark, never an absence (work model
  // L4). Every exit, after the commit; first verdict wins, so a target already
  // settled keeps its result. A failed stamp never rolls the close back.
  if (updated) {
    try {
      await stampOpenWorkerTargets({
        sessionId,
        result: "skipped",
        reason: WORKER_TARGET_REASONS.sessionClosed,
      });
    } catch (err) {
      logger.warn(
        { err, sessionId },
        "worker targets not stamped on close (the close stands)"
      );
    }
  }

  // The stop, AFTER the commit: no lock is held across its calls and nothing it
  // does can roll the cancel back. It never throws — a failed stop lands in
  // `stopFailed`. The outcome is the record's second write.
  if (cancel) {
    const outcome = await stopSessionWork({
      session: {
        id: session.id,
        userId: params.userId,
        channelId: session.channelId ?? null,
      },
    });
    cancel = { ...cancel, state: "done", ...outcome };
    try {
      const [recorded] = await db
        .update(focusSessions)
        .set({ metadata: cancelRecordMetadataSql(cancel) })
        .where(eq(focusSessions.id, sessionId))
        .returning();
      if (recorded) updated.metadata = recorded.metadata;
    } catch (err) {
      warnings.push(
        `The session is cancelled, but what the cancel stopped could not be recorded on it (${err instanceof Error ? err.message : String(err)}).`
      );
    }
    if (outcome.notStoppable.length > 0) {
      warnings.push(
        `${outcome.notStoppable.length} piece(s) of work were already running and could not be stopped — they will finish.`
      );
    }
    if (outcome.stopFailed.length > 0) {
      warnings.push(
        `${outcome.stopFailed.length} stop(s) failed — the session is cancelled anyway; see cancel.stopFailed for why.`
      );
    }
    if (outcome.notLinked.length > 0) {
      warnings.push(
        `${outcome.notLinked.length} import job(s) name no session, so this cancel cannot tell whether they belong to it — they will run.`
      );
    }
  }

  // The session is closed, so its EPHEMERAL proposals are no longer answerable.
  // A capability run is an outbound call bound to this session — urgent for
  // minutes, worthless after. OpenID CIBA's rule is the one to follow here: a
  // server should "terminate the authentication when it knows the client is no
  // longer interested in the result". Session close IS that signal; the 6h cron
  // is only the backstop for sessions that die without a clean close.
  //
  // Runs BEFORE the pack query below so the pack reports what is really still
  // owed, not rows this call is about to retire. Best-effort and never throws —
  // a session must close even if the sweep fails. Only classes WITH a lifetime
  // are touched: a proposed entity or a merge candidate created during a session
  // outlives it by design.
  //
  // NOTE how this composes with owed slots: expiring an ephemeral can retire the
  // only answer a still-pending slot had, so a close genuinely leaves MORE work
  // undone than it found. That is why owed slots must SURVIVE the close rather
  // than be swept with it — and why both counts are reported out loud instead of
  // being absorbed silently.
  const expiredEphemerals = await expireSessionEphemerals(sessionId);

  // A secret handed over for an ask was readable by the asking agent "in this
  // session": the session ended, so the read does too. Never blocks the
  // close: a failure is logged, and the read still ends with its TTL.
  await import("./provide-secret-grant.js")
    .then((m) => m.revokeSessionProvidedGrants(sessionId))
    .catch((err: unknown) =>
      logger.error(
        { err, sessionId },
        "could not revoke the reads granted in this session"
      )
    );

  // Proposal pack — pending rows attributed to this session.
  const pendingRows = await db
    .select()
    .from(proposals)
    .where(
      and(
        eq(proposals.sessionId, sessionId),
        readableOrFiledFor(params.userId),
        eq(proposals.status, ProposalStatus.PENDING)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(100);

  const pendingProposals = (
    await leaveUnreadableRequestsUnnamed(pendingRows, { userId: params.userId })
  ).map((row) =>
    isAnothersPersonalRequest(row, params.userId)
      ? {
          id: row.id,
          status: filerWord(row.status),
          proposalType: null,
          summary: null,
          workspaceId: null,
          createdAt: null,
        }
      : packItem(row)
  );

  // Say it out loud. Expiry is honest only if the person closing the session
  // learns it happened — a silent retirement is the lying-count defect the C2
  // TTL removal was about, wearing a different hat.
  // Same rule as the ephemeral sweep below: a retirement nobody is told about is
  // a silent one. Say which slots stopped being owed and why.
  if (retiredSlots > 0) {
    warnings.push(
      terminalStatus === "cancelled"
        ? `${retiredSlots} output(s) you owed were retired because this session was ` +
            `cancelled — they are stamped, not deleted, and stay readable on the session.`
        : `${retiredSlots} question(s) waiting for your yes/no or choice were retired because ` +
            `the session ended — they are stamped, not deleted, and stay readable on the session.`
    );
  }

  if (closedQuestions > 0) {
    warnings.push(
      `${closedQuestions} question(s) still open in the room were closed because the session ` +
        `ended — they are stamped, not deleted, and stay readable in the room.`
    );
  }

  // Nothing left for the person here: the "this session needs you" rows leave
  // the bell too. Never throws.
  await settleSessionNeedsYou(sessionId);

  if (expiredEphemerals > 0) {
    warnings.push(
      `${expiredEphemerals} unanswered capability run(s) expired with this session — ` +
        `they were bound to it and are no longer actionable.`
    );
  }

  // The grade at close. For a person's close it is computed, never enforced
  // (founder decision: their close never blocks on criteria); an agent's
  // `closed` was checked above (F11). Unmet required criteria are said out loud.
  const verdict = closeVerdict;
  if (verdict.requiredUnmet > 0) {
    warnings.push(
      `${verdict.requiredUnmet} required criteri${verdict.requiredUnmet === 1 ? "on" : "a"} not met — session closed anyway, flagged.`
    );
  }

  // Closed without passing the goal's criterion it was started for: never
  // required, so the count above does not say it.
  const goalNotPassed =
    terminalStatus === "closed"
      ? goalCriteriaNotPassedLine(
          { trackId: session.trackId ?? null, criteria: grades.criteria },
          grades.evaluations
        )
      : null;
  if (goalNotPassed) warnings.push(goalNotPassed);

  // The override is said where the person reads the work: ONE system line in
  // the session's room (no room is minted for it). The close has committed; a
  // failed post is said in the warnings, never swallowed.
  if (closedNotDone && updated.channelId) {
    try {
      const { postChannelMessage } =
        await import("../messaging/post-message.js");
      const { byPod, byNobody } = ungradedAtClose({
        criteria: closedNotDone.criteria,
        gradedAfterClose,
      });
      await postChannelMessage({
        channelId: updated.channelId,
        content: [
          `Closed with required work still open (${closedNotDoneItems(closedNotDone)}). The agent's reason: ${closedNotDone.reason}`,
          ...(byPod.length > 0
            ? [`The pod grades these now: ${byPod.join(", ")}.`]
            : []),
          ...(byNobody.length > 0
            ? [`Not graded: ${byNobody.join(", ")}.`]
            : []),
        ].join("\n"),
        role: "system",
        triggerAI: false,
        userId: params.userId,
      });
    } catch (err) {
      logger.warn(
        { err, sessionId },
        "the close-anyway reason could not be posted in the room"
      );
      warnings.push(
        "Your reason could not be posted in the session room; it is on the close event and in this reply."
      );
    }
  }

  // ── THE CLOSE EVENT ────────────────────────────────────────────────────────
  // Owed in the close's transaction above (FULL delivery): delivered now,
  // after commit. One fact, both halves: the persisted `events` row (the Why
  // spine, session history, Hub SSE) is appended FIRST, then the reactors
  // (the automation matcher, the unblock reactor, webhooks...), each once.
  // Never throws; what fails stays owed and the sweeper retries it.
  if (closeOwed) await dispatchOwed(closeOwed);
  // The ended session's slot cards close now, not at the next outbox drain.
  await projectRoomAsksNow(sessionId);

  return {
    session: updated,
    pendingProposals,
    counts: {
      pending: pendingProposals.length,
      unfinishedOutputs,
      expiredEphemerals,
      retiredSlots,
      closedQuestions,
    },
    warnings,
    ...(cancel ? { cancel } : {}),
    verdict,
    ...(closedNotDone ? { closedNotDone } : {}),
    ...(waitingAtClose ? { waiting: waitingAtClose } : {}),
  };
}

/**
 * Remove the closed session's subject from its playbook's pin list.
 * No-op when the playbook is not pinned, or the id is not on the list.
 * Never throws — the close has already committed.
 */
async function unpinClosedSubject(session: {
  playbookId: string | null;
  subjectEntityId: string | null;
}): Promise<void> {
  if (!session.playbookId || !session.subjectEntityId) return;
  try {
    const [playbook] = await db
      .select({
        id: playbooks.id,
        inputStrategy: playbooks.inputStrategy,
        metadata: playbooks.metadata,
      })
      .from(playbooks)
      .where(eq(playbooks.id, session.playbookId))
      .limit(1);
    if (!playbook || !isPinnedStrategy(playbook.inputStrategy)) return;
    const next = metadataAfterUnpin(playbook.metadata, session.subjectEntityId);
    if (!next) return;
    await db
      .update(playbooks)
      .set({ metadata: next, updatedAt: new Date() })
      .where(eq(playbooks.id, playbook.id));
  } catch (err) {
    logger.error(
      {
        err,
        playbookId: session.playbookId,
        subjectEntityId: session.subjectEntityId,
      },
      "closed session did not drop its pin"
    );
  }
}

/** The `focus_session.closed` event's data (`SessionClosedPayload`). */
type CloseEventData = Record<string, unknown>;

/**
 * The close event's data, from the closed row: built ONCE, in the close's
 * transaction (owed) and logged and emitted after commit, the same object.
 */
function closeEventDataOf(
  closed: FocusSession,
  close: {
    userId: string;
    summary: string | undefined;
    verdict: SessionVerdict;
    closedNotDone: ClosedNotDoneRecord | undefined;
    /** What the close said the pod grades now (`agent-close-grade.ts`). */
    gradedAfterClose: string[] | undefined;
  }
): CloseEventData {
  const { summary, verdict, closedNotDone, gradedAfterClose } = close;
  return {
    sessionId: closed.id,
    workspaceId: closed.workspaceId,
    projectId: closed.projectId,
    userId: close.userId,
    subjectId: closed.subjectEntityId,
    playbookId: closed.playbookId,
    origin: closed.origin,
    goal: closed.goal,
    status: closed.status,
    ...(summary !== undefined ? { summary } : {}),
    // Additive: reactors that do not know it ignore it.
    verdict,
    ...(closedNotDone ? { closedNotDone } : {}),
    ...(gradedAfterClose ? { gradedAfterClose } : {}),
    // How the run ended, as a playbook link reads it (`run_ended`) and the
    // dependency rule reads "delivered": THE derivation (`sessionClosedAs`);
    // and whether the session was only ATTACHED to its playbook, not run
    // under it. Every exit is terminal; a status that is not reads not_done.
    closedAs:
      sessionClosedAs(closed.status, closedNotDone != null) ?? "not_done",
    attached:
      (closed.metadata as Record<string, unknown> | null)?.[
        FOLLOWED_VIA_METADATA_KEY
      ] != null,
  };
}
