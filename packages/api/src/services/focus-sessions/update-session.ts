/**
 * updateFocusSession — shared service behind the MCP `synap_update_session` tool.
 *
 * Mirrors createFocusSession / completeFocusSession: owns the load, governance
 * gate, the read-modify-write of the JSONB `expectedOutputs` array (row-locked
 * transaction to avoid TOCTOU), and the `stage_changed` side-effect. Extracted
 * verbatim from the MCP adapter so the tool handler just delegates + shapes the
 * response.
 *
 * NOTE: this is the MCP door's field set (goal/status(active|paused)/progress/
 * currentStage + addOutput/completeOutput/expectedOutputs + addAgentId). The Hub REST PATCH
 * /focus-sessions/:id supports a wider set (channelId, correlationId, agentIds,
 * verificationReport, metadata, status=closed, realtime event) WITHOUT the
 * output RMW lock — they are intentionally distinct doors, not unified here.
 */

import type { ClaimHeldByCriterion } from "./satisfy-expected-output.js";
import type { PlaybookRunner } from "@synap/playbooks";
import type { WorkProtocol } from "@synap-core/types/agents";
import type { EnterStageResult } from "../playbooks/stage-runner.js";
import { dispatchNeedsYou, oweSessionNeedsYou } from "./needs-you-raised.js";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, type OwedEvent } from "@synap/events";
import { oweOwnAskWithdrawn } from "./own-ask-withdrawn.js";
import {
  armEventEndWait,
  db,
  focusSessions,
  eq,
  and,
  or,
  proposals,
  drizzleSql,
  LifecycleConflictError,
  oweSlotTransitions,
  gradesComeDueOf,
  stampOwedSinceOnDue,
  workUnitActorOf,
  writeSessionPatch,
  personTouchedSubjectIds,
  playbookRuns,
  playbooks,
  SESSION_STARTED_BY_AGENT_KEY,
} from "@synap/database";
import type { SQL } from "@synap/database";
import {
  lifecycleConflictOf,
  type LifecycleConflictResult,
} from "../lifecycle/conflict.js";
import {
  BLOCKED_REASONS,
  OUTPUT_RETIRED_REASONS,
  OUTPUT_REF_KINDS,
  collectPlaybookCriteria,
  type ExpectedOutput,
  type SessionCriterion,
} from "@synap/playbooks";
import {
  sessionCriterionSchema,
  storedSessionCriteriaSchema,
} from "../../schemas/session-criteria.js";
import { ObjectCommentAnchorSchema } from "../../utils/message-anchor.js";
import { outputLandingSchema } from "../../schemas/playbook-definition.js";
import { openLink } from "../../utils/deep-links.js";
import { isHttpUrl } from "@synap/shared-utils";
import {
  ASK_ANSWER_BY_PAST_MESSAGE,
  ASK_LOOKED_AT_KINDS,
  AnswerProvenanceSchema,
  AskAnswerValueSchema,
  AskCauseSchema,
  AskSchema,
  isAskAnswerByPast,
  AskSnapshotSchema,
  PendingRelayedAnswerSchema,
  askFingerprint,
  effectiveSlotAsk,
  type AnswerProvenance,
  type AskAnswerValue,
  type AskCause,
  type AskSnapshot,
  type AskResolvedBy,
  type AskResolvesWhen,
  type PendingRelayedAnswer,
} from "@synap-core/types/ask";
import {
  AskSlotWireFieldsSchema,
  type AskCost,
} from "@synap-core/types/ask/envelope";
import type {
  OutputRefKind,
  SlotAnswerProvenance,
  SlotAnswerValue,
  SlotAskCause,
  SlotAskLookedAtKind,
  SlotAskSnapshot,
  SlotBlocks,
  SlotClearedBy,
  SlotPendingRelay,
} from "@synap/playbooks";
import {
  criteriaNamingNoOutput,
  stepDateRefusal,
  stepTimePatch,
  type ThingBlockerBlocks,
  type ThingBlockerClearedBy,
} from "@synap-core/types/units";
import { normalizeExpectedLabel } from "./satisfy-expected-output.js";
import { restatedAskHints, withoutRestatedWhy } from "./ask-text.js";
import {
  declinedReaskError,
  isIdenticalReaskOfDecline,
  type ReaskSlotLite,
} from "./declined-reask.js";
import {
  carrySlotKeys,
  declaredSlotKey,
  deriveSlotKeys,
  isRetiredSlot,
  storedTwins,
} from "./slot-keys.js";
import {
  dedupedQuestionWarning,
  isOpenQuestionSlot,
  openTwinQuestion,
  type DedupedQuestion,
} from "./same-question.js";
import { loadVisibleProject } from "../projects/load-visible-project.js";
import { sessionGoalPayload } from "./session-update-goal.js";
import { withoutServerOwnedSessionMetadata } from "./session-metadata.js";
import {
  FOLLOWED_AT_METADATA_KEY,
  UNFOLLOWED_AT_METADATA_KEY,
} from "./follow-markers.js";
import {
  gateSessionFiling,
  hasSessionFiling,
  sessionFilingFields,
  type SessionFilingDecision,
  type SessionFilingPatch,
} from "./session-filing-gate.js";
import { isUndoableSessionPatch } from "./session-undo.js";
import {
  fileFollowingSubSessions,
  findFollowingSubSessions,
} from "./session-tree-filing.js";
import {
  readSessionUndoSnapshot,
  stampSessionUpdate,
} from "../proposals/stamp-materialized.js";
// STATIC, like `block-output.ts` beside it. These three call sites used
// `await import()` with no stated reason, which reads as circular-dependency
// avoidance and is not: the static import graph rooted at
// `assert-output-ref-visible.ts` reaches 49 modules (`routers/views.ts`
// included) and NEITHER this module nor `create-session.ts` is among them, so
// there is no cycle to dodge. A dynamic import with no reason hides the edge
// from every module-graph check for nothing.
import {
  findUnreachableOutputRefs,
  isOutputRefVisible,
  unreachableOutputRefError,
} from "./assert-output-ref-visible.js";
import {
  checkSessionTargets,
  normalizeSessionTargets,
  writeSessionTargets,
  type SessionTargetsWrite,
} from "./session-targets.js";
import {
  guidanceForBlockedSlots,
  newlyBlockedSlots,
  type BlockGuidance,
  type BlockedSlotRef,
} from "./block-guidelines.js";
import { settleSessionNeedsYou } from "./notify-needs-you.js";
import { projectRoomAsksNow } from "./room-projector.js";
import {
  gateAgentHandOff,
  handedOffAgentIds,
  removeSessionAgent,
  sessionHandOffRefusal,
  type AgentHandOffDecision,
} from "./agent-hand-off.js";
import {
  reassignReplaces,
  REMOVE_AS_WITHOUT_REMOVAL_SENTENCE,
  type RemoveAs,
} from "./child-run-acts.js";
import { archivedAnswerHistory } from "./answer-history.js";
import { escalationStop } from "./ask-escalation-stop.js";
import {
  assertHandRole,
  ROLE_WITHOUT_HAND_SENTENCE,
  type HandedRole,
} from "./hand-role.js";
import {
  oweSlotsAsked,
  newQuestionIds,
  posedBy,
  newlyAskedSlots,
  slotsMissingUnblocks,
  unblocksAdvisedMessage,
  withDefaultUnblocks,
} from "./slot-asked-event.js";
import {
  envelopeAdvisedMessage,
  envelopeShortfalls,
  fileAskList,
  parkedBeforeFiling,
  parkedMessage,
  foldedBeforeFiling,
  mergedIntoAccessRequestBeforeFiling,
  mergedIntoAccessRequestMessage,
  mergedIntoOpenAskBeforeFiling,
  mergedIntoOpenAskMessage,
  foldedMessage,
  fieldsOnFileMessage,
  formFieldsOnFile,
  notAskedBeforeFiling,
  notAskedMessage,
  type EnvelopeShortfall,
  type FileAskContext,
} from "./file-ask-list.js";
import {
  askCostWarning,
  readAskCost,
  readFileAskContext,
  tellRoomNotAskedAgain,
} from "./file-ask-context.js";
import { barePermissionAskRefusal } from "./bare-permission-ask.js";
import { recheckMergedAsks } from "./merged-asks.js";
import type { FollowOutcome } from "./follow-playbook.js";
// Type only: the writer behind it (move-status, the permission gate) is
// imported lazily where the advance reports it.
import type { StageSubjectStatusOutcome } from "./stage-subject-status.js";
import {
  closedRunRefusal,
  normalizeSessionTitle,
  PLANNED_SESSION_STATUS,
  SESSION_STATUS_DECLARATION,
  UNDERWAY_SESSION_STATUSES,
  SESSION_TITLE_MAX,
  titleSourcePatch,
  type SessionStatus,
} from "@synap-core/types/focus-sessions";
import { sessionGrantWorkspaceId } from "../../access/session-counted-spaces.js";
import {
  decideMoveHold,
  moveFactsWithoutMoveMessage,
  resolveOccurredAt,
  type Hold,
} from "@synap-core/types/lifecycle";

export interface UpdateFocusSessionParams {
  sessionId: string;
  /** Operator userId — the scoping floor (stops touching another user's session). */
  userId: string;
  agentUserId?: string;
  /** Rename. Blank or `null` CLEARS (untitled ⇒ goal's first line is shown). */
  title?: string | null;
  goal?: string;
  /**
   * `forming` PLANS a started step back (it owes nothing and the pod wakes it
   * when its blockers deliver and its date comes, P1/P3); `active` starts a
   * planned one. Only a started session is planned back.
   */
  status?: "active" | "paused" | "forming";
  /**
   * The step's window and deadline (B5), on `metadata`: a month, a day or an
   * ISO date-time; `null` clears. A malformed value is refused.
   */
  plannedFor?: string | null;
  dueBy?: string | null;
  /**
   * With `status`: the status the caller SAW. A session that moved meanwhile
   * answers `conflict` and nothing is written (compare-and-set), like an
   * entity's `expectedStatus`.
   */
  expectedStatus?: SessionStatus;
  /**
   * With `status: paused`: what the pause waits on (W4) — required from an
   * agent, `unspecified` for a person when absent.
   */
  hold?: Hold | null;
  /** When the move really happened, if earlier (≤ 30 days back). */
  occurredAt?: string | null;
  progress?: number;
  currentStage?: string;
  /**
   * With `currentStage`: the stage the caller READ (null: none). A session
   * whose step moved meanwhile — a step advances by itself once its work is
   * met (W6) — answers `conflict` (`stage_stale`) and nothing is written.
   * Absent, the move is still a compare-and-set on the stage this door read.
   */
  expectedStage?: string | null;
  /**
   * With `currentStage`: who works the stage being entered, named for THIS
   * entry (the stage runner's first rung, spec 7111934d §2.4). `"self"` = the
   * caller's run agent does it. An agent naming another agent goes through
   * the hand-off gate.
   */
  stageRunner?: PlaybookRunner | null;
  /**
   * Append ONE slot. `owner`/`blockedReason`/`why` make this the door an agent
   * uses to declare a slot it CANNOT take: the work is named on the board, the
   * blocker is classified, and the human reads one line to know what to do.
   * The slot lands `pending` like any other — declaring a blocker is not a
   * claim of delivery, and `status: 'done'` is still the approval door's.
   *
   * Its shape is DERIVED from {@link CLIENT_DECLARABLE_OUTPUT_FIELDS} — the
   * same list `addOutputWireSchema` picks — so a field the wire accepts is a
   * field this door carries (`ref`, `ask`, the blocker trio, ...).
   */
  addOutput?: AddOutputParams;
  /**
   * The slot to report produced, named by its LABEL (exact) or its KEY
   * (`slot-keys.ts`, stamped by the server) — additive: a label keeps working.
   */
  completeOutput?: string;
  /**
   * WITHDRAW one deliverable, named by its LABEL (exact) or KEY: it is stamped
   * retired (`withdrawn`) and stops being owed — never deleted. The explicit
   * removal verb: an agent's `expectedOutputs` list adds and updates only.
   */
  retireOutput?: string;
  /**
   * WHY the agent withdraws it (with `retireOutput` only): agent-written text a
   * person reads, so it is UNTRUSTED. It rides the proposal's `data` (the card
   * shows it) and the room line of a withdrawal that applies at once. It never
   * changes which withdrawals apply at once, and never the proposal's dedup
   * key (`VOLATILE_DEDUP_KEYS`).
   */
  retireReason?: string;
  /**
   * APPEND one agent to the session roster. Mirrors `addOutput`: incremental
   * and idempotent, as against the wholesale `agentIds` assignment the tRPC and
   * Hub PATCH doors expose. Applied through the ONE append door,
   * `attachSessionAgent` — never by assigning `set.agentIds` here.
   */
  addAgentId?: string;
  /**
   * With `addAgentId`: the ROLE the added agent wears for this work (a
   * personality slug the session's person can wear, `resolveHandRole`).
   * Stored with its hand time (`handedRole`); one nobody can wear is refused
   * (`UNKNOWN_ROLE`) before anything is written, and so is a role with no
   * `addAgentId`.
   */
  role?: string;
  /**
   * Take ONE agent off the session roster, through the ONE detach door
   * (`detachSessionAgent`) — never the wholesale `agentIds` replace. A person,
   * and an agent removing ITSELF (a worker refusing a session), apply at once;
   * an agent removing ANOTHER agent asks its own door
   * (`focus_session/remove_agent`, `gateAgentRemoval`). Decided before the
   * rest of the patch, as its own act.
   */
  removeAgentId?: string;
  /**
   * With `removeAgentId`: what the removal IS (plan 50e1ee8e W2, child
   * acts). `stop`: the agent's run ends now; `take_over`: the person takes
   * the session over. Its run is fenced with that cause and who did it, and
   * the room hears it ("Stopped by …", "Taken over by …"). Absent: a plain
   * removal; with an `addAgentId` in the same patch it is a reassign.
   */
  removeAs?: RemoveAs;
  expectedOutputs?: ExpectedOutput[];
  /**
   * A question's life the DOOR vetted (`vetAskResolvesWhen`): the
   * `resolvesWhen` of a person-owned slot this patch files, and, when its
   * fact already happened, the receipt it is stored retired with (never
   * shown, no push). SERVER-INTERNAL: set by the question doors
   * (`ask_person`, `update_session`), never read from a wire, so
   * `resolvesWhen` stays a server-stamped field ({@link stampAskLife}).
   */
  askLife?: AskLifeStamp[];
  /**
   * Re-point the entity this session is ABOUT (the subject-spine anchor), or
   * CLEAR it with an explicit `null`. Omitted leaves it alone. Floored through
   * the same `isOutputRefVisible` predicate an output's ref goes through.
   */
  subjectEntityId?: string | null;
  /**
   * ADD things this session works on as a batch (`session-targets.ts`): entity
   * ids the caller can see, while the session is in flight. ADD-ONLY and
   * idempotent (a target's end is its result, never an unlink); the same
   * `session --targets--> entity` edge a worker's batch writes. Carried on the
   * proposal when the update is proposed, written at approval.
   */
  targets?: string[];
  /**
   * FILE the session into a project, or UNFILE it with an explicit `null`.
   * Omitted leaves it alone. The target is floored through
   * `loadVisibleProject` before governance, and an AGENT's filing is always a
   * proposal (`forcePropose`): which project a piece of work belongs to is the
   * person's call — an agent may suggest one, never apply it silently.
   */
  projectId?: string | null;
  /**
   * MOVE the session into another space, or make it personal with an explicit
   * `null`. Omitted (or equal to its space) leaves it alone. Mirrors
   * `projectId`: the target is floored (`checkSessionWorkspaceMove` — the caller
   * writes it, and everyone in the room is a member of it) before governance,
   * and an AGENT's move is always a proposal. Moves the session, its room and
   * its artifacts in one transaction; never the entities it produced.
   */
  workspaceId?: string | null;
  /**
   * ADOPT this session into a TRACK step, or UNFILE it from its track with an
   * explicit `null`. Resolved by `resolveSessionTrackFiling` (the track must be
   * visible and not archived; the session's project must be the track's — a
   * session with NO project is filed into the track's project). An AGENT's
   * filing is always a proposal, exactly like `projectId`.
   */
  trackId?: string | null;
  /** The step (a key the track pinned). Absent ⇒ the track's current stage. */
  trackStage?: string | null;
  /**
   * WHOLESALE replace of the session's binary acceptance criteria (an ad-hoc
   * session declaring its contract, or retuning it). Validated against
   * `storedSessionCriteriaSchema` — the whole list (the playbook's and the
   * session's own), max `MAX_STORED_SESSION_CRITERIA`, unique keys. Evaluations already
   * recorded stay; a key no longer declared simply stops counting.
   */
  criteria?: SessionCriterion[];
  /**
   * Goal criteria this session works on, ADDED by key onto its list (or onto
   * `criteria` when this call sends one): `criteriaWithGoalKeys`. The goal is
   * the one it is in, or the `trackId` of this same call. Governed as the
   * criteria change it is.
   */
  goalCriterionKeys?: string[];
  /**
   * FOLLOW a playbook with this live session — or RELEASE it with `null`.
   *
   * A followed session joins that playbook's runs (`playbookId` is written and
   * a `playbook_runs` row minted) and STAYS `work` in its owner's lens — follow
   * ≠ run since 2026-10-12 (`session-kind.ts` `followedWorkWhere`).
   *
   * Applied by `followPlaybook` (`follow-playbook.ts`) — the ONE implementation
   * behind every door — AFTER the field write below, so the playbook's criteria
   * and deliverables merge onto whatever this same call just wrote.
   */
  followPlaybookId?: string | null;
  /**
   * Answers to the FOLLOWED playbook's declared params — only meaningful with
   * `followPlaybookId`, stored on `metadata.params`. See
   * `FollowPlaybookParams.params` (E3, decision a93a7086 Q4).
   */
  params?: Record<string, unknown>;
  /**
   * Which stage this work is ALREADY in. Absent ⇒ `currentStage` is left
   * exactly as it is (NEVER seeded to stage 1 — an unmapped stage is Jira's
   * hidden-issue failure). A key the playbook does not declare is REFUSED with
   * the valid keys listed.
   */
  followStageKey?: string | null;
}

/** A stale step move (`expectedStage` no longer holds): nothing was written. */
export interface StageConflictResult {
  status: "conflict";
  conflict: {
    reason: "stage_stale";
    /** The stage the caller said it saw. */
    expectedStage: string | null;
    /** The stage the session stands on now — re-plan from this. */
    currentStage: string | null;
  };
  message: string;
}

function stageConflict(
  expectedStage: string | null,
  currentStage: string | null
): StageConflictResult {
  return {
    status: "conflict",
    conflict: { reason: "stage_stale", expectedStage, currentStage },
    message: `The step moved meanwhile: you expected "${expectedStage ?? "none"}", it is now "${currentStage ?? "none"}". Nothing was changed — re-read it and decide again.`,
  };
}

/** The stale step inside an error the write threw (`SessionStageConflictError`), or null. */
function stageConflictOf(err: unknown): StageConflictResult | null {
  const e = err as {
    code?: unknown;
    expectedStage?: unknown;
    actualStage?: unknown;
  } | null;
  if (!e || e.code !== "STAGE_STALE") return null;
  return stageConflict(
    typeof e.expectedStage === "string" ? e.expectedStage : null,
    typeof e.actualStage === "string" ? e.actualStage : null
  );
}

/**
 * What happened to a patch's CRITERIA CHANGE when it was filed ALONE, apart
 * from the rest of the patch (`updateSplittingCriteria`). `message` says in
 * one plain sentence what applied and what was filed (`criteriaSplitMessage`).
 */
type CriteriaChangeOutcome =
  | {
      status: "proposed";
      message: string;
      proposalId: string;
      proposalType?: string;
      summary?: string;
      reviewPath?: string;
      reviewUrl?: string;
    }
  | { status: "applied"; message: string }
  | { status: "not_filed"; message: string; reason: string };

export type UpdateFocusSessionResult =
  | { status: "not_found" }
  /** A stale move (`expectedStatus` no longer holds): nothing was written. */
  | LifecycleConflictResult
  | StageConflictResult
  | {
      status: "denied";
      reason: string;
      /** A filing the pod applied on its own receipt before the rest was refused. */
      filing?: SessionFilingDecision;
      /** The sub-sessions that filing carried (S5 Q7). */
      subSessionsFiled?: string[];
    }
  | {
      status: "proposed";
      proposalId: string;
      /**
       * Which proposed outcome this is: a CONTENT proposal, or a workspace-JOIN
       * gate filed INSTEAD of the write. Callers derive their sentence from it
       * (`proposedMessageFor`); without it on the TYPE the value cannot cross
       * this boundary and the door has to hardcode a claim it cannot check.
       */
      proposalType?: string;
      summary?: string;
      reviewPath?: string;
      reviewUrl?: string;
      /** The agent's filing, proposed on its own beside this proposal. */
      filing?: SessionFilingDecision;
      /** The sub-sessions a filing applied before the rest was proposed carried (S5 Q7). */
      subSessionsFiled?: string[];
      /** The criteria change, filed on its own beside this proposal. */
      criteriaChange?: CriteriaChangeOutcome;
      /**
       * When this proposal IS an agent's hand-off: the work type the agent
       * will be handed (`AgentHandOffDecision.work`).
       */
      work?: WorkProtocol;
      /**
       * Parts of the patch the pod did not keep, while the rest was proposed:
       * the questions the escalation stop took out (P11), and a named goal
       * criterion that was not simply added (`criteriaWithGoalKeys`).
       */
      warnings?: string[];
      /** The goal's open criteria, when an agent filed it into one and named none. */
      goalCriteria?: string;
    }
  | {
      status: "updated";
      /**
       * The patch's criteria change, filed ON ITS OWN while the rest of the
       * patch (this result) applied. Present only when the patch was split.
       */
      criteriaChange?: CriteriaChangeOutcome;
      session: typeof focusSessions.$inferSelect;
      /** The goal's open criteria, when an agent filed it into one and named none. */
      goalCriteria?: string;
      /**
       * What the patch's `completeOutput` did — present only when the patch
       * carried one. It MUST cross this boundary: the governance floor that
       * refuses to close a human-owned slot changes nothing on the row, so a
       * caller handed only the session object reads a refusal as a success and
       * moves on believing the work is delivered.
       */
      completeOutput?: CompleteOutputOutcome;
      /** What the patch's `retireOutput` did — present only when it carried one. */
      retireOutput?: RetireOutputOutcome;
      /**
       * ONE CARD PER QUESTION: the hand-overs this patch did not make because
       * an open question of the session already asks the same
       * (`dedupeOpenQuestions`) — each names the card the person has. Absent
       * when there was none.
       */
      deduped?: DedupedQuestion[];
      /**
       * Standing guidelines for any slot this patch newly handed to the human
       * (`block-guidelines.ts`). Absent when nothing was blocked or nothing
       * applies.
       */
      blockGuidelines?: BlockGuidance;
      /**
       * What a `followPlaybookId` in the patch DID — present only when the
       * patch carried one. It MUST cross this boundary for the same reason
       * `completeOutput` does: an attach that was REFUSED (an unknown stage
       * key, a playbook already followed) changes nothing on the row, so a
       * caller handed only the session object reads the refusal as a success.
       */
      follow?: FollowOutcome;
      /**
       * Why the follow half of this patch did not land, when the rest did.
       * Absent when there was no `followPlaybookId` or when it landed.
       */
      followRefusal?: string;
      /**
       * The late re-resolve (founder decision d02, `bind-on-facts.ts`): the
       * FIRST time a subject or a goal arrives on a session that follows no
       * playbook, the pod runs the facts ladder once. ONE line: what it bound
       * and why, or the fact-based offer. Absent when it did not run or
       * found nothing.
       */
      binding?: string;
      /**
       * What a `trackId`/`trackStage` in the patch did — present only when the
       * patch carried one. `domainNote` says the step names another domain and
       * the session was filed where it is, not moved.
       */
      /**
       * Caller-facing notes about parts of the patch the pod did NOT keep as
       * sent, while the rest landed. Today: an `ask` declared on a slot that
       * is not `owner: 'human'` — an ask is how the PERSON answers, so
       * `reconcileOwedSince` drops it from an agent-owned slot. That drop used
       * to be silent; the agent then waited on a question nobody was shown.
       * And a hint when a confirm's prompt only repeats its label
       * (`restatedAskHints`). Absent when there is nothing to say.
       */
      warnings?: string[];
      /**
       * WHAT ASKING COSTS (A5 friction): on an agent's write that posed a
       * question, the open questions of the session and the agent's asks
       * today against their soft caps. Absent otherwise, or unread.
       */
      askCost?: AskCost;
      /**
       * An agent's `addAgentId` naming ANOTHER agent is a hand-off, decided by
       * its own door (`agent-hand-off.ts`). Present only when the patch carried
       * one: `proposed` ⇒ the roster add waits on a person (the rest of this
       * patch landed); `granted` ⇒ it was attached with the rest.
       */
      handOff?: AgentHandOffDecision;
      /**
       * An agent's `removeAgentId` naming ANOTHER agent, decided by its own
       * gate (`gateAgentRemoval`). Present only when the patch carried one:
       * `proposed` ⇒ the agent stays on until a person approves; `granted` ⇒
       * it was taken off.
       */
      removal?: AgentHandOffDecision;
      /**
       * An agent's filing (project, space, track) is its OWN proposal
       * (`session-filing-gate.ts`). Present only when the patch carried one:
       * `proposed` ⇒ the filing waits on a person and did NOT land with the
       * rest of this patch.
       */
      filing?: SessionFilingDecision;
      /**
       * The open sub-sessions this filing carried with it (S5 Q7,
       * `session-tree-filing.ts`), under the same receipt and Undo. Absent
       * when it carried none. A PROPOSED filing carries them on its proposal.
       */
      subSessionsFiled?: string[];
      /** What `targets` did: which were added, which already were. */
      targets?: SessionTargetsWrite;
      /**
       * What a `currentStage` advance did to the session's subject, present
       * whenever the entered stage declares a `subjectStatus`: written,
       * proposed, failed, or skipped with why (`reportedSubjectMove`). The
       * stage stands either way; a move that did not happen must reach the
       * caller, who otherwise reads the advance as having moved the thing.
       */
      subjectMove?: StageSubjectStatusOutcome;
      /**
       * The status the stage LEFT reached because the entered stage's check
       * gate passed on this advance (decision D2: its `onApproved`), written
       * before `subjectMove`. Absent when nothing was reached.
       */
      subjectReached?: StageSubjectStatusOutcome;
      /**
       * Who works the stage a `currentStage` advance entered (the stage
       * runner, `enterStage`): its runner, the hand-off, the tools it waits on.
       */
      stageRun?: EnterStageResult;
      /**
       * The entered stage's CHECK gate held and its `onFail` sent the run
       * back to `toStage` (active again). `session` is then the row as it
       * stands after that return, never the stage this call asked for
       * (finding f9c80d6f).
       */
      sentBack?: { toStage: string; failing: string[] };
      trackFiling?: {
        trackId: string | null;
        trackStage: string | null;
        trackName: string | null;
        stageName: string | null;
        /** Set when filing also placed the session in the track's project. */
        projectId?: string;
        usesStamped: boolean;
        domainNote?: string;
      };
    };

type OutputItem = ExpectedOutput;

/**
 * The WIRE shape of one declared deliverable — the ONE input schema, imported by
 * every door that accepts an `expectedOutputs` array (tRPC `focusSessions`
 * create/update, Hub REST POST/PATCH /focus-sessions, this service via the MCP
 * handler).
 *
 * It exists because zod STRIPS what it does not declare. The narrow
 * `{kind,label,icon,status}` shape each door used to declare separately meant a
 * client echoing a slot back lost `delegatedTo`, `returnedReason` and
 * `satisfiedByProposalId` at the PARSE, before any merge could see them — the
 * fields were erased by the schema, not by the write. Declaring them here lets a
 * caller that genuinely holds the current slot round-trip it, and
 * {@link mergeExpectedOutputs} covers the caller that does not.
 *
 * Kept in lock-step with `ExpectedOutput` (@synap/playbooks) by the
 * `satisfies` below: a new field on the type is a compile error here until it is
 * either declared or deliberately left off the wire.
 */
/**
 * The WIRE shape of {@link OutputRef} — ONE union, two arms, both `.strict()`.
 *
 * STRICT ON PURPOSE. Without it zod strips unknown keys, so `{kind, id, url}`
 * would silently parse as the FIRST arm and drop the url (or the reverse,
 * depending on member order) — a caller confused about which arm it wants would
 * be told it succeeded. Strict makes the ambiguity an error the caller can read.
 *
 * The `{url}` arm is scheme-gated HERE, at the parse, through the SAME
 * `isHttpUrl` the visibility floor calls for a `url` artifact ref — the same
 * function, not a second copy of the rule. `javascript:` / `data:` / `file:`
 * never reach storage, which matters because this string IS rendered as a link.
 *
 * The `{kind, id}` arm CANNOT be floored at the parse: visibility needs the
 * caller's identity and a database. That is `findUnreachableOutputRefs`
 * (`assert-output-ref-visible.ts`), called by every door that writes a slot.
 */
export const outputRefWireSchema = z.union([
  z.object({ kind: z.enum(OUTPUT_REF_KINDS), id: z.string().min(1) }).strict(),
  z
    .object({ url: z.string().refine(isHttpUrl, "Must be an http(s) URL") })
    .strict(),
]);

/** One stamped answer, as it round-trips on the wire (never authored). */
const slotAnswerWireSchema = z.object({
  text: z.string(),
  messageId: z.string().nullable(),
  answeredBy: z.string(),
  answeredAt: z.string(),
  question: z.string().optional(),
  // The typed half (`@synap-core/types/ask`). Round-trip only, like the
  // rest of `answer`: stamped by the answer door, never authored here.
  // The real schemas, never `z.custom<T>()`: that validates nothing and
  // zod-to-openapi cannot express it — the Hub POST/PATCH `/focus-sessions`
  // bodies use this schema, and one `custom` 500s the whole `/openapi.json`.
  value: AskAnswerValueSchema.optional(),
  // The ask as posed, frozen at answer time. Round-trip only.
  askSnapshot: AskSnapshotSchema.optional(),
  // Where the answer came from (tap / relayed). Round-trip only, and DECLARED
  // here so an echo keeps it: an undeclared nested key is stripped at the
  // parse, and the stripped echo then reads as a forged answer.
  ...AnswerProvenanceSchema.shape,
  // A refusal's record of WHICH ask was refused (`declined-reask.ts`).
  // Round-trip only, declared so an echo keeps the re-ask guard armed.
  askFingerprint: z.string().max(64).optional(),
});

/**
 * The blocker trio's wire shapes (plan e7f753db §9). `blocks` names a thing
 * and a status, both optional (defaults are read, never stored); `blockerKey`
 * is a short snake_case domain name; `clearedBy` names exactly ONE door.
 */
export const slotBlocksWireSchema = z
  .object({
    entityId: z.string().uuid().optional(),
    to: z.string().trim().min(1).max(80).optional(),
  })
  .strict();
/**
 * Every door that takes a `blockerKey` parses THIS: a domain name, or the
 * permission a `permission` slot waits on, in the grant grammar
 * (`health.read`, `entity.*.update`; its segments may hold `-`).
 */
export const slotBlockerKeyWireSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,63}(?:\.(?:\*|[a-z0-9][a-z0-9_-]{0,63})){0,2}$/,
    "a short snake_case name, e.g. not_connected, or a permission, e.g. health.read"
  );
export const slotClearedByWireSchema = z.union([
  z.object({ answer: z.literal(true) }).strict(),
  z.object({ intent: z.string().trim().min(1).max(80) }).strict(),
  z.object({ playbookId: z.string().uuid() }).strict(),
  z.object({ capability: z.string().trim().min(1).max(120) }).strict(),
]);

export const expectedOutputWireSchema = z.object({
  kind: z.string(),
  label: z.string(),
  icon: z.string().optional(),
  // Owed by nobody (see ExpectedOutput.optional). The declarer's own word.
  optional: z.boolean().optional(),
  // The slot's stable identity (`slot-keys.ts`). SERVER-STAMPED: on the wire
  // so a round-trip keeps it and so a patch can address a slot by key (the
  // merge matches key first — a renamed label keeps its receipts). A key on a
  // NEW slot is the declarer's proposal, kept when well-formed and free.
  key: z.string().max(64).optional(),
  // Per-item lifecycle (defaults to "pending" when omitted). Shape-within-jsonb.
  status: z.enum(["pending", "done"]).optional(),
  claimedDone: z.boolean().optional(),
  satisfiedByProposalId: z.string().optional(),
  // Evidence-verdict receipt (`satisfyClaimsByEvidence`). Round-trip only.
  satisfiedByEvidence: z
    .object({
      kind: z.enum(["output", "ref"]),
      id: z.string(),
      at: z.string(),
    })
    .optional(),
  delegatedTo: z.string().optional(),
  delegatedAt: z.string().optional(),
  returnedReason: z.string().optional(),
  returnedAt: z.string().optional(),
  // Blocked-on-human slot. `owner` absent ⇒ `agent` (see ExpectedOutput).
  //
  // NOT cross-field-refined ("blockedReason/why only with owner:'human'"). That
  // rule is CONVENTIONAL here on purpose: this schema parses WHOLESALE patches,
  // and {@link mergeExpectedOutputs} carries forward the server-owned fields an
  // incoming item is silent about — so a legal patch may legitimately arrive
  // carrying `owner` without `blockedReason` (the stored one is about to be
  // re-attached) or vice versa. A refinement at the parse sees only the incoming
  // half and would reject writes the merge is designed to accept.
  owner: z.enum(["human", "agent"]).optional(),
  blockedReason: z.enum(BLOCKED_REASONS).optional(),
  // The question's fields (why, unblocks, unblocksTarget, subjectKey,
  // resolvesWhen, lapses, receipts), defined once in `@synap-core/types/ask/
  // envelope`; shape only, no clock. Who may write each: SERVER_STAMPED below.
  ...AskSlotWireFieldsSchema.shape,
  // Server-stamped alongside `owner: 'human'` (see `reconcileOwedSince`). It is
  // ON the wire only so a caller round-tripping a stored slot does not lose it
  // at the parse — never so a client can author a time it did not observe; the
  // reconciler overwrites whatever arrives that contradicts `owner`.
  owedSince: z.string().optional(),
  // Attestation receipt — stamped by `attestExpectedOutput` alongside `done`.
  // On the wire for the same round-trip reason as `owedSince`, never so a
  // client can author one: the door is the only writer.
  attestedBy: z.string().optional(),
  attestedAt: z.string().optional(),
  // Retirement receipt — stamped when the declaring session is CANCELLED.
  retiredAt: z.string().optional(),
  retiredReason: z.enum(OUTPUT_RETIRED_REASONS).optional(),
  // Kept owed past the session's end — stamped by the close door only. On
  // the wire for the same round-trip reason as `retiredAt`.
  keptOwedAt: z.string().optional(),
  // WHERE to go for this deliverable. AGENT/HUMAN-authored, never stamped —
  // `.nullable()` because silence means KEEP (see `SERVER_OWNED_OUTPUT_FIELDS`)
  // and so "clear this pointer" needs an explicit way to say itself.
  ref: outputRefWireSchema.nullable().optional(),
  // The criterion a criterion slot stands for — stamped in
  // `evaluations/record.ts`, never authored by a client. On the wire for the
  // same round-trip reason as `owedSince`: a naive echo must not lose it.
  criterionKey: z.string().optional(),
  // The output a criterion slot grades — stamped with `criterionKey`, never
  // authored by a client. On the wire for the same round-trip reason.
  outputKey: z.string().optional(),
  // The param a param slot stands for — stamped by `param-slots.ts`, never
  // authored by a client. On the wire for the same round-trip reason.
  paramName: z.string().optional(),
  // The person's answer — stamped by `answerExpectedOutput` only. On the wire
  // for the same round-trip reason as `attestedBy`: a naive echo must not lose
  // it at the parse, and the merge refuses a client authoring one.
  answer: slotAnswerWireSchema.optional(),
  // Prior answers (`answer-history.ts`) and the decision the answer files
  // into (`services/decisions/`) — both server-stamped, on the wire for the
  // same round-trip reason as `answer`.
  answerHistory: z.array(slotAnswerWireSchema).optional(),
  decisionId: z.string().optional(),
  // The agent's pick-up receipt — stamped by `answer-pickup.ts` only. On the
  // wire for the same round-trip reason as `answer`.
  answerPickedUpAt: z.string().optional(),
  // The person's "Later" on an owed ask — stamped by `ask-later.ts` only. On
  // the wire for the same round-trip reason as `answerPickedUpAt`.
  laterUntil: z.string().optional(),
  // A commitment's relayed answer awaiting the person's tap — stamped by the
  // relay door only. On the wire for the same round-trip reason as `answer`.
  pendingRelay: PendingRelayedAnswerSchema.optional(),
  // HOW the person can answer — AGENT-declared, never stamped. Parsed with the
  // ONE ask schema (`@synap-core/types/ask`): closed modes, ≤8 options with ≤1
  // recommended, flat forms with AI-authored credential fields dropped, http(s)
  // act urls. `.nullable()` for the same reason as `ref`: silence KEEPS it, so
  // "clear the ask" needs an explicit `null`.
  ask: AskSchema.nullable().optional(),
  // WHERE it was asked — stamped by `slot-anchor.ts`, never authored. On the
  // wire for the same round-trip reason as `owedSince`.
  // The person's "Not mine" receipt — stamped by the unblock door only.
  handedBackAt: z.string().optional(),
  // Lazy: the anchor module sits in an import cycle with this one's graph.
  anchor: z.lazy(() => ObjectCommentAnchorSchema).optional(),
  // WHO asked / WHAT raised the ask — stamped by the door that handed the slot
  // to the person (`stampAskProvenance`), never authored. On the wire for the
  // same round-trip reason as `owedSince`.
  askedBy: z.string().optional(),
  askCause: AskCauseSchema.optional(),
  // How often the ask was revised (`stampAskProvenance`), never authored.
  askVersion: z.number().int().positive().optional(),
  // The relation type written output → subject on satisfy. DECLARED (a
  // playbook slot's own declaration carried onto the session), never stamped.
  relationToSubject: z.string().max(80).optional(),
  // Where a one-shot playbook's result lands (`executor: "generate"`).
  // DECLARED, carried onto a session that follows the playbook; read only by
  // the generate run.
  lands: outputLandingSchema.optional(),
  // The satisfy door's receipt for that edge. Round-trip only, like `answer`.
  subjectEdge: z
    .object({
      status: z.enum(["linked", "proposed", "skipped"]),
      relationType: z.string(),
      outputEntityId: z.string().optional(),
      relationId: z.string().optional(),
      proposalId: z.string().optional(),
      reason: z.string().optional(),
      at: z.string(),
    })
    .optional(),
  // The thing this slot holds up (plan e7f753db §9). DECLARED, like
  // `unblocks`; `blocks.entityId` is floored at write by the same ref floor
  // (`findUnreachableOutputRefs`).
  blocks: slotBlocksWireSchema.optional(),
  blockerKey: slotBlockerKeyWireSchema.optional(),
  clearedBy: slotClearedByWireSchema.optional(),
}) satisfies z.ZodType<ExpectedOutput, ExpectedOutput>;

/**
 * COMPILE-TIME PARITY between the structural mirrors in `@synap/playbooks`
 * (`SlotAnswerValue`, `SlotAskSnapshot`…) and the zod-inferred types of the
 * ONE schema in `@synap-core/types/ask`. MUTUAL assignability: a REQUIRED
 * field added, removed or retyped on either side makes one direction fail, the
 * alias resolves to `never`, and the build stops. (The wire's `satisfies`
 * above only checks one direction per io.) It cannot see an OPTIONAL field
 * present on one side only: that assigns both ways.
 */
type _Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _answerValueParity: _Mutual<SlotAnswerValue, AskAnswerValue> = true;
const _askSnapshotParity: _Mutual<SlotAskSnapshot, AskSnapshot> = true;
const _provenanceParity: _Mutual<SlotAnswerProvenance, AnswerProvenance> = true;
const _pendingRelayParity: _Mutual<SlotPendingRelay, PendingRelayedAnswer> =
  true;
const _askCauseParity: _Mutual<SlotAskCause, AskCause> = true;
void _askCauseParity;
void _provenanceParity;
void _pendingRelayParity;
void _answerValueParity;
void _askSnapshotParity;
// "What I looked at" cites only kinds the ref floor can adjudicate: the leaf's
// set is a subset of OUTPUT_REF_KINDS, and the playbooks mirror names the same
// set. A kind added to one side and not the other stops the build.
const _lookedAtKindsAreRefKinds: readonly OutputRefKind[] = ASK_LOOKED_AT_KINDS;
const _lookedAtKindParity: _Mutual<
  SlotAskLookedAtKind,
  (typeof ASK_LOOKED_AT_KINDS)[number]
> = true;
void _lookedAtKindsAreRefKinds;
void _lookedAtKindParity;
// The blocker's two shapes, mirrored dependency-free in `@synap-core/types`
// (`deriveThingBlocker` reads them through the waiting-on collector).
const _blocksParity: _Mutual<SlotBlocks, ThingBlockerBlocks> = true;
const _clearedByParity: _Mutual<SlotClearedBy, ThingBlockerClearedBy> = true;
void _blocksParity;
void _clearedByParity;

/**
 * The slot fields the SERVER owns — written by governance, delegation and
 * approval, never by whoever is patching the list.
 *
 * WHY A MERGE AT ALL. `expectedOutputs` is patched WHOLESALE by three doors
 * (this service, the tRPC `focusSessions.update`, the Hub REST PATCH), and the
 * surfaces that patch it — the browser session board above all — read the list,
 * edit one label, and send the whole array back. Every field they did not know
 * about was therefore ERASED on the next edit: a slot's delegation, its
 * reviewer's return note, and the approval lineage behind its `done` all
 * vanished because someone renamed a sibling. Widening the wire schema alone
 * does not fix that (a client written before the field still omits it); the
 * write has to CARRY FORWARD what it was not told about.
 *
 * The rule is: an incoming item that is SILENT about a server-owned field keeps
 * the stored value; one that carries the field explicitly wins. Silence is not
 * an instruction to delete.
 *
 * MEMBERSHIP IS ABOUT ERASURE, NOT AUTHORITY. Being listed here does not make a
 * field unwritable by an agent — `owner`/`blockedReason`/`why` are the agent's
 * own declaration, written through `addOutput`. It makes the field survive the
 * NEXT wholesale patch by a client that has never heard of it. Every key of
 * `ExpectedOutput` except the three a client authors (`kind`, `label`, `icon`)
 * belongs here, and `__tripwires__/expected-output-server-owned-coverage.test.ts`
 * derives that set from the type so a new field cannot be silently omitted —
 * `satisfies ReadonlyArray<keyof ExpectedOutput>` permits omission, which is
 * exactly the erasure bug described above.
 */
export const CLIENT_AUTHORED_OUTPUT_FIELDS = [
  "kind",
  "label",
  "icon",
] as const satisfies ReadonlyArray<keyof ExpectedOutput>;

/**
 * THE SECOND AXIS: WHO MAY WRITE THE FIELD, as against who may ERASE it.
 *
 * The set above answers "what does a silent patch destroy". It says nothing
 * about AUTHORITY, and its own docblock says so — which left the wholesale path
 * with no floor at all. `completeOutput` refuses to close a slot the agent
 * declared `owner: 'human'`, but ONE `expectedOutputs: [{kind, label, status:
 * "done"}]` stamped the same slot done with no receipt, or forged an
 * `attestedBy` naming the user, or hid an owed slot behind a `retiredAt`. The
 * floor was a fence with a gate beside it.
 *
 * So the fields split a SECOND way, and this is the split that carries the
 * governance meaning:
 *
 *   CLIENT-DECLARABLE — what an agent legitimately SAYS about a deliverable.
 *   `kind`/`label`/`icon` name it; `owner`/`blockedReason`/`why` are the agent's
 *   own declaration that it cannot take the work (written through `addOutput`,
 *   and re-assertable through a wholesale patch). Declaring a blocker is not a
 *   claim of delivery, so none of these can close anything.
 *
 *   SERVER-STAMPED — every RECEIPT: what happened, who said so, and when. Each
 *   has exactly one writing door already (`attestExpectedOutput`,
 *   `satisfyExpectedOutputs`, `delegateOutput`, `returnDelegatedSlot`,
 *   `retirementForClose`, `reconcileOwedSince`). A client may round-trip them —
 *   the wire schema accepts them so a naive echo does not lose them at the
 *   PARSE — but may never author or change one. {@link mergeExpectedOutputs}
 *   enforces that.
 */
export const CLIENT_DECLARABLE_OUTPUT_FIELDS = [
  ...CLIENT_AUTHORED_OUTPUT_FIELDS,
  "owner",
  "blockedReason",
  "why",
  // What the answer unblocks — the declarer's word, like `why` (decision E).
  "unblocks",
  "unblocksTarget",
  // The pointer the declarer supplies. Declaring WHERE something lives is not a
  // claim that it landed, so it closes nothing — same footing as `why`.
  "ref",
  // HOW the person can answer. The agent's own declaration, like `why`: saying
  // "this is a yes/no" or "pick one of these" closes nothing and receipts
  // nothing — the ANSWER is the receipt, and it stays server-stamped.
  "ask",
  // HOW a deliverable relates to the run's subject. Declaring it closes
  // nothing — the edge is written only by the satisfy door, after `done`.
  "relationToSubject",
  // "Produce it if it applies, never owe it." The declarer's word, like
  // `owner`: it closes nothing (an optional slot is `done` only through the
  // same doors) — it only says nobody is waiting on it. (Not a stamp: an agent
  // could already drop a slot from the array outright; guarding this flag
  // would close no hole the wholesale patch leaves open.)
  "optional",
  // WHICH thing the slot holds up, its domain name and what clears it (plan
  // e7f753db §9). The declarer's word, like `unblocks`: naming a blocker
  // closes nothing and receipts nothing.
  "blocks",
  "blockerKey",
  "clearedBy",
  // Where a one-shot playbook's result lands (`executor: "generate"`):
  // DECLARED by the author, read only by the generate run, like
  // `relationToSubject`.
  "lands",
  // WHICH subject the question is about, '<namespace>:<what>' (plan b4e8769a
  // §11.4, lead decision 14 Dec): the asker's word, its format checked by
  // the wire (`AskSubjectKeySchema`). It closes nothing and receipts
  // nothing: the question door's checks (A4) read it, and only a ROUTINE
  // question folds or reuses an answer on it, never a commitment.
  "subjectKey",
] as const satisfies ReadonlyArray<keyof ExpectedOutput>;

export const SERVER_STAMPED_OUTPUT_FIELDS = [
  // The slot's identity. SERVER-STAMPED, not declarable: a client that could
  // change it would re-point every claim, artifact and proposal that names the
  // slot by key. (A NEW slot may PROPOSE one — `declaredSlotKey` — which is a
  // birth, not a write over a stored value.)
  "key",
  "status",
  "claimedDone",
  "satisfiedByProposalId",
  // The evidence verdict's lineage (`satisfyClaimsByEvidence`). An agent that
  // could author it would close its own claim with a receipt naming evidence
  // nobody checked.
  "satisfiedByEvidence",
  "delegatedTo",
  "delegatedAt",
  "returnedReason",
  "returnedAt",
  "owedSince",
  "attestedBy",
  "attestedAt",
  "retiredAt",
  "retiredReason",
  // The close door's receipt that the agent kept the ask owed. An agent that
  // could author it would keep its own ask alive past every session's end.
  "keptOwedAt",
  // Stamped by the door that files a criterion's grade slot. SERVER-STAMPED, not
  // merely erasure-protected: an agent that could author it would point the
  // scorecard at a criterion it did not fail.
  "criterionKey",
  // Stamped with `criterionKey`. An agent that could author it would hold the
  // person's grade back until an output of its choosing is delivered.
  "outputKey",
  // Stamped by the door that files a param slot. An agent that could author
  // it would make the person's answer overwrite a param it names.
  "paramName",
  // The person's answer (`answer-slot.ts`). An agent that could author it
  // would put words in the person's mouth and hand itself its own slot back.
  "answer",
  // The agent's "Picked up" receipt (`answer-pickup.ts`). An agent that could
  // author it would tell the person it read an answer it never read.
  "answerPickedUpAt",
  // The person's "Later" on an owed ask (`ask-later.ts`). An agent that could
  // author it would push its own ask out of the person's headline, or pull a
  // set-aside one back into it.
  "laterUntil",
  // Prior answers (`answer-history.ts`). An agent that could author it would
  // rewrite what the person said before.
  "answerHistory",
  // The decision entity the answer files into. An agent that could author it
  // would make the person's next answer overwrite a decision it names.
  "decisionId",
  // A commitment's relayed answer awaiting the person's tap (the relay door).
  // An agent that could author it would put words in the person's mouth and
  // pre-fill the one-tap confirm of a deploy with them.
  "pendingRelay",
  // Who asked / what raised the ask (`stampAskProvenance`). An agent that
  // could author it would put its question in another agent's mouth, or
  // dress its own as the person's decision note.
  "askedBy",
  "askCause",
  // The hand-back receipt. An agent that could author it would close the
  // person's card as handed back by them.
  "handedBackAt",
  // Where it was asked. An agent that could author it would pin its question
  // to a passage of a document it may not read.
  "anchor",
  // The ask's revision count (`stampAskProvenance`). An agent that could
  // author it would rewrite the room's card at will, or freeze it.
  "askVersion",
  // The output → subject edge receipt (`satisfy-expected-output.ts`). An agent
  // that could author it would claim a link nobody wrote.
  "subjectEdge",
  // The question's own life (plan b4e8769a §11.4). STAMPED, not declarable:
  // the doors vet them first (a wait on the asker's OWN session, a lapse at
  // most 14 days out), which a wholesale patch would skip. An agent that
  // could author them through a patch would keep its question alive past its
  // lapse or close it on an event of another person's session. (`subjectKey`
  // is declarable: its format is the wire's, and what it may do is the
  // question door's checks, A4.)
  "resolvesWhen",
  "lapsesAt",
  "onLapse",
  // The two receipts of a question that closed without an answer. An agent
  // that could author them would retire its own question as "resolved" or
  // "merged" with no event and no question behind it.
  "resolvedBy",
  "mergedInto",
  // Filed parked (A4 check 3): an agent that could author it would file a
  // question with no card the person ever sees, or bring a parked one back.
  "parkedAt",
  // Folded under a head (A5): an agent that could author it would hide its
  // own question from the person, or bring a folded one back early.
  "foldedInto",
] as const satisfies ReadonlyArray<keyof ExpectedOutput>;

/**
 * `addOutput`'s wire shape — the declarable slice of the ONE wire schema,
 * DERIVED from {@link CLIENT_DECLARABLE_OUTPUT_FIELDS}. A hand-written `pick`
 * in the approval executor listed six fields and silently dropped `ref`, so a
 * governed `addOutput` lost its pointer on approval; deriving the pick means a
 * newly declarable field (`ask`) rides every addOutput door by existing.
 */
export const addOutputWireSchema = expectedOutputWireSchema.pick(
  Object.fromEntries(
    CLIENT_DECLARABLE_OUTPUT_FIELDS.map((f) => [f, true] as const)
  ) as { [K in (typeof CLIENT_DECLARABLE_OUTPUT_FIELDS)[number]]: true }
);

/** `addOutput`'s param — the same declarable slice, as a type. */
export type AddOutputParams = Pick<
  ExpectedOutput,
  (typeof CLIENT_DECLARABLE_OUTPUT_FIELDS)[number]
>;

/**
 * DERIVED, not hand-maintained — a third list is a third place to forget a
 * field. Everything the server stamps must survive a silent patch, and so must
 * the agent's own declaration, which the client authors but a client that has
 * never heard of it would otherwise erase.
 */
export const SERVER_OWNED_OUTPUT_FIELDS = [
  ...SERVER_STAMPED_OUTPUT_FIELDS,
  "owner",
  "blockedReason",
  "why",
  // Same erasure reason as `why`: renaming a sibling must not drop what the
  // answer unblocks.
  "unblocks",
  "unblocksTarget",
  // Listed for ERASURE, not authority (see the docblock above): a browser that
  // has never heard of `ref` reads the array, renames a sibling, sends it back —
  // and must not silently drop the door the agent put on the card.
  "ref",
  // Same erasure reason: a client that predates typed asks must not turn a
  // "pick one of these" back into a bare free-text slot by renaming a sibling.
  "ask",
  // Same erasure reason: a client that never heard of it must not drop the
  // edge the playbook declared by renaming a sibling.
  "relationToSubject",
  // Same erasure reason: renaming a sibling must not turn the playbook's
  // optional milestone invoice back into an owed one.
  "optional",
  // Same erasure reason: renaming a sibling must not unblock a thing.
  "blocks",
  "blockerKey",
  "clearedBy",
  // Same erasure reason: renaming a sibling must not drop where a one-shot
  // playbook's draft lands.
  "lands",
  // Same erasure reason: renaming a sibling must not drop the subject a
  // question was filed under (the checks before filing read it, A4).
  "subjectKey",
] as const satisfies ReadonlyArray<keyof ExpectedOutput>;

/**
 * COMPILE-TIME coverage floor for the list above.
 *
 * `satisfies ReadonlyArray<keyof ExpectedOutput>` only checks that each listed
 * name IS a field — it happily accepts a list that OMITS one, and an omitted
 * field is silently erased by the next wholesale patch. This says the other
 * direction: every key of `ExpectedOutput` that is not client-authored must be
 * in the list, or `Exclude<...>` fails to extend the tuple union, the alias
 * resolves to `never`, and this assignment stops the build. A new field on the
 * interface is therefore a TYPECHECK error until it is classified — no test run
 * required, and nothing for a regex to be blinded by.
 */
type _ServerOwnedCoversEveryField =
  Exclude<
    keyof ExpectedOutput,
    (typeof CLIENT_AUTHORED_OUTPUT_FIELDS)[number]
  > extends (typeof SERVER_OWNED_OUTPUT_FIELDS)[number]
    ? true
    : never;
const _serverOwnedCoverage: _ServerOwnedCoversEveryField = true;
void _serverOwnedCoverage;

/**
 * The SAME floor for the authority axis, and it is the load-bearing one: a new
 * `ExpectedOutput` field that is not named client-declarable must be
 * server-stamped, or this alias resolves to `never` and the build stops.
 *
 * WHY THE DEFAULT IS SAFE. Omission cannot make a field silently
 * client-writable — the only way to reach a green build is to classify it, and
 * classifying it as declarable is a visible edit to a list whose docblock says
 * what that means. The failure mode the old single list had (add a field, forget
 * it, and it is writable by anyone) is not reachable from here.
 */
type _ServerStampedCoversEveryField =
  Exclude<
    keyof ExpectedOutput,
    (typeof CLIENT_DECLARABLE_OUTPUT_FIELDS)[number]
  > extends (typeof SERVER_STAMPED_OUTPUT_FIELDS)[number]
    ? true
    : never;
const _serverStampedCoverage: _ServerStampedCoversEveryField = true;
void _serverStampedCoverage;

/**
 * Merge an incoming `expectedOutputs` array onto the stored one BY LABEL — the
 * ONE merge, called by all three wholesale-update doors so they cannot drift
 * into three answers about what a patch destroys.
 *
 * Matching uses `normalizeExpectedLabel`, the same trim+casefold every other
 * slot lookup uses (delegation, return, satisfy). A label the stored array does
 * not carry is a NEW slot and lands verbatim.
 *
 * A stored slot the incoming array omits is DELETED — the semantic of a
 * wholesale assignment by a PERSON (the browser board edits the list it shows).
 * An AGENT's list is add-or-update only (`keepUnlisted`, C6 2026-10-21): an
 * agent filed `expectedOutputs: []` beside a rename and, on approval, every
 * declared deliverable of the session was gone (live, session 9dc5da0c). The
 * same upsert-by-key the `outcomes` declaration does ({@link keepUnlistedSlots});
 * withdrawing a slot is its own verb, `retireOutput`. Nor may an agent's list
 * take back the person's turn on a slot ({@link personsSlotsHandedAway}).
 */
export function mergeExpectedOutputs(
  current: OutputItem[],
  rawIncoming: OutputItem[],
  opts: { keepUnlisted?: boolean } = {}
): OutputItem[] {
  const incoming = opts.keepUnlisted
    ? keepUnlistedSlots(current, rawIncoming)
    : rawIncoming;
  const violations = detectServerStampedWrites(current, incoming);
  if (violations.length > 0) {
    throw serverStampedWriteError(violations);
  }
  if (opts.keepUnlisted) {
    const handedAway = personsSlotsHandedAway(current, rawIncoming);
    if (handedAway.length > 0) throw personsSlotHandBackError(handedAway);
  }

  const { twinOf, keyOf } = storedTwins(current);
  // Keys already held by a stored slot: a NEW slot may not propose one.
  const taken = new Set<string>(
    deriveSlotKeys(current).filter((k): k is string => !!k)
  );

  // Each slot keeps its KEY across the rebuild (`slot-keys.ts`): carried from
  // the stored slot it replaces (matched KEY first, so a renamed label keeps
  // its identity and receipts), proposed by the declarer for a new one, else
  // minted. Never changed by the client.
  return carrySlotKeys(
    current,
    incoming.map((item) => {
      const prior = twinOf(item);
      // A slot the stored array does not carry is NEW, and a new slot has no
      // receipts by definition. Server-stamped fields on it are DROPPED rather
      // than refused: there is no stored value being contradicted, so nothing is
      // being overwritten — and refusing would break the legitimate rename (read
      // the array, change one label, send it back), which arrives as exactly this
      // shape. Dropping still defeats the bypass: a patch inventing a `done` slot
      // under an unmatched label lands it pending, like any other declaration.
      if (!prior) {
        const born = dropClearedRef(
          reconcileOwedSince(stripServerStamped(item))
        );
        const proposed = declaredSlotKey(item?.key, taken);
        if (proposed) taken.add(proposed);
        return proposed ? { ...born, key: proposed } : born;
      }
      // Only the fields the incoming item is SILENT about are carried; a
      // client-declarable field it states explicitly wins. Server-stamped fields
      // are always carried from storage — an incoming one either equalled the
      // stored value (a round-trip) or the detector above already refused.
      const carried: Partial<ExpectedOutput> = {};
      for (const field of SERVER_OWNED_OUTPUT_FIELDS) {
        if (
          item[field] !== undefined &&
          !SERVER_STAMPED_FIELD_SET.has(field as string)
        ) {
          continue;
        }
        const value = prior[field];
        if (value !== undefined) {
          Object.assign(carried, { [field]: value });
        }
      }
      // The key it is matched by is its identity — stored, or (a legacy slot)
      // the derived key, frozen on this write instead of re-derived from a
      // label the patch may have just reworded.
      const priorKey = keyOf.get(prior);
      if (priorKey) carried.key = priorKey;
      // A slot handed (back) to the person is being ASKED anew: the answer to
      // the previous ask must not ride along, or the agent reads it as the
      // answer to this one once the slot comes back (`stampBlocked`, same rule).
      if (prior.owner !== "human" && item.owner === "human") {
        // Archived, never dropped (`answer-history.ts`).
        const answerHistory = archivedAnswerHistory(prior);
        if (answerHistory) carried.answerHistory = answerHistory;
        delete carried.answer;
        delete carried.answerPickedUpAt;
      }
      // Stripped first so a server-stamped field the STORED slot does not carry
      // cannot survive as the incoming value — `carried` can only overwrite keys
      // it has, and an absent stored receipt has none.
      return withoutStaleRelay(
        prior,
        dropClearedRef(
          reconcileOwedSince({ ...stripServerStamped(item), ...carried })
        )
      );
    })
  );
}

/**
 * The stored slots an AGENT's list hands away from the person — a stored
 * `owner: 'human'` slot the incoming twin gives another owner. Pure.
 *
 * That is the hand-back `unblockOutput` refuses an agent key: the person's
 * turn dropped with no answer and no record, and with it any commitment
 * waiting for their tap. The agent's door for "I no longer need this" is
 * `synap_relay_answer` `disposition: 'withdrawn'`, which records why and
 * refuses a step only the person may take.
 */
export function personsSlotsHandedAway(
  current: OutputItem[],
  incoming: OutputItem[]
): string[] {
  const { twinOf } = storedTwins(current);
  return incoming
    .filter((item) => {
      const prior = twinOf(item);
      return (
        prior?.owner === "human" &&
        item?.owner !== undefined &&
        item.owner !== "human"
      );
    })
    .map((item) => item.label);
}

/**
 * The labels of incoming slots whose ask names an `answerBy` already past
 * ({@link isAskAnswerByPast}) — refused at write, by every door that declares
 * a slot. Round-tripping the stored ask's own `answerBy` unchanged is fine:
 * only a value the caller is WRITING now is judged. Pure.
 */
export function pastAnswerByLabels(
  current: OutputItem[],
  incoming: readonly (OutputItem | undefined)[],
  now: Date | number = Date.now()
): string[] {
  const { twinOf } = storedTwins(current);
  return incoming
    .filter((item): item is OutputItem => {
      const answerBy = (item?.ask as { answerBy?: unknown } | null | undefined)
        ?.answerBy;
      if (!isAskAnswerByPast(answerBy, now)) return false;
      const stored = (
        twinOf(item)?.ask as { answerBy?: unknown } | null | undefined
      )?.answerBy;
      return stored !== answerBy;
    })
    .map((item) => item.label);
}

/** The refusal of {@link pastAnswerByLabels}. */
export function pastAnswerByError(labels: string[]): string {
  const named = labels
    .slice(0, 5)
    .map((l) => `"${l}"`)
    .join(", ");
  return `Refused: ${named}: ${ASK_ANSWER_BY_PAST_MESSAGE} Nothing was changed.`;
}

/**
 * The labels of incoming slots that hand the person back the very ask they
 * REFUSED, while that refusal stands (`isIdenticalReaskOfDecline`,
 * `declined-reask.ts`) — refused at write like a past deadline. Judged on the
 * slot as the patch would leave it (the stored twin with the item over it). Pure.
 */
export function declinedReaskLabels(
  current: OutputItem[],
  incoming: readonly (OutputItem | undefined)[]
): string[] {
  const { twinOf } = storedTwins(current);
  return incoming
    .filter((item): item is OutputItem => {
      if (!item) return false;
      const twin = twinOf(item);
      if (
        isIdenticalReaskOfDecline(
          twin as ReaskSlotLite | undefined,
          { ...twin, ...item } as ReaskSlotLite
        )
      ) {
        return true;
      }
      // A refusal that STANDS on a slot since withdrawn: the same words and ask
      // under a NEW key (no twin) are still the refused ask, never a way round it.
      const label = normalizeExpectedLabel(item.label);
      return current.some(
        (s) =>
          isRetiredSlot(s) &&
          normalizeExpectedLabel(s?.label) === label &&
          isIdenticalReaskOfDecline(
            s as ReaskSlotLite,
            {
              ...s,
              ...item,
              retiredAt: undefined,
            } as ReaskSlotLite
          )
      );
    })
    .map((item) => item.label);
}

/**
 * ONE CARD PER QUESTION (`same-question.ts`): an AGENT's list that hands the
 * person a slot (a new `owner: 'human'` one, or a stored slot of its own
 * turned into the person's) asking what an OPEN question of the same session
 * already asks makes no second card. The new slot is left out; a stored slot
 * the item would have handed over stays as stored. Each is reported, so the
 * reply names the card the person already has (`deduped`). Judged on the
 * slot as the patch would leave it (the stored twin with the item over it).
 * An update of the open question itself (its own twin) is never a duplicate.
 *
 * Compared with: the stored slots that SURVIVE this write — all of them for
 * an add-or-update list, only those the list names for a `wholesale` one
 * (a card the same write deletes cannot be the twin) — and every card this
 * list itself hands over before the item (two twins in ONE call make one
 * card). Pure; returns `incoming` itself when nothing was deduped.
 */
export function dedupeOpenQuestions(
  current: readonly OutputItem[],
  incoming: OutputItem[],
  opts: { wholesale?: boolean } = {}
): { incoming: OutputItem[]; deduped: DedupedQuestion[] } {
  const stored = current as OutputItem[];
  const { twinOf, keyOf } = storedTwins(stored);
  const listed = new Set(incoming.map((item) => twinOf(item)));
  const pool: OutputItem[] = opts.wholesale
    ? stored.filter((s) => listed.has(s))
    : [...stored];
  const deduped: DedupedQuestion[] = [];
  const kept: OutputItem[] = [];
  for (const item of incoming) {
    if (!item || item.owner !== "human") {
      kept.push(item);
      continue;
    }
    const twin = twinOf(item);
    if (twin && isOpenQuestionSlot(twin)) {
      kept.push(item);
      continue;
    }
    const asked = { ...(twin ?? {}), ...item } as OutputItem;
    const open = openTwinQuestion(pool, asked, twin);
    if (!open) {
      kept.push(item);
      pool.push(asked);
      continue;
    }
    deduped.push({
      key: keyOf.get(open) ?? (typeof open.key === "string" ? open.key : null),
      label: open.label,
      asked: item.label,
    });
    if (twin) kept.push(twin);
  }
  return deduped.length > 0
    ? { incoming: kept, deduped }
    : { incoming, deduped };
}

/** The refusal of {@link personsSlotsHandedAway}, as a `BAD_REQUEST`. */
function personsSlotHandBackError(labels: string[]): TRPCError {
  const named = labels
    .slice(0, 5)
    .map((l) => `"${l}"`)
    .join(", ");
  return new TRPCError({
    code: "BAD_REQUEST",
    message:
      `Refused: ${named} — the person owes the answer on this slot, and your ` +
      `list cannot take it back. Nothing was changed. If your work no longer ` +
      `needs it, withdraw the question with synap_relay_answer ` +
      `(disposition 'withdrawn', with a note); if they answered you in chat, ` +
      `relay their words with disposition 'answered'.`,
  });
}

/**
 * A relay waiting for the tap was read against the ask AS IT WAS, for the
 * person: it goes when the ask changes (its Confirm would answer a question
 * the person never answered) or the slot stops being theirs. Pure.
 */
function withoutStaleRelay(prior: OutputItem, next: OutputItem): OutputItem {
  if (!next.pendingRelay) return next;
  if (
    next.owner === "human" &&
    askFingerprint(effectiveSlotAsk(prior)) ===
      askFingerprint(effectiveSlotAsk(next))
  ) {
    return next;
  }
  const { pendingRelay: _stale, ...rest } = next;
  return rest;
}

/**
 * The labels whose waiting relay a write dropped — its room question still
 * carries the stamp until the room projector mirrors the slot. Pure.
 */
export function droppedRelayLabels(
  before: readonly OutputItem[],
  after: readonly OutputItem[]
): string[] {
  const kept = new Set(
    after
      .filter((o) => o?.pendingRelay)
      .map((o) => normalizeExpectedLabel(o.label))
  );
  return before
    .filter(
      (o) => o?.pendingRelay && !kept.has(normalizeExpectedLabel(o.label))
    )
    .map((o) => o.label);
}

/**
 * `ref: null` is the WIRE's way of saying CLEAR; storage must not keep the null.
 *
 * Silence on a wholesale patch means KEEP for every server-owned field, so
 * "remove the pointer" has no way to say itself except explicitly — and the
 * explicit value has to be erased here or `ref` becomes a tri-state
 * (`present` / `absent` / `null`) that every reader downstream has to know
 * about. One targeted normalizer, exactly the shape of {@link reconcileOwedSince}
 * beside it, keeps the stored slot two-state: a `ref` or no key at all.
 */
export function dropClearedRef(item: OutputItem): OutputItem {
  let out = item;
  if (out.ref === null) {
    const { ref: _cleared, ...rest } = out;
    out = rest;
  }
  // `ask` has the same wire contract as `ref` (null = CLEAR), so the same
  // normalizer keeps a STORED slot two-state for it too.
  if (out.ask === null) {
    const { ask: _clearedAsk, ...rest } = out;
    out = rest;
  }
  return out;
}

const logger = createLogger({ module: "update-session" });

const SERVER_STAMPED_FIELD_SET: ReadonlySet<string> = new Set(
  SERVER_STAMPED_OUTPUT_FIELDS
);

/**
 * An AGENT's wholesale list as an UPSERT: every stored slot stays, in its
 * place, unless the list names it (then the listed item stands there); a
 * listed slot the store does not carry is appended. Matched by the ONE matcher
 * (`storedTwins` — key, then casefolded label), the same identity the merge and
 * the `outcomes` upsert (`findSlotIndex`) use. The result then goes through the
 * ordinary merge, which carries every receipt — so nothing is deleted and
 * nothing is forged. Pure; exported so the door can show the reviewer the list
 * as it will land.
 */
export function keepUnlistedSlots(
  current: OutputItem[],
  incoming: OutputItem[]
): OutputItem[] {
  const { twinOf } = storedTwins(current);
  const placed = new Map<OutputItem, OutputItem>();
  const added: OutputItem[] = [];
  for (const item of incoming) {
    const prior = twinOf(item);
    if (prior && !placed.has(prior)) placed.set(prior, item);
    else added.push(item);
  }
  return [...current.map((slot) => placed.get(slot) ?? slot), ...added];
}

/**
 * WHAT A CLIENT MAY AUTHOR AT DECLARATION TIME — the CREATE half of the write
 * authority floor that {@link mergeExpectedOutputs} enforces on every update.
 *
 * A create has no stored slot to carry anything forward from, which makes the
 * rule simpler than the merge's, not laxer: every server-stamped field is by
 * definition UNEARNED on a slot that is being born, so all of them are dropped
 * and the reconciler then stamps the one the server owes.
 *
 * ⚠️ This existed only as the merge's private strip, so `startFocusSession`
 * wrote the caller's array through `reconcileOwedSince` ALONE. That reconciler
 * touches `owedSince` and nothing else, so a create could persist a slot
 * carrying `attestedBy`/`attestedAt` — a forged receipt saying a human
 * confirmed work nobody confirmed — or `retiredAt`, which makes the slot
 * invisible to `owedSlotWhere` from birth. The update door had refused both
 * since the floor was built; the create door had never been asked.
 *
 * Order is load-bearing: strip FIRST (which also drops a client-supplied
 * `owedSince`), then reconcile, so the stamp is the server's observation and
 * never the caller's claim.
 */
export function sanitizeDeclaredOutputs(
  outputs: readonly OutputItem[],
  now: Date = new Date()
): OutputItem[] {
  // `dropClearedRef` too: a `null` ref/ask at birth is the wire's CLEAR with
  // nothing to clear, and storing it would make the field tri-state.
  // A well-formed key is the declarer's PROPOSAL for a slot being born
  // (`outcomes[].key`) and is kept, first holder wins; anything else is
  // minted by the birth door's `stampSlotKeys`.
  const taken = new Set<string>();
  return outputs.map((o) => {
    const born = dropClearedRef(
      reconcileOwedSince(parseDeclaredAsk(stripServerStamped(o)), now)
    );
    const proposed = declaredSlotKey(o?.key, taken);
    if (!proposed) return born;
    taken.add(proposed);
    return { ...born, key: proposed };
  });
}

/**
 * The declared `ask`, parsed with the ONE schema (`AskSchema`) — or dropped.
 *
 * The client doors parse `ask` at the wire, but not every declaration arrives
 * through one: a playbook template's `expectedOutputs`, a pinned track stage,
 * a capture plan's session op are stored JSON cast straight into a session.
 * Parsing here is what makes the ask's floors (closed modes, ≤1 recommended,
 * http(s) act urls, credential form fields dropped) hold for every slot that
 * is BORN, whichever door declared it.
 *
 * An invalid ask is DROPPED and the slot KEPT, deliberately, rather than the
 * whole declaration refused: these sources are stored definitions written
 * before the ask existed or by an author who is not here to fix them, and a
 * refusal would make an existing playbook un-runnable over one malformed
 * field. A slot without an ask is exactly today's behaviour (free text /
 * "I did this"), so the degradation is to the legacy contract, never to a
 * broken card. It is logged, not silent. The authoring doors (the MCP /
 * tRPC / Hub wire and the playbook write door) REFUSE an invalid ask, so this
 * only ever catches stored data.
 */
function parseDeclaredAsk(item: OutputItem): OutputItem {
  if (item.ask === undefined || item.ask === null) return item;
  const parsed = AskSchema.safeParse(item.ask);
  if (parsed.success) return { ...item, ask: parsed.data };
  logger.warn(
    { label: item.label, issue: parsed.error.issues[0]?.message },
    "declared slot carried an invalid ask — dropped, the slot stands"
  );
  const { ask: _invalid, ...rest } = item;
  return rest;
}

/** The slot with every receipt removed — what a client may actually author. */
function stripServerStamped(item: OutputItem): OutputItem {
  const out: OutputItem = { ...item };
  for (const field of SERVER_STAMPED_OUTPUT_FIELDS) delete out[field];
  return out;
}

/** One attempt to write a field the client does not own. */
export interface ServerStampedWrite {
  /** The slot's label, verbatim — so the caller can find it. */
  label: string;
  field: (typeof SERVER_STAMPED_OUTPUT_FIELDS)[number];
}

/**
 * Every server-stamped field an incoming patch is trying to CHANGE — the
 * authority floor for the wholesale path, pure and exported so both its
 * consumers share one derivation.
 *
 * ROUND-TRIP IS NOT A WRITE. A client that read the array and sends it back
 * unchanged carries every receipt verbatim, and must not error — that is the
 * shape `useDeclareOutput` (browser) and every naive echo already produce. So
 * the test is on the VALUE: equal to the stored one is a round-trip and passes;
 * DIFFERENT is a caller trying to author a receipt and is refused, loudly.
 *
 * Refused rather than silently dropped, deliberately. A silent no-op is the
 * "guard works, report lies" defect this codebase has shipped repeatedly: the
 * caller is told its patch landed, reads back a slot that is still pending, and
 * has no way to tell a refusal from a bug. (The one place silence IS correct is
 * a slot with no stored twin — see {@link mergeExpectedOutputs}.)
 */
export function detectServerStampedWrites(
  current: OutputItem[],
  incoming: OutputItem[]
): ServerStampedWrite[] {
  const { twinOf, keyOf } = storedTwins(current);
  const violations: ServerStampedWrite[] = [];
  for (const item of incoming) {
    const prior = twinOf(item);
    if (!prior) continue;
    for (const field of SERVER_STAMPED_OUTPUT_FIELDS) {
      const value = item[field];
      if (value === undefined) continue;
      // A legacy slot's key is the DERIVED one: echoing what a reader was
      // shown (`outcomes[].key`) is a round-trip, not a write.
      const stored = field === "key" ? keyOf.get(prior) : prior[field];
      // DEEP, not by reference: `answer` is an object, and an echo that went
      // through JSON is a new object with equal content — a round-trip.
      if (isDeepStrictEqual(value, stored)) continue;
      violations.push({ label: item.label, field });
    }
  }
  return violations;
}

/**
 * The refusal, as a `BAD_REQUEST` — this is a caller error, not a server fault,
 * and every door must say so rather than returning a 500 that reads like a bug
 * on our side. `TRPCError` is used at all four merge call sites (tRPC ×2, Hub
 * REST, the approval executor) so the message survives to the caller on each.
 */
export function serverStampedWriteError(
  violations: ServerStampedWrite[]
): TRPCError {
  const named = violations
    .map((v) => `"${v.label}".${v.field}`)
    .slice(0, 5)
    .join(", ");
  const more = violations.length > 5 ? ` (+${violations.length - 5} more)` : "";
  return new TRPCError({
    code: "BAD_REQUEST",
    message:
      `Refused: ${named}${more} — these are server-stamped receipts and a patch ` +
      `cannot author or change one. Nothing was changed. Mark a deliverable done ` +
      `by approving the proposal that produced it, or — if it is your own slot — ` +
      `by attesting it (focusSessions.attestOutput). Round-tripping the stored ` +
      `value unchanged is always fine.`,
  });
}

/**
 * The `expectedOutputs` a door may FILE — in a proposal, or a direct write —
 * against the row it loaded: refused when the list changes a server-stamped
 * field ({@link detectServerStampedWrites}), else the list with every
 * ROUND-TRIPPED stamp removed. Every door that files a session update calls
 * this before the membrane (`updateFocusSession`, Hub REST `PATCH`), so the
 * caller gets the refusal and the person never gets a proposal that cannot
 * apply.
 *
 * WHY ROUND-TRIPS ARE STRIPPED, not just allowed (finding 68a89ded, proposal
 * a6a39fcd). A stamp equal to the stored one is a round-trip TODAY; frozen
 * into a proposal, it is compared again at approval, against the row as it is
 * THEN. Once the person answers the slot, its `owedSince` / `askedBy` are gone
 * and the frozen copy reads as an agent authoring them: the approval is
 * refused, every time. An `outcomes` update freezes the WHOLE stored list this
 * way (`upsertOutcomes` onto the loaded row). A round-tripped stamp carries no
 * information — the merge always carries a stamp from storage — so dropping it
 * changes nothing the merge would write now, and nothing can go stale later.
 *
 * `key` is kept: it is not a receipt but the slot's identity, how the merge
 * finds the stored twin of a slot whose label changed meanwhile. A slot with
 * no stored twin is left as sent: the merge drops its stamps (a new slot has
 * no receipts).
 */
export function fileableExpectedOutputs(
  current: OutputItem[],
  incoming: OutputItem[]
): { ok: true; expectedOutputs: OutputItem[] } | { ok: false; reason: string } {
  const violations = detectServerStampedWrites(current, incoming);
  if (violations.length > 0) {
    return { ok: false, reason: serverStampedWriteError(violations).message };
  }
  const { twinOf } = storedTwins(current);
  return {
    ok: true,
    expectedOutputs: incoming.map((item) => {
      if (!twinOf(item)) return item;
      const out: OutputItem = { ...item };
      for (const field of SERVER_STAMPED_OUTPUT_FIELDS) {
        if (field !== "key") delete out[field];
      }
      return out;
    }),
  };
}

/** One question's life, vetted at its door (`vetAskResolvesWhen`). */
export interface AskLifeStamp {
  /** The question's slot, by label (matched trimmed + case-insensitive). */
  label: string;
  /** The event that answers it without the person. */
  resolvesWhen: AskResolvesWhen;
  /**
   * It already happened when filed (the birth policy): stored retired
   * `resolved` with this receipt, so it is never put to the person.
   */
  resolvedBy?: AskResolvedBy;
}

/**
 * Stamp the vetted question lives on the slots a write files. Pure. Only a
 * slot the person owes, still open (no answer, not retired, not done) takes
 * one: a door files a question's life with the question, never onto a slot
 * that is no longer one. A slot already retired with a receipt stays as it
 * is. Runs AFTER the merge (which strips a client-sent `resolvesWhen`: it is
 * server-stamped) and BEFORE `oweSlotTransitions`, so the question's Wait is
 * born in the same transaction (`bindAskWaits`), and a question born
 * resolved has none.
 */
export function stampAskLife(
  outputs: OutputItem[],
  stamps: readonly AskLifeStamp[] | undefined,
  now: Date = new Date()
): OutputItem[] {
  if (!stamps?.length) return outputs;
  const byLabel = new Map<string, AskLifeStamp>();
  for (const s of stamps) {
    const key = normalizeExpectedLabel(s.label);
    if (key) byLabel.set(key, s);
  }
  return outputs.map((o) => {
    const stamp = byLabel.get(normalizeExpectedLabel(o?.label) ?? "");
    if (
      !stamp ||
      o.owner !== "human" ||
      o.answer !== undefined ||
      o.retiredAt ||
      o.status === "done"
    ) {
      return o;
    }
    const withLife: OutputItem = { ...o, resolvesWhen: stamp.resolvesWhen };
    return stamp.resolvedBy
      ? {
          ...withLife,
          retiredAt: now.toISOString(),
          retiredReason: "resolved",
          resolvedBy: stamp.resolvedBy,
        }
      : withLife;
  });
}

/**
 * THE `owedSince` INVARIANT, in one place: the stamp is present IFF the slot is
 * owned by the human.
 *
 * `owner: 'human'` is authored by an agent (through `addOutput`, a wholesale
 * patch, or `blockExpectedOutput`), but the TIME it became owed is an
 * observation only the server can make — the same split `delegatedAt` has from
 * `delegatedTo`. So every path that can change `owner` runs the slot through
 * here rather than each stamping its own timestamp, and a client that sends a
 * fabricated `owedSince` on a slot it is handing BACK to the agent has it
 * dropped rather than believed.
 *
 * An ALREADY-owed slot keeps its original stamp: re-declaring the same blocker
 * must not reset the clock the "needs you" feed ages rows by.
 *
 * ⚠️ SCOPE, stated because the neighbouring rule reads wider than this one.
 * `block-output.ts` writes `owner`/`blockedReason`/`why`/`owedSince` as a UNIT
 * and `unblockExpectedOutput` clears all four together. This reconciler is NOT
 * that unit: it reconciles `owedSince` with `owner` and touches nothing else.
 * So a WHOLESALE patch that sets `owner: 'agent'` on a previously blocked slot
 * drops `owedSince` here while the stored `blockedReason`/`why` are carried
 * forward by the merge — those are client-declarable, and silence means KEEP.
 *
 * (`ask` IS reconciled here, and is the one exception: it describes how the
 * PERSON answers, so it cannot outlive the person owning the slot — see the
 * body. And on a person-owned slot a `why` that only repeats the confirm's
 * prompt is dropped, `withoutRestatedWhy`: every write door passes here, so
 * none can store the same question twice.)
 *
 * That is deliberate, not an oversight: reconciling them here would mean
 * silently DELETING an agent's own declaration on a patch that never mentioned
 * it, which is the erasure the merge exists to prevent. The resulting state
 * (agent-owned, still carrying a blocker) is unreachable through the targeted
 * doors and inert on every surface — `blockerChipLabel`
 * (`relay-app/src/lib/session-outputs-model.ts`) returns null unless
 * `owner === 'human'`, and that owner guard is the enforcement point.
 */
export function reconcileOwedSince(
  item: OutputItem,
  now: Date = new Date()
): OutputItem {
  if (item.owner === "human") {
    return withoutRestatedWhy(
      item.owedSince ? item : { ...item, owedSince: now.toISOString() }
    );
  }
  // `ask` goes with `owedSince`: it says how the PERSON resolves the slot and
  // means nothing on an agent-owned one — the same clearing `stampUnblocked`
  // does. Kept, it would resurrect as a stale card the moment the slot is
  // handed to the person again for a different reason.
  // Who asked it goes too: it names the asker of an ask that no longer exists.
  // And a relay waiting for the person's tap: nobody is left to tap it.
  if (
    item.owedSince === undefined &&
    item.ask === undefined &&
    item.askedBy === undefined &&
    item.askCause === undefined &&
    item.pendingRelay === undefined
  )
    return item;
  const {
    owedSince: _dropped,
    ask: _staleAsk,
    askedBy: _staleAsker,
    askCause: _staleCause,
    pendingRelay: _staleRelay,
    ...rest
  } = item;
  return rest;
}

/**
 * The criteria this patch sent whose `outputKey` names no outcome slot of the
 * session as written (`criteriaNamingNoOutput`): they check nothing until such
 * a slot exists. One sentence each, never a refusal. A stage's criterion is
 * left out: its output arrives when its stage is entered. Pure.
 */
export function outputKeyWarnings(
  criteria: readonly SessionCriterion[] | undefined,
  writtenSlots: unknown
): string[] {
  const sent = (criteria ?? []).filter((c) => !c.stageKey);
  return criteriaNamingNoOutput(sent, writtenSlots).map((key) => {
    const c = sent.find((x) => x.key === key)!;
    return `Criterion "${key}": outputKey "${c.outputKey}" names no output of this session, so it checks nothing yet. Declare that output, or use the key of one it has.`;
  });
}

/**
 * The asks this patch DECLARED that did not survive — a slot sent with an
 * `ask` whose stored result carries none, because the slot is not
 * `owner: 'human'` (`reconcileOwedSince` drops it). One sentence per slot,
 * matched by label on the written array. Pure.
 */
export function droppedAskWarnings(
  declared: ReadonlyArray<Pick<OutputItem, "label" | "ask">>,
  written: readonly OutputItem[]
): string[] {
  const after = new Map<string, OutputItem>();
  for (const o of written) {
    const key = normalizeExpectedLabel(o?.label);
    if (key && !after.has(key)) after.set(key, o);
  }
  const warnings: string[] = [];
  for (const item of declared) {
    if (!item?.ask) continue;
    const landed = after.get(normalizeExpectedLabel(item.label) ?? "");
    if (!landed || landed.ask) continue;
    warnings.push(
      `"${item.label}": the ask was dropped — an ask is how the PERSON answers, so it only stays on a slot handed to them (owner: "human" + blockedReason). This slot is the agent's, so nobody was asked. Re-send it with owner: "human" to ask.`
    );
  }
  return warnings;
}

/**
 * A key inside `ask` that no ask mode reads (a `subjectKey` put in the ask
 * instead of on the outcome, a misspelt field): dropped by the wire parse and never
 * read, so named back. The wire parse (`AskSchema`) STRIPS such a key, so this
 * reads the RAW declaration, before the parse. One sentence per slot. Pure.
 */
export function unknownAskKeyWarnings(item: {
  label?: unknown;
  ask?: unknown;
}): string[] {
  const ask = item.ask as { mode?: unknown } | null | undefined;
  if (!ask || typeof ask !== "object" || typeof item.label !== "string") {
    return [];
  }
  const arm = (
    AskSchema as unknown as {
      options?: Array<{ shape: Record<string, { value?: unknown }> }>;
    }
  ).options?.find((o) => o.shape?.mode?.value === ask.mode);
  if (!arm) return [];
  const unknown = Object.keys(ask).filter((k) => !(k in arm.shape));
  if (unknown.length === 0) return [];
  const named = unknown.map((k) => `\`${k}\``).join(", ");
  const onOutcome = unknown.filter((k) =>
    (CLIENT_DECLARABLE_OUTPUT_FIELDS as readonly string[]).includes(k)
  );
  return [
    `"${item.label}": ask.${unknown.join(", ask.")} ${
      unknown.length === 1 ? "is" : "are"
    } not an ask field and ${unknown.length === 1 ? "was" : "were"} not read (${named}).${
      onOutcome.length > 0
        ? ` ${onOutcome.map((k) => `\`${k}\``).join(", ")} belong${onOutcome.length === 1 ? "s" : ""} on the outcome itself, beside \`ask\`.`
        : ""
    }`,
  ];
}

/**
 * What a `completeOutput` in the patch ACTUALLY did — the report that makes the
 * governance floor below observable to whoever asked.
 *
 * `completeOutput` is the agent's CLAIM, never a verdict (A3, "done has one
 * door"): it records `claimedDone` on the slot, and the pod then decides. A
 * claimed slot with EVIDENCE (a produced object the output join attributes to
 * it, or its declared `ref`) is stamped done by `satisfyClaimsByEvidence` right
 * after the write — `verified`. One without evidence waits as a claim for a
 * reviewer — `claimed`.
 *
 * The outcomes must stay tellable apart. `completed` = claim recorded AND
 * verified by evidence (or the slot was already met: nothing left to verify);
 * `claimed` = claim recorded, no evidence yet; `refused`
 * is the floor: the slot is the human's and the agent may not close it —
 * actionable, the caller should stop claiming the work is done. `no_match` is
 * the DOCUMENTED contract of this field, not an error — but a caller still has
 * to be able to distinguish "you spelled the label wrong" from "you are not
 * allowed", which is exactly what a bare 200 with an unchanged row cannot do.
 */
export type CompleteOutputOutcome = {
  /** The label (or slot key) the caller asked to complete, verbatim. */
  label: string;
  /**
   * Matching slots whose claim was recorded. (Named for the pre-A3 contract,
   * when this count was a `done` stamp; `verified` now says how many of them
   * the evidence verdict closed.)
   */
  completed: number;
  /** Of `completed`, the slots that are done: already met, or stamped by the evidence verdict. */
  verified?: number;
  /** Matching slots REFUSED because `owner: 'human'`. */
  refusedHumanOwned: number;
  /** The one-word verdict, derived from the counts above. */
  result: "completed" | "claimed" | "refused" | "no_match";
  /**
   * Caller-facing sentence for the two non-success verdicts. Absent when the
   * mark landed — a success needs no explanation, and an always-present message
   * is the thing callers learn to ignore.
   */
  message?: string;
};

/**
 * The `completeOutput` report AFTER the evidence verdict: the claimed slots
 * the verdict closed are `verified`, and a claim fully verified reads
 * `completed`. Pure. `satisfied` names slots by key + stored label, matched to
 * the caller's ref the way `completeOutput` matched it (exact label or key).
 *
 * `held`: claims whose evidence is in place but that a required criterion
 * holds (W4). Still `claimed`, but the sentence names the criterion it waits
 * for: "no evidence" sent the agent to fix evidence it had (finding f301e997).
 */
export function withEvidenceVerdict(
  report: CompleteOutputOutcome | undefined,
  satisfied: ReadonlyArray<{ key: string; label: string }>,
  held: readonly ClaimHeldByCriterion[] = []
): CompleteOutputOutcome | undefined {
  if (!report || report.result !== "claimed") return report;
  const verified = satisfied.filter(
    (s) => s.label === report.label || s.key === report.label
  ).length;
  if (verified === 0) {
    const waiting = held.find(
      (h) => h.label === report.label || h.key === report.label
    );
    return waiting
      ? { ...report, message: heldByCriterionMessage(report.label, waiting) }
      : report;
  }
  const { message: _pending, ...rest } = report;
  // Slots the report already counted as met (an earlier verdict) stay counted.
  return {
    ...rest,
    verified: (report.verified ?? 0) + verified,
    result: "completed",
  };
}

/** A criterion's statement in a reply sentence, clipped. */
const HELD_STATEMENT_MAX = 120;

/**
 * The claim's sentence when its evidence is in place and a required criterion
 * holds it: which criterion (key and statement) and who checks it. Pure.
 */
export function heldByCriterionMessage(
  label: string,
  held: ClaimHeldByCriterion
): string {
  const named = held.criteria.map((c) => {
    const statement =
      c.statement.length > HELD_STATEMENT_MAX
        ? `${c.statement.slice(0, HELD_STATEMENT_MAX - 1)}…`
        : c.statement;
    return `"${c.key}" (${statement})`;
  });
  const byPerson = held.criteria.every((c) => c.check.kind === "human");
  const how = byPerson
    ? "the person grades it"
    : "check it with synap_evaluate_session";
  return `Recorded your claim on "${label}"; its evidence is in place. It waits for its required criterion ${named.join(" and ")} to pass: ${how}.`;
}

/** The outputs array a patch produced, plus the report of what it refused. */
export interface OutputMutationResult {
  outputs: OutputItem[];
  /** Present only when the patch carried a `completeOutput`. */
  completeOutput?: CompleteOutputOutcome;
  /** Present only when the patch carried a `retireOutput`. */
  retireOutput?: RetireOutputOutcome;
  /**
   * The hand-overs an AGENT's patch did not make because an open question of
   * the session already asks the same (`dedupeOpenQuestions`). Present only
   * when there was one.
   */
  deduped?: DedupedQuestion[];
}

/**
 * Turn the match counts into the verdict + its sentence. A recorded claim
 * reads `claimed` here; {@link withEvidenceVerdict} upgrades it to `completed`
 * once the evidence verdict has run.
 *
 * `alreadyDone`: of `completed`, the slots that were ALREADY met (`status:
 * "done"`, by any door) before this call. When every matched slot is already
 * met there is no claim left to verify, so the verdict is `completed` now: the
 * evidence verdict never runs for a done slot, so it could not upgrade a
 * `claimed` here, and the caller was told "waits for review" about a slot the
 * same reply showed done (finding 3790d851).
 */
export function describeCompleteOutput(
  label: string,
  completed: number,
  refusedHumanOwned: number,
  alreadyDone = 0
): CompleteOutputOutcome {
  if (completed > 0 && alreadyDone === completed) {
    return {
      label,
      completed,
      refusedHumanOwned,
      verified: alreadyDone,
      result: "completed",
    };
  }
  if (completed > 0) {
    return {
      label,
      completed,
      refusedHumanOwned,
      verified: alreadyDone,
      result: "claimed",
      message: `Recorded your claim on "${label}" — a claim is not a verdict. No evidence is attributed to it yet, so it waits for review. Attach evidence and it is verified automatically: produce the object inside this session (record it against this slot's key), or set the slot's \`ref\` to it.`,
    };
  }
  if (refusedHumanOwned > 0) {
    return {
      label,
      completed,
      refusedHumanOwned,
      result: "refused",
      message: `"${label}" is the human's slot — you declared it owner: "human", so you cannot mark it done. Nothing was changed. Reclaim the slot first (clear its blocker) if you did the work after all, or leave it for the human.`,
    };
  }
  return {
    label,
    completed,
    refusedHumanOwned,
    result: "no_match",
    message: `No deliverable is labelled exactly "${label}". Nothing was changed. Labels match verbatim — list the session's deliverables and resend the exact label.`,
  };
}

/**
 * The three output mutations a `focus_session/update` can carry, applied to the
 * CURRENT stored array. Pure, and EXPORTED because it has two callers that must
 * not drift: this service's row-locked write, and the `focus_session/update`
 * proposal executor, which re-applies the very same patch on approval. When the
 * executor had its own inline field list it applied none of these at all, and
 * approving a slot change returned success while changing nothing.
 *
 * Returns the new array ALONGSIDE the `completeOutput` report rather than
 * throwing on a refusal: a wholesale patch that merely happens to mention a
 * blocked label must still land its other mutations, and both callers already
 * run inside a row lock a throw would abort.
 */
export function applyOutputMutations(
  current: OutputItem[],
  patch: {
    expectedOutputs?: OutputItem[];
    addOutput?: UpdateFocusSessionParams["addOutput"];
    completeOutput?: string;
    retireOutput?: string;
  },
  /**
   * `keepUnlisted`: the patch is an AGENT's — its `expectedOutputs` list adds
   * and updates, never deletes ({@link mergeExpectedOutputs}). Both callers
   * decide it from WHO wrote the patch: the direct door from its
   * `agentUserId`, the approval executor from the proposal's.
   *
   * `askedBy`: the agent the same callers name — stamped on every slot this
   * patch newly hands to the person (`stampAskProvenance`).
   */
  opts: {
    keepUnlisted?: boolean;
    askedBy?: string | null;
    /** What the door read for the checks before filing (A4, `file-ask-context.ts`). */
    context?: FileAskContext;
  } = {}
): OutputMutationResult {
  // Wholesale replace goes through the ONE merge, so a client that sends back
  // the four fields it knows about cannot erase a delegation, a return note or
  // an approval's lineage.
  // An AGENT's hand-over that asks again what an open card asks makes no
  // second card (`dedupeOpenQuestions`), judged on the row it applies to.
  const deduped: DedupedQuestion[] = [];
  let incomingOutputs = patch.expectedOutputs;
  if (opts.keepUnlisted && incomingOutputs) {
    const d = dedupeOpenQuestions(current, incomingOutputs);
    incomingOutputs = d.incoming;
    deduped.push(...d.deduped);
  }
  let addOutput = patch.addOutput;
  if (opts.keepUnlisted && addOutput) {
    const d = dedupeOpenQuestions(current, [
      { ...addOutput, status: "pending" } as OutputItem,
    ]);
    if (d.deduped.length > 0) {
      deduped.push(...d.deduped);
      // A NEW slot is dropped; a stored one stays as it is (`addOutput` of an
      // existing label appends, so the stored twin is never touched here).
      addOutput = undefined;
    }
  }

  let next: OutputItem[] = incomingOutputs
    ? mergeExpectedOutputs(current, incomingOutputs, opts)
    : current;

  if (addOutput) {
    const add = addOutput;
    // Built from EVERY declarable field, picked by the list the wire schema
    // picks — never re-listed by hand. A hand list here once carried six
    // fields and silently dropped `blocks`/`blockerKey`/`clearedBy` (finding
    // 7bf164fd), while the same slot declared through `outcomes` kept them.
    // Only what was actually declared is copied: an absent `owner` MUST stay
    // absent (it is what "the agent never said" looks like), and `null` (the
    // wire's CLEAR for `ref`/`ask`) clears nothing on a brand-new slot, so it
    // simply carries no key.
    const declared: Partial<OutputItem> = {};
    for (const field of CLIENT_DECLARABLE_OUTPUT_FIELDS) {
      const value = add[field];
      if (value !== undefined && value !== null) {
        (declared as Record<string, unknown>)[field] = value;
      }
    }
    next = [
      ...next,
      reconcileOwedSince({
        ...declared,
        kind: add.kind,
        label: add.label,
        status: "pending",
      }),
    ];
  }
  // GOVERNANCE FLOOR on the branch below — an agent may not claim a slot it
  // handed to the human. `owner: 'human'` is the agent's own declaration that it
  // CANNOT do this work; letting the same caller then claim it would make the
  // declaration a way to close work nobody did. The branch writes the CLAIM
  // (`claimedDone`) and never the verdict: `done` is earned only through the
  // doors in `satisfy-expected-output.ts` (approval, attestation, evidence) —
  // pinned by `__tripwires__/expected-output-done-one-door.test.ts`.

  let completeOutput: CompleteOutputOutcome | undefined;
  if (typeof patch.completeOutput === "string") {
    const label = patch.completeOutput;
    const keys = deriveSlotKeys(next);
    let completed = 0;
    let refused = 0;
    let alreadyDone = 0;
    next = next.map((o, i) => {
      if (o.label !== label && keys[i] !== label) return o;
      // A withdrawn namesake is a record: never claimed done beside the live one.
      if (o.retiredAt != null) return o;
      if (o.owner === "human") {
        refused += 1;
        return o;
      }
      completed += 1;
      // Already verified (any door) or already claimed: nothing to record.
      if (o.status === "done") {
        alreadyDone += 1;
        return o;
      }
      if (o.claimedDone === true) return o;
      return { ...o, claimedDone: true };
    });
    completeOutput = describeCompleteOutput(
      label,
      completed,
      refused,
      alreadyDone
    );
  }

  // WITHDRAW a slot — the explicit verb an agent's upsert-only list leaves for
  // removal. Never deleted: stamped retired (`withdrawn`), so the slot stops
  // being owed by anyone and the record of having declared it stays. A slot
  // already DONE is a delivery receipt and is not withdrawn.
  let retireOutput: RetireOutputOutcome | undefined;
  if (typeof patch.retireOutput === "string") {
    const label = patch.retireOutput;
    const keys = deriveSlotKeys(next);
    const now = new Date().toISOString();
    let retired = 0;
    let refusedDone = 0;
    next = next.map((o, i) => {
      if (o.label !== label && keys[i] !== label) return o;
      if (o.status === "done") {
        refusedDone += 1;
        return o;
      }
      retired += 1;
      if (o.retiredAt != null) return o;
      return { ...o, retiredAt: now, retiredReason: SLOT_WITHDRAWN_REASON };
    });
    retireOutput = describeRetireOutput(label, retired, refusedDone);
  }

  return {
    outputs: carrySlotKeys(
      current,
      fileAskList(current, next, {
        door: "output_mutations",
        provenance: { askedBy: opts.askedBy },
        ...(opts.context ? { context: opts.context } : {}),
      })
    ),
    ...(completeOutput ? { completeOutput } : {}),
    ...(retireOutput ? { retireOutput } : {}),
    ...(deduped.length > 0 ? { deduped } : {}),
  };
}

/**
 * The slots `retireOutput: label` names (label, else slot key, matched like
 * {@link applyOutputMutations}) that are still waiting on the PERSON: owned
 * by them, not done, not withdrawn. Pure.
 */
export function humanSlotsNamed(
  current: OutputItem[],
  label: string
): OutputItem[] {
  const keys = deriveSlotKeys(current);
  return current.filter(
    (o, i) =>
      (o.label === label || keys[i] === label) &&
      o.owner === "human" &&
      o.status !== "done" &&
      o.retiredAt == null
  );
}

/**
 * Did the acting agent pose this person-owned slot itself, as a question it
 * may take back without asking the person? Read from the STORED slot:
 * `askedBy` names the agent that handed it to the person (server-stamped,
 * kept when its ask is re-posed, `stampAskProvenance`), and a list that
 * changes it is refused at filing. Not when the pod raised it (`askCause`),
 * the person's relayed answer waits for their tap, or it is a grade. The
 * steps only the person may take are the relay door's rule, read by the door
 * (`slotKeepsPersonsStep`). Pure.
 */
export function isOwnAsk(
  slot: OutputItem,
  actingAgentUserId: string | null | undefined
): boolean {
  return (
    !!actingAgentUserId &&
    slot.askedBy === actingAgentUserId &&
    slot.askCause == null &&
    slot.pendingRelay == null &&
    // A grade: the relay door's rule reads only `kind`, which a declarer
    // writes; `criterionKey` is server-stamped (`deliverable.ts` reads it
    // as its own grade signal too).
    !slot.criterionKey
  );
}

/**
 * The slots as this call's own outcomes (`expectedOutputs`, `addOutput`)
 * leave them, before its `retireOutput` runs — what the withdrawal will
 * really match. Pure.
 */
function slotsBeforeRetire(
  current: OutputItem[],
  params: { expectedOutputs?: OutputItem[]; addOutput?: AddOutputParams },
  agentUserId: string
): OutputItem[] {
  return applyOutputMutations(
    current,
    { expectedOutputs: params.expectedOutputs, addOutput: params.addOutput },
    { keepUnlisted: true, askedBy: agentUserId }
  ).outputs;
}

/** What makes a person-owned slot the same question for the in-lock check. */
function ownAskSignature(slot: OutputItem): string {
  return JSON.stringify([
    slot.key ?? null,
    slot.label,
    slot.owner ?? null,
    slot.askedBy ?? null,
    slot.askCause ?? null,
    askFingerprint(effectiveSlotAsk(slot)),
    slot.pendingRelay ? true : false,
    slot.criterionKey ?? null,
  ]);
}

function sameSlots(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sorted = [...b].sort();
  return [...a].sort().every((x, i) => x === sorted[i]);
}

function retireChangedMeanwhile(label: string): RetireOutputOutcome {
  return {
    label,
    retired: 0,
    refusedDone: 0,
    result: "refused",
    message: `"${label}" changed while it was being withdrawn (a step waiting on the person is not the one checked), so nothing was withdrawn. Read the session again before retrying.`,
  };
}

/** Longest `retireReason` kept; a longer one is clipped, never refused here. */
export const RETIRE_REASON_MAX = 500;

/**
 * An agent's reason for a withdrawal, made safe to show: one line (control
 * characters and line breaks become single spaces), trimmed, clipped to
 * {@link RETIRE_REASON_MAX}; blank or not a string means none. Pure.
 */
export function boundRetireReason(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const t = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return undefined;
  return t.length > RETIRE_REASON_MAX ? t.slice(0, RETIRE_REASON_MAX) : t;
}

/**
 * The room line for an agent withdrawing its own question. Pure. The agent's
 * reason, when it gave one, is quoted as its words (never as the pod speaking).
 */
export function ownAskWithdrawnLine(label: string, reason?: string): string {
  const why = boundRetireReason(reason);
  return `The agent withdrew its own question "${label}": it no longer needs your answer, so it left your list.${
    why ? ` The agent says: \u201c${why}\u201d` : ""
  } Nothing else changed.`;
}

/** The retired reason the `retireOutput` verb stamps. */
export const SLOT_WITHDRAWN_REASON =
  "withdrawn" as const satisfies (typeof OUTPUT_RETIRED_REASONS)[number];

/** What a `retireOutput` did — the same tellable-apart shape as `completeOutput`. */
export type RetireOutputOutcome = {
  /** The label (or slot key) the caller asked to withdraw, verbatim. */
  label: string;
  /** Matching slots now retired (already-retired ones count, idempotent). */
  retired: number;
  /** Matching slots NOT withdrawn because they were already delivered. */
  refusedDone: number;
  result: "retired" | "refused" | "no_match";
  message?: string;
};

export function describeRetireOutput(
  label: string,
  retired: number,
  refusedDone: number
): RetireOutputOutcome {
  if (retired > 0) return { label, retired, refusedDone, result: "retired" };
  if (refusedDone > 0) {
    return {
      label,
      retired,
      refusedDone,
      result: "refused",
      message: `"${label}" is already delivered (done), so it was not withdrawn. Nothing was changed.`,
    };
  }
  return {
    label,
    retired,
    refusedDone,
    result: "no_match",
    message: `No deliverable is labelled exactly "${label}" (or has that key). Nothing was changed. List the session's deliverables and resend the exact label or key.`,
  };
}

/**
 * Do these criteria DIFFER from the stored list? Order-insensitive (keys are
 * unique per session, so a list sorted by `key` is canonical) and deep: a
 * changed statement, check or `required` is a change. Compared against the RAW
 * stored jsonb, not `readCriteria`'s tolerant read — a stored entry that reader
 * would drop makes any clean rewrite a change, which is the fail-closed side.
 *
 * ECHO: both sides are compared in the form the write schema stores
 * (`storedSessionCriteriaSchema`, the WHOLE list's schema: a statement
 * trimmed, an evidence check's key filled). A playbook-born session's list
 * can hold more than a declared list may, and was copied by the tolerant reader
 * (`collectPlaybookCriteria`), never through that schema, so an agent re-sending
 * it unchanged read as a change and filed a CRITERIA_CHANGE for nothing. A side
 * the strict schema refuses is compared RAW: still the fail-closed side.
 */
export function criteriaDiffer(
  stored: unknown,
  next: SessionCriterion[]
): boolean {
  if (!Array.isArray(stored)) return true;
  const canonical = (list: readonly unknown[]): readonly unknown[] => {
    const parsed = storedSessionCriteriaSchema.safeParse(list);
    return parsed.success ? parsed.data : list;
  };
  const byKey = (list: readonly unknown[]) =>
    [...canonical(list)].sort((a, b) =>
      String((a as { key?: unknown })?.key).localeCompare(
        String((b as { key?: unknown })?.key)
      )
    );
  return !isDeepStrictEqual(byKey(stored), byKey(next));
}

/**
 * Does the patch ask for anything beyond the identity fields? Every key other
 * than `sessionId` / `userId` / `agentUserId` that carries a value counts —
 * derived from the object, never a hand list of fields, so a new field is
 * counted by existing. Criteria count only when they CHANGE (`criteriaChange`),
 * the same rule the membrane applies.
 */
function patchAsksForMore(
  params: UpdateFocusSessionParams,
  criteriaChange: boolean
): boolean {
  return Object.entries(params).some(([key, value]) => {
    if (value === undefined) return false;
    if (key === "sessionId" || key === "userId" || key === "agentUserId") {
      return false;
    }
    if (key === "criteria") return criteriaChange;
    return true;
  });
}

/**
 * Why a session move's time or hold is refused, or null (W4): the same rule
 * the write applies (`resolveOccurredAt`, `decideMoveHold`), asked before
 * governance so an agent's pause without a hold is never filed. A session
 * already paused (`stale → paused`) keeps its hold: nothing to ask then.
 */
export function sessionMoveRefusal(
  from: SessionStatus,
  params: {
    status?: SessionStatus;
    hold?: Hold | null;
    occurredAt?: string | null;
  },
  agentUserId?: string | null
): string | null {
  if (params.status === undefined || params.status === from) {
    return params.hold || params.occurredAt
      ? moveFactsWithoutMoveMessage(params)
      : null;
  }
  let since = new Date();
  if (params.occurredAt) {
    const when = resolveOccurredAt(params.occurredAt);
    if (!when.ok) return when.message;
    since = when.occurredAt;
  }
  const fromCategory = SESSION_STATUS_DECLARATION[from].category;
  if (fromCategory === "paused" && !params.hold) return null;
  const decided = decideMoveHold({
    from,
    fromCategory,
    toCategory: SESSION_STATUS_DECLARATION[params.status].category,
    actorKind: agentUserId ? "agent" : "human",
    given: params.hold,
    since,
    wakeable: true,
  });
  return decided.ok ? null : decided.message;
}

/**
 * Did the acting agent START this session, and is it still on it? The stored
 * fact first: `metadata.startedByAgentId` (`session-started-by.ts`), stamped
 * by every door that seeds the roster with its acting agent — a playbook run
 * the agent started included — and server-owned (a client metadata write
 * never carries it, `withoutServerOwnedSessionMetadata`). A row stamped before
 * the stamp existed keeps the older test: `origin: "agent"`. Pure.
 */
export function agentStartedSession(
  session: {
    origin: string | null;
    agentIds: string[] | null;
    metadata: unknown;
  },
  agentUserId: string | null | undefined
): boolean {
  if (!agentUserId) return false;
  if (!(session.agentIds ?? []).includes(agentUserId)) return false;
  const meta =
    session.metadata && typeof session.metadata === "object"
      ? (session.metadata as Record<string, unknown>)
      : {};
  const stamp = meta[SESSION_STARTED_BY_AGENT_KEY];
  if (typeof stamp === "string" && stamp.length > 0) {
    return stamp === agentUserId;
  }
  return session.origin === "agent";
}

/**
 * How a criteria list moves the stored one, by key: ADDED (a key the stored
 * list lacks), EDITED (same key, another criterion), DROPPED (a stored entry
 * the new list leaves out). Each entry is compared in the form the write
 * schema stores ONE criterion (`sessionCriterionSchema`: a statement trimmed,
 * an evidence check's key filled — a playbook's copied list has none), RAW when
 * that schema refuses it, which reads as edited: the fail-closed side. A
 * stored entry with no key is dropped (a new list never holds it). Pure.
 */
export function criteriaChangeKeys(
  stored: unknown,
  next: readonly SessionCriterion[]
): { added: string[]; edited: string[]; dropped: string[] } {
  const canonical = (c: unknown): unknown => {
    const parsed = sessionCriterionSchema.safeParse(c);
    return parsed.success ? parsed.data : c;
  };
  const keyOf = (c: unknown): string | null => {
    const key = (c as { key?: unknown } | null)?.key;
    return typeof key === "string" ? key : null;
  };
  const before = new Map<string, unknown>();
  const dropped: string[] = [];
  for (const c of Array.isArray(stored) ? stored : []) {
    const key = keyOf(c);
    if (key === null) dropped.push("(no key)");
    else before.set(key, canonical(c));
  }
  const added: string[] = [];
  const edited: string[] = [];
  const kept = new Set<string>();
  for (const c of next) {
    kept.add(c.key);
    if (!before.has(c.key)) added.push(c.key);
    else if (!isDeepStrictEqual(before.get(c.key), canonical(c))) {
      edited.push(c.key);
    }
  }
  for (const key of before.keys()) if (!kept.has(key)) dropped.push(key);
  return { added, edited, dropped };
}

/** Check kinds an agent may ADD or EDIT on its own: none of them runs a verb. */
const OWN_CRITERION_CHECK_KINDS: ReadonlySet<string> = new Set([
  "evidence",
  "human",
  "judge",
]);

/**
 * The keys of every criterion a playbook has given this session, from LASTING
 * facts: the definition snapshot of each playbook run the session has had
 * (`playbook_runs.definition_snapshot`, kept after a release), plus the live
 * definition of the playbook it follows now. Never from the session's stored
 * list or the caller.
 *
 * `null` when the session has followed a playbook (it follows one, was born
 * from one, was released from one, or has a run) but no run snapshot proves
 * which criteria came from it: nothing proven. An empty set when it never
 * followed one.
 */
async function playbookCriterionKeys(session: {
  id: string;
  origin: string | null;
  playbookId: string | null;
  metadata: unknown;
}): Promise<Set<string> | null> {
  const runs = await db
    .select({ snapshot: playbookRuns.definitionSnapshot })
    .from(playbookRuns)
    .where(eq(playbookRuns.sessionId, session.id));
  const meta =
    session.metadata && typeof session.metadata === "object"
      ? (session.metadata as Record<string, unknown>)
      : {};
  const followed =
    !!session.playbookId ||
    session.origin === "playbook" ||
    meta[FOLLOWED_AT_METADATA_KEY] !== undefined ||
    meta[UNFOLLOWED_AT_METADATA_KEY] !== undefined ||
    runs.length > 0;
  if (!followed) return new Set();
  // Every run must prove its criteria: one with no saved definition (a run
  // from before 0198) leaves its criteria unknown, so nothing is proven.
  const snapshots = runs.map((r) => r.snapshot);
  if (
    snapshots.length === 0 ||
    snapshots.some((snap) => !snap || typeof snap !== "object")
  ) {
    return null;
  }
  const keys = new Set<string>();
  for (const snap of snapshots) {
    for (const c of collectPlaybookCriteria(snap as Record<string, unknown>)) {
      keys.add(c.key);
    }
  }
  if (session.playbookId) {
    const [live] = await db
      .select({ criteria: playbooks.criteria, stages: playbooks.stages })
      .from(playbooks)
      .where(eq(playbooks.id, session.playbookId))
      .limit(1);
    if (live) for (const c of collectPlaybookCriteria(live)) keys.add(c.key);
  }
  return keys;
}

/**
 * Is this criteria change the acting agent's OWN to apply? Then it applies
 * directly, on a receipt with a line in the room and an Undo, instead of a
 * `CRITERIA_CHANGE` proposal. All of these must hold:
 *
 *  - the agent STARTED the session and is still on it
 *    ({@link agentStartedSession}), a playbook run it started included;
 *  - every change in the patch can be undone (`isUndoableSessionPatch`), so
 *    the receipt carries the Undo;
 *  - every criterion it adds or edits is checked by evidence, a person or a
 *    judge: a capability check runs a verb with its own params when graded;
 *  - an EDIT or a DROP touches no criterion a playbook gave the session
 *    ({@link playbookCriterionKeys}: the person's contract; unprovable is
 *    protected), and no person ever wrote on the session
 *    (`personTouchedSubjectIds`). A pure addition needs neither.
 *
 * Everything else proposes; a failed read proposes. The ONE predicate for both
 * session update doors (`updateFocusSession`, Hub `PATCH /focus-sessions/:id`);
 * the engine floor (`isFocusSessionCriteriaUpdate`, rung 2.1) lifts only on the
 * `ownSessionCriteria` this proves.
 */
export async function isOwnSessionCriteriaChange(input: {
  session: {
    id: string;
    origin: string | null;
    agentIds: string[] | null;
    metadata: unknown;
    playbookId: string | null;
    criteria: unknown;
  };
  next: readonly SessionCriterion[];
  agentUserId: string | null | undefined;
  /** The whole patch the criteria ride in, as the door will write it. */
  patch: object;
}): Promise<boolean> {
  const { session, next, agentUserId } = input;
  if (!agentStartedSession(session, agentUserId)) return false;
  if (!isUndoableSessionPatch(input.patch)) return false;
  const { added, edited, dropped } = criteriaChangeKeys(session.criteria, next);
  const written = new Set([...added, ...edited]);
  if (
    next.some(
      (c) => written.has(c.key) && !OWN_CRITERION_CHECK_KINDS.has(c.check.kind)
    )
  ) {
    return false;
  }
  const lowered = [...edited, ...dropped];
  if (lowered.length === 0) return true;
  try {
    const fromPlaybook = await playbookCriterionKeys(session);
    if (!fromPlaybook) return false;
    if (lowered.some((key) => fromPlaybook.has(key))) return false;
    const touched = await personTouchedSubjectIds(db, "focus_session", [
      session.id,
    ]);
    return touched.size === 0;
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id },
      "own-session read failed; the criteria change will propose"
    );
    return false;
  }
}

/** One criterion as the room line names it. */
function criterionLine(c: SessionCriterion): string {
  return `${c.key}: ${c.statement}`;
}

/**
 * The room line an own-session criteria change leaves (C6): what it was, what
 * it is, and the Undo. Pure: every word the room shows is here.
 */
export function ownCriteriaChangeLine(input: {
  before: SessionCriterion[];
  after: SessionCriterion[];
  receiptLink: string | null;
}): string {
  const list = (cs: SessionCriterion[]) =>
    cs.length === 0 ? "none" : cs.map(criterionLine).join("; ");
  const undo = input.receiptLink
    ? ` To put the previous criteria back, open ${input.receiptLink} and choose Undo.`
    : "";
  return `The agent changed this session's criteria (its own session, so the change applied directly). Before: ${list(input.before)}. Now: ${list(input.after)}.${undo}`;
}

/**
 * Post the room line of an applied own-session criteria change (C6), once per
 * write. `receiptId` only when the write was stamped with its Undo. Never
 * throws: the change is already written. Shared by both session update doors.
 */
export async function postOwnCriteriaChangeNotice(input: {
  sessionId: string;
  before: unknown;
  after: SessionCriterion[];
  receiptId: string | undefined;
  updatedAt: Date | string | null;
}): Promise<void> {
  const before = Array.isArray(input.before)
    ? (input.before as SessionCriterion[])
    : [];
  // Dynamic on purpose: binding-call imports `executeCapability`, whose graph
  // reaches `propose-capability-enable` → `permission-check`. A static edge
  // here put that cycle inside permission-check's own graph, so a test's
  // permission-check mock no longer reached its importers (backend#611 CI).
  const { postSessionNotice } =
    await import("../agent-dispatch/binding-call.js");
  await postSessionNotice(
    input.sessionId,
    ownCriteriaChangeLine({
      before,
      after: input.after,
      receiptLink: input.receiptId ? openLink(input.receiptId) : null,
    }),
    `own-criteria-change:${input.receiptId ?? input.sessionId}:${input.updatedAt ? new Date(input.updatedAt).toISOString() : ""}`
  ).catch((err: unknown) =>
    logger.warn(
      { err, sessionId: input.sessionId },
      "own-criteria room line not posted"
    )
  );
}

/**
 * SQL: the session's `metadata` with `patch` merged in; a key set to `null`
 * is REMOVED (a cleared step date), never stored as `null`. Shared by this
 * door and the `focus_session/update` approval replay. A server-owned key
 * (`SERVER_OWNED_SESSION_METADATA_KEYS`: the hand times among them) is never
 * written nor removed through it: those keys keep their current value.
 */
export function mergeSessionMetadataSql(input: Record<string, unknown>): SQL {
  const patch = withoutServerOwnedSessionMetadata(input);
  const drop = Object.keys(patch).filter((k) => patch[k] === null);
  const keep = Object.fromEntries(
    Object.entries(patch).filter(([, v]) => v !== null)
  );
  const base = drop.reduce<SQL>(
    (acc, key) => drizzleSql`(${acc} - ${key}::text)`,
    drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb)`
  );
  return drizzleSql`${base} || ${JSON.stringify(keep)}::jsonb`;
}

/**
 * The one sentence a split patch's reply carries: what applied, what was
 * filed. Pure: every word is here.
 */
/** A reason as one sentence: closed by a stop unless it already ends in one. */
function asSentence(text: string): string {
  const t = text.trimEnd();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

export function criteriaSplitMessage(
  rest: { status: "updated" } | { status: "proposed"; proposalId: string },
  criteria:
    | { status: "proposed"; proposalId: string }
    | { status: "applied" }
    | { status: "not_filed"; reason: string }
): string {
  const restLine =
    rest.status === "updated"
      ? "The rest of this update applied."
      : `The rest of this update was filed for review on its own (proposal ${rest.proposalId}).`;
  switch (criteria.status) {
    case "proposed":
      return `${restLine} The criteria change was filed on its own for review (proposal ${criteria.proposalId}); the criteria stay as they were until a person approves it.`;
    case "applied":
      return `${restLine} The criteria change applied too.`;
    case "not_filed":
      return `${restLine} The criteria change was not filed: ${asSentence(criteria.reason)} Send the criteria again on their own to file them.`;
  }
}

/**
 * A patch that CHANGES the criteria and also asks for other things, from an
 * agent whose criteria change is not its own to apply: the criteria change is
 * a contract change a person decides (`CRITERIA_CHANGE`, rung 2.1), the rest
 * is progress (outcomes, stage, a completed output, a commit record) that was
 * held hostage inside that one proposal (session 2c2942ab closed with its
 * commit records stuck in pending proposal b1e2fedb). So the two halves take
 * their own decisions, through this same door, every floor and rung included:
 *
 * 1. THE REST FIRST, criteria left out. Refused, conflicting or not found ⇒
 *    that answer is returned and NOTHING is filed for the criteria: no
 *    proposal may describe a session the caller's own patch could not reach.
 *    A rest that throws files nothing either. Applied or proposed by its own
 *    rung ⇒ step 2.
 * 2. THE CRITERIA ALONE, re-read against the row as the rest left it. An
 *    agent dropping or weakening its criteria still files `CRITERIA_CHANGE`:
 *    nothing here decides that; the ordinary gate does.
 *
 * Not one transaction: the rest is committed before the criteria are filed.
 * A failure filing the criteria is said back (`not_filed`), never thrown over
 * a rest that landed.
 */
async function updateSplittingCriteria(
  params: UpdateFocusSessionParams & { criteria: SessionCriterion[] }
): Promise<UpdateFocusSessionResult> {
  const rest = await updateFocusSession({ ...params, criteria: undefined });
  // A refusal says the criteria change sent with it was not filed either.
  if (rest.status === "denied") {
    return {
      ...rest,
      reason: `${asSentence(rest.reason)} The criteria change sent with it was not filed either.`,
    };
  }
  if (rest.status !== "updated" && rest.status !== "proposed") return rest;
  let filed: UpdateFocusSessionResult;
  try {
    filed = await updateFocusSession({
      sessionId: params.sessionId,
      userId: params.userId,
      agentUserId: params.agentUserId,
      criteria: params.criteria,
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: params.sessionId },
      "split session update: the rest landed, the criteria change was not filed"
    );
    filed = {
      status: "denied",
      reason: "The criteria change could not be filed (a server error).",
    };
  }
  let criteriaChange: CriteriaChangeOutcome;
  if (filed.status === "proposed") {
    criteriaChange = {
      status: "proposed",
      message: criteriaSplitMessage(rest, filed),
      proposalId: filed.proposalId,
      ...(filed.proposalType ? { proposalType: filed.proposalType } : {}),
      ...(filed.summary ? { summary: filed.summary } : {}),
      ...(filed.reviewPath ? { reviewPath: filed.reviewPath } : {}),
      ...(filed.reviewUrl ? { reviewUrl: filed.reviewUrl } : {}),
    };
  } else if (filed.status === "updated") {
    criteriaChange = {
      status: "applied",
      message: criteriaSplitMessage(rest, { status: "applied" }),
    };
  } else {
    const reason =
      filed.status === "denied"
        ? filed.reason
        : filed.status === "not_found"
          ? "the session was not found."
          : "the session moved while it was being filed.";
    criteriaChange = {
      status: "not_filed",
      reason,
      message: criteriaSplitMessage(rest, { status: "not_filed", reason }),
    };
  }
  // Criteria applied: the row they wrote is the latest the caller can read.
  if (rest.status === "updated" && filed.status === "updated") {
    return { ...rest, session: filed.session, criteriaChange };
  }
  return { ...rest, criteriaChange };
}

/**
 * The items of an agent's patch that each newly POSE a question, with the
 * slot as that item alone would leave it (`posedBy`, the provenance stamp's
 * own rule, through the real merge). Pure.
 */
function posingItems(
  stored: OutputItem[],
  params: Pick<UpdateFocusSessionParams, "expectedOutputs" | "addOutput">
): Array<{ item: object; slot: ExpectedOutput }> {
  const posedFrom = (
    item: object,
    patch: Parameters<typeof applyOutputMutations>[1]
  ) => {
    const after = applyOutputMutations(stored, patch, {
      keepUnlisted: true,
    }).outputs;
    const slot = after.find(posedBy(stored, after));
    return slot ? [{ item, slot }] : [];
  };
  return [
    ...(params.expectedOutputs ?? []).flatMap((item) =>
      posedFrom(item, { expectedOutputs: [item] })
    ),
    ...(params.addOutput
      ? posedFrom(params.addOutput, { addOutput: params.addOutput })
      : []),
  ];
}

/** The patch without the stopped items and their ask lives. Pure. */
function withoutStoppedItems(
  params: UpdateFocusSessionParams,
  items: ReadonlySet<object>,
  labels: ReadonlySet<string | undefined>
): UpdateFocusSessionParams {
  const {
    expectedOutputs: listed,
    addOutput: added,
    askLife: lives,
    ...rest
  } = params;
  const kept = listed?.filter((o) => !items.has(o));
  const keptLives = lives?.filter(
    (l) => !labels.has(normalizeExpectedLabel(l.label))
  );
  return {
    ...rest,
    ...(kept?.length ? { expectedOutputs: kept } : {}),
    ...(added && !items.has(added) ? { addOutput: added } : {}),
    ...(keptLives?.length ? { askLife: keptLives } : {}),
  };
}

/**
 * An agent that files a session into a goal and names none of its criteria is
 * told the open ones, as a start is. Never fails the update that landed.
 */
async function adoptionGoalCriteria(
  params: UpdateFocusSessionParams,
  result: Extract<UpdateFocusSessionResult, { status: "updated" | "proposed" }>
): Promise<string | undefined> {
  const { trackId } = params;
  if (!params.agentUserId || !trackId || params.goalCriterionKeys?.length) {
    return undefined;
  }
  try {
    const [row] = await db
      .select({ criteria: focusSessions.criteria })
      .from(focusSessions)
      .where(eq(focusSessions.id, params.sessionId))
      .limit(1);
    const { adoptedGoalCriteriaLine } =
      await import("../tracks/goal-run-criteria.js");
    return await adoptedGoalCriteriaLine({
      trackId,
      userId: params.userId,
      sessionCriteria: row?.criteria,
      pending: !(result.status === "updated" && result.trackFiling),
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: params.sessionId },
      "adoption: the goal's open criteria were not read"
    );
    return undefined;
  }
}

/**
 * `ask.nextTime.proposalId` is the door "Automate this next time" opens, and
 * an agent supplies it. Kept only when that proposal exists, is PENDING and was
 * filed by this author on this session; otherwise just the proposalId is
 * dropped (the card and its line stay) and the sentence names what was dropped.
 * ONE check for EVERY door that files an ask: this module's
 * `vetAskNextTimeProposals` (synap_ask_person, synap_update_session), the block
 * door (`blockExpectedOutput`: tRPC and Hub REST) and the session start
 * (`createFocusSession`) all call it.
 */
export async function vetAskNextTime<A extends { mode?: string } | null>(
  ask: A | undefined,
  label: string,
  ctx: { sessionId: string; author: string },
  notes: string[]
): Promise<A | undefined> {
  const act = ask as
    | { mode: string; nextTime?: { line: string; proposalId?: string } }
    | null
    | undefined;
  if (!act || act.mode !== "act" || !act.nextTime?.proposalId) return ask;
  const proposalId = act.nextTime.proposalId;
  const valid = z.string().uuid().safeParse(proposalId).success;
  const [row] = valid
    ? await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(
          and(
            eq(proposals.id, proposalId),
            eq(proposals.sessionId, ctx.sessionId),
            or(
              eq(proposals.agentUserId, ctx.author),
              eq(proposals.createdBy, ctx.author)
            )
          )
        )
        .limit(1)
    : [];
  if (row?.status === "pending") return ask;
  notes.push(
    row
      ? `"${label}": ask.nextTime.proposalId was dropped: proposal ${proposalId} is already ${row.status}, so "Automate this next time" has nothing left to open. The line stays on the card. File a new proposal on this session, then send its id.`
      : `"${label}": ask.nextTime.proposalId was dropped: ${proposalId} is not a pending proposal you filed on this session, so "Automate this next time" would open nothing of yours. The line stays on the card. File the proposal on this session first, then send its id.`
  );
  const { proposalId: _dropped, ...nextTime } = act.nextTime;
  return { ...act, nextTime } as unknown as A;
}

/** {@link vetAskNextTime} over a list of declared slots (a session start). */
export async function vetAskNextTimeOutputs(
  outputs: ExpectedOutput[],
  ctx: { sessionId: string; author: string }
): Promise<{ outputs: ExpectedOutput[]; notes: string[] }> {
  const notes: string[] = [];
  const vetted = await Promise.all(
    outputs.map(async (item) =>
      item?.ask
        ? {
            ...item,
            ask: await vetAskNextTime(item.ask, item.label, ctx, notes),
          }
        : item
    )
  );
  return { outputs: vetted as ExpectedOutput[], notes };
}

export async function vetAskNextTimeProposals(
  params: UpdateFocusSessionParams
): Promise<{ params: UpdateFocusSessionParams; notes: string[] }> {
  const notes: string[] = [];
  const ctx = {
    sessionId: params.sessionId,
    author: params.agentUserId ?? params.userId,
  };
  const vet = async (item: OutputItem): Promise<OutputItem> =>
    item?.ask
      ? { ...item, ask: await vetAskNextTime(item.ask, item.label, ctx, notes) }
      : item;
  const expectedOutputs = params.expectedOutputs
    ? await Promise.all(params.expectedOutputs.map(vet))
    : undefined;
  const addOutput = params.addOutput ? await vet(params.addOutput) : undefined;
  return {
    params: {
      ...params,
      ...(expectedOutputs ? { expectedOutputs } : {}),
      ...(addOutput ? { addOutput } : {}),
    },
    notes,
  };
}

export async function updateFocusSession(
  params: UpdateFocusSessionParams
): Promise<UpdateFocusSessionResult> {
  const goalNotes: string[] = [];
  // An act's "Automate this next time" door opens a proposal: only one this
  // author filed on this session (said back when dropped, never silent).
  const vetted = await vetAskNextTimeProposals(params);
  params = vetted.params;
  goalNotes.push(...vetted.notes);
  const result = await applySessionUpdate(params, goalNotes);
  if (result.status !== "updated" && result.status !== "proposed") {
    return result;
  }
  const goalCriteria = await adoptionGoalCriteria(params, result);
  return {
    ...result,
    ...(goalNotes.length > 0
      ? { warnings: [...(result.warnings ?? []), ...goalNotes] }
      : {}),
    ...(goalCriteria ? { goalCriteria } : {}),
  };
}

/**
 * The update itself. A const, not a function: the tripwires that ask whether
 * `updateFocusSession` reaches the governance gate read its block down to the
 * next function, and the gate is in here.
 */
const applySessionUpdate = async (
  params: UpdateFocusSessionParams,
  /** What the goal criteria this patch named did, beside being added. */
  goalNotes: string[]
): Promise<UpdateFocusSessionResult> => {
  const { sessionId, userId, agentUserId } = params;

  // Load scoped by the operator userId — the floor that stops an agent key
  // from touching another user's session (mirrors completeFocusSession).
  const existing = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, sessionId),
      eq(focusSessions.userId, userId)
    ),
  });
  if (!existing) {
    return { status: "not_found" };
  }

  // R8 — a closed run stays closed: never moved back to an open status
  // (the MCP door's `status` is active|paused, both open).
  // A stale move: the caller decided on a status the session left.
  if (params.expectedStatus && params.expectedStatus !== existing.status) {
    return lifecycleConflictOf(
      new LifecycleConflictError(params.expectedStatus, existing.status)
    )!;
  }
  // A stale step: the caller decided on a stage the session left (W6).
  if (
    params.currentStage !== undefined &&
    params.expectedStage !== undefined &&
    params.expectedStage !== (existing.currentStage ?? null)
  ) {
    return stageConflict(params.expectedStage, existing.currentStage ?? null);
  }
  const reopening = closedRunRefusal(existing.status, params.status);
  if (reopening) return { status: "denied", reason: reopening };
  // WHEN and WHAT IT WAITS ON (W4), refused before anything is filed; the
  // write applies the same rule in its transaction (a session already paused
  // carries the hold it had there).
  const moveRefusal = sessionMoveRefusal(existing.status, params, agentUserId);
  if (moveRefusal) return { status: "denied", reason: moveRefusal };
  // PLAN BACK (P1): only a started session becomes a planned step again.
  if (
    params.status === PLANNED_SESSION_STATUS &&
    existing.status !== PLANNED_SESSION_STATUS &&
    !(UNDERWAY_SESSION_STATUSES as readonly string[]).includes(existing.status)
  ) {
    return {
      status: "denied",
      reason: `Only a started session (active, paused, stale) is planned back; this one is ${existing.status}.`,
    };
  }
  // The step's time (B5): refused in words before anything is filed.
  const stepTime = stepTimePatch({
    ...(params.plannedFor !== undefined
      ? { plannedFor: params.plannedFor }
      : {}),
    ...(params.dueBy !== undefined ? { dueBy: params.dueBy } : {}),
  });
  if (!stepTime.ok) {
    return { status: "denied", reason: stepDateRefusal(stepTime.invalid) };
  }

  // A `projectId` equal to the one the session already has is NOT a filing:
  // dropped here, before every floor and the membrane, so it never forces a
  // proposal. Load-bearing — the MCP URL lens (`?projectId=`) is injected into
  // EVERY tool call's args (`routers/mcp/index.ts`), so without this every
  // agent update on a project-scoped session was proposed for nothing. A
  // different value (or `null` on a filed session) still files, and proposes.
  if (
    params.projectId !== undefined &&
    params.projectId === existing.projectId
  ) {
    params = { ...params, projectId: undefined };
  }
  // The same for a space move: the session's own space is not a move.
  if (
    params.workspaceId !== undefined &&
    params.workspaceId === (existing.workspaceId ?? null)
  ) {
    params = { ...params, workspaceId: undefined };
  }
  // The same for deliverables: the MCP `outcomes` merge re-sends the whole
  // stored list, so a criteria-only declaration carried an unchanged list,
  // which made the patch look like more than criteria (a split, a second
  // receipt, no Undo). An echo of the stored list writes nothing.
  if (
    params.expectedOutputs !== undefined &&
    !params.askLife?.length &&
    isDeepStrictEqual(params.expectedOutputs, existing.expectedOutputs)
  ) {
    params = { ...params, expectedOutputs: undefined };
  }
  // The goal's criteria it now works on join that list, before it is checked.
  if (params.goalCriterionKeys !== undefined) {
    const { goalCriterionKeys, ...rest } = params;
    params = rest;
    if (goalCriterionKeys.length > 0) {
      const { criteriaWithGoalKeys } =
        await import("../tracks/goal-run-criteria.js");
      try {
        const named = await criteriaWithGoalKeys({
          session: existing,
          patch: { ...rest, goalCriterionKeys },
          userId,
        });
        goalNotes.push(...named.notes);
        params = { ...rest, criteria: named.criteria };
      } catch (err) {
        if (!(err instanceof TRPCError)) throw err;
        return { status: "denied", reason: err.message };
      }
    }
  }
  // Criteria are a CONTROL: refused whole when malformed, never half-applied,
  // and carried on as the write schema's output (an evidence check's key
  // filled in), the form they are stored in.
  if (params.criteria !== undefined) {
    const parsed = storedSessionCriteriaSchema.safeParse(params.criteria);
    if (!parsed.success) {
      return {
        status: "denied",
        reason: `Invalid criteria: ${parsed.error.issues
          .map((i) => `${i.path.join(".") || "criteria"}: ${i.message}`)
          .join("; ")}`,
      };
    }
    params = { ...params, criteria: parsed.data as SessionCriterion[] };
  }
  // The same for CRITERIA: carried to the membrane only when they DIFFER from
  // the stored list. An agent changing its own acceptance criteria is floored
  // to a proposal (`CRITERIA_CHANGE`, see `isFocusSessionCriteriaUpdate`), and
  // an MCP `outcomes` attach re-sends the whole merged list even when it left
  // the criteria untouched — that unchanged list is not a contract change.
  const criteriaChange =
    params.criteria !== undefined &&
    criteriaDiffer(existing.criteria, params.criteria);
  // C6: a criteria change that is the agent's OWN to make applies directly.
  const ownSessionCriteria =
    criteriaChange &&
    params.criteria !== undefined &&
    (await isOwnSessionCriteriaChange({
      session: existing,
      next: params.criteria,
      agentUserId,
      patch: params,
    }));
  // SPLIT: an agent's criteria change that is not its own to apply is filed
  // ALONE; the rest of the patch takes its own decision first
  // (`updateSplittingCriteria`). The compare-and-set keys are preconditions,
  // not asks: a criteria change sent with only them is not split.
  // NEVER with a playbook FOLLOW (`followPlaybookId`, `followStageKey`,
  // `params`): the follow MERGES the playbook's criteria onto the row after
  // the field write, so a criteria list filed apart from it would replace
  // that merge when approved (or win by approval order). Such a patch is held
  // whole, as before.
  const followsPlaybook =
    params.followPlaybookId !== undefined ||
    params.followStageKey !== undefined ||
    params.params !== undefined;
  if (
    agentUserId &&
    criteriaChange &&
    !ownSessionCriteria &&
    !followsPlaybook &&
    params.criteria !== undefined &&
    patchAsksForMore(
      {
        ...params,
        criteria: undefined,
        expectedStatus: undefined,
        expectedStage: undefined,
      },
      false
    )
  ) {
    return updateSplittingCriteria({ ...params, criteria: params.criteria });
  }

  // AUTHORITY FLOOR, BEFORE THE MEMBRANE. The merge enforces this too — it is
  // the one door and it throws — but reaching it via governance would mean an
  // agent's forged receipt becomes a PROPOSAL, sits in the human's queue looking
  // like ordinary work, and only explodes at approval time, on the human. So the
  // same pure detector runs here against the row we already loaded, and the
  // refusal goes back to the caller that tried it, as the `denied` this result
  // type already carries.
  //
  // Not a second derivation: `fileableExpectedOutputs` runs the one detector
  // (the merge inside the row lock still decides; this unlocked read only
  // spares the human a poisoned proposal), and files the list without its
  // round-tripped stamps.
  if (params.expectedOutputs !== undefined) {
    const storedOutputs: OutputItem[] = Array.isArray(existing.expectedOutputs)
      ? (existing.expectedOutputs as OutputItem[])
      : [];
    const fileable = fileableExpectedOutputs(
      storedOutputs,
      params.expectedOutputs
    );
    if (!fileable.ok) {
      return { status: "denied", reason: fileable.reason };
    }
    const expectedOutputs = fileable.expectedOutputs;
    params = { ...params, expectedOutputs };
    // Same floor, same reason: an agent taking back the person's turn is
    // refused to the agent, never proposed to the person it was taken from.
    if (agentUserId) {
      const handedAway = personsSlotsHandedAway(storedOutputs, expectedOutputs);
      if (handedAway.length > 0) {
        return {
          status: "denied",
          reason: personsSlotHandBackError(handedAway).message,
        };
      }
    }
    // An AGENT's list is add-or-update (C6). It travels AS SENT: the locked
    // write and the executor on approval apply that upsert against the row as
    // it is THEN, and the review shows the list as it would land
    // (`session-before.ts`). Expanding it here froze copies of the stored
    // slots into the proposal — their server stamps then refused the
    // approval once a slot moved on, and a slot the person deleted meanwhile
    // came back (FB1020 w2 review M5).
  }

  // VISIBILITY FLOOR for the refs this patch declares, and BEFORE the membrane
  // for the same reason as the authority floor above: a ref the caller cannot
  // see must be refused to the caller who wrote it, not laundered into a
  // proposal that explodes on the human at approval time.
  //
  // ONE door: `isOutputRefVisible`, the same predicate the attach-output doors
  // apply to a produced artifact's ref.
  {
    const declared = [
      ...(params.expectedOutputs ?? []),
      ...(params.addOutput ? [params.addOutput] : []),
    ];
    if (declared.length > 0) {
      const unreachable = await findUnreachableOutputRefs({
        userId,
        outputs: declared,
      });
      if (unreachable.length > 0) {
        return {
          status: "denied",
          reason: unreachableOutputRefError(unreachable),
        };
      }
    }
  }

  // A DEADLINE ALREADY PAST, refused to the caller who wrote it (review
  // 5 Nov 2026): "overdue" is P0, whose push breaks through Focus, so a past
  // `answerBy` would be a way around the person's push budget.
  {
    const declared = [
      ...(params.expectedOutputs ?? []),
      ...(params.addOutput ? [params.addOutput] : []),
    ];
    if (declared.length > 0) {
      const stored: OutputItem[] = Array.isArray(existing.expectedOutputs)
        ? (existing.expectedOutputs as OutputItem[])
        : [];
      const past = pastAnswerByLabels(stored, declared as OutputItem[]);
      if (past.length > 0) {
        return { status: "denied", reason: pastAnswerByError(past) };
      }
      // The very ask the person refused, asked again while the no stands.
      const reasked = declinedReaskLabels(stored, declared as OutputItem[]);
      if (reasked.length > 0) {
        return { status: "denied", reason: declinedReaskError(reasked) };
      }
    }
  }

  // THE ESCALATION STOP (P11): an agent whose questions in this session
  // were declined or lapsed `ASK_ESCALATION_STOP_AFTER` times poses no new
  // one here, unless it is a commitment (`isCommitmentSlot`). ONLY THE
  // QUESTION is refused (review of #2027, item 3): each item that newly poses
  // a stopped question is taken out of the patch, the rest of it lands, and
  // the reply names what was not asked. A patch that was only those questions
  // is refused whole, nothing changed.
  let stoppedQuestions: string | null = null;
  if (
    params.agentUserId &&
    (params.expectedOutputs !== undefined || params.addOutput)
  ) {
    const stored: OutputItem[] = Array.isArray(existing.expectedOutputs)
      ? (existing.expectedOutputs as OutputItem[])
      : [];
    const posing = posingItems(stored, params);
    const stop = await escalationStop({
      sessionId,
      agentUserId: params.agentUserId,
      outputs: stored,
      posing: posing.map((p) => p.slot),
    });
    if (stop) {
      const out = posing.filter((p) => stop.stopped.includes(p.slot));
      params = withoutStoppedItems(
        params,
        new Set(out.map((p) => p.item)),
        new Set(out.map((p) => normalizeExpectedLabel(p.slot.label)))
      );
      // What is left, beside what only guards the write (`patchAsksForMore`).
      if (
        !patchAsksForMore(
          {
            ...params,
            expectedStatus: undefined,
            expectedStage: undefined,
            askLife: undefined,
          },
          criteriaChange
        )
      ) {
        return {
          status: "denied",
          reason: `${stop.reason} Nothing was changed: your outputs and the session stay as they are.`,
        };
      }
      const names = out.map((p) => `"${p.slot.label}"`).join(", ");
      stoppedQuestions = `${stop.reason} Not asked: ${names}. Only that was left out: the rest of this update went on as its status says.`;
    }
  }

  // WHAT IT UNBLOCKS (decision E, needs-truth §5): an AGENT that hands the
  // person a slot says what moves on the answer. Read on the slots this patch
  // would newly pose (`slotsMissingUnblocks`, the provenance stamp's own
  // rule), before the membrane. ADVISED, never refused (rv-be-needs F1): a
  // slot that says nothing lands with `ASK_UNBLOCKS_DEFAULT` and the reply's
  // `warnings` says so, so the agent can name the real next step next time.
  // THE QUESTION ENVELOPE (A3, `file-ask.ts`): on the same slots, what else
  // a full question carries (a why, one recommended answer, what the agent
  // looked at, its stakes). Said, never refused: refusals come in A10.
  let unblocksAdvice: string | null = null;
  let envelopeShort: EnvelopeShortfall[] = [];
  if (
    params.agentUserId &&
    (params.expectedOutputs !== undefined || params.addOutput)
  ) {
    const stored: OutputItem[] = Array.isArray(existing.expectedOutputs)
      ? (existing.expectedOutputs as OutputItem[])
      : [];
    const posed = applyOutputMutations(
      stored,
      {
        ...(params.expectedOutputs !== undefined
          ? { expectedOutputs: params.expectedOutputs }
          : {}),
        ...(params.addOutput ? { addOutput: params.addOutput } : {}),
      },
      { keepUnlisted: true }
    ).outputs;
    const missing = slotsMissingUnblocks(stored, posed);
    // On the slots as they will be STAMPED: a question born retired (its
    // `resolvesWhen` already happened, "Not asked") is never posed, so it is
    // never short of anything (`stampAskLife`, the same stamp as the write).
    envelopeShort = envelopeShortfalls(
      stored,
      stampAskLife(posed, params.askLife)
    );
    if (missing.length > 0) {
      params = {
        ...params,
        ...(params.expectedOutputs !== undefined
          ? {
              expectedOutputs: withDefaultUnblocks(
                params.expectedOutputs,
                missing
              ),
            }
          : {}),
        ...(params.addOutput
          ? { addOutput: withDefaultUnblocks([params.addOutput], missing)[0] }
          : {}),
      };
      unblocksAdvice = unblocksAdvisedMessage(missing);
    }
  }

  // THE CHECKS BEFORE FILING (A4): what they read, ONCE, before the lock
  // (`file-ask-context.ts`); the step under the lock only reads this.
  const askContext =
    params.expectedOutputs !== undefined || params.addOutput
      ? await readFileAskContext({
          userId,
          sessionId,
          // The lives this door vetted and stamps after the step (check 3).
          lives: params.askLife,
          // The fold's day cap reads this agent's asks today (A5).
          agentUserId: agentUserId ?? null,
          // Only what this write newly POSES is read for.
          stored: Array.isArray(existing.expectedOutputs)
            ? (existing.expectedOutputs as ExpectedOutput[])
            : [],
          slots: [
            ...((params.expectedOutputs ?? []) as unknown as ExpectedOutput[]),
            ...(params.addOutput
              ? [params.addOutput as unknown as ExpectedOutput]
              : []),
          ],
        })
      : undefined;

  // A PERMISSION QUESTION WITH NO REQUEST is refused to the agent that wrote it
  // (`bare-permission-ask.ts`), before anything is filed.
  if (agentUserId && askContext) {
    const stored = Array.isArray(existing.expectedOutputs)
      ? (existing.expectedOutputs as OutputItem[])
      : [];
    const permissionAsk = await barePermissionAskRefusal({
      sessionId,
      before: stored as ExpectedOutput[],
      after: applyOutputMutations(
        stored,
        {
          ...(params.expectedOutputs !== undefined
            ? { expectedOutputs: params.expectedOutputs }
            : {}),
          ...(params.addOutput ? { addOutput: params.addOutput } : {}),
        },
        { keepUnlisted: true }
      ).outputs as ExpectedOutput[],
      knownRequestId: askContext.openAccessRequestId,
    });
    if (permissionAsk.refusal) {
      return { status: "denied", reason: permissionAsk.refusal };
    }
    if (permissionAsk.requestId) {
      askContext.openAccessRequestId = permissionAsk.requestId;
      askContext.keepOwnCard = permissionAsk.keepOwnCard;
    }
  }

  // A title is ONE line of at most SESSION_TITLE_MAX — refused, never clipped.
  if (
    params.title !== undefined &&
    (normalizeSessionTitle(params.title)?.length ?? 0) > SESSION_TITLE_MAX
  ) {
    return {
      status: "denied",
      reason: `title must be at most ${SESSION_TITLE_MAX} characters — ONE line naming the session; put the outcome in goal.`,
    };
  }

  // THE SAME FLOOR for the SUBJECT anchor. The room resolves the subject's
  // live title by bare id, so an unfloored re-point is the identical read
  // oracle one field over. `null` clears and names nothing, so it skips.
  if (params.subjectEntityId) {
    const visible = await isOutputRefVisible({
      userId,
      kind: "entity",
      refId: params.subjectEntityId,
    });
    if (!visible) {
      return {
        status: "denied",
        reason: `Cannot reference an object you cannot see, on: subject ${params.subjectEntityId}`,
      };
    }
  }

  // THE SAME FLOOR for the TARGETS (`session-targets.ts`): entities the caller
  // can see, on a session still in flight. An empty list asks for nothing.
  if (params.targets !== undefined) {
    const targets = normalizeSessionTargets(params.targets);
    params = { ...params, targets: targets.length > 0 ? targets : undefined };
    if (targets.length > 0) {
      const refusal = await checkSessionTargets({
        userId,
        targets,
        sessionStatus: existing.status,
      });
      if (refusal) return { status: "denied", reason: refusal.message };
    }
  }

  // THE SAME FLOOR for a filing target: a project the caller cannot see is
  // refused here, not laundered into a proposal. `null` unfiles and names
  // nothing, so it skips.
  let filingProjectName: string | undefined;
  if (params.projectId) {
    const project = await loadVisibleProject(db, params.projectId, userId);
    if (!project) {
      return {
        status: "denied",
        reason: `Cannot file into a project you cannot see: ${params.projectId}`,
      };
    }
    filingProjectName = project.name;
  }

  // THE SAME FLOOR for a space move — refused here, never laundered into a
  // proposal that explodes on the human at approval time.
  let moveWorkspaceName: string | null | undefined;
  if (params.workspaceId !== undefined) {
    const { checkSessionWorkspaceMove } =
      await import("./move-session-workspace.js");
    const move = await checkSessionWorkspaceMove({
      session: existing,
      workspaceId: params.workspaceId,
      userId,
    });
    if (!move.ok) return { status: "denied", reason: move.reason };
    moveWorkspaceName = move.workspaceName;
  }

  // STAGE GATE FLOOR — an agent cannot resume a gate-held session, advance it
  // while held, or jump over a gated stage; the gate's approval is the door.
  // Before the membrane for the reason the floors above give. Dynamic because
  // `gate-bypass-floor.ts` reads `pendingStageGate` from `follow-playbook.ts`,
  // which imports this module statically.
  if (
    agentUserId &&
    (params.status !== undefined || params.currentStage !== undefined)
  ) {
    const { refuseAgentGateBypass } = await import("./gate-bypass-floor.js");
    const refusal = await refuseAgentGateBypass({
      session: existing,
      toStatus: params.status,
      toStage: params.currentStage,
    });
    if (refusal) return { status: "denied", reason: refusal };
  }

  // DECLARED STAGES ONLY — the advance door's rule (`stage-declared.ts`),
  // asked HERE because this door writes the stage inside its own multi-field
  // UPDATE (and an agent's write may become a proposal applied later): a key
  // the session's process does not declare is refused before anything is
  // stored or proposed. A session with no stages keeps free keys.
  if (params.currentStage !== undefined) {
    const { refuseUndeclaredStage } =
      await import("@synap/jobs/utils/stage-declared.js");
    const undeclared = await refuseUndeclaredStage(
      existing,
      params.currentStage
    );
    if (undeclared) return { status: "denied", reason: undeclared.reason };
  }

  // BACK OVER A STEP THAT MOVED BY ITSELF (W6): a step advances on its own
  // once its work is met, so an agent moving the session BACK without saying
  // which stage it read could undo that move unseen. Refused unless the
  // agent names `expectedStage` (then the compare-and-set decides).
  if (
    agentUserId &&
    params.currentStage !== undefined &&
    params.expectedStage === undefined &&
    existing.currentStage
  ) {
    const { loadSessionProcess } =
      await import("@synap/jobs/utils/session-process.js");
    const proc = await loadSessionProcess({
      sessionId: existing.id,
      playbookId: existing.playbookId,
    });
    const order = (proc?.stages ?? []).map((st) => st?.key);
    const from = order.indexOf(existing.currentStage);
    const to = order.indexOf(params.currentStage);
    if (from >= 0 && to >= 0 && to < from) {
      return {
        status: "denied",
        reason: `Moving the step back (from "${existing.currentStage}" to "${params.currentStage}") needs expectedStage: the stage you read. A step moves on by itself once its work is met.`,
      };
    }
  }

  // TRACK FILING (adopt into a step) — resolved BEFORE the membrane for the
  // same reason as the floors above: a track the caller cannot see, a stage it
  // did not pin or a cross-project filing is refused to the caller, never
  // laundered into a proposal.
  const { hasTrackFilingPatch, resolveSessionTrackFiling, trackFilingRefusal } =
    await import("../tracks/session-track-filing.js");
  let trackFiling:
    Awaited<ReturnType<typeof resolveSessionTrackFiling>> | undefined;
  if (hasTrackFilingPatch(params)) {
    try {
      trackFiling = await resolveSessionTrackFiling({
        session: existing,
        patch: { trackId: params.trackId, trackStage: params.trackStage },
        projectId: params.projectId,
        actor: { userId, agentUserId },
      });
    } catch (err) {
      const reason = trackFilingRefusal(err);
      if (reason === null) throw err;
      return { status: "denied", reason };
    }
  }

  // THE TREE (structural plan S5, founder Q7): filing this session into a
  // project or a goal also files its open sub-sessions that still sit where it
  // sits, in the same governed write (`session-tree-filing.ts`). Never an
  // unfile, never with a space move.
  const subSessionIds =
    params.workspaceId === undefined &&
    (typeof params.projectId === "string" || !!trackFiling?.set.trackId)
      ? await findFollowingSubSessions(existing)
      : [];
  // Where the tree sat before: a carried sub-session is filed only while it
  // still sits there (compare-and-set).
  const treeFrom = {
    workspaceId: existing.workspaceId ?? null,
    projectId: existing.projectId ?? null,
    trackId: existing.trackId ?? null,
  };
  let subSessionsFiled: string[] | undefined;

  // AGENT HAND-OFF — an agent putting ANOTHER agent on the roster is its own
  // governed write (`focus_session/assign_agent`, propose unless a rule says
  // auto), decided BEFORE the update membrane so an auto-approved update can
  // never carry it through. A person, and an agent adding itself, skip this.
  // Granted ⇒ it rides the patch below as before. Proposed ⇒ it is dropped
  // from this patch (the proposal carries it; approval attaches it) and,
  // when nothing else was asked for, the proposal IS the answer.
  let handOff: AgentHandOffDecision | undefined;
  // THE ROLE the hand names (`hand-role.ts`): checked against what the
  // session's person can wear, before any hand is asked or written.
  let handRole: HandedRole | null = null;
  if (params.role !== undefined && params.role.trim() !== "") {
    if (params.addAgentId === undefined) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: ROLE_WITHOUT_HAND_SENTENCE,
      });
    }
    handRole = await assertHandRole(userId, params.role);
  }
  if (params.addAgentId !== undefined && !agentUserId) {
    // A PERSON's own add asks no governance, but THE route's refusal for the
    // session, as the person's tRPC door does (`sessionHandOffRefusal`): an
    // agent that does not take the session's work is refused by name, never
    // put on to read as "agent not running".
    const refused = await sessionHandOffRefusal({
      ownerId: userId,
      sessionId,
      agentId: params.addAgentId.trim(),
    });
    if (refused) return { status: "denied", reason: refused.line };
  }
  if (params.removeAs !== undefined && params.removeAgentId === undefined) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: REMOVE_AS_WITHOUT_REMOVAL_SENTENCE,
    });
  }
  if (params.addAgentId !== undefined) {
    const [handedTo] = handedOffAgentIds(agentUserId, [params.addAgentId]);
    if (handedTo && agentUserId) {
      // A REASSIGN by an agent (it hands the session to one agent and takes
      // ANOTHER off in the same act): ONE proposal carrying both halves,
      // never auto-granted (`replacesAgentId`).
      const replaces = reassignReplaces(agentUserId, handedTo, params);
      handOff = await gateAgentHandOff({
        userId,
        agentUserId,
        workspaceId: existing.workspaceId,
        sessionId,
        goal: existing.goal,
        title: existing.title,
        agentId: handedTo,
        ...(handRole ? { handedRole: handRole } : {}),
        ...(replaces ? { replacesAgentId: replaces } : {}),
      });
      if (handOff.status === "denied") {
        return { status: "denied", reason: handOff.reason };
      }
      if (handOff.status === "proposed") {
        params = {
          ...params,
          addAgentId: undefined,
          role: undefined,
          // The removal rides the hand-off's proposal: never a second one.
          ...(replaces
            ? { removeAgentId: undefined, removeAs: undefined }
            : {}),
        };
        if (!patchAsksForMore(params, criteriaChange)) {
          return {
            status: "proposed",
            proposalId: handOff.proposalId,
            proposalType: handOff.proposalType,
            summary: handOff.summary,
            reviewPath: handOff.reviewPath,
            reviewUrl: handOff.reviewUrl,
            ...(handOff.work ? { work: handOff.work } : {}),
            ...(stoppedQuestions ? { warnings: [stoppedQuestions] } : {}),
          };
        }
      }
    }
  }

  // ROSTER REMOVAL — one agent off the roster (`removeAgentId`), decided and
  // applied here as its own act, so it never rides the update membrane: a
  // person, or an agent removing ITSELF (a worker refusing the session),
  // applies at once; an agent removing ANOTHER agent asks its own door
  // (`focus_session/remove_agent`: propose unless a rule for it says auto).
  // One path with the Hub PATCH door (`removeSessionAgent`). When nothing
  // else was asked for, its outcome IS the answer.
  let removal: AgentHandOffDecision | undefined;
  // A PERSON's REASSIGN (an add and a removal of another agent in one patch)
  // is not applied here: both halves land together, in the transaction that
  // writes the rest of the patch (`reassignSessionAgent` below), so a refused
  // or conflicting rest leaves the roster as it was and the room silent.
  const personReassign =
    !agentUserId &&
    params.addAgentId !== undefined &&
    params.removeAgentId !== undefined &&
    params.removeAgentId.trim() !== params.addAgentId.trim();
  if (params.removeAgentId !== undefined && !personReassign) {
    const removed = await removeSessionAgent({
      userId,
      agentUserId,
      session: existing,
      agentId: params.removeAgentId,
      ...(params.removeAs ? { removeAs: params.removeAs } : {}),
      // An agent this same act puts on the session (still in the patch: a
      // person's, or a granted hand-off): the removal is a reassign.
      ...(params.addAgentId !== undefined
        ? { handedToAgentId: params.addAgentId }
        : {}),
    });
    params = { ...params, removeAgentId: undefined, removeAs: undefined };
    removal = removed.removal;
    const roster = removed.agentIds;
    if (removal?.status === "denied") {
      return { status: "denied", reason: removal.reason };
    }
    if (!patchAsksForMore(params, criteriaChange)) {
      if (removal?.status === "proposed") {
        return {
          status: "proposed",
          proposalId: removal.proposalId,
          proposalType: removal.proposalType,
          summary: removal.summary,
          reviewPath: removal.reviewPath,
          reviewUrl: removal.reviewUrl,
          ...(stoppedQuestions ? { warnings: [stoppedQuestions] } : {}),
        };
      }
      return {
        status: "updated",
        session: { ...existing, agentIds: roster },
        ...(removal ? { removal } : {}),
        ...(stoppedQuestions ? { warnings: [stoppedQuestions] } : {}),
      };
    }
  }

  // FILING — an agent's project / space / track filing is its OWN forced
  // proposal (`session-filing-gate.ts`), decided before the update membrane
  // like the hand-off above, so a rename or progress tick sent with it is not
  // held with it. Proposed ⇒ the filing is dropped from this patch (approval
  // applies it) and, when nothing else was asked for, the proposal IS the
  // answer. A person's own filing is never forced and rides the patch below.
  let filing: SessionFilingDecision | undefined;
  const filingPatch: SessionFilingPatch = {
    projectId: params.projectId,
    projectName: filingProjectName,
    workspaceId: params.workspaceId,
    workspaceName: moveWorkspaceName,
    trackFiling,
    subSessionIds,
  };
  if (agentUserId && hasSessionFiling(filingPatch)) {
    filing = await gateSessionFiling({
      userId,
      agentUserId,
      workspaceId: existing.workspaceId,
      session: existing,
      filing: filingPatch,
      // A granted goal filing is applied below on its receipt, with its Undo.
      goalFilingUndo: true,
    });
    if (filing.status === "denied") {
      return { status: "denied", reason: filing.reason };
    }
    if (filing.status === "proposed") {
      params = {
        ...params,
        projectId: undefined,
        workspaceId: undefined,
        trackId: undefined,
        trackStage: undefined,
      };
      trackFiling = undefined;
      if (!patchAsksForMore(params, criteriaChange)) {
        return {
          status: "proposed",
          proposalId: filing.proposalId,
          proposalType: filing.proposalType,
          summary: filing.summary,
          reviewPath: filing.reviewPath,
          reviewUrl: filing.reviewUrl,
          ...(stoppedQuestions ? { warnings: [stoppedQuestions] } : {}),
        };
      }
    }
  }

  // Governance membrane — AI callers route through proposals (same gate the
  // Hub PATCH /focus-sessions/:id and synap_complete_session use). Carry every
  // intended mutation so the focus_session/update executor can materialize the
  // full patch on approve. The goal rides ONLY when it changes, and the session
  // is named by the display-only `sessionName` (`session-update-goal.ts`).
  const { checkPermissionOrPropose } =
    await import("../../utils/permission-check.js");
  // FB1020 B3: an agent's filing the pod applied directly (its own fresh
  // session, into the project the person named or a goal of it) has its OWN
  // receipt. When the patch asked for nothing else, that receipt governs the
  // write — no second, empty receipt beside it; otherwise the rest takes its
  // ordinary decision.
  const filingReceiptId =
    filing?.status === "granted" ? filing.receiptId : undefined;
  const filingAlone =
    !!filingReceiptId &&
    !patchAsksForMore(
      {
        ...params,
        projectId: undefined,
        trackId: undefined,
        trackStage: undefined,
      },
      criteriaChange
    );
  // A GRANTED filing beside other fields is applied NOW, on its own receipt,
  // and leaves the patch: the gate already minted that receipt as applied, so
  // the rest's own verdict (a criteria change that proposes, a session that
  // forces proposals, a cap, a denial) must not hold it back —
  // that left a receipt claiming a filing that was never written, with no
  // Undo (FB1020 w2 review M1). Its Undo restores the project and the goal
  // filing only. The own-organise class grants a PROJECT filing, or a GOAL
  // filing that stamps no `uses` (`own-organise.ts`, D1); a space move, an
  // unfile or a goal filing that stamps `uses` is never granted with a
  // receipt here.
  let appliedTrackFiling: typeof trackFiling;
  if (
    filingReceiptId &&
    !filingAlone &&
    (params.projectId !== undefined || trackFiling)
  ) {
    const before = await readSessionUndoSnapshot(db, sessionId);
    const [filed] = await db
      .update(focusSessions)
      .set({
        ...(params.projectId !== undefined
          ? { projectId: params.projectId }
          : {}),
        ...(trackFiling ? trackFiling.set : {}),
        updatedAt: new Date(),
      })
      .where(eq(focusSessions.id, sessionId))
      .returning({
        projectId: focusSessions.projectId,
        trackId: focusSessions.trackId,
        trackStage: focusSessions.trackStage,
      });
    await stampSessionUpdate({
      proposalId: filingReceiptId,
      sessionId,
      before,
      after: before && filed ? { ...before, ...filed } : undefined,
    });
    // The tree rides the same receipt, so its one Undo restores every row.
    if (subSessionIds.length > 0) {
      subSessionsFiled = await fileFollowingSubSessions({
        ids: subSessionIds,
        userId,
        from: treeFrom,
        set: {
          ...(params.projectId !== undefined
            ? { projectId: params.projectId }
            : {}),
          ...(trackFiling ? trackFiling.set : {}),
        },
        proposalId: filingReceiptId,
      });
    }
    params = {
      ...params,
      projectId: undefined,
      trackId: undefined,
      trackStage: undefined,
    };
    appliedTrackFiling = trackFiling;
    trackFiling = undefined;
  }
  // An AGENT withdrawing a slot waiting on the PERSON withdraws the person's
  // step: proposed, never applied — like `completeOutput`, which refuses such
  // a slot outright; the approval executor applies it once a person said yes.
  // Except a question the agent posed itself that is not a step only the
  // person may take: that applies, with a line in the room below. Decided on
  // the list as THIS call's own outcomes leave it (a rename in the same call
  // must not hide the slot it withdraws), and checked again in the row lock.
  const retireReason =
    typeof params.retireOutput === "string"
      ? boundRetireReason(params.retireReason)
      : undefined;
  const namedHumanSlots =
    agentUserId && typeof params.retireOutput === "string"
      ? humanSlotsNamed(
          slotsBeforeRetire(
            Array.isArray(existing.expectedOutputs)
              ? (existing.expectedOutputs as OutputItem[])
              : [],
            params,
            agentUserId
          ),
          params.retireOutput
        )
      : [];
  let retiresHumanSlot = false;
  let ownAskRetired: string | null = null;
  let ownAskSignatures: string[] = [];
  if (namedHumanSlots.length > 0) {
    const { slotKeepsPersonsStep } = await import("./session-answer.js");
    const own = await Promise.all(
      namedHumanSlots.map(async (slot) => {
        if (!isOwnAsk(slot, agentUserId)) return false;
        try {
          return !(await slotKeepsPersonsStep({
            sessionId,
            channelId: existing.channelId ?? null,
            slot,
          }));
        } catch (err) {
          // Fail closed: an unread fact proposes.
          logger.warn(
            { err, sessionId },
            "own-ask read failed; the withdrawal will propose"
          );
          return false;
        }
      })
    );
    retiresHumanSlot = own.some((o) => !o);
    if (!retiresHumanSlot) {
      ownAskRetired = namedHumanSlots[0]!.label;
      ownAskSignatures = namedHumanSlots.map(ownAskSignature);
    }
  }
  // Decided BEFORE the gate: an update an Undo can restore keeps its
  // proposals receipt (the row patch is stamped on it below); any other
  // auto-approved update is bookkeeping, whose receipt goes to the session's
  // event spine (`session-bookkeeping-receipt.ts`, plan 527996fa 0.7).
  // An UNCHANGED criteria list (an MCP `outcomes` attach re-sends it) changes
  // nothing and is not written, so it must not cost the write its Undo.
  const undoable = isUndoableSessionPatch(
    criteriaChange ? params : { ...params, criteria: undefined }
  );
  // The patch files the session into or out of a project (or a goal of one).
  const filesIntoProject = params.projectId !== undefined || !!trackFiling;
  const perm = filingAlone
    ? ({ granted: true, autoApprovedProposalId: filingReceiptId } as const)
    : await checkPermissionOrPropose({
        userId,
        agentUserId,
        workspaceId: existing.workspaceId ?? undefined,
        // The key's grant: a project-only session counts in its project's
        // spaces (`session-counted-spaces.ts`); governance stays at its home.
        grantWorkspaceId: await sessionGrantWorkspaceId(existing, {
          subjectType: "focus_session",
          action: "update",
          data: { id: sessionId },
          ...(filesIntoProject ? { filesIntoProject: true } : {}),
        }),
        // A person's own filing rides this patch: checked where the session
        // lives now with no project (the filing rule, `grant-write-check.ts`).
        ...(filesIntoProject ? { grantFilesIntoProject: true } : {}),
        subjectType: "focus_session",
        action: "update",
        source: "intelligence",
        ...(undoable ? {} : { sessionReceipt: "activity" as const }),
        // The engine's words-only reason carried with the force (rung 2.1).
        // An agent letting a playbook go is the person's call: proposed.
        ...(retiresHumanSlot
          ? {
              forcePropose: true,
              forcedForMemberReason: "WITHDRAWS_PERSONS_ASK",
            }
          : agentUserId && params.followPlaybookId === null
            ? { forcePropose: true }
            : {}),
        ...(ownSessionCriteria ? { ownSessionCriteria: true } : {}),
        data: {
          id: sessionId,
          ...sessionGoalPayload(existing, params.goal),
          ...(params.title !== undefined ? { title: params.title } : {}),
          ...(params.status !== undefined ? { status: params.status } : {}),
          // Replayed with the move (the approval keeps them).
          ...(params.expectedStatus
            ? { expectedStatus: params.expectedStatus }
            : {}),
          // The step's time (B5): applied by the approval replay too.
          ...stepTime.patch,
          ...(params.hold ? { hold: params.hold } : {}),
          ...(params.occurredAt ? { occurredAt: params.occurredAt } : {}),
          ...(params.progress !== undefined
            ? { progress: params.progress }
            : {}),
          ...(params.currentStage !== undefined
            ? { currentStage: params.currentStage }
            : {}),
          ...(params.expectedOutputs !== undefined
            ? { expectedOutputs: params.expectedOutputs }
            : {}),
          // The vetted question lives ride the list: the executor stamps them
          // after its merge, as the direct path does (`stampAskLife`).
          ...(params.askLife?.length ? { askLife: params.askLife } : {}),
          ...(params.addOutput !== undefined
            ? { addOutput: params.addOutput }
            : {}),
          ...(params.completeOutput !== undefined
            ? { completeOutput: params.completeOutput }
            : {}),
          ...(params.retireOutput !== undefined
            ? { retireOutput: params.retireOutput }
            : {}),
          // WHY it withdraws (untrusted, bounded): the card shows it; the
          // executor replays `retireOutput` alone and ignores it.
          ...(retireReason ? { retireReason } : {}),
          // Carried so the PROPOSED path is not a silent no-op: the
          // `focus_session/update` executor re-applies it through the same append
          // door on approval.
          ...(params.addAgentId !== undefined
            ? { addAgentId: params.addAgentId }
            : {}),
          // The role it is handed in rides with it (re-checked at approval).
          ...(params.addAgentId !== undefined && handRole
            ? { handedRole: handRole }
            : {}),
          // Carried for the same reason as `addAgentId`: without it on the proposal
          // the PROPOSED path is a silent no-op — the human approves "re-point the
          // subject" and the executor has no subject to point at.
          ...(params.subjectEntityId !== undefined
            ? { subjectEntityId: params.subjectEntityId }
            : {}),
          // Same reason: the executor writes them on approval.
          ...(params.targets ? { targets: params.targets } : {}),
          ...(criteriaChange ? { criteria: params.criteria } : {}),
          // A PERSON's filing (an agent's took its own door above, or was
          // granted there) — the fields and their display-only names.
          ...sessionFilingFields({
            ...filingPatch,
            projectId: params.projectId,
            workspaceId: params.workspaceId,
            trackFiling,
          }),
          // Carried for the same reason as `addAgentId` and `subjectEntityId`: the
          // `focus_session/update` executor re-applies it on approval, so the
          // PROPOSED path is not a silent no-op. `null` is the RELEASE and must
          // survive the payload, hence the `!== undefined` test.
          ...(params.followPlaybookId !== undefined
            ? { followPlaybookId: params.followPlaybookId }
            : {}),
          ...(params.followStageKey !== undefined
            ? { followStageKey: params.followStageKey }
            : {}),
          // Same reason: without this the answers land on the direct path and
          // vanish on the approved one.
          ...(params.params !== undefined ? { params: params.params } : {}),
        },
      });
  if ("denied" in perm && perm.denied) {
    // A filing granted above has landed: say so beside the refusal.
    return {
      status: "denied",
      reason: perm.reason,
      ...(filing?.status === "granted" ? { filing } : {}),
      ...(subSessionsFiled?.length ? { subSessionsFiled } : {}),
    };
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      ...(filing ? { filing } : {}),
      ...(subSessionsFiled?.length ? { subSessionsFiled } : {}),
      proposalId: perm.proposalId,
      // The discriminator crosses this boundary, as its two siblings
      // (create-session, complete-session) forward it: a held-writes pack is
      // told apart from a session-update proposal.
      proposalType: perm.proposalType,
      summary: perm.summary,
      reviewPath: perm.reviewPath,
      reviewUrl: perm.reviewUrl,
      ...(stoppedQuestions ? { warnings: [stoppedQuestions] } : {}),
    };
  }

  // Build the field set. status is constrained to active|paused — closing a
  // session is synap_complete_session's job (it also closes the running
  // playbook_run); a raw status='closed' here would orphan that run.
  const set: Partial<typeof focusSessions.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (params.goal !== undefined) set.goal = params.goal;
  if (params.title !== undefined) {
    set.title = normalizeSessionTitle(params.title);
  }
  // An agent's rename is never overwritten by the background titler; a CLEAR
  // hands the name back to it. The step's time rides the same merge (B5).
  // Merged, never assigned over metadata.
  if (params.title !== undefined || Object.keys(stepTime.patch).length > 0) {
    set.metadata = mergeSessionMetadataSql({
      ...(params.title !== undefined
        ? titleSourcePatch(set.title ? "agent" : "derived")
        : {}),
      ...stepTime.patch,
    });
  }
  if (params.status !== undefined) set.status = params.status;
  if (params.progress !== undefined) set.progress = params.progress;
  if (params.currentStage !== undefined) set.currentStage = params.currentStage;
  // `undefined` leaves the anchor; `null` is the CLEAR.
  if (params.subjectEntityId !== undefined)
    set.subjectEntityId = params.subjectEntityId;
  // `undefined` leaves the filing; `null` unfiles.
  if (params.projectId !== undefined) set.projectId = params.projectId;
  if (trackFiling) Object.assign(set, trackFiling.set);
  // Only a CHANGED list is written: an unchanged one (an outcome attach
  // re-sends it) assigned here would overwrite a criteria change approved
  // between this door's load and this write with the caller's stale copy.
  if (criteriaChange) set.criteria = params.criteria;

  // Roster append goes through the ONE append door, which owns its own row lock
  // and its own idempotency. Deliberately NOT folded into `set` below: assigning
  // `agentIds` here would be a second wholesale writer of the column, which is
  // exactly the shape that left it unappendable in the first place.
  if (params.addAgentId !== undefined && !personReassign) {
    const { attachSessionAgent } = await import("./attach-session-agent.js");
    await attachSessionAgent({
      sessionId,
      agentId: params.addAgentId,
      userId,
      role: handRole?.slug ?? null,
    });
  }
  // A person's reassign: said in the room only once its transaction committed.
  const reassignDone: { afterCommit?: () => Promise<void> } = {};

  // addOutput / completeOutput / a full expectedOutputs replace mutate the
  // JSONB deliverables array. Do the read-modify-write inside a transaction
  // with a row lock (`FOR UPDATE`) so two concurrent edits can't both read
  // the same base array and lose one's item (TOCTOU).
  const mutatesOutputs =
    params.addOutput !== undefined ||
    typeof params.completeOutput === "string" ||
    typeof params.retireOutput === "string" ||
    params.expectedOutputs !== undefined;

  // Captured out of the transaction so the RETURN can report it — see the
  // `completeOutput` field on UpdateFocusSessionResult.
  let completeOutputOutcome: CompleteOutputOutcome | undefined;
  let retireOutputOutcome: RetireOutputOutcome | undefined;
  let dedupedQuestions: DedupedQuestion[] = [];
  // Diffed against the LOCKED base, so only blocks this patch declared count.
  let blockedByThisPatch: BlockedSlotRef[] = [];
  // The same locked base + result, for the needs-you notification below.
  let outputsBefore: OutputItem[] = [];
  let outputsAfter: OutputItem[] = [];
  // The `slot_asked` facts this patch (and its grade slots) owed.
  let askedOwed: OwedEvent[] = [];
  // The agent's own question withdrawn (`retireOutput`): its fact, owed with
  // the slot write, its room question closed in the same transaction.
  let ownAskWithdrawnOwed: OwedEvent | undefined;
  // An AGENT's hand-off to the person, owed with the slot write.
  let needsYouOwed: OwedEvent | null = null;

  // UNDO RECORD for an AUTO-APPROVED write: its receipt was minted by the gate
  // above, so the before-state is only knowable here. Stamped only when every
  // change is one undo can restore (`undoable`, decided before the gate);
  // otherwise the receipt is an event on the session's spine and revert says
  // the update cannot be undone.
  const receiptId = "granted" in perm ? perm.autoApprovedProposalId : undefined;
  const undoBefore =
    receiptId && undoable ? await readSessionUndoSnapshot(db, sessionId) : null;

  const written = await db
    .transaction(async (tx) => {
      if (personReassign) {
        const { reassignSessionAgent } =
          await import("./attach-session-agent.js");
        const reassigned = await reassignSessionAgent({
          sessionId,
          agentId: params.addAgentId!,
          removeAgentId: params.removeAgentId!,
          userId,
          role: handRole?.slug ?? null,
          actor: { userId, agentUserId: null },
          ...(params.removeAs ? { removeAs: params.removeAs } : {}),
          tx,
        });
        reassignDone.afterCommit = reassigned.afterCommit;
      }
      if (params.workspaceId !== undefined) {
        const { applySessionWorkspaceMove } =
          await import("./move-session-workspace.js");
        await applySessionWorkspaceMove(tx, {
          sessionId,
          channelId: existing.channelId,
          workspaceId: params.workspaceId,
        });
      }
      if (mutatesOutputs) {
        const [locked] = await tx
          .select({ expectedOutputs: focusSessions.expectedOutputs })
          .from(focusSessions)
          .where(eq(focusSessions.id, sessionId))
          .for("update");
        const current: OutputItem[] = Array.isArray(locked?.expectedOutputs)
          ? (locked.expectedOutputs as OutputItem[])
          : [];
        // The person-owned slots this withdrawal hits must be the agent's own
        // questions the gate saw, unchanged: an answer relayed or a question
        // re-posed meanwhile withdraws nothing (compare-and-set).
        const changedMeanwhile =
          !!agentUserId &&
          typeof params.retireOutput === "string" &&
          !sameSlots(
            humanSlotsNamed(
              slotsBeforeRetire(current, params, agentUserId),
              params.retireOutput
            ).map(ownAskSignature),
            ownAskSignatures
          );
        const applied = applyOutputMutations(
          current,
          {
            expectedOutputs: params.expectedOutputs,
            addOutput: params.addOutput,
            completeOutput: params.completeOutput,
            retireOutput: changedMeanwhile ? undefined : params.retireOutput,
          },
          // An agent's list adds and updates, never deletes (C6). The checks
          // before filing read what was read once, before the lock (A4).
          {
            keepUnlisted: !!agentUserId,
            askedBy: agentUserId,
            ...(askContext ? { context: askContext } : {}),
          }
        );
        // The questions' lives the door vetted, before the transition step
        // below binds their Waits (`stampAskLife`).
        applied.outputs = stampAskLife(applied.outputs, params.askLife);
        // A declared grade this patch made due (its output made here) is
        // owed from now: this door owes before it writes, so it stamps its
        // own list (`oweSlotTransitions` restamps the doors that write first).
        applied.outputs =
          stampOwedSinceOnDue(
            applied.outputs,
            gradesComeDueOf(current, applied.outputs),
            new Date().toISOString()
          ) ?? applied.outputs;
        set.expectedOutputs = applied.outputs;
        completeOutputOutcome = applied.completeOutput;
        retireOutputOutcome =
          changedMeanwhile && typeof params.retireOutput === "string"
            ? retireChangedMeanwhile(params.retireOutput)
            : applied.retireOutput;
        // Its own question withdrawn: the room question on that slot closes
        // and the withdrawal is recorded, with the slot or not at all.
        if (
          ownAskRetired &&
          agentUserId &&
          !changedMeanwhile &&
          applied.retireOutput?.result === "retired"
        ) {
          ownAskWithdrawnOwed = (
            await oweOwnAskWithdrawn(tx, {
              sessionId,
              userId,
              workspaceId: existing.workspaceId ?? null,
              channelId: existing.channelId ?? null,
              agentUserId,
              label: ownAskRetired,
              now: new Date(),
            })
          ).event;
        }
        dedupedQuestions = applied.deduped ?? [];
        blockedByThisPatch = newlyBlockedSlots(current, applied.outputs);
        outputsBefore = current;
        outputsAfter = applied.outputs;
        // A slot whose derived status moved (an agent withdrew it, a
        // hand-over through the list) owes its transition in this same
        // transaction.
        await oweSlotTransitions(tx, {
          sessionId,
          before: current,
          after: applied.outputs,
          actor: workUnitActorOf(userId, agentUserId),
        });
        // The asks this patch POSED, owed with it (`slot-asked-event.ts`):
        // diffed on the same locked base, so only its own asks are recorded.
        askedOwed = await oweSlotsAsked(tx, {
          userId,
          sessionId,
          before: current,
          after: applied.outputs,
          agentUserId: agentUserId ?? null,
        });
      }
      // The one session status write when `set` carries a status.
      const rows = await writeSessionPatch(tx, {
        sessionId,
        set,
        actor: workUnitActorOf(userId, agentUserId),
        hold: params.hold,
        occurredAt: params.occurredAt ? new Date(params.occurredAt) : null,
        expectedStatus: params.expectedStatus ?? null,
        // A step move is a compare-and-set on the stage this door read, so
        // a step that advanced by itself meanwhile is never jumped (W6).
        ...(params.currentStage !== undefined
          ? { expectedStage: existing.currentStage ?? null }
          : {}),
      });
      needsYouOwed = await oweSessionNeedsYou(tx, {
        sessionId,
        byAgent: !!agentUserId,
        agentUserId,
        reason: { kind: "slots", before: outputsBefore, after: outputsAfter },
      });
      return rows;
    })
    .catch((err: unknown) => {
      // Moved between the read above and the write: the same conflict.
      const stale = lifecycleConflictOf(err) ?? stageConflictOf(err);
      if (stale) return stale;
      throw err;
    });
  if (!Array.isArray(written)) return written;
  await reassignDone.afterCommit?.();
  const [updated] = written;
  await stampSessionUpdate({
    proposalId: receiptId && undoable ? receiptId : undefined,
    sessionId,
    before: undoBefore,
    after: updated,
  });
  // GRADES DECLARED UP FRONT (W5): a written criteria change, or outputs
  // added, keep the grade slots in step: a grade naming its output is filed,
  // a re-pointed one follows, one whose criterion was removed is withdrawn.
  // Never throws. The push and the asked log below read the list as the
  // reconcile left it.
  if (
    criteriaChange ||
    params.addOutput !== undefined ||
    params.expectedOutputs !== undefined
  ) {
    const { fileDeclaredGradeSlots } = await import("./evaluations/record.js");
    const grades = await fileDeclaredGradeSlots(sessionId, {
      asked: { userId, agentUserId: agentUserId ?? null },
      handOff: { byAgent: !!agentUserId, agentUserId },
    });
    await dispatchNeedsYou(grades.needsYou);
    askedOwed = [...askedOwed, ...grades.askedOwed];
    if (grades.outputs) {
      if (!mutatesOutputs) {
        outputsBefore = Array.isArray(existing.expectedOutputs)
          ? (existing.expectedOutputs as OutputItem[])
          : [];
      }
      outputsAfter = grades.outputs;
    }
  }
  // A link this write recorded on an output says so in the room.
  if (outputsAfter.length > 0) {
    const { recordLinkLines } = await import("./session-record-line.js");
    await recordLinkLines({
      sessionId,
      before: outputsBefore,
      after: outputsAfter,
    });
  }
  // C6: the own-session criteria change says so in the room, with its Undo.
  if (ownSessionCriteria && params.criteria) {
    await postOwnCriteriaChangeNotice({
      sessionId,
      before: existing.criteria,
      after: params.criteria,
      receiptId: receiptId && undoable ? receiptId : undefined,
      updatedAt: updated?.updatedAt ?? null,
    });
  }
  // The tree, when its filing rode this write (a person's, or an agent's
  // filing granted with nothing else to decide): on the same receipt.
  if (
    subSessionIds.length > 0 &&
    (typeof params.projectId === "string" || !!trackFiling?.set.trackId)
  ) {
    subSessionsFiled = await fileFollowingSubSessions({
      ids: subSessionIds,
      userId,
      from: treeFrom,
      set: {
        ...(params.projectId !== undefined
          ? { projectId: params.projectId }
          : {}),
        ...(trackFiling ? trackFiling.set : {}),
      },
      proposalId: receiptId && undoable ? receiptId : undefined,
    });
  }

  // The TARGETS, after the row write, through THE writer a worker's batch
  // uses (in the session's space as this write left it).
  let targetsWrite: SessionTargetsWrite | undefined;
  if (params.targets) {
    targetsWrite = await writeSessionTargets({
      sessionId,
      workspaceId: updated.workspaceId ?? null,
      entityIds: params.targets,
    });
  }

  // Bound to another event: its end is awaited (`event-end-waits.ts`).
  if (params.subjectEntityId) {
    await armEventEndWait(db, params.subjectEntityId, new Date());
  }

  // A card this write made stale (a relay waiting on an ask that changed, the
  // agent's own question withdrawn) converges before the pointer is settled.
  if (
    mutatesOutputs &&
    (ownAskWithdrawnOwed ||
      droppedRelayLabels(outputsBefore, outputsAfter).length > 0)
  ) {
    await projectRoomAsksNow(sessionId);
  }

  // Its record, owed with the withdrawal: delivered now (never throws; the
  // sweeper retries what fails). The session's pointer rows leave the bell
  // once nothing waits on the person any more (its room question closed).
  if (ownAskWithdrawnOwed) {
    await dispatchOwed(ownAskWithdrawnOwed);
    await settleSessionNeedsYou(sessionId);
  }

  // The agent took back its own question (applied, not proposed): the room
  // says so, so the person sees why it left their list and who withdrew it.
  if (ownAskRetired && retireOutputOutcome?.result === "retired") {
    // Dynamic for the reason the criteria line above gives (an import cycle).
    const { postSessionNotice } =
      await import("../agent-dispatch/binding-call.js");
    await postSessionNotice(
      sessionId,
      ownAskWithdrawnLine(ownAskRetired, retireReason),
      `own-ask-withdrawn:${sessionId}:${ownAskRetired}:${updated?.updatedAt ? new Date(updated.updatedAt).toISOString() : ""}`
    ).catch((err: unknown) =>
      logger.warn({ err, sessionId }, "own-ask withdrawn room line not posted")
    );
  }

  // ── EVIDENCE VERDICT ────────────────────────────────────────────────────────
  // A claim (`completeOutput`) is never a verdict: the ONE evidence door
  // decides, after the claim committed. Also run when the patch could have
  // ADDED evidence to an earlier claim (a `ref` on a wholesale patch).
  // Best-effort: a failure leaves the claim standing — the honest state.
  if (
    mutatesOutputs &&
    outputsAfter.some((o) => o?.claimedDone === true && o.status !== "done")
  ) {
    try {
      const { satisfyClaimsByEvidence } =
        await import("./satisfy-expected-output.js");
      const verdict = await satisfyClaimsByEvidence({ sessionId, userId });
      if (verdict.outputs) {
        updated.expectedOutputs =
          verdict.outputs as typeof updated.expectedOutputs;
      }
      completeOutputOutcome = withEvidenceVerdict(
        completeOutputOutcome,
        verdict.satisfied,
        verdict.held
      );
    } catch (err) {
      logger.warn(
        { err, sessionId },
        "evidence verdict failed — the claim stands, unverified"
      );
    }
  }

  // ── STAGE ADVANCE ───────────────────────────────────────────────────────────
  // The `stage_changed` fan-out AND the human gate both live in ONE door now
  // (`advance-stage.ts`). This service used to carry the only wired gate while
  // the tRPC, Hub REST and automation doors each hand-copied the emit and walked
  // straight through it — four copies of one rule, three a field behind.
  //
  // `stageWrite: "caller"` because the stage rode along in the multi-field UPDATE
  // above (inside the outputs row lock); the door must not write it a second time.
  let gatedStatus: typeof updated.status | undefined;
  let subjectMove: StageSubjectStatusOutcome | undefined;
  let subjectReached: StageSubjectStatusOutcome | undefined;
  let stageRun: EnterStageResult | undefined;
  let sentBack: { toStage: string; failing: string[] } | undefined;
  /** A stage gate ran in this call: it wrote the row after `updated`. */
  let gateRan = false;
  if (params.currentStage !== undefined) {
    const { advanceSessionStage } = await import("./advance-stage.js");
    const advance = await advanceSessionStage({
      session: {
        id: updated.id,
        currentStage: existing.currentStage,
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        channelId: existing.channelId,
        playbookId: existing.playbookId,
        subjectEntityId: existing.subjectEntityId,
      },
      toStage: params.currentStage,
      userId,
      agentUserId,
      stageWrite: "caller",
      ...(params.stageRunner !== undefined
        ? { stageRunner: params.stageRunner }
        : {}),
    });
    stageRun = advance.stageRun;
    // Report the status the ROW now holds, not the one this call asked for —
    // a caller told "active" while the pod has it paused would step straight
    // past the gate it just opened.
    if (advance.paused) gatedStatus = "paused";
    // A gate wrote the row AFTER `updated` (its pause, its `checkGate`
    // record, an `onFail` return): the reply reads it back below, so its
    // nudges read the gate as stored, never the previous gate's record
    // (finding 2c63fc36: `heldByCheck.failing` listed an output already done).
    if (advance.gated) gateRan = true;
    // The check held and its `onFail` sent the run back (active again, at
    // that stage): the row moved twice in this call, so the reply reads it
    // back below rather than echo the stage the call asked for (f9c80d6f).
    if (advance.onFail) {
      gatedStatus = undefined;
      sentBack = {
        toStage: advance.onFail.toStage,
        failing: advance.check?.failing ?? [],
      };
    }
    // What the advance did to the subject, whenever the entered stage asked
    // for a move: a move that did not happen is never silent.
    const { reportedSubjectMove } = await import("./stage-subject-status.js");
    subjectMove = reportedSubjectMove(advance.subjectStatus);
    subjectReached = reportedSubjectMove(advance.subjectReached);
  }

  // ── FOLLOW / RELEASE A PLAYBOOK ─────────────────────────────────────────────
  // AFTER the field write on purpose: the playbook's criteria and deliverables
  // MERGE onto what this same call may just have written (caller's first), and
  // `followPlaybook` takes its own row lock to read that post-write state.
  //
  // A refusal does NOT throw: the rest of the patch legitimately landed, and
  // failing the whole call would leave the caller unable to tell which half
  // applied. It rides back on `followRefusal`, like `completeOutput` does.
  let followOutcome: FollowOutcome | undefined;
  let followRefusal: string | undefined;
  let followedSession: typeof updated | undefined;
  if (params.followPlaybookId !== undefined) {
    const { followPlaybook } = await import("./follow-playbook.js");
    const followed = await followPlaybook({
      sessionId,
      userId,
      agentUserId,
      followPlaybookId: params.followPlaybookId,
      followStageKey: params.followStageKey,
      params: params.params,
    });
    switch (followed.status) {
      case "ok":
        followOutcome = followed.follow;
        followedSession = followed.session as typeof updated;
        break;
      case "refused":
        followRefusal = followed.reason;
        break;
      case "proposed":
        followRefusal = followed.reason;
        break;
      case "not_found":
        followRefusal = `Focus session ${sessionId} not found`;
        break;
    }
  }

  // ── BIND ON THE FIRST FACT (d02) ────────────────────────────────────────────
  // A subject or a goal that arrived WITH this patch (it is on the row now and
  // was not before) re-runs the facts ladder ONCE per session, through the
  // follow door. Never when this patch itself followed or released a playbook:
  // the caller's own choice wins, and a released playbook is never re-bound.
  let binding: string | undefined;
  let reboundSession: typeof updated | undefined;
  const latest = followedSession ?? updated;
  const subjectArrived = !existing.subjectEntityId && !!latest.subjectEntityId;
  const goalArrived = !existing.trackId && !!latest.trackId;
  if (
    params.followPlaybookId === undefined &&
    !latest.playbookId &&
    (subjectArrived || goalArrived)
  ) {
    const { rebindOnFirstFact } = await import("./bind-on-facts.js");
    const rebound = await rebindOnFirstFact({
      session: latest,
      userId,
      agentUserId,
    });
    binding = rebound?.line;
    if (rebound?.decision === "bind") {
      const reloaded = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, sessionId),
      });
      if (reloaded) reboundSession = reloaded as typeof updated;
    }
  }

  // The project now lists the space its adopted work lives in (one `uses` door).
  let trackFilingOutcome:
    | NonNullable<
        Extract<UpdateFocusSessionResult, { status: "updated" }>["trackFiling"]
      >
    | undefined;
  // A goal filing applied above on its own receipt is reported the same way.
  trackFiling ??= appliedTrackFiling;
  if (trackFiling) {
    const { stampTrackFilingUses } =
      await import("../tracks/session-track-filing.js");
    const usesStamped = await stampTrackFilingUses({
      filing: trackFiling,
      sessionWorkspaceId: updated.workspaceId ?? null,
      projectId: updated.projectId ?? null,
      userId,
      // The receipt that holds this filing's Undo.
      receiptId: appliedTrackFiling
        ? filingReceiptId
        : undoable
          ? receiptId
          : undefined,
    });
    trackFilingOutcome = {
      trackId: trackFiling.set.trackId,
      trackStage: trackFiling.set.trackStage,
      trackName: trackFiling.trackName,
      stageName: trackFiling.stageName,
      ...(trackFiling.set.projectId
        ? { projectId: trackFiling.set.projectId }
        : {}),
      usesStamped,
      ...(trackFiling.domainNote ? { domainNote: trackFiling.domainNote } : {}),
    };
  }

  // After the write: a guideline annotates the block, it never gates it.
  const blockGuidelines = await guidanceForBlockedSlots({
    userId,
    workspaceId: existing.workspaceId ?? null,
    slots: blockedByThisPatch,
  });

  // An ask declared on a slot that is not the person's is dropped by the
  // reconciler — said back to the caller, never silent.
  // A deduped hand-over made no card: its ask was not "dropped", it is
  // answered on the open card (`deduped`), said once below.
  const dedupedLabels = new Set(
    dedupedQuestions.map((d) => normalizeExpectedLabel(d.asked))
  );
  const declaredOutputs = [
    ...(params.expectedOutputs ?? []),
    ...(params.addOutput ? [params.addOutput] : []),
  ].filter((o) => !dedupedLabels.has(normalizeExpectedLabel(o?.label)));
  // The questions the checks answered before filing (A4): said, never silent.
  const notAsked = notAskedBeforeFiling(outputsBefore, outputsAfter);
  // The ones merged into another session's ask (check 1d).
  const joinedAsks = mergedIntoOpenAskBeforeFiling(outputsBefore, outputsAfter);
  await recheckMergedAsks(joinedAsks.map((j) => j.into));
  const notAskedLabels = new Set(
    notAsked.map((q) => normalizeExpectedLabel(q.label))
  );
  // Check 2's fields already on file, said with their values and who wrote
  // them (review of #1941, item 4): on the questions this write posed.
  const posedLabels = new Set(
    outputsAfter
      .filter(posedBy(outputsBefore, outputsAfter))
      .map((o) => normalizeExpectedLabel(o.label))
  );
  const onFile = askContext
    ? [
        ...((params.expectedOutputs ?? []) as unknown as ExpectedOutput[]),
        ...(params.addOutput
          ? [params.addOutput as unknown as ExpectedOutput]
          : []),
      ].flatMap((item) => {
        const label = normalizeExpectedLabel(item?.label);
        if (!label || !(posedLabels.has(label) || notAskedLabels.has(label)))
          return [];
        const fields = formFieldsOnFile(item, askContext);
        return fields.length
          ? [{ label: item.label, fields, skipped: notAskedLabels.has(label) }]
          : [];
      })
    : [];
  const onFileSkipped = new Set(
    onFile.filter((f) => f.skipped).map((f) => normalizeExpectedLabel(f.label))
  );
  const warnings: string[] = mutatesOutputs
    ? [
        ...droppedAskWarnings(declaredOutputs, outputsAfter),
        ...restatedAskHints(declaredOutputs),
        ...(unblocksAdvice ? [unblocksAdvice] : []),
        ...notAsked
          .filter((q) => !onFileSkipped.has(normalizeExpectedLabel(q.label)))
          .map(notAskedMessage),
        ...onFile.map((f) => fieldsOnFileMessage(f.label, f.fields, f.skipped)),
        ...parkedBeforeFiling(outputsBefore, outputsAfter).map(parkedMessage),
        ...foldedBeforeFiling(outputsBefore, outputsAfter).map(foldedMessage),
        ...mergedIntoAccessRequestBeforeFiling(outputsBefore, outputsAfter).map(
          mergedIntoAccessRequestMessage
        ),
        ...joinedAsks.map(mergedIntoOpenAskMessage),
        ...envelopeAdvisedMessage(
          envelopeShort.filter(
            (s) =>
              !dedupedLabels.has(normalizeExpectedLabel(s.label)) &&
              !notAskedLabels.has(normalizeExpectedLabel(s.label))
          )
        ),
        ...dedupedQuestions.map(dedupedQuestionWarning),
      ]
    : [];
  // The questions the escalation stop took out of this patch (P11): said
  // first, whatever else the patch did.
  if (stoppedQuestions) warnings.unshift(stoppedQuestions);

  // The asks AS POSED, owed with their writes above: delivered now (never
  // throws; the sweeper retries what fails).
  await dispatchOwed(askedOwed);

  // WHAT ASKING COSTS (A5): an agent's write that posed a question hears
  // the soft caps, its own asks included: read AFTER the dispatch above
  // appended their `events` rows, and counted from `askedOwed` when a
  // delivery is still owed.
  const askCost =
    agentUserId && newlyAskedSlots(outputsBefore, outputsAfter).length > 0
      ? await readAskCost({
          agentUserId,
          outputs: outputsAfter,
          owedAskIds: newQuestionIds(askedOwed),
          // Read once per asking write (F6): the count the fold read before
          // the lock, plus this write's own asks.
          askedTodayBefore: askContext?.askedTodayByAgent,
        })
      : null;
  const costLine = askCost ? askCostWarning(askCost) : null;
  if (costLine && mutatesOutputs) warnings.push(costLine);

  // A question NOT asked again (A4 check 1a) is said in the room, where the
  // person sees when they answered and what, and can answer anew.
  await tellRoomNotAskedAgain({
    session: { id: sessionId, userId, channelId: existing.channelId ?? null },
    notAsked,
    context: askContext,
    onFile: onFile.filter((f) => f.skipped),
  });

  await dispatchNeedsYou(needsYouOwed);

  // The row the FOLLOW wrote wins when there was one — it is strictly later
  // than `updated` and carries the `playbookId`, the merged criteria and the
  // merged deliverables. Returning the pre-follow row would tell the caller its
  // attach did nothing.
  // A gate (or its `onFail` return) wrote the row after every write above:
  // read it back, the latest of all (f9c80d6f, 2c63fc36).
  const gatedSession =
    gateRan || sentBack
      ? ((await db.query.focusSessions.findFirst({
          where: eq(focusSessions.id, sessionId),
        })) as typeof updated | undefined)
      : undefined;
  const finalSession =
    gatedSession ?? reboundSession ?? followedSession ?? updated;
  return {
    status: "updated",
    session:
      gatedStatus && !gatedSession
        ? { ...finalSession, status: gatedStatus }
        : finalSession,
    ...(completeOutputOutcome ? { completeOutput: completeOutputOutcome } : {}),
    ...(retireOutputOutcome ? { retireOutput: retireOutputOutcome } : {}),
    ...(dedupedQuestions.length > 0 ? { deduped: dedupedQuestions } : {}),
    ...(blockGuidelines ? { blockGuidelines } : {}),
    ...(followOutcome ? { follow: followOutcome } : {}),
    ...(followRefusal ? { followRefusal } : {}),
    ...(binding ? { binding } : {}),
    ...(trackFilingOutcome ? { trackFiling: trackFilingOutcome } : {}),
    ...(targetsWrite ? { targets: targetsWrite } : {}),
    ...(subjectMove ? { subjectMove } : {}),
    ...(subjectReached ? { subjectReached } : {}),
    ...(stageRun ? { stageRun } : {}),
    ...(sentBack ? { sentBack } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(askCost ? { askCost } : {}),
    ...(handOff ? { handOff } : {}),
    ...(removal ? { removal } : {}),
    ...(filing ? { filing } : {}),
    ...(subSessionsFiled && subSessionsFiled.length > 0
      ? { subSessionsFiled }
      : {}),
  };
};
