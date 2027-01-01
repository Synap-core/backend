/**
 * Hub Protocol REST — focus sessions
 *
 * IS-facing REST surface for goal-bound user work sessions.
 * All routes require hub-protocol.write (or .read) scope.
 *
 * Routes (static before dynamic — Hono is first-match):
 *   GET    /focus-sessions          — list sessions for a workspace
 *   GET    /focus-sessions/:id      — get a single session by id
 *   POST   /focus-sessions          — create/upsert a session (by correlationId)
 *   PATCH  /focus-sessions/:id      — update progress / status / correlationId
 *   POST   /focus-sessions/:id/complete — lifecycle close + proposal pack
 *   POST   /focus-sessions/:id/used — record capability usage link
 *   POST   /focus-sessions/:id/channel — mint the session room if it has none
 *   POST   /focus-sessions/:id/outputs — record an existing object as an output
 *   POST   /focus-sessions/:id/outputs/delegate — hand a declared slot to an agent
 *   POST   /focus-sessions/:id/outputs/answer — the person answers a slot (human keys only)
 *   POST   /focus-sessions/:id/outputs/attest — the person closes an act ask (human keys only)
 *   GET    /focus-sessions/:id/answers — poll the owner's answers since a cursor
 *   POST   /focus-sessions/:sessionId/complete-run — close running playbook_run
 *
 * Uses Drizzle directly — focusSessions lives on coreRouter, not hubProtocolRouter,
 * so getCaller() (which creates a hubProtocolRouter caller) cannot reach it.
 */

import {
  isReservedOutputLabel,
  RESERVED_OUTPUT_LABEL_REFUSAL,
} from "../../../services/session-document/label.js";
import type { OwedEvent } from "@synap/events";
import { isDeepStrictEqual } from "node:util";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { sessionGrantWorkspaceId } from "../../../access/session-counted-spaces.js";
import {
  mergeOutcomesForStart,
  declaresVerify,
  factOutcomeWarnings,
  outcomeDeclarationsSchema,
  upsertOutcomes,
} from "../../../services/focus-sessions/outcome-declarations.js";
import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { GITHUB_HOST } from "@synap-core/types/preferences/model";
import {
  goalCriterionKeysSchema,
  sessionEvidenceSchema,
  storedSessionCriteriaSchema,
} from "../../../schemas/session-criteria.js";
import {
  adoptedGoalCriteriaLine,
  criteriaWithGoalKeys,
} from "../../../services/tracks/goal-run-criteria.js";
import {
  db,
  eq,
  and,
  desc,
  focusSessions,
  LifecycleConflictError,
  playbookRuns,
  drizzleSql,
  liveRunStatusWhere,
  ownerAndActor,
  getRequestGrant,
  getRequestApiKeyId,
  getRequestClientKey,
  getRequestRunReport,
  getTurnChannelId,
  channels,
  parseProcessIdentity,
  RUNNER_PROGRAM_HEADER,
  users,
  workUnitActorOf,
  writeSessionPatch,
  type RosterReplaced,
} from "@synap/database";
import {
  claimRun,
  readRequestRunFence,
  runnerMachineSql,
  runSupersededBody,
} from "../../../services/focus-sessions/run-fence.js";
import {
  GITHUB_TOKEN_USERNAME,
  GithubPassError,
  mintGithubPass,
} from "../../../services/github/github-pass.js";
import {
  computerWakeView,
  type ComputerWakeView,
} from "../../../services/machine-roster.js";
import { cliOutdatedRefusal } from "../../../services/cli-minimum.js";
import { parseRunnerClientKey } from "../../../services/focus-sessions/session-runners.js";
import { sessionReadableWhere } from "../../../access/session-visibility.js";
import {
  sessionHolderReadable,
  sessionPacketReadable,
  workGraphReach,
} from "../../../access/grant-door-fence.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../../utils/permission-check.js";
import { createLinks } from "../../../services/links/links-service.js";
import { assertWorkspaceWrite } from "../../../utils/workspace-write-access.js";
import { createFocusSession } from "../../../services/focus-sessions/create-session.js";
import {
  objectRoomOf,
  roomRefusal,
} from "../../../services/focus-sessions/session-room.js";
import { loadVisibleProject } from "../../../services/projects/load-visible-project.js";
import { requestClientKey } from "../../../services/focus-sessions/resolve-work-session.js";
import type { SessionCriterion } from "@synap/playbooks";
import {
  normalizeSessionTitle,
  SESSION_CLOSE_OUTCOMES,
  SESSION_TITLE_MAX,
  titleSourcePatch,
} from "@synap-core/types/focus-sessions";
import { TRACK_STAGE_POSITIONS } from "@synap-core/types/units";
import {
  ASK_LIMITS,
  AskAnswerValueSchema,
  AskResolvesWhenSchema,
  AskSchema,
  ASK_CHANGED_PREFIX,
  ASK_INVALID_PREFIX,
  PROVIDE_SECRET_USES,
  SLOT_MOVED_ON_PHRASES,
} from "@synap-core/types/ask";
import {
  completeFocusSession,
  isOpenQuestionsAtCloseError,
  openQuestionsRefusal,
} from "../../../services/focus-sessions/complete-session.js";
import {
  boundReason,
  closeReasonFields,
  isNotDoneAtCloseError,
  notDoneRefusal,
} from "../../../services/focus-sessions/close-not-done.js";
import { CLOSE_QUESTION_DISPOSITIONS } from "../../../services/messaging/room-post-kind.js";
import { sessionGoalPayload } from "../../../services/focus-sessions/session-update-goal.js";
import {
  gateSessionFiling,
  sessionFilingFields,
  type SessionFilingDecision,
} from "../../../services/focus-sessions/session-filing-gate.js";
import { sessionListConditions } from "../../../services/focus-sessions/session-list-conditions.js";
import { SESSION_QUERY_MAX_CHARS } from "../../../services/focus-sessions/session-topics.js";
import {
  buildWorkGraph,
  toWorkGraphHubNode,
  WORK_GRAPH_EDGE_KINDS,
  WORK_GRAPH_HUB_DETAILS,
  WORK_GRAPH_MAX_WINDOW_HOURS,
  type WorkGraphHubDetail,
} from "../../../services/focus-sessions/work-graph.js";
import { listNeedsYouOwed } from "../../../services/signals/needs-you-owed.js";
import { sessionStarterNames } from "../../../services/focus-sessions/draft-asks.js";
import { withoutServerOwnedSessionMetadata } from "../../../services/focus-sessions/session-metadata.js";
import {
  agentWholesaleRoster,
  REMOVE_AS,
  REMOVE_AS_WITHOUT_REMOVAL_SENTENCE,
  reassignReplaces,
  tellRoomOfRosterReplace,
  WHOLESALE_DROP_SENTENCE,
} from "../../../services/focus-sessions/child-run-acts.js";
import {
  resolveHandRole,
  ROLE_WITHOUT_HAND_SENTENCE,
  type HandedRole,
} from "../../../services/focus-sessions/hand-role.js";
import {
  resolveSessionSubject,
  type SessionSubject,
} from "../../../services/focus-sessions/session-subject.js";
import {
  closedRunRefusal,
  isTerminalSessionStatus,
  SESSION_STATUSES,
  UPDATABLE_SESSION_STATUSES,
  TERMINAL_SESSION_STATUSES,
} from "../../../services/focus-sessions/session-statuses.js";
import { attachTriage } from "../../../services/focus-sessions/triage.js";
import {
  SESSION_KINDS,
  attachSessionKind,
} from "../../../services/focus-sessions/session-kind.js";
import { resolveCaptureActorUserId } from "../../../services/capture-agent/resolve-capture-actor.js";
import {
  recordSessionArtifact,
  SESSION_ARTIFACT_KINDS,
} from "../../../services/focus-sessions/record-session-artifact.js";
import { isOutputRefVisible } from "../../../services/focus-sessions/assert-output-ref-visible.js";
import {
  mayWriteInSession,
  type WritableSession,
} from "../../../services/focus-sessions/may-write-in-session.js";
import { sessionTargetsSchema } from "../../../services/focus-sessions/session-targets-wire.js";
import type { FollowOutcome } from "../../../services/focus-sessions/follow-playbook.js";
import type { StageSubjectStatusOutcome } from "../../../services/focus-sessions/stage-subject-status.js";
import { refuseAgentGateBypass } from "../../../services/focus-sessions/gate-bypass-floor.js";
import { refuseUndeclaredStage } from "@synap/jobs/utils/stage-declared.js";
import { delegateExpectedOutput } from "../../../services/focus-sessions/delegate-output.js";
import {
  answerDoorInputIssue,
  answerGrantWrite,
  answerSessionSlot,
  attestSessionSlot,
  correctRelayedAnswer,
  describeAnswerRefusal,
  describeRelayRefusal,
  relaySessionAnswer,
  RelaySessionAnswerInputSchema,
  type SlotDoorRefusal,
} from "../../../services/focus-sessions/session-answer.js";
import { SLOT_ANSWER_TEXT_MAX } from "../../../services/focus-sessions/answer-slot.js";
import {
  listSessionAnswers,
  SESSION_ANSWERS_MAX_LIMIT,
} from "../../../services/focus-sessions/list-session-answers.js";
import {
  WAIT_DEFAULT_SECONDS,
  WAIT_MAX_SECONDS,
  waitForSessionAnswers,
  waitForSessionChanges,
} from "../../../services/focus-sessions/wait-for-answers.js";
import {
  SESSION_CHANGE_KINDS,
  parseSessionChangeKinds,
} from "../../../services/focus-sessions/session-changes.js";
import { stampAnswersPickedUp } from "../../../services/focus-sessions/answer-pickup.js";
import {
  guidanceForBlockedSlots,
  newlyBlockedSlots,
} from "../../../services/focus-sessions/block-guidelines.js";
import {
  dispatchNeedsYou,
  oweSessionNeedsYou,
} from "../../../services/focus-sessions/needs-you-raised.js";
import {
  BLOCKED_REASONS,
  readCriteria,
  type ExpectedOutput,
} from "@synap/playbooks";
import {
  unblockExpectedOutput,
  type BlockExpectedOutputResult,
} from "../../../services/focus-sessions/block-output.js";
import { fileAsk } from "../../../services/focus-sessions/file-ask.js";
import {
  expectedOutputWireSchema,
  outputRefWireSchema,
  mergeExpectedOutputs,
  fileableExpectedOutputs,
  droppedAskWarnings,
  outputKeyWarnings,
  criteriaDiffer,
  dedupeOpenQuestions,
  isOwnSessionCriteriaChange,
  postOwnCriteriaChangeNotice,
} from "../../../services/focus-sessions/update-session.js";
import { fileAskList } from "../../../services/focus-sessions/file-ask-list.js";
import { barePermissionAskRefusal } from "../../../services/focus-sessions/bare-permission-ask.js";
import {
  readSessionUndoSnapshot,
  stampSessionUpdate,
} from "../../../services/proposals/stamp-materialized.js";
import {
  dedupedQuestionWarning,
  type DedupedQuestion,
} from "../../../services/focus-sessions/same-question.js";
import { restatedAskHints } from "../../../services/focus-sessions/ask-text.js";
import { ErrorSchema, uuidParam, uuidQueryParam } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import { CliOutdatedSchema } from "./_codecs/computer.js";
import {
  actingUserIdFor,
  confineWorkspaceOrForbidden,
  errCode,
  hasScope,
  httpStatusForTrpcError,
  isUuid,
  logger,
  provenAgentOf,
  rejectAgentReviewer,
  resolveActingContext,
  resolveRowActingContext,
  type HubHono,
  type HubVariables,
  readJsonBody,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import {
  startOrchestrator,
  startOrchestratorInputSchema,
} from "../../../services/focus-sessions/start-orchestrator.js";
import {
  gateAgentHandOff,
  handedOffAgentIds,
  removeSessionAgent,
  sessionHandOffRefusal,
  type AgentHandOffDecision,
} from "../../../services/focus-sessions/agent-hand-off.js";
import { createHubProtocolCallerContext, hubActingAgent } from "../utils.js";
import { revertSession } from "../../../services/focus-sessions/revert-session.js";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { canUserSeeChannel } from "../../../utils/channel-visibility.js";
import {
  assertRoleMayAnswerSession,
  assertRoleMayInteract,
} from "../../../utils/role-interaction.js";
import {
  completeRunBodySchema,
  settleRunTurnEnd,
} from "../../../services/runs/run-turn-end.js";
import { moveHoldInputShape } from "../../../services/lifecycle/hold-input.js";
import { lifecycleConflictOf } from "../../../services/lifecycle/conflict.js";
import { sessionMoveRefusal } from "../../../services/focus-sessions/update-session.js";
import {
  parseSessionReadDetail,
  readLeanSession,
  readSessionDeploys,
  SESSION_READ_DETAIL_ERROR,
} from "../../../services/focus-sessions/session-lean.js";
import { readSessionBrief } from "../../../services/focus-sessions/session-brief.js";

/**
 * The computer an agent runs on (its host, or itself for a `machine` agent),
 * as the waker's poll names it: THE builder (`computerWakeView`), read from
 * the computer's user row. What a CLI the run claim refused as outdated reads
 * to update itself. `null` = the agent has no computer. Here, not in the run
 * fence: the fence sits on the governance gate's path, and the roster reads
 * machine-connect, which reads the gate (a module cycle).
 */
async function computerOfAgent(
  agentUserId: string | null
): Promise<ComputerWakeView | null> {
  if (!agentUserId) return null;
  const [machine] = await db
    .select({
      id: users.id,
      name: users.name,
      agentMetadata: users.agentMetadata,
    })
    .from(users)
    .where(drizzleSql`${users.id} = ${runnerMachineSql(agentUserId)}`)
    .limit(1);
  return machine ? computerWakeView(machine) : null;
}

// ── Wire schemas ───────────────────────────────────────────────────────────

// The ONE wire shape for a declared deliverable, shared verbatim with the tRPC
// door rather than re-declared here. A narrower local copy STRIPS the
// server-owned slot fields (`delegatedTo`, `returnedReason`,
// `satisfiedByProposalId`, …) out of any array an agent echoes back, at the
// PARSE — before `mergeExpectedOutputs` could carry them forward.
const ExpectedOutputItemSchema = expectedOutputWireSchema;

const FocusSessionWireSchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  projectId: z.string().nullable(),
  userId: z.string(),
  correlationId: z.string().nullable(),
  /** Short optional name; null = untitled (show `resolveSessionTitle`). */
  title: z.string().nullable(),
  goal: z.string(),
  status: z.string(),
  templateId: z.string().nullable(),
  expectedOutputs: z.unknown(),
  channelId: z.string().nullable(),
  progress: z.number().nullable(),
  currentStage: z.string().nullable(),
  agentIds: z.array(z.string()),
  closedAt: z.string().nullable(),
  verificationReport: z.unknown().nullable(),
  metadata: z.unknown(),
  startedAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /**
   * Projected, never stored (`services/focus-sessions/session-kind.ts`).
   * ALWAYS present on the LIST door's rows; optional here because the same
   * schema documents the single-row doors, which do not project it.
   * (`triage` is projected on the list door too and is likewise not spelled
   * out on this schema — a pre-existing doc gap, named rather than widened.)
   */
  kind: z.enum(SESSION_KINDS).optional(),
});

const WorkGraphSectionWireSchema = z.object({
  status: z.enum(["ok", "unavailable"]),
  reason: z.string().optional(),
});

/** `GET /focus-sessions/graph` — `WorkGraph` (`services/focus-sessions/work-graph.ts`). */
const WorkGraphWireSchema = z.object({
  /**
   * With `query`: what each topic found (`resumeTopics`), by its words and
   * by its meaning. `matched: 0` = none found, not "not started";
   * `meaning.status: unavailable` = only its words were matched.
   */
  topics: z
    .array(
      z.object({
        topic: z.string(),
        words: z.array(z.string()),
        matched: z.number(),
        sessionIds: z.array(z.string()),
        byWords: z.array(z.string()),
        byMeaning: z.array(
          z.object({ sessionId: z.string(), similarity: z.number() })
        ),
        meaning: z.object({
          status: z.enum(["ok", "unavailable"]),
          reason: z.string().optional(),
        }),
      })
    )
    .optional(),
  /** A list row (`focusSessions.list({ nextMove: true })`'s projection) + `inWindow`. */
  nodes: z.array(
    FocusSessionWireSchema.extend({
      /** Only with `detail=full`. */
      verificationReport: z.unknown().nullable().optional(),
      parentSessionId: z.string().nullable(),
      triage: z.unknown(),
      kind: z.enum(SESSION_KINDS),
      nextMove: z.unknown(),
      unitFacts: z.unknown(),
      live: z.unknown().nullable(),
      viewerRole: z.enum(["owner", "member"]),
      /** false = only the far end of an edge of a window session. */
      inWindow: z.boolean(),
      /**
       * With `playbookId`: how this window node follows it — `session` (its
       * own playbook) or `goal` (only through its goal's method); `null` on
       * far ends. Absent without the narrow.
       */
      playbookMatch: z.enum(["session", "goal"]).nullable().optional(),
      /** Ended as a decision's arm not taken (readiness `skipped`). Absent otherwise. */
      skipped: z.literal(true).optional(),
      /** The step's planned window and due date (`metadata`, valid dates only). Absent = none. */
      plannedFor: z.string().optional(),
      dueBy: z.string().optional(),
      /** When `dueBy` falls due: the end of that day in the owner's zone. An instant to count down to (read it as epoch ms); the day to SHOW is `dueBy`. */
      dueAt: z.string().optional().openapi({
        description:
          "When `dueBy` falls due: the end of that day in the owner's time zone, as an ISO instant. Count down with it (read it as epoch ms: `Date.parse(dueAt)`). The day to SHOW is `dueBy`, never this instant formatted in the reader's zone.",
      }),
      /** How it ended (`sessionClosedAs`). Absent = not ended, or an older pod. */
      closedAs: z.enum(SESSION_CLOSE_OUTCOMES).optional(),
    })
  ),
  edges: z.array(
    z.object({
      kind: z.enum(WORK_GRAPH_EDGE_KINDS),
      from: z.string(),
      to: z.string(),
      /** Absent = `from` is a session. `track` = a goal in `goals`. */
      fromKind: z.enum(["track"]).optional(),
      /** Absent = `to` is a session. `entity` = in `decisions` or `entities`; `track` = in `goals`. */
      toKind: z.enum(["entity", "track"]).optional(),
      entityId: z.string().optional(),
      count: z.number().optional(),
      lastAt: z.string().nullable().optional(),
      /** `serves`: the goal criterion served, when the edge names one. */
      criterionKey: z.string().optional(),
      /** `blocked_by` to a decision: the option this step is the arm of. Absent = a plain wait. */
      option: z.string().optional(),
    })
  ),
  /** One per PR a node recorded; `prState` absent = the pod recorded no fact about it. */
  pullRequests: z.array(
    z.object({
      id: z.string(),
      url: z.string(),
      label: z.string(),
      sessions: z.array(
        z.object({
          sessionId: z.string(),
          key: z.string().nullable(),
          state: z.enum(["met", "claimed", "open", "retired"]),
        })
      ),
      prState: z.unknown().optional(),
    })
  ),
  /** The standing hold of each paused node (`listHolds`). */
  holds: z.array(
    z.object({
      sessionId: z.string(),
      status: z.string(),
      hold: z.unknown(),
      /** When a dated hold resumes (the start of the owner's day); null = no date. An instant to count down to (read it as epoch ms); the day to SHOW is `hold.until.date`. */
      resumesAt: z.string().nullable().openapi({
        description:
          "When a dated hold resumes: the start of that day in the owner's time zone, as an ISO instant; null = the hold has no date. Count down with it (read it as epoch ms: `Date.parse(resumesAt)`). The day to SHOW is `hold.until.date`, never this instant formatted in the reader's zone.",
      }),
      resumeDue: z.boolean(),
      reviewDue: z.boolean(),
    })
  ),
  /** The goals (tracks) the nodes are filed into or serve. */
  goals: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.string(),
      projectId: z.string(),
      /** The goal's method; null = it follows none. */
      playbookId: z.string().nullable(),
      /** The stage key the goal is at; null = stageless or not started. */
      currentStage: z.string().nullable(),
      /** The method's stages in order, placed against `currentStage`. */
      stages: z.array(
        z.object({
          key: z.string(),
          name: z.string(),
          category: z.string().nullable(),
          position: z.enum(TRACK_STAGE_POSITIONS),
        })
      ),
    })
  ),
  /** The decisions the nodes wait on (`blocked_by`) or are about. */
  decisions: z.array(
    z.object({
      id: z.string(),
      title: z.string().nullable(),
      /** proposed | accepted | superseded | rejected; null = unset. */
      status: z.string().nullable(),
      category: z.string().nullable(),
      /** Each option with its marks; [] = a yes/no decision. */
      options: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          description: z.string().nullable(),
          recommended: z.boolean(),
          chosen: z.boolean(),
        })
      ),
      recommendedOption: z.string().nullable(),
      chosenOption: z.string().nullable(),
      /** answered | asked (an owed question asks the person) | not_asked. */
      answer: z.enum(["answered", "asked", "not_asked"]),
      /** With `asked`: the session whose owed question asks it. */
      askSessionId: z.string().nullable(),
      sourceSessionId: z.string().nullable(),
      /** When it should be answered, as written. Absent = none. */
      answerBy: z.string().optional(),
      /** When `answerBy` falls due: the end of that day in the owner's zone. An instant to count down to (read it as epoch ms); the day to SHOW is `answerBy`. */
      dueAt: z.string().optional().openapi({
        description:
          "When `answerBy` falls due: the end of that day in the owner's time zone, as an ISO instant. Count down with it (read it as epoch ms: `Date.parse(dueAt)`). The day to SHOW is `answerBy`, never this instant formatted in the reader's zone.",
      }),
    })
  ),
  /** The other things the nodes wait on or are about (their subjects). */
  entities: z.array(
    z.object({
      id: z.string(),
      title: z.string().nullable(),
      /** The thing's kind (profile slug). */
      kind: z.string(),
      status: z.string().nullable(),
      category: z.string().nullable(),
    })
  ),
  sections: z.object({
    blockedBy: WorkGraphSectionWireSchema,
    orchestration: WorkGraphSectionWireSchema,
    waitsOnOutputs: WorkGraphSectionWireSchema,
    interactions: WorkGraphSectionWireSchema,
    farEnds: WorkGraphSectionWireSchema,
    pullRequests: WorkGraphSectionWireSchema,
    holds: WorkGraphSectionWireSchema,
    goals: WorkGraphSectionWireSchema,
    crossKind: WorkGraphSectionWireSchema,
    serves: WorkGraphSectionWireSchema,
    decisions: WorkGraphSectionWireSchema,
    entities: WorkGraphSectionWireSchema,
  }),
  window: z.object({
    since: z.string(),
    hours: z.number(),
    /** True under trackId / rootSessionId: settled work of any age is in; since/hours limit nothing. */
    allSettled: z.boolean(),
    ceiling: z.number(),
    truncated: z.boolean(),
    omitted: z.number(),
    /**
     * Of `omitted`, the sessions the person sees here that this key's grant
     * does not cover (a pod app): counted, never returned. 0 otherwise.
     */
    omittedByGrant: z.number(),
  }),
});

const CreateBodySchema = z
  .object({
    // workspaceId OR projectId — a session may be scoped to either (or both).
    workspaceId: uuidParam.optional(),
    projectId: z.string().min(1).optional(),
    /**
     * The TRACK (a method running in a project) this session is born inside.
     * Names its own project — satisfies the scope requirement below on its
     * own; a different `projectId` is refused.
     */
    trackId: z.string().uuid().optional(),
    /**
     * The track STAGE it is filed at (0274). Absent ⇒ the track's current
     * stage; a stage the track does not declare is refused. Needs `trackId`.
     */
    trackStage: z.string().min(1).max(120).optional(),
    /**
     * WHICH of its goal's criteria it works on, by key: copied onto the
     * session, never required there, so a pass counts for it. The goal is
     * `trackId`'s or the parent's; an unknown key is refused with its own.
     */
    goalCriterionKeys: goalCriterionKeysSchema.optional(),
    userId: z.string().min(1),
    /** Short one-line NAME; `goal` is the outcome. Blank ⇒ untitled. */
    title: z.string().max(SESSION_TITLE_MAX).optional(),
    goal: z.string().min(1).max(2000),
    correlationId: z.string().optional(),
    /**
     * A playbook to start from. Omitted on an AGENT start ⇒ a matching playbook
     * is applied above a confidence threshold and reported on `template`;
     * `null` opts out of matching.
     */
    templateId: z.string().nullable().optional(),
    /**
     * Answers to the template's declared params (only meaningful with
     * `templateId`). Free-form on the wire — the playbook owns the shape — and
     * validated against its declaration by the service.
     */
    params: z.record(z.string(), z.unknown()).optional(),
    /**
     * What the session must yield — THE declaration. Written into the
     * same storage as the deprecated `expectedOutputs` / `criteria` aliases
     * (`outcome-declarations.ts`); both may ride one call.
     */
    outcomes: outcomeDeclarationsSchema.optional(),
    /** DEPRECATED alias — prefer `outcomes`. */
    expectedOutputs: z.array(ExpectedOutputItemSchema).optional(),
    /** DEPRECATED alias — prefer `outcomes` (kind "fact"). Binary acceptance criteria. */
    criteria: z.array(z.unknown()).optional(),
    channelId: z.string().uuid().optional(),
    agentIds: z.array(z.string()).optional(),
    /**
     * With `agentIds`: the ROLE the agents it is handed to wear for its work
     * (a personality slug the person can wear, `hand-role.ts`). Checked by
     * `createFocusSession`: unknown → 400 `UNKNOWN_ROLE`; with no agent
     * handed → 400. Never dropped.
     */
    role: z.string().min(1).max(200).optional(),
    /**
     * The entity this session is ABOUT — the subject-spine anchor. Floored
     * server-side through the same `isOutputRefVisible` predicate an output's
     * ref goes through; an entity the caller cannot see is a 404.
     */
    subjectEntityId: z.string().uuid().optional(),
    /**
     * This session's PARENT — it is a child: a detour or a planned sub-session.
     * Recorded as `session --spawned_from--> session`; owner-floored
     * server-side. An unowned/unknown parent does not fail the create — the
     * response's `parentLink` reports it. The parent stays open and lists its
     * children. Never a column, never a governance inherit.
     */
    parentSessionId: z.string().uuid().optional(),
    /**
     * With parentSessionId, this child BLOCKS the parent. One line naming what
     * the parent was about to do. Parent-only (no suspended intent) does not
     * block. The edge is parent --blocked_by--> this session, written when the
     * parent link lands.
     */
    suspendedIntent: z.string().min(1).max(2000).optional(),
    /**
     * With parentSessionId: the key of the parent's output this child
     * delivers (W7). Recorded on the edge only when the caller may write the
     * parent (roster, and the key's grant) and the parent declares it with no
     * required criterion checking it; `parentLink.forOutput` says which.
     * Without parentSessionId, or blank, the start is refused (400).
     */
    forOutput: z.string().min(1).max(120).optional(),
    /**
     * Sessions this one waits on — `session --blocked_by--> session` edges,
     * validated and written through the same door as POST /links, each outcome
     * reported per id on the response's `blockerLinks`.
     */
    blockedBySessionIds: z.array(z.string().uuid()).max(20).optional(),
    /**
     * The things this session works on as a BATCH (`session-targets.ts`):
     * entities the caller can see (404 otherwise, like the subject), written
     * as the same `session --targets--> entity` edges a worker's batch writes.
     * Reported on the response's `targets` (added | already).
     */
    targets: sessionTargetsSchema.optional(),
    /**
     * Open a NEW session even when an open session of the same goal and scope
     * exists. Without it the response is that existing session, flagged
     * `deduped: true` (near-goal sessions ride `dedupCandidates`).
     */
    forceCreate: z.boolean().optional(),
    /**
     * Keep an agent's start the person's DRAFT until they accept it. Without
     * it an agent's session is born open (founder decision 6207d8da).
     */
    draft: z.boolean().optional(),
    /**
     * The agent this start is governed as, for a key that is not itself an
     * agent: the first-party IS naming the persona it runs (PATCH's rule,
     * `hubActingAgent`). Only an agent of the key's person, and on a
     * pod-signed IS turn only the agent the pod signed for it (403
     * otherwise); an agent key's own identity always wins. With it, `agentIds` on the
     * create is that agent's hand-off, decided by `gateAgentHandOff`, never
     * the person's ungoverned add.
     */
    agentUserId: z.string().uuid().optional(),
  })
  .refine((b) => !!b.workspaceId || !!b.projectId || !!b.trackId, {
    message: "Provide a workspaceId, a projectId or a trackId",
    path: ["workspaceId"],
  });

/**
 * Fields this door does NOT implement, REJECTED rather than silently stripped.
 *
 * zod strips undeclared keys, so a PATCH carrying `completeOutput` returned 200
 * with the whole session and the slot untouched — and an unchanged 200 is what
 * an agent reads as "marked done". Worse, that silence is indistinguishable
 * from the governance floor that legitimately refuses to close a human-owned
 * slot, and from an actual success.
 *
 * Marking a declared deliverable done belongs to the MCP `synap_update_session`
 * door, which takes the row lock this PATCH deliberately does not (see the
 * header of `services/focus-sessions/update-session.ts` on why the two doors
 * are distinct). Returns the caller-facing message, or null when the body is
 * clean.
 */
export function unsupportedUpdateFieldError(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  if ("completeOutput" in raw) {
    return "completeOutput is not supported on PATCH /focus-sessions/:id — nothing was changed. Use POST /focus-sessions/:id/outputs/complete (or the synap_update_session MCP tool) to mark a declared deliverable done; it takes the row lock this door does not.";
  }
  if ("retireOutput" in raw) {
    return "retireOutput is not supported on PATCH /focus-sessions/:id — nothing was changed. Use the synap_update_session tool (MCP) to withdraw a declared deliverable; it takes the row lock this door does not.";
  }
  if ("stages" in raw) {
    return "stages is not supported on PATCH /focus-sessions/:id — nothing was changed. A session's own phase snapshot (focus_sessions.stages) is written through the tRPC focusSessions.update door.";
  }
  if ("projectId" in raw) {
    return "projectId is not supported on PATCH /focus-sessions/:id — nothing was changed. Filing a session into a project is always reviewed: use the synap_update_session tool (MCP) with projectId, which files it as a proposal the person approves.";
  }
  return null;
}

/**
 * ⚠️ THE LIST ABOVE IS HAND-MAINTAINED, AND THAT IS THE KNOWN WEAKNESS.
 *
 * `UpdateBodySchema` is a plain `z.object`, so Zod STRIPS any key it does not
 * declare. A PATCH carrying an undeclared field therefore lands, returns 200
 * with the full session body, and changes nothing — which an agent parses as
 * success. That is the exact defect `focus-sessions.unsupported-field.test.ts`
 * was written about, and it is why this function exists at all.
 *
 * But the function only catches fields somebody REMEMBERED to add here. It held
 * one key (`completeOutput`) while `stages` shipped on the tRPC door and walked
 * straight past it — found by review, not by a gate. `stages` is now named, so
 * the lie is closed for it, but the SHAPE of the guard is still the
 * hand-maintained-set anti-pattern this repo has been bitten by repeatedly (a
 * `DOORS` array holding the one door that was already correct while four others
 * were broken).
 *
 * The real fix is to DERIVE the rejected set rather than list it: compare the
 * incoming keys against `UpdateBodySchema`'s own `.shape` and refuse anything
 * unknown, so a new field joins the guard BY EXISTING. That is a behaviour
 * change for every caller of this door (a body with a stray key starts failing
 * where it used to be silently ignored), so it is deliberately NOT done in this
 * wave alongside unrelated work — it needs its own change with its own
 * compatibility check across the CLI and IS callers.
 */

// workspaceId is accepted for back-compat with CLI callers that still send it,
// but the authoritative workspace comes from the LOADED ROW (write-gate rule:
// never trust a caller-supplied workspaceId for scoping a mutation).
const UpdateBodySchema = z.object({
  workspaceId: uuidParam.optional(),
  // ONE status vocabulary — the same list the tRPC `focus_sessions.update` door
  // takes, so the two write doors can never drift apart.
  status: z.enum(UPDATABLE_SESSION_STATUSES).optional(),
  // With `status`: the status the caller SAW. A session that moved meanwhile
  // answers 409 `conflict` and nothing is written (compare-and-set).
  expectedStatus: z.enum(SESSION_STATUSES).optional(),
  // With a pause: what it waits on, and when the move happened (W4).
  ...moveHoldInputShape,
  progress: z.number().int().min(0).max(100).optional(),
  channelId: z.string().uuid().optional(),
  correlationId: z.string().optional(),
  // Rename; `null` or blank CLEARS (untitled).
  title: z.string().max(SESSION_TITLE_MAX).nullable().optional(),
  goal: z.string().min(1).max(2000).optional(),
  agentIds: z.array(z.string()).optional(),
  // APPEND one agent, as against `agentIds` which REPLACES the roster. Routed
  // through the ONE append door (`attachSessionAgent`) so it is idempotent and
  // cannot lose a concurrent attach; the two may be sent together, in which
  // case the wholesale assignment lands first and the append is applied on top.
  addAgentId: z.string().min(1).optional(),
  // With `addAgentId`: the ROLE it wears for this work (a personality slug
  // the person can wear, `hand-role.ts`); unknown → 400 `UNKNOWN_ROLE`.
  role: z.string().min(1).max(200).optional(),
  // Take ONE agent off the roster, through the ONE detach door
  // (`detachSessionAgent`), never the wholesale `agentIds`. A person, and an
  // agent removing ITSELF, apply at once; an agent removing ANOTHER agent
  // asks its own door (`focus_session/remove_agent`, `gateAgentRemoval`).
  removeAgentId: z.string().min(1).optional(),
  // With `removeAgentId`: what the removal IS (plan 50e1ee8e W2, child acts):
  // `stop` (the agent's run ends now) or `take_over` (the person takes the
  // session over); its run is fenced with that cause and the room says who.
  // Without it, a removal sent with an `addAgentId` is a reassign.
  removeAs: z.enum(REMOVE_AS).optional(),
  // What the session must yield: UPSERTED by key onto the stored lists,
  // then written through `expectedOutputs` / `criteria` below (one merge).
  outcomes: outcomeDeclarationsSchema.optional(),
  // DEPRECATED alias — prefer `outcomes`. Wholesale replace.
  expectedOutputs: z.array(ExpectedOutputItemSchema).optional(),
  verificationReport: z.unknown().optional(),
  // First-class stages: advance the active playbook stage (PlaybookStage.key).
  currentStage: z.string().min(1).optional(),
  // Re-point (or CLEAR, with an explicit `null`) the subject-spine anchor.
  // Same floor as the create door; `null` is the un-set.
  subjectEntityId: z.string().uuid().nullable().optional(),
  // ADD things the session works on as a batch (`session-targets.ts`):
  // add-only, idempotent, floored like the subject, only while in flight.
  targets: sessionTargetsSchema.optional(),
  // Free-form metadata bag — SHALLOW-MERGED into the existing row metadata.
  metadata: z.record(z.string(), z.unknown()).optional(),
  // DEPRECATED alias — prefer `outcomes` (kind "fact"). WHOLESALE replace of
  // the session's binary acceptance criteria: the whole list, its playbook's
  // and its own (max `MAX_STORED_SESSION_CRITERIA`).
  criteria: storedSessionCriteriaSchema.optional(),
  // FOLLOW a playbook with this live session; `null` RELEASES it. The session
  // joins that playbook's runs and STAYS in the work lens (follow ≠ run,
  // 2026-10-12). ONE implementation (`follow-playbook.ts`), shared with the
  // tRPC and MCP doors and the approval executor.
  followPlaybookId: z.string().uuid().nullable().optional(),
  // Which stage the work is ALREADY in. Omitted ⇒ the stage is left alone
  // (never seeded to stage 1); an unknown key is REFUSED with the valid keys.
  followStageKey: z.string().min(1).nullable().optional(),
  /** @see UpdateSessionParams.params — only with followPlaybookId. */
  params: z.record(z.string(), z.unknown()).optional(),
  // ADOPT the session into a track step; `null` unfiles it from its track.
  // Resolved by `resolveSessionTrackFiling` (the MCP/tRPC doors' rule), and an
  // agent's filing is always a proposal.
  trackId: z.string().uuid().nullable().optional(),
  trackStage: z.string().min(1).max(120).nullable().optional(),
  // Goal criteria it works on, ADDED by key (its goal's, or this trackId's).
  goalCriterionKeys: goalCriterionKeysSchema.optional(),
  agentUserId: z.string().uuid().optional(),
  reasoning: z.string().optional(),
});

/**
 * Door parity with the tRPC `focusSessions.attachOutput` — same field names,
 * same DERIVED kind list (`SESSION_ARTIFACT_KINDS`, the artifacts ledger's own),
 * so the human door and the agent door cannot drift.
 */
const AttachOutputBodySchema = z.object({
  kind: z.enum(SESSION_ARTIFACT_KINDS),
  refId: z.string().min(1),
  label: z.string().min(1).max(500).optional(),
  /** A declared `expectedOutputs[].label` this output is claimed against. */
  expectedLabel: z.string().min(1).max(500).optional(),
  /**
   * FALLBACK lens, used ONLY when the session itself has none — parity with the
   * tRPC door. The session's own workspace always wins, so this can never
   * re-file an output away from the session that produced it. Omitted on a
   * pod-personal session ⇒ a pod-personal (NULL-workspace) row, which
   * `artifacts.workspace_id` has allowed since 0245.
   */
  workspaceId: z.string().uuid().optional(),
});

/**
 * Delegation body. The label rides in the BODY, not the path.
 *
 * The obvious REST shape — `/outputs/:label/delegate` — puts a free-text human
 * label ("Q3 board memo (draft)") into a path segment, where a slash or a `%`
 * in a perfectly legal label becomes a routing bug and every client owes the
 * same encoding dance. The sibling route one line up
 * (`POST /focus-sessions/:id/outputs`) already carries `expectedLabel` in the
 * body for exactly that reason, so this keeps ONE place a slot label is spelled
 * on this surface. The path stays static (`/outputs/delegate`), which is also
 * what Hono's first-match ordering wants.
 */
const DelegateOutputBodySchema = z.object({
  expectedLabel: z.string().min(1).max(500),
  /** Absent ⇒ the orchestrator, `triggerAutoRespond`'s own default. */
  agentType: z.string().min(1).max(100).optional(),
});

/**
 * The ownership pair. `blockedReason` is `z.enum(BLOCKED_REASONS)` — the closed
 * set from `@synap/playbooks`, never a locally retyped copy: a sixth value
 * added there must not need a second edit here to be sendable.
 */
const BlockOutputBodySchema = z.object({
  expectedLabel: z.string().min(1).max(500),
  blockedReason: z.enum(BLOCKED_REASONS),
  why: z.string().max(500).optional(),
  /**
   * WHAT MOVES when the person answers — one line (decision E). Expected from
   * an agent key unless the slot already declares it: ADVISED, never refused
   * (the slot lands with `ASK_UNBLOCKS_DEFAULT` and the reply's `warnings`
   * says so). Twin of the tRPC `blockOutput.unblocks`.
   */
  unblocks: z
    .string()
    .trim()
    .min(1)
    .max(ASK_LIMITS.unblocksMaxChars)
    .optional(),
  /**
   * WHERE the person must go. `null` clears a stored pointer; omitted leaves it.
   * Twin of the tRPC `blockOutput.ref` — same union, same one visibility floor.
   */
  ref: outputRefWireSchema.nullable().optional(),
  /**
   * HOW the person can answer (confirm / choose / form / act / provide) — the
   * slot wire's own `ask` schema, not a copy. `null` clears; omitted leaves it.
   * Never `z.custom<Ask>()`: it validates nothing and zod-to-openapi cannot
   * express it, so the whole `/openapi.json` answered 500
   * (`focus-sessions.ask-wire.test.ts`).
   */
  ask: AskSchema.nullable().optional(),
  /**
   * The event that answers the question without the person (A7): checked by
   * the ONE rule (`vetAskResolvesWhen`); already happened = NOT ASKED
   * (`status: 'not_asked'`, nothing handed over). Omitted keeps a stored one;
   * an agent's routine confirm whose `ref` is ONE of the person's proposals
   * takes that one (never a PR, never from `lookedAt`). `null` = none, nothing
   * derived.
   */
  resolvesWhen: AskResolvesWhenSchema.nullable().optional(),
});

const UnblockOutputBodySchema = z.object({
  expectedLabel: z.string().min(1).max(500),
  /** The `askVersion` of the card handed back (absent there = 1). */
  askVersion: z.number().int().positive().optional(),
});

/**
 * The CLAIM of a declared deliverable: its key (or exact label). The Hub twin
 * of MCP `synap_update_session { completeOutput }`, through the same service.
 */
const CompleteOutputBodySchema = z.object({
  output: z.string().min(1).max(500),
});

/** The person's answer to what an agent asked about a slot. */
const AnswerOutputBodySchema = z
  .object({
    // Required, except on a "Not what I said" that names `questionId`.
    expectedLabel: z.string().min(1).max(500).optional(),
    text: z.string().max(SLOT_ANSWER_TEXT_MAX).optional(),
    // The tRPC twin's schema (`focusSessions.answerOutput`): parsed and
    // redacted at the door, never `z.custom` (see `ask` above).
    value: AskAnswerValueSchema.optional(),
    askFingerprint: z.string().min(1).max(64).optional(),
    // The `askVersion` of the card answered (absent there = 1).
    askVersion: z.number().int().positive().optional(),
    // A secret answer: the agent `provideOptions` named as the reader.
    expectedGranteeId: z.string().min(1).max(200).optional(),
    // A secret answer: the reads the person picked (`once` | `session`).
    secretUses: z.enum(PROVIDE_SECRET_USES).optional(),
    // The one-tap Confirm of a relay waiting on the slot (`pendingRelay`).
    confirmRelayed: z.literal(true).optional(),
    // "Not what I said" (`correctRelayedAnswer`).
    rejectRelayed: z.literal(true).optional(),
    // With `rejectRelayed`: a slotless room question (its message id).
    questionId: z.string().uuid().optional(),
  })
  .superRefine((v, ctx) => {
    const issue = answerDoorInputIssue(v);
    if (issue) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue });
  });

/**
 * The person's "I did it" on an `act` ask: the label, bound to the ask they
 * saw. The tRPC twin's input (`focusSessions.attestOutput`).
 */
const AttestOutputBodySchema = z.object({
  expectedLabel: z.string().min(1).max(500),
  askFingerprint: z.string().min(1).max(64).optional(),
  askVersion: z.number().int().positive().optional(),
});

/**
 * The attest door's refusals, named. The words are the tRPC twin's
 * (`slotOwnershipResult`) and the answer door's (`describeAnswerRefusal`); a
 * slot that has already moved on (done, retired, taken back by the agent, the
 * ask changed) is a 409 here, a stale tap and not a bad request.
 */
function attestRefusal(
  result: Exclude<
    Awaited<ReturnType<typeof attestSessionSlot>>,
    { status: "attested" }
  >,
  expectedLabel: string,
  sessionId: string
): { status: 400 | 404 | 409; error: string } {
  switch (result.status) {
    case "already_done":
      return {
        status: 409,
        error: `"${expectedLabel}" ${SLOT_MOVED_ON_PHRASES.alreadyDone}`,
      };
    case "retired":
      return {
        status: 409,
        error: `"${expectedLabel}" ${SLOT_MOVED_ON_PHRASES.retired}: there is nothing left to attest`,
      };
    case "not_owed_by_you":
      return {
        status: 409,
        error: `"${expectedLabel}" ${SLOT_MOVED_ON_PHRASES.notOwedByYou} — an agent still owes it`,
      };
    case "answer_required":
      return {
        status: 400,
        error: `${ASK_INVALID_PREFIX} "${expectedLabel}" asks for an answer — answer it rather than marking it done`,
      };
    case "ask_changed":
      return {
        status: 409,
        error: `${ASK_CHANGED_PREFIX} the question on "${expectedLabel}" changed since you opened it — here is the current one`,
      };
    default: {
      const refusal = describeAnswerRefusal(result, expectedLabel, sessionId);
      return {
        status:
          refusal.code === "NOT_FOUND"
            ? 404
            : refusal.code === "CONFLICT"
              ? 409
              : 400,
        error: refusal.message,
      };
    }
  }
}

/**
 * An agent RELAYS the person's chat words to the question it asked — the
 * Hub twin of MCP `synap_relay_answer`; the ONE schema lives beside the
 * service (`relaySessionAnswer`).
 */
const RelayAnswerBodySchema = RelaySessionAnswerInputSchema;

/** The long-poll's query: the poll cursor, plus a bounded wait (V1 G4). */
/** `POST /focus-sessions/:id/run-claim` (0510): the run's process, as its X-Synap-Process. */
const RunClaimBodySchema = z.object({ process: z.string().min(1).max(300) });

/** The repositories a run narrows its pass to (`owner/name`). */
const PassRepositoriesSchema = z
  .array(z.string().min(3).max(201))
  .min(1)
  .max(20)
  .optional();

const passRun = {
  process: z.string().min(1).max(300),
  epoch: z.number().int().min(1),
};

/**
 * `POST /focus-sessions/:id/code-pass` (Plan 3 D1): the run that asks. Strict:
 * a misnamed `repos` must be refused, never read as "every granted one".
 */
const CodePassBodySchema = z
  .object({ ...passRun, repos: PassRepositoriesSchema })
  .strict();

/** `POST /focus-sessions/:id/github-pass`: the same ask, before it named a code host. */
const GithubPassBodySchema = z.object({
  ...passRun,
  repositories: PassRepositoriesSchema,
});

const SessionAnswersWaitQuerySchema = z.object({
  since: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "since must be an ISO date")
    .optional(),
  timeoutSeconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(WAIT_MAX_SECONDS)
    .optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(SESSION_ANSWERS_MAX_LIMIT)
    .optional(),
  /**
   * The session CHANGE FEED (parity with MCP `events`): a comma list of kinds,
   * or `all`. Absent = the answer-only wait. Parsed by the shared
   * `parseSessionChangeKinds`.
   */
  events: z.string().max(200).optional(),
  /** With `events`: the stage last seen. Present but empty = no stage (null). */
  knownStage: z.string().max(200).optional(),
  /** `false` = peek: never stamp the "Picked up" receipt. */
  stamp: z.enum(["true", "false"]).optional(),
});

/**
 * Poll cursor. `since` must PARSE as a date (an ISO-8601 string from a prior
 * page's `nextSince`); a garbage cursor is a 400, never "from the beginning".
 */
const SessionAnswersQuerySchema = z.object({
  since: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "since must be an ISO date")
    .optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(SESSION_ANSWERS_MAX_LIMIT)
    .optional(),
});

/** The answer door's refusals, named — the `answered` arm is the only success. */
function answerRefusal(
  result: SlotDoorRefusal,
  expectedLabel: string,
  sessionId: string
): { status: 400 | 404 | 409; error: string } {
  // The ONE wording, shared with the tRPC door (`describeAnswerRefusal`).
  const refusal = describeAnswerRefusal(result, expectedLabel, sessionId);
  return {
    status:
      refusal.code === "NOT_FOUND"
        ? 404
        : refusal.code === "CONFLICT"
          ? 409
          : 400,
    error: refusal.message,
  };
}

const UsedCapabilityBodySchema = z.object({
  capabilityKind: z.enum(["tool", "skill", "command"]),
  capabilityId: z.string().min(1),
});

const CompleteBodySchema = z.object({
  summary: z.string().optional(),
  verificationReport: z.record(z.string(), z.unknown()).optional(),
  // Every lifecycle exit, not just `closed`. The PATCH door above has always
  // been able to cancel/fail a session (its enum derives from
  // UPDATABLE_SESSION_STATUSES); this route hardcoded `closed`, so the CLI and
  // the MCP door — which both close through here — could record only success.
  // Derived from the SSOT so a fourth terminal status is accepted by default.
  terminalStatus: z.enum(TERMINAL_SESSION_STATUSES).optional(),
  // The calling agent's word on each of its still-open room questions; the
  // MCP door's twin (`synap_complete_session`).
  questionDispositions: z
    .array(
      z.object({
        messageId: z.string().uuid(),
        disposition: z.enum(CLOSE_QUESTION_DISPOSITIONS),
        note: z.string().max(500).optional(),
      })
    )
    .max(100)
    .optional(),
  // Why: the cancel reason on `cancelled`, or why a `closed` with required
  // work still open is done anyway (else that close is refused, NOT_DONE).
  reason: z.string().trim().min(1).max(1000).optional(),
});

// ── Registration ───────────────────────────────────────────────────────────

/**
 * Does a PATCH still ask for anything once the parts held on their own
 * proposals (a hand-off, a filing) are dropped? A wholesale `agentIds` equal to
 * the roster asks nothing. When nothing is left, the held proposal IS the answer.
 */
function patchAsksForMore(
  patch: Record<string, unknown>,
  roster: readonly string[]
): boolean {
  const sameRoster = (ids: readonly string[]) =>
    ids.length === roster.length && ids.every((a) => roster.includes(a));
  return Object.entries(patch).some(
    ([key, value]) =>
      value !== undefined &&
      key !== "agentUserId" &&
      key !== "reasoning" &&
      !(key === "agentIds" && sameRoster(value as string[]))
  );
}

/**
 * The SUBJECT lens of a session read, from its query (`subjectEntityId` OR
 * `subjectProfileSlug`), resolved through the one subject predicate
 * (`session-subject.ts`). Shared by the list door and the owed door so "on
 * this thing" is parsed one way. An unknown slug is a 404 ("no such
 * vocabulary"), never an empty list.
 */
async function subjectFromQuery(c: {
  req: { query: (key: string) => string | undefined };
}): Promise<
  { subject: SessionSubject | undefined } | { error: string; status: 400 | 404 }
> {
  const subjectEntityId = c.req.query("subjectEntityId") || undefined;
  const subjectProfileSlug = c.req.query("subjectProfileSlug") || undefined;
  if (subjectEntityId && subjectProfileSlug) {
    return {
      error: "Pass subjectEntityId or subjectProfileSlug, not both",
      status: 400,
    };
  }
  if (subjectEntityId && !isUuid(subjectEntityId)) {
    return {
      error: `subjectEntityId is not a valid id: ${subjectEntityId}`,
      status: 400,
    };
  }
  try {
    return {
      subject: subjectEntityId
        ? await resolveSessionSubject({ entityIds: [subjectEntityId] })
        : subjectProfileSlug
          ? await resolveSessionSubject({ profileSlug: subjectProfileSlug })
          : undefined,
    };
  } catch (err) {
    if (errCode(err) === "NOT_FOUND") {
      return {
        error: err instanceof Error ? err.message : "Not found",
        status: 404,
      };
    }
    throw err;
  }
}

/** `GET /focus-sessions/owed`'s page: 1–200 slots, default 50 (tRPC `owed`). */
const OWED_DOOR_DEFAULT_LIMIT = 50;
const OWED_DOOR_MAX_LIMIT = 200;

/** May this request name the session's owner: themselves, or a key that may. */
const namesOwner = (
  c: { get: (k: string) => unknown },
  session: { userId: string }
): boolean => actingUserIdFor(c, session.userId) !== null;

/**
 * Does this request take part in the session: a key that may name its owner, or
 * `mayWriteInSession`.
 */
async function takesPart(
  c: { get: (k: string) => unknown },
  session: WritableSession,
  userId: string
): Promise<boolean> {
  return (
    namesOwner(c, session) ||
    mayWriteInSession(session, { userId, agentUserId: provenAgentOf(c) })
  );
}

/**
 * The AI service reporting on a turn it ran (what the turn used, how it
 * ended): its own key, whoever the turn was for.
 */
const isAiService = (c: { get: (k: string) => unknown }): boolean =>
  c.get("keyType") === "is_internal";

export function registerFocusSessionsRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────

  registerOpenApi(app, {
    method: "get",
    path: "/focus-sessions",
    tags: ["FocusSessions"],
    summary: "List focus sessions for a workspace or a project",
    description:
      "Scope by `workspaceId` (membership-checked), `projectId` (the project " +
      "must be visible to the caller — `loadVisibleProject`, the same floor " +
      "every project read and filing write uses), or both. With neither it " +
      "lists pod-wide, except for a workspace-bound key, which reads its own " +
      "workspace when it names none (another `workspaceId` is a 403). Rows " +
      "are always floored at the sessions the caller can read. `offset` pages " +
      "past `limit` (newest first, `id` breaks ties). With no `kind` (and no " +
      "`automationId` or subject) it leaves out the sessions an automation " +
      "opened; `kind=all` includes them.",
    request: {
      query: z.object({
        workspaceId: uuidQueryParam.optional(),
        projectId: uuidQueryParam.optional(),
        status: z.enum([...SESSION_STATUSES, "all"]).optional(),
        // Triage lens. Default here is `all` (agent-facing door); `default`
        // hides agent/automation-originated sessions not yet accepted by a
        // human, `triage` returns only those. Rows carry `triage.pending`.
        lens: z.enum(["default", "triage", "all"]).optional(),
        // Population lens (`services/focus-sessions/session-kind.ts`).
        // Absent here = every kind EXCEPT the sessions an automation opened
        // (decision 90897bca), NOT the tRPC door's `work`: this is the
        // agent-facing door, and an agent listing sessions wants its own
        // write receipts and the playbook runs it opened — exactly the rows a
        // person's work surface hides. `all` (or a `playbookId`, an
        // `automationId` or a subject) brings the automation sessions back.
        // Rows carry `kind` under every value.
        kind: z.enum([...SESSION_KINDS, "all"]).optional(),
        // FLOW-DEFINITION filters — the same two the tRPC door carries, so a
        // detail surface narrows in SQL rather than paging and filtering.
        // Both name a DEFINITION, never one execution: `automationId` is
        // `metadata.automationId`, NOT `automationRunId`.
        playbookId: z.string().uuid().optional(),
        automationId: z.string().uuid().optional(),
        // SUBJECT filters (`services/focus-sessions/session-subject.ts`, the
        // predicate tRPC `focusSessions.list({ subject })` reads): sessions
        // whose subject is the thing, OR worker sessions targeting it. A
        // profile slug names every thing of a kind / carrying a role (the
        // pipeline board's rule). One of the two, not both.
        subjectEntityId: z.string().uuid().optional(),
        subjectProfileSlug: z.string().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
        offset: z.coerce.number().int().min(0).optional(),
        // The row shape: `full` (default) the whole row; `lean` each row as
        // the work graph's lean node (`toWorkGraphHubNode`).
        detail: z.enum(WORK_GRAPH_HUB_DETAILS).optional(),
      }),
    },
    responses: {
      200: {
        description:
          "Sessions. With `detail=lean` each row is the work graph's lean node: " +
          "without `stageHistory`, `verificationReport`, `verdict`, " +
          "`participants`, `origin` and `oneLivePerSubject`, its slots without " +
          "`answer`, `answerHistory` and `satisfiedByEvidence`, its criteria " +
          "without `check`, and only `runTurns` of its `metadata`.",
        schema: z.array(
          FocusSessionWireSchema.extend({
            /** Only with `detail=full` (the default). */
            verificationReport: z.unknown().nullable().optional(),
          })
        ),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Project not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/focus-sessions/graph",
    tags: ["FocusSessions"],
    summary: "The work graph: open work, recently settled work, every edge",
    description:
      "One read for a whole map (`services/focus-sessions/work-graph.ts`): " +
      "every OPEN session, plus every session settled in the last " +
      "`windowHours` (default 72), plus the far end of every edge of those, " +
      "with no `kind` named every kind except CLOSED automation runs " +
      "(`kind=all` keeps them; open, failed and cancelled runs stay), " +
      "with the edges flat (`blocked_by`, `spawned_from`, `orchestrated_by`, " +
      "`waits_on_output`, `triggered`, `updated`), and the PRs, holds and goals its sessions " +
      "point at. `trackId` narrows it to one goal's sessions, " +
      "`rootSessionId` to one wave (the root and every session spawned " +
      "under it); one or the other. `playbookId` narrows it to the sessions " +
      "that follow a playbook: run from it, or filed in a goal whose method " +
      "it is (each window node's `playbookMatch` says which: `session` or " +
      "`goal`). `subjectEntityId` narrows it to the sessions on one thing " +
      "(its subject, or a worker targeting it). `query` narrows it to the " +
      "sessions found by words: topics separated by commas, every word of a " +
      "topic in the session's title or goal, settled work of any age " +
      "included, and to the sessions each topic MEANS (its words and the " +
      "session's title and goal compared by the pod's embedding model, among " +
      "the 95 open first then newest moved); `topics` says what each topic " +
      "found, by words and by meaning with each similarity, and says when " +
      "the meaning half could not be read. A query with no word to match is a 400. " +
      "Each goal carries its method " +
      "(`playbookId`, `currentStage`, `stages`). For an unbound key, pod-wide when neither " +
      "`workspaceId` nor `projectId` is given. A workspace-bound key reads " +
      "its own workspace, far ends included, and another `workspaceId` is a " +
      "403. Floored at the sessions the caller can read, " +
      "like the list. At most 500 window sessions, open first: " +
      "`window.truncated` / `window.omitted` say when it cut. A failed edge " +
      "read is `sections.<name>.status: unavailable`, never an empty list. " +
      "A pod app (a key holding `session.read` that does not read every " +
      "subject of the graph) gets the sessions its grant covers and the " +
      "edges between them; `window.omittedByGrant` counts the sessions it " +
      "does not cover, and the parts that read past its grant (next move, " +
      "interactions, waits on an output, PR facts, goals; holder without " +
      "`agent.read`) are `unavailable` with a reason saying they were withheld. " +
      "`detail=lean` (the default) sends each node as a pod app reads it: " +
      "the list row without `stageHistory`, `verificationReport`, `verdict`, " +
      "`participants`, `origin` and `oneLivePerSubject`, its slots without " +
      "`answer`, `answerHistory` and `satisfiedByEvidence`, its criteria " +
      "without `check`, and only `runTurns` of its `metadata`; " +
      "`detail=full` sends the whole row.",
    request: {
      query: z.object({
        workspaceId: uuidQueryParam.optional(),
        projectId: uuidQueryParam.optional(),
        windowHours: z.coerce
          .number()
          .int()
          .min(1)
          .max(WORK_GRAPH_MAX_WINDOW_HOURS)
          .optional(),
        // Same vocabularies as the list. Absent = every kind but the sessions
        // an automation opened; `all` keeps them.
        kind: z.enum([...SESSION_KINDS, "all"]).optional(),
        lens: z.enum(["default", "triage", "all"]).optional(),
        trackId: uuidQueryParam.optional(),
        rootSessionId: uuidQueryParam.optional(),
        playbookId: uuidQueryParam.optional(),
        subjectEntityId: uuidQueryParam.optional(),
        // The resume read: topics split on commas, every word of a topic in
        // the title or goal (`session-topics.ts`).
        query: z.string().max(SESSION_QUERY_MAX_CHARS).optional(),
        // `lean` (default): each node as a pod app reads it; `full`: the row.
        detail: z.enum(WORK_GRAPH_HUB_DETAILS).optional(),
      }),
    },
    responses: {
      200: { description: "Work graph", schema: WorkGraphWireSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Project not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/focus-sessions/owed",
    tags: ["FocusSessions"],
    summary: "What waits on you: the asks owed to the caller",
    description:
      "THE needs-you owed read (`listNeedsYouOwed`, the predicate the Inbox " +
      "count and list read): every human-owned, unfinished slot on a session " +
      "the caller owns, whatever the session's status (a slot outlives its " +
      "session); on an undecided agent draft, only the slots that ask. Oldest " +
      "first. Narrow by `workspaceId` / `projectId` and by the thing the " +
      "sessions are on (`subjectEntityId` or `subjectProfileSlug`). Each slot " +
      "carries its session's `subjectEntityId` and `agentName` (the first " +
      "agent on the session's roster, null when none). A scoped key reads " +
      "only its grant's sessions. `truncated` = the page hit `limit`.",
    request: {
      query: z.object({
        workspaceId: uuidQueryParam.optional(),
        projectId: uuidQueryParam.optional(),
        subjectEntityId: z.string().uuid().optional(),
        subjectProfileSlug: z.string().min(1).optional(),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(OWED_DOOR_MAX_LIMIT)
          .optional(),
      }),
    },
    responses: {
      200: {
        description: "Owed slots",
        schema: z.object({
          slots: z.array(z.object({}).passthrough()),
          truncated: z.boolean(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Project or kind not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/focus-sessions/:id",
    tags: ["FocusSessions"],
    summary: "Get a focus session by ID",
    request: {
      params: z.object({ id: z.string().uuid() }),
      // workspaceId optional: when omitted, floor on owner/user (project-scoped OK).
      query: z.object({ workspaceId: uuidQueryParam.optional() }),
    },
    responses: {
      200: { description: "Session", schema: FocusSessionWireSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/complete",
    tags: ["FocusSessions"],
    summary: "Complete (close) a focus session and return the proposal pack",
    description:
      "Lifecycle close via completeFocusSession — stamps closed, finishes any " +
      "running playbook_run, returns pendingProposals + counts + warnings. " +
      "Every still-open room question is stamped closed (session ended). An " +
      "agent's closed/failed close is refused (409 OPEN_QUESTIONS) while a " +
      "question it asked is open, unless questionDispositions settles each. " +
      "An agent's closed close is refused (409 NOT_DONE: unmetCriteria[], " +
      "openOutcomes[], owedByPerson[], unreadMessages[], waiting) while a " +
      "required criterion of its own is not passing, a required " +
      "outcome (an agent's or the person's) is open, or a blocked_on_you / " +
      "handoff another session sent it was never read, unless `reason` says " +
      "why it is done anyway " +
      "(posted in the session room). " +
      "Distinct from POST .../complete-run (playbook run only).",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: CompleteBodySchema,
    },
    responses: {
      200: {
        description: "Closed session + proposal pack",
        schema: z.object({}).passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden or proposed", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      409: {
        description:
          "Refused: the calling agent's own room questions are still open (OPEN_QUESTIONS, openQuestions[]), or required work it can still move is open (NOT_DONE)",
        schema: z.object({}).passthrough(),
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions",
    tags: ["FocusSessions"],
    summary: "Create a focus session",
    description:
      "IS creates a focus session, optionally with a correlationId for idempotency. " +
      "If a session with the same correlationId already exists it is returned as-is.",
    request: { body: CreateBodySchema },
    responses: {
      200: {
        description: "Created or existing session",
        schema: FocusSessionWireSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "patch",
    path: "/focus-sessions/:id",
    tags: ["FocusSessions"],
    summary: "Update a focus session",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: UpdateBodySchema,
    },
    responses: {
      200: { description: "Updated session", schema: FocusSessionWireSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      409: {
        description:
          "Refused: a terminal status, and the calling agent's own room questions are still open (openQuestions[], as /complete)",
        schema: z.object({}).passthrough(),
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/outputs",
    tags: ["FocusSessions"],
    summary: "Record an existing object as a session output",
    description:
      "Writes one `artifacts` provenance row attributing an already-existing " +
      "view/cell/document/entity/url to this session. `expectedLabel` claims a " +
      "declared deliverable slot for the join; it never stamps it done.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: AttachOutputBodySchema,
    },
    responses: {
      200: {
        description: "Recorded",
        schema: z.object({ ok: z.boolean(), outputId: z.string() }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/outputs/delegate",
    tags: ["FocusSessions"],
    summary: "Hand a declared deliverable to an agent",
    description:
      "Posts one ask in the session room, starts an agent turn for it, and " +
      "stamps `delegatedTo`/`delegatedAt` on the named slot. Never stamps " +
      "`status` — only an approval may do that.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: DelegateOutputBodySchema,
    },
    responses: {
      200: {
        description: "Delegated",
        schema: z.object({
          ok: z.boolean(),
          expectedLabel: z.string(),
          kind: z.string(),
          agentType: z.string(),
          channelId: z.string(),
          messageId: z.string(),
          triggered: z.boolean(),
          agentAttached: z.boolean(),
        }),
      },
      202: {
        description: "Proposed for review: a hand-off to another agent",
        schema: z.object({}).passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/outputs/block",
    tags: ["FocusSessions"],
    summary: "Hand a declared deliverable to the human",
    description:
      "Stamps `owner: 'human'` + `blockedReason` + `why` + `owedSince` on the " +
      "named slot. The slot stays `pending` — declaring that you cannot do the " +
      "work is the opposite of having done it. When a standing guideline " +
      "covers this kind of block, `blockGuidelines` carries its text. A " +
      "confirm prompt that only repeats the label comes back as a `hint`.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: BlockOutputBodySchema,
    },
    responses: {
      200: {
        description: "Blocked on the human",
        schema: z.object({
          ok: z.boolean(),
          expectedLabel: z.string(),
          kind: z.string(),
          blockGuidelines: z.unknown().optional(),
          hint: z.string().optional(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/outputs/unblock",
    tags: ["FocusSessions"],
    summary: "Hand a deliverable back from the human (people only)",
    description:
      "Clears `owner`, `blockedReason`, `why` and `owedSince` together. The " +
      "deliverable itself is unchanged and still owed. Refused (403) for an " +
      "agent key: an agent whose need is gone withdraws its question " +
      "(`POST /focus-sessions/:id/answers/relay`, `disposition: 'withdrawn'`).",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: UnblockOutputBodySchema,
    },
    responses: {
      200: {
        description: "Reclaimed",
        schema: z.object({
          ok: z.boolean(),
          expectedLabel: z.string(),
          kind: z.string(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/outputs/complete",
    tags: ["FocusSessions"],
    summary: "Claim a declared deliverable as done",
    description:
      "The agent's claim on one declared deliverable, named by its key or " +
      "exact label (`output`). The same service as MCP " +
      "`synap_update_session { completeOutput }`: with evidence in place the " +
      "pod verifies it at once (`completed`), otherwise it waits for review " +
      "(`claimed`). A person's slot (`owner: 'human'`) is `refused`; no such " +
      "deliverable is `no_match`. Owner-floored: another person's session is 404.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: CompleteOutputBodySchema,
    },
    responses: {
      200: {
        description: "The claim's verdict",
        schema: z.object({
          ok: z.boolean(),
          result: z.enum(["completed", "claimed", "refused", "no_match"]),
          output: z.string(),
          message: z.string().optional(),
        }),
      },
      202: {
        description:
          "Proposed for review — `{ status: 'proposed', proposalId, reviewUrl }`",
        schema: z.object({}).passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/outputs/answer",
    tags: ["FocusSessions"],
    summary: "Answer what an agent asked about a deliverable (people only)",
    description:
      "Records the person's answer on the named slot and posts it into the " +
      "session room as the person. Not a delivery: `status` is untouched. A " +
      "slot that was handed to the person goes back to the agent with the " +
      "answer attached, and a pod-run agent that asked is woken. Emits " +
      "`focus_session.slot_answered.completed`. Refused (403) for an agent key. " +
      "A slot with a typed `ask` takes `value` (validated against it; 400 " +
      "`ask_invalid:` when it does not fit, 409 `ask_changed:` when " +
      "`askFingerprint` no longer matches the slot's ask, or `askVersion` " +
      "(the card's version, 1 when it has none) the slot's). `confirmRelayed` " +
      "confirms the relay waiting on the slot (`pendingRelay`) as the " +
      'person\'s answer; `rejectRelayed` ("Not what I said") drops what an ' +
      "agent relayed and gives the question back — on a slot, or on a " +
      "slotless room question named by `questionId` — and emits " +
      "`focus_session.relay_corrected.completed`.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: AnswerOutputBodySchema,
    },
    responses: {
      200: {
        description: "Answered, or (`rejectRelayed`) corrected",
        schema: z.union([
          z.object({
            ok: z.boolean(),
            expectedLabel: z.string(),
            kind: z.string(),
            answer: z.unknown(),
            handedBack: z.boolean(),
            messageId: z.string().nullable(),
            questionId: z.string().nullable(),
            wokeAgentType: z.string().nullable(),
            triggered: z.boolean(),
            // The decision an answered confirm/choose filed or updated;
            // `{status:'failed'}` = the answer stands, the decision did not land.
            decision: z.unknown().optional(),
          }),
          z.object({
            ok: z.boolean(),
            status: z.literal("corrected"),
            dropped: z.enum(["pending", "answer"]),
            expectedLabel: z.string().nullable(),
            questionId: z.string().nullable(),
            relayedBy: z.string(),
            reopened: z.boolean(),
          }),
        ]),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      409: {
        description: "The slot's ask changed (`ask_changed:`)",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/outputs/attest",
    tags: ["FocusSessions"],
    summary: 'Close an "act" ask: "I did it" (people only)',
    description:
      "The person says they did the thing an agent handed them (signed it, " +
      "sent it): the slot is closed as done, the receipt is posted in the " +
      "session room as the person, and the agent that handed it over is " +
      "woken. Only for an `act` ask or an ask-less slot a person owes; an " +
      "ask that wants an answer is refused (400 `ask_invalid:`: answer it " +
      "through `/outputs/answer`). Refused (403) for an agent key. 409 when " +
      "the slot has already moved on (done, retired, not the person's) or " +
      "its ask changed (`ask_changed:`). `askFingerprint` / `askVersion` bind " +
      "the tap to the ask the person saw. Emits " +
      "`focus_session.slot_attested.completed`.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: AttestOutputBodySchema,
    },
    responses: {
      200: {
        description: "Closed",
        schema: z.object({
          ok: z.boolean(),
          expectedLabel: z.string(),
          kind: z.string(),
          messageId: z.string().nullable(),
          questionId: z.string().nullable(),
          wokeAgentType: z.string().nullable(),
          triggered: z.boolean(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      409: {
        description: "The slot already moved on, or its ask changed",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/answers/relay",
    tags: ["FocusSessions"],
    summary: "Relay the person's answer from a chat (agents only)",
    description:
      "The person answered your question in a chat (Claude Code, claude.ai): " +
      "relay their words here. Name the EXACT question — `messageId` (your " +
      "room question) and/or `slotLabel` — never the newest open one; only " +
      "the agent that asked a room question may relay it (a slot with no room " +
      "question: an agent on the session). `disposition: 'answered'` needs " +
      "`quote`, the person's words verbatim (never a paraphrase); `value` is " +
      "the typed pick you read in them. A routine ask is answered " +
      "(`status: 'relayed'`, marked relayed by you). A commitment — `stakes: " +
      "'commitment'`, an approval card, a grade, a hand-over (`provide`) — " +
      "is NOT answered: it waits for the person's own tap (`status: " +
      "'awaiting_tap'`). `disposition: 'withdrawn'` + `note` closes your own " +
      "question as overtaken and hands its slot back to you. Refused (403) " +
      "for a person's key.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: RelayAnswerBodySchema,
    },
    responses: {
      200: {
        description: "Relayed, awaiting the person's tap, or withdrawn",
        schema: z.object({
          ok: z.boolean(),
          status: z.enum(["relayed", "awaiting_tap", "withdrawn"]),
          stakes: z.enum(["routine", "commitment"]).optional(),
          questionId: z.string().nullable(),
          expectedLabel: z.string().nullable(),
          answer: z.unknown().optional(),
          pendingRelay: z.unknown().optional(),
          handedBack: z.boolean().optional(),
          decision: z.unknown().optional(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      409: {
        description: "The question moved on (answered, closed, re-asked)",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/focus-sessions/:id/answers/wait",
    tags: ["FocusSessions"],
    summary: "Wait (bounded long-poll) for the session owner's next answer",
    description:
      "Returns as soon as an answer newer than `since` exists " +
      "(`status: 'answered'`, the same page shape as GET /answers), or after " +
      `\`timeoutSeconds\` (default ${WAIT_DEFAULT_SECONDS}, max ${WAIT_MAX_SECONDS}) with \`status: 'timeout'\` and ` +
      "`nextSince` to wait on again. Without `since`, only UNREAD answers: " +
      "slot answers not yet picked up, and room answers newer than the call. " +
      "An agent key's read stamps the slot answer's `answerPickedUpAt` receipt " +
      "(`stamp=false`: a peek that never does). With `events` (a comma list of " +
      `${SESSION_CHANGE_KINDS.join(", ")}, or \`all\`) it is the ` +
      "session CHANGE FEED: `status: 'changed'` with typed `events[]` and `state` " +
      "(pass `state.currentStage` back as `knownStage`). Every event carries " +
      "`wake` (boolean): the pod's one rule for whether it should start the " +
      "reading agent's next turn (an answer, the owner's words, a decided " +
      "proposal, a merged or closed PR, finished checks, an ended blocker, a " +
      "signal, a pause the pod resumed); never for what the reading agent " +
      "caused itself (an answer it relayed, a proposal it decided). A worker " +
      "run that was replaced (it names its run with `X-Synap-Session` + " +
      "`X-Synap-Process`; the run fence, 0510) is answered at once " +
      "`{superseded: true, code: 'RUN_SUPERSEDED', by, epoch, message}`.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      query: SessionAnswersWaitQuerySchema,
    },
    responses: {
      200: {
        description: "Answered, or timed out",
        schema: z.object({
          status: z.enum(["answered", "changed", "timeout"]),
          sessionId: z.string(),
          since: z.string().nullable(),
          answers: z.array(z.unknown()).optional(),
          events: z.array(z.unknown()).optional(),
          state: z
            .object({
              currentStage: z.string().nullable(),
              status: z.string(),
            })
            .optional(),
          nextSince: z.string().nullable(),
          hasMore: z.boolean().optional(),
          waitedSeconds: z.number().optional(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/run-claim",
    tags: ["FocusSessions"],
    summary: "Claim the session for a worker run about to launch",
    description:
      "The run fence (0510): a worker calls it with its key BEFORE it launches " +
      "a run, naming the run's process (its `X-Synap-Process`). Answers the " +
      "run's `epoch` (the same one again for the same process) and replaces " +
      "every other worker run of the session: their writes are then refused " +
      "`409 RUN_SUPERSEDED`. 409 `RUN_HELD` when another worker run of the " +
      "session is live: do not launch. 409 `RUN_SUPERSEDED` when this process " +
      "was already replaced. 426 `cli_outdated` when the CLI is below the minimum. " +
      "403 `SESSION_NOT_YOURS` when the session is not the key's person's, has " +
      "ended, or does not have the calling agent on its roster. A 404 " +
      "comes only from an older pod: launch without a claim.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: RunClaimBodySchema,
    },
    responses: {
      200: {
        description: "Claimed",
        schema: z.object({
          epoch: z.number().int(),
          claimedAt: z.string(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: {
        description:
          "SESSION_NOT_YOURS (not the key's person's session, ended, or the agent is not on it), or not a key",
        schema: ErrorSchema,
      },
      409: {
        description:
          "RUN_HELD (another run is live: `heldBy {process, computer, since}`) or RUN_SUPERSEDED (`by`, `epoch`, `message`)",
        schema: z.object({
          code: z.enum(["RUN_HELD", "RUN_SUPERSEDED"]),
          heldBy: z
            .object({
              process: z.string(),
              computer: z.string().nullable(),
              since: z.string(),
            })
            .optional(),
          by: z.string().optional(),
          epoch: z.number().int().nullable().optional(),
          message: z.string().optional(),
        }),
      },
      426: {
        description:
          "cli_outdated: the CLI is below the minimum this pod takes",
        schema: CliOutdatedSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // One pass, two doors: `code-pass` names its code host; `github-pass` is the
  // same answer in the words of the workers installed before it (Plan 3 D1).
  const passResponses = {
    400: { description: "Bad request", schema: ErrorSchema },
    403: { description: "Refused", schema: ErrorSchema },
    409: { description: "Not the live claimed run", schema: ErrorSchema },
    412: { description: "The pod is not enrolled", schema: ErrorSchema },
    424: {
      description:
        "The Control Plane refused the token (`code: GITHUB_MINT_REFUSED`, its own code in `cpCode`)",
      schema: ErrorSchema,
    },
    429: { description: "Too many passes", schema: ErrorSchema },
    500: { description: "Internal error", schema: ErrorSchema },
    502: { description: "The Control Plane failed", schema: ErrorSchema },
    503: { description: "No Control Plane", schema: ErrorSchema },
  };

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/code-pass",
    tags: ["FocusSessions"],
    summary: "Get a code host token for the live claimed run",
    description:
      "Design 2763e190 G2b: a worker run asks for a token of its code host " +
      "(`host`, GitHub today) narrowed to the repositories its person " +
      "allowed agents to push to (`repos` narrows them further; default: " +
      "all of them), with write access to push a branch and open its change " +
      "for review, valid at most one hour. Git signs in over https to " +
      "`host` with `username` and `secret`. Answered " +
      "only for the LIVE CLAIMED run: the process and `epoch` of its " +
      "run-claim. 409 `RUN_SUPERSEDED` for a stale epoch or a replaced run " +
      "(stop, do not push); 409 `RUN_NOT_CLAIMED` / `RUN_NOT_LIVE`; 403 " +
      "`GITHUB_PUSH_NOT_GRANTED` when the person has not allowed agents to " +
      "push, `GITHUB_REPOS_NOT_GRANTED` when none of the asked repositories " +
      "is allowed, `SESSION_NOT_YOURS`; 412 `GITHUB_POD_NOT_ENROLLED`; 424 " +
      "`GITHUB_MINT_REFUSED` with the Control Plane's own `cpCode` when it " +
      "answered a refusal (e.g. `GITHUB_MINT_DISABLED`). The " +
      "secret is never stored or logged by the pod: keep it in memory and " +
      "never print it.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: CodePassBodySchema,
    },
    responses: {
      200: {
        description: "The pass",
        schema: z.object({
          host: z.string(),
          username: z.string(),
          secret: z.string(),
          expiresAt: z.string(),
          repos: z.array(z.string()),
        }),
      },
      ...passResponses,
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/github-pass",
    tags: ["FocusSessions"],
    summary: "Get a GitHub token for the live claimed run (older name)",
    description:
      "The older name of `POST /focus-sessions/{id}/code-pass`, kept for the " +
      "workers already installed: the same pass, checks, refusals and limit, " +
      "with GitHub's words in the ask (`repositories`) and the answer. Use " +
      "`code-pass`.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: GithubPassBodySchema,
    },
    responses: {
      200: {
        description: "The pass",
        schema: z.object({
          token: z.string(),
          expiresAt: z.string(),
          repositories: z.array(z.string()),
          permissions: z.record(z.string(), z.string()),
        }),
      },
      ...passResponses,
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/focus-sessions/:id/answers",
    tags: ["FocusSessions"],
    summary: "Poll the session owner's answers since a cursor",
    description:
      "Answers the owner gave to agent questions and owed slots, " +
      "`answeredAt > since`, oldest first, id-stable. Pass `nextSince` back " +
      "as `since`. For agents the pod cannot wake (Claude Code, claude.ai, " +
      "Raycast).",
    request: {
      params: z.object({ id: z.string().uuid() }),
      query: SessionAnswersQuerySchema,
    },
    responses: {
      200: {
        description: "A page of answers",
        schema: z.object({
          sessionId: z.string(),
          since: z.string().nullable(),
          answers: z.array(z.unknown()),
          nextSince: z.string().nullable(),
          hasMore: z.boolean(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── Handlers ─────────────────────────────────────────────────────────────
  // Static route (/focus-sessions) BEFORE dynamic (/focus-sessions/:id) —
  // Hono is first-match.

  /**
   * GET /focus-sessions?workspaceId=...&projectId=...&status=...&limit=...
   *
   * `workspaceId` and/or `projectId` narrow the list; with neither it is
   * pod-wide under the owner floor (as MCP `synap_list_sessions`). A project
   * lens alone is how the CLI / an agent lists a project's sessions — project
   * sessions often carry NO workspace. `offset` pages past `limit`.
   */
  app.get("/focus-sessions", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }

    // A workspace-bound key is pinned to its workspace (403 on another one),
    // and a bound key that names none reads its own, never the pod.
    const confined = confineWorkspaceOrForbidden(
      c,
      c.req.query("workspaceId") || undefined
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const workspaceIdParam = confined.workspaceId ?? undefined;
    const projectIdParam = c.req.query("projectId") || undefined;
    // Neither lens: pod-wide under the owner floor, as MCP `synap_list_sessions`.
    // Validate the caller is a member of the requested workspace (when one is
    // named) and bind the acting user. Without this the read scoped by a
    // caller-supplied workspaceId ALONE with no userId floor — exposing every
    // member's private sessions in any workspace id an agent key chose to
    // pass (cross-user + cross-workspace).
    const acting = await resolveActingContext(c, {
      workspaceId: workspaceIdParam,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    if (projectIdParam) {
      if (!isUuid(projectIdParam)) {
        return c.json(
          { error: `projectId is not a valid id: ${projectIdParam}` },
          400
        );
      }
      // The ONE project visibility floor (`loadVisibleProject`) — never a
      // second rule. The session floor below still applies; this turns a
      // project the caller cannot see into an honest 404 rather than a calm
      // empty list.
      if (!(await loadVisibleProject(db, projectIdParam, acting.userId))) {
        return c.json(
          { error: `No project ${projectIdParam} you can access` },
          404
        );
      }
    }

    // Opt-in lean rows; the default stays the whole row for every reader.
    const detailRaw = c.req.query("detail") || "full";
    if (!(WORK_GRAPH_HUB_DETAILS as readonly string[]).includes(detailRaw)) {
      return c.json(
        {
          error: `Unknown detail '${detailRaw}'. Valid: ${WORK_GRAPH_HUB_DETAILS.join(", ")}.`,
        },
        400
      );
    }

    const statusRaw = c.req.query("status") ?? "all";
    const limitRaw = parseInt(c.req.query("limit") ?? "20", 10);
    const limit = Number.isFinite(limitRaw)
      ? Math.min(Math.max(limitRaw, 1), 50)
      : 20;
    // Refused, never clamped (as `GET /events`): a page the caller did not
    // ask for, answered as if it were the first, reads as "no more rows".
    const offsetRaw = c.req.query("offset");
    const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      return c.json({ error: "offset must be a non-negative integer" }, 400);
    }
    // ONE status vocabulary (session-statuses.ts) — this door used to carry a
    // hand-mirrored copy that would silently reject any status the schema
    // later learned.
    const validStatuses = [...SESSION_STATUSES, "all"] as const;
    const status = validStatuses.includes(
      statusRaw as (typeof validStatuses)[number]
    )
      ? (statusRaw as (typeof validStatuses)[number])
      : "all";

    // Triage lens, same vocabulary as tRPC `focusSessions.list`. This is the
    // AGENT-facing door (IS + CLI), so the default is `all`: an agent listing
    // sessions is usually looking for the one it just opened, which is exactly
    // the row the human default lens hides. Rows still carry the projection so
    // a human overview riding this door can group Drafted itself.
    const lensRaw = c.req.query("lens") ?? "all";
    const lens: "default" | "triage" | "all" =
      lensRaw === "default" || lensRaw === "triage" ? lensRaw : "all";

    // Population lens, same vocabulary as tRPC `focusSessions.list`, DIFFERENT
    // default — see the OpenAPI note above. No kind named (and no flow or
    // subject asked for) = no automation sessions (decision 90897bca). An
    // empty `kind=` names no kind, as on the graph door.
    const kindParam = c.req.query("kind") || undefined;
    const kindRaw = kindParam ?? "all";
    const kind = (SESSION_KINDS as readonly string[]).includes(kindRaw)
      ? (kindRaw as (typeof SESSION_KINDS)[number])
      : "all";

    // Optional: narrow to the sessions of ONE flow definition.
    const playbookId = c.req.query("playbookId");
    const automationId = c.req.query("automationId");

    // Optional: narrow to sessions ON a thing — "the sessions on this
    // client/person/deal" (the session half of an entity's neighborhood), or
    // on every thing of a kind/role (an intent surface). ONE predicate with
    // the tRPC door (`session-subject.ts`): the subject anchor OR a worker's
    // target link.
    const subjectQuery = await subjectFromQuery(c);
    if ("error" in subjectQuery) {
      return c.json({ error: subjectQuery.error }, subjectQuery.status);
    }
    const { subject } = subjectQuery;

    try {
      // The SAME WHERE clause the tRPC door builds. This door used to hand-write
      // its own copy (status, triage, kind, flow), the twin that could drift.
      // What differs here is only what it passes: the agent-facing `"all"`
      // defaults resolved above. See `session-list-conditions.ts`.
      const conditions = sessionListConditions({
        userId: acting.userId,
        scope: {
          workspaceLens: workspaceIdParam,
          projectLens: projectIdParam,
        },
        status,
        lens,
        kind,
        flow: { playbookId, automationId },
        subject,
        // Asking for automations: a kind, a flow (a playbook's runs can be
        // automation-opened), or a subject (its workers' runs are), as
        // `synap_list_sessions`.
        withoutAutomationSessions:
          kindParam === undefined && !playbookId && !automationId && !subject,
      });

      const rows = await db
        .select()
        .from(focusSessions)
        .where(and(...conditions))
        // `id` breaks ties so two sessions started in the same instant never
        // swap between pages.
        .orderBy(desc(focusSessions.startedAt), desc(focusSessions.id))
        .limit(limit)
        .offset(offset);

      const listed = attachSessionKind(attachTriage(rows));
      return c.json(
        detailRaw === "lean" ? listed.map(toWorkGraphHubNode) : listed
      );
    } catch (err) {
      logger.error({ err }, "focus-sessions.list failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * GET /focus-sessions/graph?workspaceId=&projectId=&windowHours=&kind=&lens=&trackId=&rootSessionId=&playbookId=&subjectEntityId=&query=&detail=
   *
   * The work graph (`buildWorkGraph`); `trackId` narrows it to one goal,
   * `rootSessionId` to one wave (one or the other). STATIC, so it is registered before
   * `/focus-sessions/:id` (Hono is first-match). Unlike the list, neither lens
   * is required: a pod-wide graph is the point. Owner-floored on the acting
   * person: agent doors read no roster (`rosterReadFor`).
   */
  app.get("/focus-sessions/graph", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    // A workspace-bound key is pinned to its workspace (403 on another one),
    // and a bound key that names none reads its own, never the pod.
    const confined = confineWorkspaceOrForbidden(
      c,
      c.req.query("workspaceId") || undefined
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const workspaceIdParam = confined.workspaceId ?? undefined;
    const projectIdParam = c.req.query("projectId") || undefined;
    // Membership check when a workspace is named, and the acting person.
    const acting = await resolveActingContext(c, {
      workspaceId: workspaceIdParam,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    if (projectIdParam) {
      if (!isUuid(projectIdParam)) {
        return c.json(
          { error: `projectId is not a valid id: ${projectIdParam}` },
          400
        );
      }
      // The ONE project visibility floor, as the list: a project the caller
      // cannot see is an honest 404, not a calm empty graph.
      if (!(await loadVisibleProject(db, projectIdParam, acting.userId))) {
        return c.json(
          { error: `No project ${projectIdParam} you can access` },
          404
        );
      }
    }
    const hoursRaw = c.req.query("windowHours");
    const windowHours =
      hoursRaw === undefined ? undefined : Number.parseInt(hoursRaw, 10);
    if (
      windowHours !== undefined &&
      (!Number.isFinite(windowHours) ||
        windowHours < 1 ||
        windowHours > WORK_GRAPH_MAX_WINDOW_HOURS)
    ) {
      return c.json(
        {
          error: `windowHours must be an integer from 1 to ${WORK_GRAPH_MAX_WINDOW_HOURS}`,
        },
        400
      );
    }
    // No `kind` named = the default window (`buildWorkGraph`): every kind
    // but the sessions an automation opened. `kind=all` keeps them.
    const kindParam = c.req.query("kind") || undefined;
    const kindRaw = kindParam ?? "all";
    if (
      !(SESSION_KINDS as readonly string[]).includes(kindRaw) &&
      kindRaw !== "all"
    ) {
      return c.json(
        {
          error: `Unknown kind '${kindRaw}'. Valid: ${SESSION_KINDS.join(", ")}, all.`,
        },
        400
      );
    }
    const kind = kindRaw as (typeof SESSION_KINDS)[number] | "all";
    const lensRaw = c.req.query("lens") ?? "all";
    if (lensRaw !== "default" && lensRaw !== "triage" && lensRaw !== "all") {
      return c.json(
        { error: `Unknown lens '${lensRaw}'. Valid: default, triage, all.` },
        400
      );
    }
    const lens = lensRaw;
    const trackId = c.req.query("trackId") || undefined;
    const rootSessionId = c.req.query("rootSessionId") || undefined;
    if (trackId && rootSessionId) {
      return c.json({ error: "Pass trackId or rootSessionId, not both." }, 400);
    }
    const detailRaw = c.req.query("detail") || "lean";
    if (!(WORK_GRAPH_HUB_DETAILS as readonly string[]).includes(detailRaw)) {
      return c.json(
        {
          error: `Unknown detail '${detailRaw}'. Valid: ${WORK_GRAPH_HUB_DETAILS.join(", ")}.`,
        },
        400
      );
    }
    const detail = detailRaw as WorkGraphHubDetail;
    const playbookId = c.req.query("playbookId") || undefined;
    const subjectEntityId = c.req.query("subjectEntityId") || undefined;
    for (const [name, value] of [
      ["trackId", trackId],
      ["rootSessionId", rootSessionId],
      ["playbookId", playbookId],
      ["subjectEntityId", subjectEntityId],
    ] as const) {
      if (value && !isUuid(value)) {
        return c.json({ error: `${name} is not a valid id: ${value}` }, 400);
      }
    }
    // Absent (or empty) = no narrow; one with no word to match is refused by
    // the service (BAD_REQUEST → 400), never read as "nothing matches".
    const query = c.req.query("query") || undefined;
    if (query && query.length > SESSION_QUERY_MAX_CHARS) {
      return c.json(
        { error: `query is longer than ${SESSION_QUERY_MAX_CHARS} characters` },
        400
      );
    }

    try {
      const graph = await buildWorkGraph({
        userId: acting.userId,
        scope: { workspaceLens: workspaceIdParam, projectLens: projectIdParam },
        windowHours,
        kind: kindParam === undefined ? undefined : kind,
        lens,
        // An agent door reads owner-only, as `GET /focus-sessions` does
        // (decision C v1: `rosterReadFor` is false for every Hub caller).
        roster: false,
        boundWorkspaceId: c.get("keyWorkspaceId") ?? undefined,
        // A pod app reads the sessions its grant covers, the rest withheld
        // and counted (`workGraphReach`); every other caller reads it whole.
        reach: workGraphReach(getRequestGrant()),
        focus: trackId
          ? { trackId }
          : rootSessionId
            ? { rootSessionId }
            : undefined,
        playbookId,
        subjectEntityId,
        query,
      });
      // Lean by default: what a pod app reads of each node
      // (`toWorkGraphHubNode`); `detail=full` sends the whole row.
      return c.json(
        detail === "full"
          ? graph
          : { ...graph, nodes: graph.nodes.map(toWorkGraphHubNode) }
      );
    } catch (err) {
      logger.error({ err }, "focus-sessions.graph failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * GET /focus-sessions/owed — what waits on the caller (a STATIC route:
   * before `/focus-sessions/:id`, Hono is first-match).
   *
   * Thin over `listNeedsYouOwed`, the ONE needs-you owed predicate — never a
   * second one. NOT composed over the list door above: that one is capped at
   * 50 sessions in SQL, while owed slots accumulate on old and closed
   * sessions (`owed-outputs.ts` header). Read-only; owner-only (what YOU
   * owe); a scoped key is bounded by its grant (`sessionReadableWhere`).
   */
  app.get("/focus-sessions/owed", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const workspaceIdParam = c.req.query("workspaceId") || undefined;
    const projectIdParam = c.req.query("projectId") || undefined;
    for (const [name, value] of [
      ["workspaceId", workspaceIdParam],
      ["projectId", projectIdParam],
    ] as const) {
      if (value && !isUuid(value)) {
        return c.json({ error: `${name} is not a valid id: ${value}` }, 400);
      }
    }
    const limitRaw = parseInt(
      c.req.query("limit") ?? String(OWED_DOOR_DEFAULT_LIMIT),
      10
    );
    const limit = Number.isFinite(limitRaw)
      ? Math.min(Math.max(limitRaw, 1), OWED_DOOR_MAX_LIMIT)
      : OWED_DOOR_DEFAULT_LIMIT;

    const acting = await resolveActingContext(c, {
      workspaceId: workspaceIdParam,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    if (
      projectIdParam &&
      !(await loadVisibleProject(db, projectIdParam, acting.userId))
    ) {
      return c.json(
        { error: `No project ${projectIdParam} you can access` },
        404
      );
    }
    const subjectQuery = await subjectFromQuery(c);
    if ("error" in subjectQuery) {
      return c.json({ error: subjectQuery.error }, subjectQuery.status);
    }

    try {
      const slots = await listNeedsYouOwed({
        userId: acting.userId,
        scope: { workspaceLens: workspaceIdParam, projectLens: projectIdParam },
        limit,
        ...(subjectQuery.subject ? { subject: subjectQuery.subject } : {}),
      });
      const agents = await sessionStarterNames(
        acting.userId,
        slots.map((s) => s.sessionId)
      );
      return c.json({
        slots: slots.map((s) => ({
          ...s,
          agentName: agents.get(s.sessionId) ?? null,
        })),
        truncated: slots.length >= limit,
      });
    } catch (err) {
      logger.error({ err }, "focus-sessions.owed failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * GET /focus-sessions/:id?workspaceId=...
   *
   * workspaceId is optional. When provided: membership check + workspace floor
   * (legacy callers). When omitted: owner/user floor only — same as MCP
   * synap_get_session — so project-scoped sessions (workspaceId NULL) resolve.
   *
   * A scoped key reads the row through its grant (`sessionReadableWhere`, the
   * list door's floor). It gets the packet (continuation, outcomes, criteria)
   * only when it reads every subject in it (`sessionPacketReadable`); else
   * the row in the list door's shape, with `packet: {status: "withheld"}`.
   */
  app.get("/focus-sessions/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }

    const id = c.req.param("id");
    // A malformed id (e.g. a display-truncated uuid) must not reach the
    // `eq(focusSessions.id, id)` cast below — postgres throws invalid-uuid-
    // syntax there, which surfaces as a 500 for what is a client typo. Same
    // shape the caller gets for a well-formed-but-missing id: neither
    // discloses whether SOME session exists at that handle.
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const workspaceIdParam = c.req.query("workspaceId");
    // Bind acting user; optional workspace membership when a lens is supplied.
    const acting = await resolveActingContext(c, {
      workspaceId: workspaceIdParam || undefined,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    try {
      const conditions = [
        eq(focusSessions.id, id),
        sessionReadableWhere({ userId: acting.userId }),
      ];
      if (workspaceIdParam) {
        conditions.push(eq(focusSessions.workspaceId, workspaceIdParam));
      }

      const row = await db.query.focusSessions.findFirst({
        where: and(...conditions),
      });

      if (!row) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }

      if (!sessionPacketReadable(getRequestGrant())) {
        // Who has it (`session-holder.ts`) still rides with the row for a key
        // that reads the person's agents: an app shows who holds its run
        // without the packet (Content Studio's edit band).
        const { readSessionHolder } =
          await import("../../../services/focus-sessions/session-holder.js");
        const { projectSessionShape } =
          await import("../../../services/focus-sessions/continuation-packet.js");
        const readsAgents = sessionHolderReadable(getRequestGrant());
        const [holder, shape] = await Promise.all([
          readsAgents
            ? readSessionHolder(row, { userId: acting.userId })
            : undefined,
          // The parts of the packet the grant does read (founder decision
          // D1): parent, children and siblings under the session floor, the
          // PRs the row recorded, and its runners with `agent.read`.
          projectSessionShape(row, {
            userId: acting.userId,
            runners: readsAgents,
            withheldReason:
              "This key does not read the person's agents: who works this session is not shown.",
          }),
        ]);
        return c.json({
          ...attachSessionKind(attachTriage([row]))[0],
          ...(holder ? { holder } : {}),
          ...shape,
          packet: {
            status: "withheld",
            reason:
              "This key does not read everything a session's packet holds (its room, outcomes, links and more): only the session itself, its neighbour sessions, the pull requests it recorded and (with agent.read) its runners are shown.",
          },
        });
      }

      // `?detail=` (C8), the same values as MCP `synap_get_session`:
      // `full` (default) · `lean` (a wake's read) · `deploys` (by `commitSha`)
      // · `brief` (what a fresh conversation starts from, capped).
      const detail = parseSessionReadDetail(c.req.query("detail"));
      if (detail === null) {
        return c.json(
          { error: SESSION_READ_DETAIL_ERROR(c.req.query("detail")) },
          400
        );
      }
      if (detail === "deploys") {
        return c.json(
          await readSessionDeploys(row, {
            userId: acting.userId,
            commitSha: c.req.query("commitSha") || undefined,
          })
        );
      }
      if (detail === "brief") {
        return c.json(await readSessionBrief(row, { userId: acting.userId }));
      }
      if (detail === "lean") {
        const lean = await readLeanSession(row, { userId: acting.userId });
        // The row's long columns (goal, criteria, stages, metadata) are not
        // repeated: `continuation.session` carries the identity a wake needs.
        return c.json({
          id: row.id,
          title: row.title,
          status: row.status,
          kind: attachSessionKind(attachTriage([row]))[0]?.kind,
          workspaceId: row.workspaceId,
          projectId: row.projectId,
          trackId: row.trackId,
          channelId: row.channelId,
          updatedAt: row.updatedAt,
          ...lean,
        });
      }

      // Same projection as tRPC `focusSessions.get` and MCP `synap_get_session`:
      // the continuation packet, which carries the rerun door's own rule.
      const { projectContinuationPacket } =
        await import("../../../services/focus-sessions/continuation-packet.js");
      const { readSessionOutcomesSection } =
        await import("../../../services/focus-sessions/session-outputs.js");
      const { projectSessionRecall } =
        await import("@synap-core/types/focus-sessions");
      const [continuation, outcomes] = await Promise.all([
        projectContinuationPacket(row, {
          database: db,
          userId: acting.userId,
        }),
        // Same section as MCP `synap_get_session`: the session's
        // outcomes projected at read time, or `{status:'unavailable'}` —
        // a failed read is never an empty list. Additive field.
        readSessionOutcomesSection({
          db,
          userId: acting.userId,
          sessionId: row.id,
        }),
      ]);
      return c.json({
        ...attachSessionKind(attachTriage([row]))[0],
        rerun: continuation.rerun,
        // The same field the withheld answer carries: one place to read it.
        holder: continuation.holder,
        continuation,
        outcomes,
        // Same projection as MCP `synap_get_session`: what the pod recalled
        // from the owner's captures when the session started (or why not).
        recall: projectSessionRecall(row.metadata),
        // Same lift as tRPC `focusSessions.get`: normalized criteria, verdict,
        // current evaluation per criterion. Absent when the read failed.
        ...(continuation.evaluation.status === "ok"
          ? {
              criteria: continuation.evaluation.criteria,
              verdict: continuation.evaluation.verdict,
              evaluations: continuation.evaluation.evaluations,
            }
          : {}),
      });
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.get failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /focus-sessions
   * IS creates a session, optionally with correlationId for idempotency.
   * Goes through checkPermissionOrPropose so the governance membrane is honored.
   */
  app.post("/focus-sessions", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }

    const raw = await c.req.json().catch(() => null);
    if (!raw) return c.json({ error: "Invalid JSON in request body" }, 400);

    const parsed = CreateBodySchema.safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((i) =>
          i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message
        )
        .join(", ");
      return c.json({ error: message }, 400);
    }

    const body = parsed.data;

    // Bind the acting identity to the authenticated principal and verify
    // workspace membership — mirrors artifacts.ts POST pattern. For a
    // project-scoped session (no workspaceId) we still bind the user but keep
    // the session's workspace null — we do NOT stamp the membership fallback.
    const acting = await resolveActingContext(c, {
      userId: body.userId,
      workspaceId: body.workspaceId,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId } = acting;
    // Item 3 Part 3: positively pin a bound service key to its workspace. A
    // project-scoped session (no workspaceId) from a bound key still pins.
    // A mismatching bound key throws FORBIDDEN → surface 403, not a blanket 500.
    let workspaceId: string | null;
    try {
      workspaceId =
        getConfinedWorkspace(c, body.workspaceId ? acting.workspaceId : null) ??
        null;
    } catch (err) {
      if ((err as { code?: unknown })?.code === "FORBIDDEN")
        return c.json(
          { error: err instanceof Error ? err.message : "Forbidden" },
          403
        );
      throw err;
    }

    // The SUBJECT floor (an entity the caller cannot see) and the session ROOM
    // floor (a room the caller cannot read) are enforced by
    // `createFocusSession` itself, for every start door; their NOT_FOUND maps
    // to 404 through `httpStatusForTrpcError` below.

    try {
      // Delegate to the shared service (used by both Hub REST and MCP adapter).
      // On the capture path (X-Capture: 1) attribute the write to the seeded
      // Capture agent so focus_session.create auto-approves; otherwise keep the
      // caller's own agent identity (normal governance).
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      // The acting agent, PATCH's resolution (`hubActingAgent`): the IS (an
      // `is_internal` key) names its persona in the body; any other key's own
      // agent wins; a body agent that is not the key's person's, or not the
      // agent the pod signed this IS turn for, is refused (FORBIDDEN → 403
      // through the catch below). The session-first flags below stay keyed
      // on the KEY's agent (`ctxAgentUserId`).
      const resolvedAgentUserId = await hubActingAgent(
        c,
        userId,
        body.agentUserId
      );
      const agentUserId =
        body.agentUserId !== undefined
          ? resolvedAgentUserId
          : await resolveCaptureActorUserId(c, resolvedAgentUserId);
      // The role's act `session.start`, for the person this key acts for: asked
      // at the space and project this door was GIVEN.
      await assertRoleMayInteract(userId, "session.start", {
        workspaceId,
        projectId: body.projectId ?? null,
      });
      const result = await createFocusSession({
        userId,
        workspaceId,
        projectId: body.projectId ?? null,
        trackId: body.trackId ?? null,
        trackStage: body.trackStage ?? null,
        goalCriterionKeys: body.goalCriterionKeys,
        title: body.title ?? null,
        goal: body.goal,
        agentUserId,
        correlationId: body.correlationId,
        channelId: body.channelId ?? null,
        agentIds: body.agentIds,
        ...(body.role !== undefined ? { role: body.role } : {}),
        templateId: body.templateId,
        params: body.params,
        // Session-first defaults are for AI starts only — keyed on the KEY's
        // own agent, not the capture-path remap above: a person's start (or a
        // capture they made) is never re-shaped by a guessed template.
        matchTemplate: !!ctxAgentUserId,
        // Facts bind for an agent's start, as on the MCP door (d01–d03).
        bindOnFacts: !!ctxAgentUserId,
        // The same start offers the MCP door hands back (goals, near sessions,
        // and `homes` for a start that landed in no project) — suggestions
        // only, for an agent's start, so the CLI sees what MCP sees (S5).
        offerStartContext: !!ctxAgentUserId,
        clientKey: ctxAgentUserId ? requestClientKey(ctxAgentUserId) : null,
        // An agent key's NEW session declares what done means (F11,
        // NO_CRITERIA). A person's key and the capture path (X-Capture: 1, a
        // person capturing through a key) are exempt.
        requireCriteria: !!ctxAgentUserId && c.req.header("x-capture") !== "1",
        // An outcome with `verify` says what done means.
        declaredVerify: declaresVerify(body.outcomes),
        ...(body.outcomes && body.outcomes.length > 0
          ? mergeOutcomesForStart({
              outcomes: body.outcomes,
              expectedOutputs: body.expectedOutputs,
              criteria: body.criteria as SessionCriterion[] | undefined,
            })
          : {
              criteria: body.criteria as SessionCriterion[] | undefined,
              expectedOutputs: body.expectedOutputs,
            }),
        subjectEntityId: body.subjectEntityId ?? null,
        parentSessionId: body.parentSessionId ?? null,
        suspendedIntent: body.suspendedIntent ?? null,
        forOutput: body.forOutput ?? null,
        blockedBySessionIds: body.blockedBySessionIds ?? [],
        targets: body.targets,
        forceCreate: body.forceCreate,
        ...(body.draft === true ? { draft: true } : {}),
      });

      if (result.status === "deduped") {
        // The EXISTING session, flagged — never silent. The row's own `status`
        // is its lifecycle, so reuse rides as `deduped: true`.
        return c.json({
          ...result.session,
          deduped: true,
          ...(result.goalCriteria ? { goalCriteria: result.goalCriteria } : {}),
          ...(result.candidates.length > 0
            ? { dedupCandidates: result.candidates }
            : {}),
        });
      }

      if (result.status === "proposed") {
        return jsonGoverned(c, {
          status: "proposed",
          message: result.message,
          proposalId: result.proposalId,
          summary: result.summary,
          reviewPath: result.reviewPath,
          reviewUrl: result.reviewUrl,
          // Join gate that KEPT the start: replayed once the join is approved.
          ...(result.deferred ? { deferred: true, ref: result.ref } : {}),
          ...(result.roomNote ? { roomNote: result.roomNote } : {}),
          ...(result.goalCriteria ? { goalCriteria: result.goalCriteria } : {}),
          session: null,
        });
      }

      return c.json({
        ...result.session,
        ...(result.roomNote ? { roomNote: result.roomNote } : {}),
        ...(result.candidates ? { dedupCandidates: result.candidates } : {}),
        ...(result.blockGuidelines
          ? { blockGuidelines: result.blockGuidelines }
          : {}),
        // Edge outcomes, only when asked for — a failed edge is reported here.
        ...(result.parentLink ? { parentLink: result.parentLink } : {}),
        ...(result.blockerLinks ? { blockerLinks: result.blockerLinks } : {}),
        // The pod's playbooks ranked against this session's words (suggestions
        // only — nothing applied), and the auto-opened session adopted.
        ...(result.playbooks ? { playbooks: result.playbooks } : {}),
        // Start offers (goals, near sessions, homes): suggestions, nothing applied.
        ...(result.offers ? { offers: result.offers } : {}),
        // The goal's open criteria, when the session carries none of them.
        ...(result.goalCriteria ? { goalCriteria: result.goalCriteria } : {}),
        ...(result.adopted ? { adopted: true } : {}),
        ...(result.targets ? { targets: result.targets } : {}),
        // The agents this start handed the session to, one decision each, as
        // PATCH says them: `proposed` (NOT on the roster until a person
        // approves; its proposalId and reviewUrl), `denied` (its reason),
        // `granted`. Dropping them hid a held or refused hand-off.
        ...(result.handOffs ? { handOffs: result.handOffs } : {}),
        // What the start did not keep as sent: said back, never silent.
        ...(result.warnings ? { warnings: result.warnings } : {}),
        // Bind on facts (an agent's start): the one line saying which
        // playbook the pod bound and why, or why none.
        ...(result.binding ? { binding: result.binding } : {}),
        // Born into a stage that moves the subject: what the move did.
        ...(result.subjectMove ? { subjectMove: result.subjectMove } : {}),
      });
    } catch (err) {
      // An agent's start that declares no criterion: a refusal, not a fault.
      // Its status comes from the one REST error door (BAD_REQUEST); only
      // the body carries the refusal shape. No status literal in this catch:
      // rest-error-mapping-one-door scans it for one.
      const reasonCode = (err as { reasonCode?: unknown })?.reasonCode;
      if (reasonCode === "NO_CRITERIA") {
        return c.json(
          {
            status: "refused",
            reasonCode,
            error: err instanceof Error ? err.message : String(err),
          },
          httpStatusForTrpcError(err)
        );
      }
      logger.error({ err }, "focus-sessions.create failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * PATCH /focus-sessions/:id
   * IS updates progress / status / correlationId.
   *
   * Write-gate pattern (mirrors artifacts.ts PATCH):
   *   1. Load the row by id alone (never trust a caller-supplied workspaceId for scoping).
   *   2. Authorize against the LOADED ROW via resolveRowActingContext: workspace
   *      membership, or the owner floor for a pod-personal row.
   *   3. Gate through checkPermissionOrPropose — the membrane decides approve vs propose.
   *   4. Execute the raw DB update only after gate approval.
   */
  app.patch("/focus-sessions/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }

    const id = c.req.param("id");
    // Same malformed-id-as-500 trap as GET /focus-sessions/:id — refuse before
    // the uuid cast, not after postgres throws.
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const raw = await c.req.json().catch(() => null);
    if (!raw) return c.json({ error: "Invalid JSON in request body" }, 400);

    const unsupported = unsupportedUpdateFieldError(raw);
    if (unsupported) return c.json({ error: unsupported }, 400);

    const parsed = UpdateBodySchema.safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((i) =>
          i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message
        )
        .join(", ");
      return c.json({ error: message }, 400);
    }

    // workspaceId from the body is accepted for back-compat but NOT used for scoping.

    const { workspaceId: _ignored, ...patch } = parsed.data;
    // Server-owned keys (a connect intent, governance, the bound client…) are
    // never the caller's to write: dropped here, before the gate data and the
    // write both see the bag.
    if (patch.metadata !== undefined) {
      const kept = withoutServerOwnedSessionMetadata(patch.metadata);
      patch.metadata = Object.keys(kept).length > 0 ? kept : undefined;
    }

    try {
      // Step 1: load by id + OWNER — workspaceId comes from the ROW, not the
      // body. The owner floor every other session door applies (GET, cancel,
      // the MCP `updateFocusSession`): another person's session and a missing
      // one answer the SAME 404. Workspace membership alone never made a
      // member the writer of someone else's session.
      const floorUserId = c.get("userId") as string | undefined;
      const existing = floorUserId
        ? await db.query.focusSessions.findFirst({
            where: and(
              eq(focusSessions.id, id),
              eq(focusSessions.userId, floorUserId)
            ),
          })
        : undefined;

      if (!existing) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }

      // Step 2: membership in the row's workspace; a pod-personal row
      // (workspaceId null since Phase 4) is floored on its owner instead.
      const acting = await resolveRowActingContext(c, existing, {
        notFound: `Focus session ${id} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const { userId, workspaceId } = acting;

      // R8 — a closed run stays closed: never moved back to an open status.
      // 409: the session's state, not the caller's rights, refuses it.
      const reopening = closedRunRefusal(existing.status, patch.status);
      if (reopening) return c.json({ error: reopening }, 409);
      // A stale move: the caller decided on a status the session left.
      if (patch.expectedStatus && patch.expectedStatus !== existing.status) {
        return c.json(
          lifecycleConflictOf(
            new LifecycleConflictError(patch.expectedStatus, existing.status)
          ),
          409
        );
      }

      // A fact outcome's owner/ask/blocker is not kept: said, never silent.
      const outcomeWarnings = factOutcomeWarnings(patch.outcomes);
      // `outcomes` → the same two fields, UPSERTED by key onto the
      // loaded row (or onto the wholesale lists this same PATCH sent). From
      // here on the patch is an ordinary `expectedOutputs` / `criteria` write:
      // the authority floor, the membrane and the merge all see it.
      if (patch.outcomes && patch.outcomes.length > 0) {
        const upserted = upsertOutcomes(
          {
            expectedOutputs:
              patch.expectedOutputs ??
              (Array.isArray(existing.expectedOutputs)
                ? (existing.expectedOutputs as ExpectedOutput[])
                : []),
            criteria:
              (patch.criteria as SessionCriterion[] | undefined) ??
              readCriteria(existing.criteria),
          },
          patch.outcomes
        );
        patch.expectedOutputs = upserted.expectedOutputs;
        patch.criteria = upserted.criteria as typeof patch.criteria;
      }
      delete patch.outcomes;
      // The goal's criteria it now works on join the same list. A bad key or a
      // session in no goal throws the refusal (400).
      let goalNotes: string[] = [];
      let closeWarnings: string[] = [];
      // Filed into a goal by an agent, naming none of its criteria: told below.
      const adoptedInto = patch.goalCriterionKeys?.length
        ? null
        : (patch.trackId ?? null);
      if (patch.goalCriterionKeys?.length) {
        const named = await criteriaWithGoalKeys({
          session: existing,
          patch,
          userId,
        });
        patch.criteria = named.criteria as typeof patch.criteria;
        goalNotes = named.notes;
      }
      delete patch.goalCriterionKeys;
      // Criteria ride on only when they DIFFER from the stored list — the
      // rule `updateFocusSession` applies (`criteriaDiffer`): an outcome-only
      // PATCH re-sends the merged list unchanged, and an AI write carrying
      // criteria is proposed as a CRITERIA_CHANGE. An unchanged list is also
      // never written, so it cannot overwrite a change approved meanwhile.
      if (
        patch.criteria !== undefined &&
        !criteriaDiffer(existing.criteria, patch.criteria as SessionCriterion[])
      ) {
        delete patch.criteria;
      }
      // The same merge re-sends the whole stored deliverables list: an echo of
      // it writes nothing, and must not make a criteria-only PATCH more.
      if (
        patch.expectedOutputs !== undefined &&
        isDeepStrictEqual(patch.expectedOutputs, existing.expectedOutputs)
      ) {
        delete patch.expectedOutputs;
      }

      // Step 2a: AUTHORITY FLOOR on the slots, before the membrane: the same
      // `fileableExpectedOutputs` as `updateFocusSession`.
      if (patch.expectedOutputs !== undefined) {
        const fileable = fileableExpectedOutputs(
          Array.isArray(existing.expectedOutputs)
            ? (existing.expectedOutputs as ExpectedOutput[])
            : [],
          patch.expectedOutputs
        );
        if (!fileable.ok) return c.json({ error: fileable.reason }, 400);
        patch.expectedOutputs =
          fileable.expectedOutputs as typeof patch.expectedOutputs;
      }

      // Step 2b: VISIBILITY FLOOR on the subject anchor, before the membrane
      // for the same reason the output-ref floor sits there: an entity the
      // caller cannot see must be refused to the caller who wrote it, not
      // laundered into a proposal that explodes on the human at approval time.
      // ONE door — `isOutputRefVisible`, the same predicate the output doors
      // apply. `null` clears and names nothing, so it skips.
      if (patch.subjectEntityId) {
        const { isOutputRefVisible } =
          await import("../../../services/focus-sessions/assert-output-ref-visible.js");
        const visible = await isOutputRefVisible({
          userId,
          kind: "entity",
          refId: patch.subjectEntityId,
        });
        if (!visible) {
          return c.json(
            { error: `No entity ${patch.subjectEntityId} you can access` },
            404
          );
        }
      }
      // Same floor as `createFocusSession` (and the tRPC update): a room the
      // caller cannot read is refused, never pointed at. Kept HERE because this
      // PATCH writes the row itself — no service door sits under it.
      if (
        patch.channelId &&
        !(await canUserSeeChannel(db, patch.channelId, userId))
      ) {
        return c.json(
          { error: `No channel ${patch.channelId} you can access` },
          404
        );
      }
      // A session's room is its own (`session-room.ts`). Only a CHANGE is
      // judged: a session already there keeps working.
      if (patch.channelId && patch.channelId !== existing.channelId) {
        const objectRoom = await objectRoomOf(db, patch.channelId);
        if (objectRoom) {
          return c.json({ error: roomRefusal(objectRoom) }, 400);
        }
      }

      // Step 2b': the TARGETS, the ONE floor (`checkSessionTargets`) before the
      // membrane: visible entities, a session in flight this PATCH does not end.
      const sessionTargets =
        await import("../../../services/focus-sessions/session-targets.js");
      const targets = sessionTargets.normalizeSessionTargets(patch.targets);
      patch.targets = targets.length > 0 ? targets : undefined;
      if (targets.length > 0) {
        const refusal = await sessionTargets.checkSessionTargets({
          userId,
          targets,
          sessionStatus: existing.status,
          closing: isTerminalSessionStatus(patch.status),
        });
        if (refusal) {
          return c.json(
            { error: refusal.message },
            refusal.code === "NOT_FOUND" ? 404 : 400
          );
        }
      }

      // Step 2c: TRACK FILING, resolved before the membrane (a refusal is the
      // caller's 400/404, never a proposal that explodes at approval).
      const trackFilingModule =
        await import("../../../services/tracks/session-track-filing.js");
      let trackFiling = trackFilingModule.hasTrackFilingPatch(patch)
        ? await trackFilingModule.resolveSessionTrackFiling({
            session: existing,
            patch: { trackId: patch.trackId, trackStage: patch.trackStage },
            actor: { userId },
          })
        : undefined;

      // Step 3: governance membrane. The write is governed as the KEY's agent —
      // `hubActingAgent` (`actingAgentUserId`, the ONE resolution the hub tRPC
      // routers use, with the same `is_internal` carve-out as `getCaller`: the
      // IS names the persona it runs in the body, and a pod-signed IS turn
      // only the agent the pod signed for it). A body `agentUserId` is honoured only for
      // a key that is not itself an agent, and only for an agent of the key's
      // person; anyone else's agent is refused (FORBIDDEN → 403). With no body
      // agent, the capture path (X-Capture: 1) attributes the write to the
      // seeded Capture agent so focus_session.update auto-approves.
      const resolvedAgentUserId = await hubActingAgent(
        c,
        userId,
        patch.agentUserId
      );
      const agentUserId =
        patch.agentUserId !== undefined
          ? resolvedAgentUserId
          : await resolveCaptureActorUserId(c, resolvedAgentUserId);
      // A PERMISSION QUESTION WITH NO REQUEST is refused to the agent that
      // wrote it (`bare-permission-ask.ts`), before the membrane.
      let permissionRequestId: string | undefined;
      let keepOwnCard: ReadonlySet<string> | undefined;
      if (agentUserId && patch.expectedOutputs !== undefined) {
        const stored = Array.isArray(existing.expectedOutputs)
          ? (existing.expectedOutputs as ExpectedOutput[])
          : [];
        const permissionAsk = await barePermissionAskRefusal({
          sessionId: id,
          before: stored,
          after: mergeExpectedOutputs(stored, patch.expectedOutputs, {
            keepUnlisted: true,
          }),
        });
        if (permissionAsk.refusal) {
          return c.json({ error: permissionAsk.refusal }, 400);
        }
        permissionRequestId = permissionAsk.requestId;
        keepOwnCard = permissionAsk.keepOwnCard;
      }
      const goalCriteriaOfAdoption = async (
        pending: boolean
      ): Promise<{ goalCriteria?: string }> => {
        if (!agentUserId || !adoptedInto) return {};
        // Said beside a filing already decided: a failed read never fails it.
        try {
          const line = await adoptedGoalCriteriaLine({
            trackId: adoptedInto,
            userId,
            sessionCriteria: existing.criteria,
            pending,
          });
          return line ? { goalCriteria: line } : {};
        } catch (err) {
          logger.warn({ err, id }, "the goal's open criteria were not read");
          return {};
        }
      };

      // W4: what a pause waits on, and when it happened — refused up front.
      const moveRefusal = sessionMoveRefusal(
        existing.status,
        patch,
        agentUserId
      );
      if (moveRefusal) return c.json({ error: moveRefusal }, 400);

      // ONE CARD PER QUESTION (`dedupeOpenQuestions`, the MCP door's rule in
      // `applyOutputMutations`): an AGENT handing the person a slot that asks
      // what an open card of this session already asks makes no second card;
      // the reply names the card they have. Before the membrane, so a
      // proposal never carries the twin either. A pod-run agent's turn calls
      // with the AI service's internal key, which names no acting agent here
      // (`hubActingAgent` above): it is an agent's write all the same — the
      // live twin (session cf60123c) was filed exactly that way (`update_run`).
      let deduped: DedupedQuestion[] = [];
      if (
        (agentUserId || c.get("keyType") === "is_internal") &&
        patch.expectedOutputs !== undefined
      ) {
        const d = dedupeOpenQuestions(
          Array.isArray(existing.expectedOutputs)
            ? (existing.expectedOutputs as ExpectedOutput[])
            : [],
          patch.expectedOutputs as ExpectedOutput[]
        );
        patch.expectedOutputs = d.incoming as typeof patch.expectedOutputs;
        deduped = d.deduped;
        outcomeWarnings.push(...deduped.map(dedupedQuestionWarning));
      }

      // Step 3a: STAGE GATE FLOOR — the MCP door's (`updateFocusSession`). An
      // agent cannot resume a gate-held session, advance it while held, or
      // jump over a gated stage; the gate's approval is the door. 409: the
      // session's state, not the caller's rights, is what refuses it.
      if (
        agentUserId &&
        (patch.status !== undefined || patch.currentStage !== undefined)
      ) {
        const refusal = await refuseAgentGateBypass({
          session: existing,
          toStatus: patch.status,
          toStage: patch.currentStage,
        });
        if (refusal) return c.json({ error: refusal }, 409);
      }

      // Step 3b: DECLARED STAGES ONLY — the advance door's rule
      // (`stage-declared.ts`), asked after the gate floor (its 409 names the
      // approval) and before this door's own multi-field UPDATE: a key the session's process does not declare is refused.
      if (patch.currentStage !== undefined) {
        const undeclared = await refuseUndeclaredStage(
          existing,
          patch.currentStage
        );
        if (undeclared) return c.json({ error: undeclared.reason }, 400);
      }

      // Step 2d: AGENT HAND-OFF — an agent putting ANOTHER agent on the roster
      // (`addAgentId`, or a NEW id inside a wholesale `agentIds`) is its own
      // governed write, one decision per agent (`agent-hand-off.ts`). Decided
      // BEFORE the update membrane, so an auto-approved update cannot carry it.
      // A held (proposed) agent is dropped from this patch — approval attaches
      // it; when nothing else was asked for, the proposal IS the answer.
      const handOffs: AgentHandOffDecision[] = [];
      // THE ROLE the added agent wears (`hand-role.ts`), checked first.
      let handRole: HandedRole | null = null;
      if (patch.role !== undefined) {
        if (patch.addAgentId === undefined) {
          return c.json({ error: ROLE_WITHOUT_HAND_SENTENCE }, 400);
        }
        const r = await resolveHandRole(userId, patch.role);
        if (!r.ok) return c.json({ error: r.message, code: r.code }, 400);
        handRole = r.role;
      }
      if (patch.removeAs !== undefined && patch.removeAgentId === undefined) {
        return c.json({ error: REMOVE_AS_WITHOUT_REMOVAL_SENTENCE }, 400);
      }
      // An AGENT's wholesale roster never takes ANOTHER agent off ungated
      // (the #1761 rule): one plain swap becomes the reassign below (ONE
      // hand-off proposal carrying the removal, never auto-granted); any
      // other list that leaves an agent out is refused, nothing written.
      if (agentUserId && patch.agentIds !== undefined) {
        const wholesale = agentWholesaleRoster(
          agentUserId,
          Array.isArray(existing.agentIds) ? existing.agentIds : [],
          patch.agentIds
        );
        if (wholesale.kind === "refuse") {
          return c.json({ error: WHOLESALE_DROP_SENTENCE }, 400);
        }
        if (wholesale.kind === "swap") {
          if (
            patch.addAgentId !== undefined ||
            patch.removeAgentId !== undefined
          ) {
            return c.json({ error: WHOLESALE_DROP_SENTENCE }, 400);
          }
          delete patch.agentIds;
          patch.addAgentId = wholesale.addAgentId;
          patch.removeAgentId = wholesale.removeAgentId;
        }
      }
      // An agent's REASSIGN (hands the session to one agent, takes ANOTHER
      // off in the same act): ONE hand-off proposal carrying both halves,
      // never auto-granted (`replacesAgentId`).
      const replaces =
        agentUserId && patch.addAgentId !== undefined
          ? reassignReplaces(agentUserId, patch.addAgentId, patch)
          : undefined;
      if (!agentUserId && patch.addAgentId !== undefined) {
        // A PERSON's own add: no governance, but THE route's refusal for the
        // session (`sessionHandOffRefusal`, the MCP and tRPC doors' rule).
        const refused = await sessionHandOffRefusal({
          ownerId: userId,
          sessionId: id,
          agentId: patch.addAgentId.trim(),
        });
        if (refused) return c.json({ error: refused.line }, 400);
      }
      if (agentUserId) {
        const roster = Array.isArray(existing.agentIds)
          ? existing.agentIds
          : [];
        const added = handedOffAgentIds(agentUserId, [
          ...(patch.agentIds ?? []).filter((a) => !roster.includes(a.trim())),
          ...(patch.addAgentId !== undefined ? [patch.addAgentId] : []),
        ]);
        for (const agentId of added) {
          const decision = await gateAgentHandOff({
            userId,
            agentUserId,
            workspaceId: existing.workspaceId,
            sessionId: id,
            goal: existing.goal,
            title: existing.title,
            agentId,
            reasoning: patch.reasoning,
            ...(handRole && agentId === patch.addAgentId?.trim()
              ? { handedRole: handRole }
              : {}),
            ...(replaces && agentId === patch.addAgentId?.trim()
              ? { replacesAgentId: replaces }
              : {}),
          });
          if (decision.status === "denied") {
            return c.json({ error: decision.reason }, 403);
          }
          handOffs.push(decision);
        }
        const proposed = handOffs.filter(
          (d): d is Extract<AgentHandOffDecision, { status: "proposed" }> =>
            d.status === "proposed"
        );
        const held = proposed.map((d) => d.agentId);
        if (held.length > 0) {
          if (patch.agentIds !== undefined) {
            patch.agentIds = patch.agentIds.filter(
              (a) => !held.includes(a.trim())
            );
          }
          if (
            patch.addAgentId !== undefined &&
            held.includes(patch.addAgentId.trim())
          ) {
            delete patch.addAgentId;
            delete patch.role;
            // The removal rides the hand-off's proposal: never a second one.
            if (replaces) {
              delete patch.removeAgentId;
              delete patch.removeAs;
            }
          }
          if (!patchAsksForMore(patch, roster)) {
            const first = proposed[0]!;
            return jsonGoverned(c, {
              status: "proposed",
              message: proposedMessageFor(
                first.proposalType,
                "Handing this session to another agent was proposed for review"
              ),
              proposalId: first.proposalId,
              summary: first.summary,
              reviewPath: first.reviewPath,
              reviewUrl: first.reviewUrl,
              handOffs,
              session: null,
            });
          }
        }
      }

      // Step 2d': ROSTER REMOVAL — one agent off the roster (`removeAgentId`),
      // decided and applied here as its own act (the MCP door's rule,
      // `updateFocusSession`): a person, or an agent removing ITSELF (a worker
      // refusing the session), at once; an agent removing ANOTHER agent asks
      // its own door. Nothing else asked ⇒ its outcome answers.
      let removal: AgentHandOffDecision | undefined;
      // A PERSON's REASSIGN (an add and a removal of another agent in one
      // patch) is not applied here: both halves land together, in the
      // transaction that writes the rest of the patch (`reassignSessionAgent`
      // below), so a refused or conflicting rest leaves the roster as it was
      // and the room silent. The MCP door's rule.
      const personReassign =
        !agentUserId &&
        patch.addAgentId !== undefined &&
        patch.removeAgentId !== undefined &&
        patch.removeAgentId.trim() !== patch.addAgentId.trim();
      if (patch.removeAgentId !== undefined && !personReassign) {
        // The one removal path (`removeSessionAgent`), the MCP door's own.
        const removed = await removeSessionAgent({
          userId,
          agentUserId,
          session: existing,
          agentId: patch.removeAgentId,
          reasoning: patch.reasoning,
          ...(patch.removeAs ? { removeAs: patch.removeAs } : {}),
          // An agent this same act puts on the session (still in the patch:
          // a person's, or a granted hand-off): the removal is a reassign.
          ...(patch.addAgentId !== undefined
            ? { handedToAgentId: patch.addAgentId }
            : {}),
        });
        delete patch.removeAgentId;
        delete patch.removeAs;
        removal = removed.removal;
        const roster = removed.agentIds;
        if (removal?.status === "denied") {
          return c.json({ error: removal.reason }, 403);
        }
        if (!patchAsksForMore(patch, roster)) {
          if (removal?.status === "proposed") {
            return jsonGoverned(c, {
              status: "proposed",
              message: proposedMessageFor(
                removal.proposalType,
                "Taking an agent off this session was proposed for review"
              ),
              proposalId: removal.proposalId,
              summary: removal.summary,
              reviewPath: removal.reviewPath,
              reviewUrl: removal.reviewUrl,
              removal,
              ...(handOffs.length > 0 ? { handOffs } : {}),
              session: null,
            });
          }
          return c.json({
            ...existing,
            agentIds: roster,
            ...(removal ? { removal } : {}),
            ...(handOffs.length > 0 ? { handOffs } : {}),
          });
        }
      }

      // Step 2e: FILING — an agent's track filing is its OWN forced proposal
      // (`session-filing-gate.ts`, the MCP door's rule), so the rest of the
      // patch is not held with it. Proposed ⇒ dropped from this patch
      // (approval applies it); nothing else asked ⇒ the proposal IS the answer.
      let filing: SessionFilingDecision | undefined;
      if (agentUserId && trackFiling) {
        filing = await gateSessionFiling({
          userId,
          agentUserId,
          workspaceId: existing.workspaceId,
          session: existing,
          filing: { trackFiling },
          reasoning: patch.reasoning,
        });
        if (filing.status === "denied") {
          return c.json({ error: filing.reason }, 403);
        }
        if (filing.status === "proposed") {
          delete patch.trackId;
          delete patch.trackStage;
          trackFiling = undefined;
          const roster = Array.isArray(existing.agentIds)
            ? existing.agentIds
            : [];
          if (!patchAsksForMore(patch, roster)) {
            return jsonGoverned(c, {
              status: "proposed",
              message: proposedMessageFor(
                filing.proposalType,
                "Filing this session was proposed for review"
              ),
              proposalId: filing.proposalId,
              summary: filing.summary,
              reviewPath: filing.reviewPath,
              reviewUrl: filing.reviewUrl,
              ...(await goalCriteriaOfAdoption(true)),
              ...(handOffs.length > 0 ? { handOffs } : {}),
              session: null,
            });
          }
        }
      }

      // C6: a criteria change that is the agent's OWN to make applies
      // directly: the SAME predicate `updateFocusSession` asks, read from the
      // loaded row (a body `metadata` never reaches it: its server-owned keys
      // were dropped above). It holds only for a patch an Undo can restore.
      const nextCriteria = patch.criteria as SessionCriterion[] | undefined;
      const ownSessionCriteria =
        !!agentUserId &&
        nextCriteria !== undefined &&
        (await isOwnSessionCriteriaChange({
          session: existing,
          next: nextCriteria,
          agentUserId,
          patch,
        }));

      // Gate data: every field being patched so focus_session/update can
      // materialize on approve. The goal rides ONLY when it changes; the session
      // is named by the display-only `sessionName` (`session-update-goal.ts`).
      const perm = await checkPermissionOrPropose({
        userId,
        agentUserId,
        workspaceId,
        // The key's grant: a project-only session counts in its project's
        // spaces (`session-counted-spaces.ts`); governance stays at its home.
        grantWorkspaceId: await sessionGrantWorkspaceId(existing, {
          subjectType: "focus_session",
          action: "update",
          data: { id },
          ...(trackFiling ? { filesIntoProject: true } : {}),
        }),
        // A person's goal filing rides this patch and files the session into
        // the goal's project: checked where it lives now with no project (the
        // filing rule, `grant-write-check.ts`).
        ...(trackFiling ? { grantFilesIntoProject: true } : {}),
        subjectType: "focus_session",
        action: "update",
        source: "intelligence",
        reasoning: patch.reasoning,
        // This door stamps no Undo on its receipt, so nothing reads the row:
        // an auto-approved update's receipt is an event on the session's spine
        // (`session-bookkeeping-receipt.ts`, plan 527996fa 0.7). The one
        // exception: an own criteria change keeps its proposals receipt,
        // stamped with its Undo below.
        ...(ownSessionCriteria ? {} : { sessionReceipt: "activity" as const }),
        ...(ownSessionCriteria ? { ownSessionCriteria: true } : {}),
        // An agent letting a playbook go is the person's call: proposed.
        ...(agentUserId && patch.followPlaybookId === null
          ? { forcePropose: true }
          : {}),
        data: {
          id,
          ...sessionGoalPayload(existing, patch.goal),
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          // Replayed with the move (the approval keeps them).
          ...(patch.expectedStatus
            ? { expectedStatus: patch.expectedStatus }
            : {}),
          ...(patch.hold ? { hold: patch.hold } : {}),
          ...(patch.occurredAt ? { occurredAt: patch.occurredAt } : {}),
          ...(patch.progress !== undefined ? { progress: patch.progress } : {}),
          ...(patch.channelId !== undefined
            ? { channelId: patch.channelId }
            : {}),
          ...(patch.correlationId !== undefined
            ? { correlationId: patch.correlationId }
            : {}),
          ...(patch.agentIds !== undefined ? { agentIds: patch.agentIds } : {}),
          // Carried so the PROPOSED path is not a silent no-op — the
          // `focus_session/update` executor re-applies it on approval.
          ...(patch.addAgentId !== undefined
            ? { addAgentId: patch.addAgentId }
            : {}),
          ...(patch.addAgentId !== undefined && handRole
            ? { handedRole: handRole }
            : {}),
          // The caller's list AS SENT. An agent's list is add-or-update (C6):
          // the executor re-applies that upsert against the row as it is at
          // approval, and the review shows the list as it would land then
          // (`session-before.ts`). Never a frozen copy of the stored slots —
          // their server stamps go stale and refuse the approval, and a slot
          // deleted meanwhile came back (FB1020 w2 review M5).
          ...(patch.expectedOutputs !== undefined
            ? { expectedOutputs: patch.expectedOutputs }
            : {}),
          ...(patch.verificationReport !== undefined
            ? { verificationReport: patch.verificationReport }
            : {}),
          ...(patch.currentStage !== undefined
            ? { currentStage: patch.currentStage }
            : {}),
          ...(patch.metadata !== undefined ? { metadata: patch.metadata } : {}),
          ...(patch.subjectEntityId !== undefined
            ? { subjectEntityId: patch.subjectEntityId }
            : {}),
          // Same reason: the executor writes them on approval.
          ...(patch.targets ? { targets: patch.targets } : {}),
          ...(patch.criteria !== undefined ? { criteria: patch.criteria } : {}),
          // Carried so the PROPOSED path is not a silent no-op — the
          // `focus_session/update` executor re-applies the follow on approval.
          // `null` is the RELEASE, hence the `!== undefined` test.
          ...(patch.followPlaybookId !== undefined
            ? { followPlaybookId: patch.followPlaybookId }
            : {}),
          ...(patch.followStageKey !== undefined
            ? { followStageKey: patch.followStageKey }
            : {}),
          // Same reason as `followPlaybookId` above: without this the answers
          // would land on the direct path and vanish on the approved one.
          ...(patch.params !== undefined ? { params: patch.params } : {}),
          // A PERSON's track filing (an agent's took its own door above).
          ...sessionFilingFields({ trackFiling }),
        },
      });

      if ("denied" in perm && perm.denied) {
        return c.json({ error: perm.reason }, 403);
      }
      if ("proposalId" in perm) {
        return jsonGoverned(c, {
          status: "proposed",
          message: proposedMessageFor(
            perm.proposalType,
            "Focus session update proposed for review"
          ),
          proposalId: perm.proposalId,
          summary: perm.summary,
          reasoning: perm.reasoning,
          reviewPath: perm.reviewPath,
          reviewUrl: perm.reviewUrl,
          ...(filing ? { filing } : {}),
          ...(outcomeWarnings.length + goalNotes.length > 0
            ? { warnings: [...outcomeWarnings, ...goalNotes] }
            : {}),
          ...(await goalCriteriaOfAdoption(true)),
          ...(deduped.length > 0 ? { deduped } : {}),
          session: null,
        });
      }

      // Step 4a: a TERMINAL status funnels through the ONE close door first
      // (pack + run close + ephemeral expiry + close event). This PATCH used to
      // stamp `closed` directly — the "known dual path" — and a `cancelled`
      // write skipped every close side-effect.
      if (
        isTerminalSessionStatus(patch.status) &&
        !isTerminalSessionStatus(existing.status)
      ) {
        try {
          const closed = await completeFocusSession({
            sessionId: id,
            userId,
            agentUserId,
            terminalStatus: patch.status,
          });
          if (!closed) {
            return c.json({ error: `Focus session ${id} not found` }, 404);
          }
          // What the close says (a goal's criterion that did not pass).
          closeWarnings = closed.warnings;
        } catch (err) {
          // The same refusal `/complete` answers: the agent is handed the list.
          if (isOpenQuestionsAtCloseError(err)) {
            return c.json(openQuestionsRefusal(err), 409);
          }
          // Required work still open: the same body as `/complete`, whose
          // `reason` is the way to close anyway (the sentence says so).
          if (isNotDoneAtCloseError(err)) {
            return c.json(notDoneRefusal(err), 409);
          }
          const code = (err as { code?: string }).code;
          const message = err instanceof Error ? err.message : String(err);
          return c.json({ error: message }, code === "FORBIDDEN" ? 403 : 409);
        }
        // The row is now terminal; apply the rest of the patch below.
        delete (patch as { status?: string }).status;
      }

      // Step 4: execute the update.
      const set: Partial<typeof focusSessions.$inferInsert> = {
        updatedAt: new Date(),
      };

      if (patch.status !== undefined) set.status = patch.status;
      if (patch.progress !== undefined) set.progress = patch.progress;
      if (patch.channelId !== undefined) set.channelId = patch.channelId;
      if (patch.correlationId !== undefined)
        set.correlationId = patch.correlationId;
      if (patch.goal !== undefined) set.goal = patch.goal;
      if (patch.title !== undefined)
        set.title = normalizeSessionTitle(patch.title);
      if (patch.agentIds !== undefined) set.agentIds = patch.agentIds;
      // Merge, never assign — the SAME merge the tRPC and MCP doors use, so a
      // caller that echoes back only the fields it knows about cannot erase a
      // delegation, a reviewer's return note, or an approval's lineage.
      // An AGENT's list adds and updates, never deletes (C6) — the same mode
      // the MCP door and the approval executor apply.
      // Then the ONE ask stamp every door runs: who handed a slot to the
      // person, kept when its ask is re-posed, and no commitment lowered.
      if (patch.expectedOutputs !== undefined) {
        const stored =
          (existing.expectedOutputs as typeof patch.expectedOutputs) ?? [];
        set.expectedOutputs = fileAskList(
          stored,
          mergeExpectedOutputs(stored, patch.expectedOutputs, {
            keepUnlisted: !!agentUserId,
          }),
          {
            door: "hub_patch",
            provenance: { askedBy: agentUserId ?? null },
            ...(permissionRequestId
              ? {
                  context: {
                    now: new Date(),
                    openAccessRequestId: permissionRequestId,
                    keepOwnCard,
                  },
                }
              : {}),
          }
        );
      }
      // Shallow-merge, exactly like the `metadata` bag below — `verificationReport`
      // is the SAME shape of thing: an open JSONB bag written by SEVERAL
      // independent producers at different moments in a session's life.
      //
      // `completeFocusSession` writes `{ summary }` at close; a verify step writes
      // `{ codeQuality }`. Under the previous full REPLACE, whichever landed second
      // silently destroyed the other — verify-then-close threw away the code-quality
      // result, close-then-verify threw away the session narrative. Nothing warned,
      // and the loss is invisible because the surface only ever renders one key.
      //
      // Merging makes the column additive, which is what every producer already
      // assumes. To CLEAR a key a caller must now send it explicitly as null —
      // acceptable, because no caller does, and silent destruction is the worse
      // default by a wide margin.
      if (patch.verificationReport !== undefined) {
        const existingReport =
          (existing.verificationReport as Record<string, unknown> | null) ?? {};
        set.verificationReport = {
          ...existingReport,
          ...patch.verificationReport,
        };
      }
      if (patch.currentStage !== undefined)
        set.currentStage = patch.currentStage;
      // `undefined` leaves the anchor; `null` is the CLEAR.
      if (patch.subjectEntityId !== undefined)
        set.subjectEntityId = patch.subjectEntityId;
      if (patch.criteria !== undefined) set.criteria = patch.criteria;
      if (trackFiling) Object.assign(set, trackFiling.set);
      // Shallow-merge the metadata bag into the row's metadata (additive), in
      // SQL: the server-owned keys keep their CURRENT value, never one read
      // before this write. Title provenance rides the same merge, last, so
      // the server's stamp wins over a body key: an agent's rename is never
      // overwritten by the background titler; a CLEAR hands the name back.
      const metadataPatch = {
        ...(patch.metadata ?? {}),
        ...(patch.title !== undefined
          ? titleSourcePatch(set.title ? "agent" : "derived")
          : {}),
      };
      if (Object.keys(metadataPatch).length > 0) {
        set.metadata = drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(metadataPatch)}::jsonb`;
      }

      // UNDO RECORD for an own criteria change (C6), as `updateFocusSession`
      // stamps it: the before-state read right before the write.
      const ownCriteriaReceiptId =
        ownSessionCriteria && "granted" in perm
          ? perm.autoApprovedProposalId
          : undefined;
      const undoBefore = ownCriteriaReceiptId
        ? await readSessionUndoSnapshot(db, id)
        : null;

      let updated: typeof focusSessions.$inferSelect | undefined;
      // A wholesale roster replace that took an agent off: said in the room
      // after the write, as every door that takes an agent off says it.
      const rosterChange: { replaced?: RosterReplaced } = {};
      // A person's reassign, in the same transaction as the row write; said
      // in the room only after it committed.
      const reassigned: {
        agentIds?: string[];
        afterCommit?: () => Promise<void>;
      } = {};
      const writeRow = (database: Parameters<typeof writeSessionPatch>[0]) =>
        writeSessionPatch(database, {
          sessionId: id,
          set,
          actor: workUnitActorOf(userId, agentUserId),
          hold: patch.hold,
          occurredAt: patch.occurredAt ? new Date(patch.occurredAt) : null,
          expectedStatus: patch.expectedStatus ?? null,
          onRosterReplaced: (change) => {
            rosterChange.replaced = change;
          },
        });
      // The IS hands the person a slot through THIS wholesale array too: an
      // agent's newly person-owned slot is owed in the row's transaction.
      let needsYou: OwedEvent | null = null;
      const writeAndOwe = () =>
        db.transaction(async (tx) => {
          const rows = await writeRow(tx);
          needsYou = await oweSessionNeedsYou(tx, {
            sessionId: id,
            byAgent: !!agentUserId,
            agentUserId,
            reason: {
              kind: "slots",
              before: existing.expectedOutputs,
              after: set.expectedOutputs,
            },
          });
          return rows;
        });
      try {
        [updated] = !personReassign
          ? patch.expectedOutputs !== undefined
            ? await writeAndOwe()
            : await writeRow(db)
          : await db.transaction(async (tx) => {
              const rows = await writeRow(tx);
              // AFTER the row update, as the append below: a wholesale
              // replace sent with it never discards the reassign.
              const { reassignSessionAgent } =
                await import("../../../services/focus-sessions/attach-session-agent.js");
              const r = await reassignSessionAgent({
                sessionId: id,
                agentId: patch.addAgentId!,
                removeAgentId: patch.removeAgentId!,
                userId,
                role: handRole?.slug ?? null,
                actor: { userId, agentUserId: null },
                ...(patch.removeAs ? { removeAs: patch.removeAs } : {}),
                tx,
              });
              reassigned.afterCommit = r.afterCommit;
              if (r.detached.status === "detached") {
                reassigned.agentIds = r.detached.agentIds;
              }
              return rows;
            });
      } catch (err) {
        // Moved between the read above and the write: the same conflict.
        const stale = lifecycleConflictOf(err);
        if (stale) return c.json(stale, 409);
        throw err;
      }
      if (rosterChange.replaced) {
        await tellRoomOfRosterReplace(id, rosterChange.replaced);
      }
      await reassigned.afterCommit?.();
      if (updated && reassigned.agentIds) {
        updated = { ...updated, agentIds: reassigned.agentIds };
      }

      if (updated && ownCriteriaReceiptId) {
        await stampSessionUpdate({
          proposalId: ownCriteriaReceiptId,
          sessionId: id,
          before: undoBefore,
          after: updated,
        });
      }

      // GRADES DECLARED UP FRONT (W5): a written criteria change keeps the
      // grade slots in step, as every criteria door does. Never throws.
      if (updated && patch.criteria !== undefined) {
        const { fileDeclaredGradeSlots } =
          await import("../../../services/focus-sessions/evaluations/record.js");
        await fileDeclaredGradeSlots(id);
      }
      // C6: the own criteria change says so in the room, with its Undo.
      if (updated && ownSessionCriteria && nextCriteria !== undefined) {
        await postOwnCriteriaChangeNotice({
          sessionId: id,
          before: existing.criteria,
          after: nextCriteria,
          receiptId: ownCriteriaReceiptId,
          updatedAt: updated.updatedAt ?? null,
        });
      }

      // The TARGETS, after the row write, through THE writer every door uses.
      const targetsWrite =
        updated && patch.targets
          ? await sessionTargets.writeSessionTargets({
              sessionId: id,
              workspaceId: updated.workspaceId ?? null,
              entityIds: patch.targets,
            })
          : undefined;

      const usesStamped =
        trackFiling && updated
          ? await trackFilingModule.stampTrackFilingUses({
              filing: trackFiling,
              sessionWorkspaceId: updated.workspaceId ?? null,
              projectId: updated.projectId ?? null,
              userId,
            })
          : false;

      // Roster append through the ONE append door (row-locked, idempotent).
      // AFTER the row update on purpose: `agentIds` and `addAgentId` may both be
      // sent, and a wholesale REPLACE followed by an APPEND is the only ordering
      // where neither silently discards the other. Folding the append into `set`
      // instead would be a second append implementation with no lock — the exact
      // read-modify-write race the door exists to own.
      if (updated && patch.addAgentId !== undefined && !personReassign) {
        const { attachSessionAgent } =
          await import("../../../services/focus-sessions/attach-session-agent.js");
        const attached = await attachSessionAgent({
          sessionId: id,
          agentId: patch.addAgentId,
          userId,
          role: handRole?.slug ?? null,
        });
        if (attached.status === "attached") {
          updated = { ...updated, agentIds: attached.agentIds };
        }
      }

      // ── STAGE ADVANCE ─────────────────────────────────────────────────────
      // ONE door owns the `stage_changed` fan-out AND the human stage gate
      // (`services/focus-sessions/advance-stage.ts`). This door used to carry a
      // hand-copy of the emit and NO gate, so an Intelligence-Service advance
      // into a `gate: { kind: "human" }` stage never paused and never filed.
      //
      // `stageWrite: "caller"` — the stage was already written by the UPDATE above.
      // `agentUserId` is threaded so the gate proposal carries agent provenance,
      // exactly as the MCP door does.
      let subjectMove: StageSubjectStatusOutcome | undefined;
      if (updated && patch.currentStage !== undefined) {
        const { advanceSessionStage } =
          await import("../../../services/focus-sessions/advance-stage.js");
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
          toStage: patch.currentStage,
          userId,
          agentUserId,
          stageWrite: "caller",
        });
        // Report the status the ROW now holds — see the MCP door for why a
        // caller told "active" past an open gate is the dangerous answer.
        if (advance.paused) updated = { ...updated, status: "paused" };
        // A gate wrote the row after this call's write (its pause, its
        // `checkGate` record, an `onFail` return): read it back, so the reply
        // and its nudges read the gate as stored (finding 2c63fc36).
        if (advance.gated) {
          const stored = await db.query.focusSessions.findFirst({
            where: eq(focusSessions.id, updated.id),
          });
          if (stored) updated = stored as typeof updated;
        }
        // What the advance did to the subject (the MCP door's `subjectMove`).
        const { reportedSubjectMove } =
          await import("../../../services/focus-sessions/stage-subject-status.js");
        subjectMove = reportedSubjectMove(advance.subjectStatus);
      }

      // ── FOLLOW / RELEASE A PLAYBOOK ───────────────────────────────────────
      // ONE implementation, shared with the tRPC and MCP doors. AFTER the field
      // write so the playbook's criteria and deliverables merge onto what this
      // call just wrote. A refusal is a 400 naming the reason — this door is
      // reached by an AGENT key, and a 200 with an unchanged row is exactly the
      // "guard holds, report misleads" shape the output floor already pays for.
      let follow: FollowOutcome | undefined;
      if (updated && patch.followPlaybookId !== undefined) {
        const { followPlaybook } =
          await import("../../../services/focus-sessions/follow-playbook.js");
        const result = await followPlaybook({
          sessionId: id,
          userId,
          agentUserId,
          followPlaybookId: patch.followPlaybookId,
          followStageKey: patch.followStageKey,
          params: patch.params,
        });
        if (result.status === "refused") {
          return c.json({ error: result.reason }, 400);
        }
        if (result.status === "not_found") {
          return c.json({ error: `Focus session ${id} not found` }, 404);
        }
        if (result.status === "proposed") {
          return jsonGoverned(c, {
            status: "proposed",
            message: result.reason,
            proposalId: result.proposalId,
            summary: result.summary,
            reviewPath: result.reviewPath,
            reviewUrl: result.reviewUrl,
            session: updated,
          });
        }
        updated = result.session as typeof updated;
        follow = result.follow;
      }

      // The safety net every block door carries (`block-guidelines.ts`): the
      // IS appends a slot through THIS wholesale array, so a guideline covering
      // the block it just declared must ride back on this response.
      const blockGuidelines =
        patch.expectedOutputs !== undefined
          ? await guidanceForBlockedSlots({
              userId,
              workspaceId: existing.workspaceId ?? null,
              slots: newlyBlockedSlots(
                existing.expectedOutputs as ExpectedOutput[] | null,
                set.expectedOutputs as ExpectedOutput[] | undefined
              ),
            })
          : undefined;

      await dispatchNeedsYou(needsYou);

      // What the session still owes — the SAME loader the MCP
      // `update_session` door answers with (`session-nudges.ts`), so an IS,
      // CLI or Raycast agent on this door is reminded exactly like an MCP one.
      // Read-only (bar the once-only playbook-offer stamp); omitted when
      // nothing is owed; a failed read is `{status:"unavailable"}`, never thrown.
      const { loadSessionNudges } =
        await import("../../../services/focus-sessions/session-nudges.js");
      const nudges = await loadSessionNudges({
        session: updated,
        phase: "update",
        userId,
        agentUserId,
      });

      // An ask declared on a slot that is not the person's is dropped by the
      // merge — said back to the caller (the IS door), never silent. Same rule
      // as the MCP door (`updateSession` → `warnings`).
      const warnings =
        patch.expectedOutputs !== undefined
          ? [
              ...droppedAskWarnings(
                patch.expectedOutputs as Parameters<
                  typeof droppedAskWarnings
                >[0],
                (updated.expectedOutputs ?? []) as Parameters<
                  typeof droppedAskWarnings
                >[1]
              ),
              ...restatedAskHints(
                patch.expectedOutputs as Parameters<typeof restatedAskHints>[0]
              ),
              ...outcomeWarnings,
            ]
          : [...outcomeWarnings];
      // A criterion whose outputKey names no output of this session.
      warnings.push(
        ...outputKeyWarnings(
          patch.criteria as SessionCriterion[] | undefined,
          updated.expectedOutputs
        )
      );

      warnings.push(...goalNotes, ...closeWarnings);

      return c.json({
        ...updated,
        ...(await goalCriteriaOfAdoption(!trackFiling)),
        ...(warnings.length > 0 ? { warnings } : {}),
        ...(deduped.length > 0 ? { deduped } : {}),
        // Which hand-offs to other agents this patch asked for, and which are
        // waiting on a person (not on the roster yet).
        ...(handOffs.length > 0 ? { handOffs } : {}),
        // Taking another agent off, waiting on a person: still on the roster.
        ...(removal ? { removal } : {}),
        // An agent's filing waiting on a person: NOT applied with the rest.
        ...(filing ? { filing } : {}),
        ...(blockGuidelines ? { blockGuidelines } : {}),
        ...(nudges ? { nudges } : {}),
        // What `targets` did: which were added, which already were.
        ...(targetsWrite ? { targets: targetsWrite } : {}),
        // What a stage advance did to the subject, when the stage asked for a
        // move: moved, waiting on a person, skipped or failed, with why.
        ...(subjectMove ? { subjectMove } : {}),
        // What the follow DID — which playbook, which stage, how much
        // structure merged. Without it the caller must infer an attach from a
        // `playbookId` that appeared, and can never see a release's note.
        ...(follow ? { follow } : {}),
        // Which track/step it landed in; `domainNote` = filed, not moved.
        ...(trackFiling
          ? {
              trackFiling: {
                trackId: trackFiling.set.trackId,
                trackStage: trackFiling.set.trackStage,
                trackName: trackFiling.trackName,
                stageName: trackFiling.stageName,
                usesStamped,
                ...(trackFiling.domainNote
                  ? { domainNote: trackFiling.domainNote }
                  : {}),
              },
            }
          : {}),
      });
    } catch (err) {
      // A WRITE-AUTHORITY refusal is a CALLER error, not a server fault. The
      // slot floor throws `TRPCError(BAD_REQUEST)` naming the slot and the
      // field; without this branch it escaped as a generic 500 reading "An
      // unexpected server error occurred", which tells an agent nothing about
      // what it may not write and reads as our bug rather than its own.
      // Same lesson as the `completeOutput` refusal: a guard that holds while
      // its report misleads is only half a guard.
      const code = (err as { code?: string }).code;
      if (code === "BAD_REQUEST" || code === "FORBIDDEN") {
        return c.json(
          { error: err instanceof Error ? err.message : "Refused" },
          code === "FORBIDDEN" ? 403 : 400
        );
      }
      logger.error({ err, id }, "focus-sessions.update failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  registerOpenApi(app, {
    method: "get",
    path: "/focus-sessions/:id/review",
    tags: ["FocusSessions"],
    summary: "The review bundle of one output of a session",
    description:
      "What a person reads before approving ONE result of a session, in one " +
      "read (the same bundle as tRPC `focusSessions.reviewBundle`). " +
      "`output`: the declared output (`outputKey`), `reviewKind` `code` (a " +
      "code change the session recorded) or `pod_data`, and its " +
      "outcome. `changed`: its work unit with the change state the pod recorded, " +
      "the records produced for it, and every proposal that claims it " +
      "(`data.expectedKey`, else `data.expectedLabel`). `checks`: the " +
      "criteria that check it, with their verdicts, and the session's check " +
      "jobs. `run`: the newest run (verdict, exit, model, provider), the " +
      "completion summary and the room's last lines. `decision`: the pending " +
      "proposals that claim it (each title says what approving it does) and " +
      "the grades owed on it. A section that failed is `{status: " +
      "'unavailable', reason}`, never empty. 404 when the session is not " +
      "readable or declares no output with that key (an input slot, a " +
      "playbook param or a criterion's grade, is not one); 400 without " +
      "`outputKey`.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      query: z.object({ outputKey: z.string().min(1).max(200) }),
    },
    responses: {
      200: {
        description: "The review bundle",
        schema: z.object({
          version: z.literal(1),
          sessionId: z.string(),
          output: z.object({
            key: z.string(),
            label: z.string(),
            kind: z.string(),
            reviewKind: z.enum(["code", "pod_data"]),
            outcome: z.unknown(),
          }),
          changed: z.object({
            workUnits: z.unknown(),
            records: z.unknown(),
            proposals: z.unknown(),
          }),
          checks: z.object({ criteria: z.unknown(), gates: z.unknown() }),
          run: z.object({
            latest: z.unknown(),
            completion: z.unknown(),
            room: z.unknown(),
          }),
          decision: z.object({ pending: z.unknown(), owed: z.unknown() }),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * GET /focus-sessions/:id/review?outputKey= — the review bundle of ONE
   * output (`review-bundle.ts`), under the session read floor of GET
   * /focus-sessions/:id. Fenced to keys that read the whole packet.
   */
  app.get("/focus-sessions/:id/review", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const outputKey = c.req.query("outputKey")?.trim() ?? "";
    if (!outputKey || outputKey.length > 200) {
      return c.json(
        { error: "outputKey is required: the key of the output to review." },
        400
      );
    }
    const acting = await resolveActingContext(c, {});
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    try {
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, id),
          sessionReadableWhere({ userId: acting.userId })
        ),
      });
      if (!row) return c.json({ error: `Focus session ${id} not found` }, 404);
      const { readSessionReviewBundle } =
        await import("../../../services/focus-sessions/review-bundle.js");
      const bundle = await readSessionReviewBundle(row, outputKey, {
        userId: acting.userId,
      });
      if (!bundle) {
        return c.json(
          {
            error: `This session declares no output with key "${outputKey}"`,
          },
          404
        );
      }
      return c.json(bundle);
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.review failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/complete
   *
   * Lifecycle close via completeFocusSession (same service as MCP
   * synap_complete_session). Returns the proposal pack (pendingProposals,
   * counts, warnings). Does not reimplement close — leave complete-run alone.
   */
  /**
   * GET /focus-sessions/:id/evaluations — criteria, verdict, the CURRENT
   * evaluation per criterion, and the full append-only `history`.
   */
  app.get("/focus-sessions/:id/evaluations", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const acting = await resolveActingContext(c, {});
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    try {
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, id),
          eq(focusSessions.userId, acting.userId)
        ),
      });
      if (!row) return c.json({ error: `Focus session ${id} not found` }, 404);
      const { listSessionEvaluations, summarizeEvaluations } =
        await import("../../../services/focus-sessions/evaluations/record.js");
      const { gradesForReader } =
        await import("../../../services/tracks/goal-count-reader.js");
      const history = await gradesForReader(
        await listSessionEvaluations({
          sessionId: id,
          userId: acting.userId,
        }),
        readCriteria(row.criteria),
        acting.userId
      );
      return c.json({
        ...summarizeEvaluations(row.criteria, history),
        history,
      });
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.evaluations failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/evaluations — run the pending criteria
   * (evidence → capability → judge). Body `{ evidence? }` grades
   * evidence-checked criteria in the same call.
   *
   * POST /focus-sessions/:id/evidence — the agent's deterministic report,
   * `{ evidence: { [evidenceKey]: { passed, detail? } } }`. Grades ONLY the
   * evidence-checked criteria (never spends a judge call or runs a capability).
   *
   * Both return `{ results, criteria, verdict, evaluations, resumed }`.
   */
  for (const [path, onlyEvidence] of [
    ["/focus-sessions/:id/evaluations", false],
    ["/focus-sessions/:id/evidence", true],
  ] as const) {
    app.post(path, async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
      }
      const id = c.req.param("id");
      if (!isUuid(id)) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      const jsonRead = await readJsonBody(c);
      if (!jsonRead.ok) return jsonRead.res;
      const raw = jsonRead.body as unknown;
      const parsed = z
        .object({
          evidence: onlyEvidence
            ? sessionEvidenceSchema
            : sessionEvidenceSchema.optional(),
        })
        .safeParse(raw ?? {});
      if (!parsed.success) {
        return c.json(
          {
            error: parsed.error.issues
              .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
              .join(", "),
          },
          400
        );
      }
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      try {
        const { evaluateSession } =
          await import("../../../services/focus-sessions/evaluations/evaluate.js");
        const result = await evaluateSession({
          sessionId: id,
          userId: acting.userId,
          agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
          evidence: parsed.data.evidence,
          ...(onlyEvidence ? { kinds: ["evidence"] as const } : {}),
        });
        if (result.status === "not_found") {
          return c.json({ error: `Focus session ${id} not found` }, 404);
        }
        return c.json(result);
      } catch (err) {
        logger.error({ err, id }, "focus-sessions.evaluate failed");
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err) as never
        );
      }
    });
  }

  app.post("/focus-sessions/:id/complete", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }

    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const raw = jsonRead.body;
    const parsed = CompleteBodySchema.safeParse(raw ?? {});
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((i) =>
          i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message
        )
        .join(", ");
      return c.json({ error: message }, 400);
    }

    try {
      // Load by id alone — workspace from the ROW (write-gate: never trust body).
      const existing = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, id),
      });
      if (!existing) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }

      // Project-scoped sessions have null workspaceId — floored on the
      // session's owner (same as PATCH).
      const acting = await resolveRowActingContext(c, existing, {
        notFound: `Focus session ${id} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const { userId } = acting;

      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const agentUserId = await resolveCaptureActorUserId(c, ctxAgentUserId);

      const result = await completeFocusSession({
        sessionId: id,
        userId,
        agentUserId,
        summary: parsed.data.summary,
        verificationReport: parsed.data.verificationReport,
        terminalStatus: parsed.data.terminalStatus,
        questionDispositions: parsed.data.questionDispositions,
        ...closeReasonFields(
          parsed.data.terminalStatus,
          boundReason(parsed.data.reason)
        ),
      });

      if (!result) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }

      // Never blocks the close (it already happened): what closed still owed.
      // The SAME loader as MCP `complete_session` — one derivation, two doors.
      const { loadSessionNudges } =
        await import("../../../services/focus-sessions/session-nudges.js");
      const nudges = await loadSessionNudges({
        session: result.session,
        phase: "complete",
        userId,
        agentUserId,
      });

      return c.json({
        // The status the ROW holds. A literal here would report a cancel or a
        // failure as a successful close.
        status: result.session.status,
        session: result.session,
        pendingProposals: result.pendingProposals,
        counts: result.counts,
        warnings: result.warnings,
        ...(result.closedNotDone
          ? { closedNotDone: result.closedNotDone }
          : {}),
        ...(result.waiting ? { waiting: result.waiting } : {}),
        ...(nudges ? { nudges } : {}),
      });
    } catch (err) {
      // The calling agent left its own questions open: nothing closed.
      if (isOpenQuestionsAtCloseError(err)) {
        return c.json(openQuestionsRefusal(err), 409);
      }
      // Required work is still open and no reason was given: nothing closed.
      if (isNotDoneAtCloseError(err)) {
        return c.json(notDoneRefusal(err), 409);
      }
      const code = (err as { code?: unknown })?.code;
      if (code === "FORBIDDEN") {
        const e = err as {
          message?: string;
          proposalId?: string;
          summary?: string;
          reasoning?: string;
          reviewPath?: string;
          reviewUrl?: string;
        };
        // Proposed shape (consistent with PATCH/create) — 403 when governance
        // still forced a proposal (lifecycle escape should normally prevent this).
        if (e.proposalId) {
          return jsonGoverned(c, {
            status: "proposed" as const,
            message:
              e.message ??
              "Session completion proposed for review — approval required",
            proposalId: e.proposalId,
            summary: e.summary,
            reasoning: e.reasoning,
            reviewPath: e.reviewPath,
            reviewUrl: e.reviewUrl,
            session: null,
          });
        }
        return c.json(
          { error: err instanceof Error ? err.message : "Forbidden" },
          403
        );
      }
      logger.error({ err, id }, "focus-sessions.complete failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/cancel — cancel a session (a run): the ONE close
   * door with `cancelled`. Stops queued jobs and running replies bound to the
   * session and returns the `cancel` record (stopped · notStoppable ·
   * finished), also kept on `metadata.run.cancel`. Governed like `/complete`:
   * an agent's cancel may come back `proposed` (403, nothing stopped yet).
   */
  app.post("/focus-sessions/:id/cancel", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const raw = jsonRead.body as { reason?: unknown };
    const reason = typeof raw?.reason === "string" ? raw.reason : undefined;

    try {
      // OWNER FLOOR on the first read: another user's session and a missing
      // one answer the SAME 404 — this lookup is not an existence oracle. (The
      // close door floors on the owner again; this stops the read itself from
      // telling the two apart.)
      const floorUserId = c.get("userId") as string | undefined;
      const existing = floorUserId
        ? await db.query.focusSessions.findFirst({
            where: and(
              eq(focusSessions.id, id),
              eq(focusSessions.userId, floorUserId)
            ),
          })
        : undefined;
      if (!existing) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      const acting = await resolveRowActingContext(c, existing, {
        notFound: `Focus session ${id} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const { userId } = acting;
      const agentUserId = await resolveCaptureActorUserId(
        c,
        c.get("agentUserId") as string | undefined
      );

      const { cancelSession } =
        await import("../../../services/focus-sessions/cancel-session.js");
      const result = await cancelSession({
        sessionId: id,
        userId,
        agentUserId,
        reason,
      });
      if (!result) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      return c.json({
        status: result.session.status,
        session: result.session,
        cancel: result.cancel ?? null,
        alreadyClosed: result.cancel === undefined,
        counts: result.counts,
        warnings: result.warnings,
      });
    } catch (err) {
      const e = err as {
        code?: unknown;
        message?: string;
        proposalId?: string;
        summary?: string;
        reasoning?: string;
        reviewPath?: string;
        reviewUrl?: string;
      };
      if (e.code === "FORBIDDEN" && e.proposalId) {
        return jsonGoverned(c, {
          status: "proposed" as const,
          message: e.message ?? "Session cancel proposed for review",
          proposalId: e.proposalId,
          summary: e.summary,
          reasoning: e.reasoning,
          reviewPath: e.reviewPath,
          reviewUrl: e.reviewUrl,
          session: null,
        });
      }
      if (e.code === "FORBIDDEN") {
        return c.json({ error: e.message ?? "Forbidden" }, 403);
      }
      logger.error({ err, id }, "focus-sessions.cancel failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/revert — undo everything a session (a run)
   * applied. Every approved / auto-approved proposal of the session is reverted
   * newest-first through the canonical `proposals.revert` door, and each gets
   * an outcome: reverted · partial · skipped (changed since) · permanent
   * (external side effect) · unsupported · failed. Items the user edited since
   * are left alone and named — never silently deleted.
   *
   * Human review, like `/proposals/:id/revert`: an agent credential is refused.
   */
  app.post("/focus-sessions/:id/revert", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const blocked = rejectAgentReviewer(c, "revert");
    if (blocked) return blocked;

    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const raw = jsonRead.body as {
      reason?: unknown;
      proposalIds?: unknown;
    };
    const reason = typeof raw?.reason === "string" ? raw.reason : undefined;
    let proposalIds: string[] | undefined;
    if (raw?.proposalIds !== undefined) {
      const parsedIds = z
        .array(z.string().uuid())
        .min(1)
        .max(500)
        .safeParse(raw.proposalIds);
      if (!parsedIds.success) {
        return c.json(
          { error: "proposalIds must be a non-empty array of proposal UUIDs" },
          400
        );
      }
      proposalIds = parsedIds.data;
    }

    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      const callerContext = await createHubProtocolCallerContext(
        userId,
        scopes
      );
      const result = await revertSession({
        sessionId: id,
        userId,
        reason,
        proposalIds,
        callerContext,
      });
      if (!result.ok) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      return c.json(
        {
          sessionId: result.sessionId,
          proposals: result.proposals,
          counts: result.counts,
        },
        200
      );
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.revert failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /focus-sessions/:id/rerun — a NEW session `spawned_from` this run
   * that re-analyses its stored sources with the current guidelines.
   * Body: `{ mode: "replace"|"add", scope?: { sourceDocumentIds }, dryRun?, reason? }`.
   * Dry-run variant: `?dryRun=true` (or `dryRun: true`) — counts + cap verdict,
   * nothing written. Same service and response body as tRPC
   * `focusSessions.rerun`. Refusals: 404 unknown session · 403 an agent
   * credential asking for `replace` (reverting approved work is human review)
   * · 409 still open / over cap / no stored sources / mint failed.
   */
  app.post("/focus-sessions/:id/rerun", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const parsed = z
      .object({
        mode: z.enum(["replace", "add"]),
        scope: z
          .object({
            sourceDocumentIds: z.array(z.string().uuid()).min(1).max(500),
          })
          .optional(),
        dryRun: z.boolean().optional(),
        reason: z.string().max(2000).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    try {
      const userId = c.get("userId") as string;
      const scopes = c.get("scopes") as string[];
      const agentUserId = (c.get("agentUserId") as string | undefined) ?? null;
      const callerContext = await createHubProtocolCallerContext(
        userId,
        scopes,
        null,
        null,
        null,
        agentUserId
      );
      const { rerunSession } =
        await import("../../../services/focus-sessions/rerun-session.js");
      const result = await rerunSession({
        sessionId: id,
        userId,
        mode: parsed.data.mode,
        scope: parsed.data.scope,
        dryRun: parsed.data.dryRun || c.req.query("dryRun") === "true",
        reason: parsed.data.reason,
        agentUserId,
        callerContext,
      });
      if (result.ok) return c.json(result, 200);
      const status =
        result.reason === "not_found"
          ? 404
          : result.reason === "replace_is_a_human_decision"
            ? 403
            : 409;
      return c.json(result, status);
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.rerun failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /focus-sessions/orchestrate — START AN ORCHESTRATOR (founder
   * decision D5): ONE session coordinating the picked running sessions, each
   * linked (`orchestrated_by`), paused until the person approves the merged
   * plan, and told so in its room. Governed (`focus_session/orchestrate`): an
   * agent key gets 202 `proposed`; a person 200 `started`. Same service and
   * input schema as tRPC `focusSessions.startOrchestrator` and MCP
   * `synap_start_orchestrator`. Refusals: 400 bad input, a session that is
   * not running or paused, an agent that cannot take the work · 403 the gate,
   * a picked session outside the key's grant or its bound workspace · 404 a
   * session that is not the caller's.
   */
  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/orchestrate",
    tags: ["FocusSessions"],
    summary: "Start an orchestrator over several running sessions",
    description:
      "Files ONE governed write (focus_session/orchestrate). On approval (or " +
      "at once for a person): an orchestrator session (goal = the brief, a " +
      "merged-plan deliverable, the person's plan-approval slot), one " +
      "`orchestrated_by` link per picked session, each running one paused " +
      "until the person answers plan-approval, and a handoff note in each " +
      "room. Until then a held session changes no stage. A yes resumes " +
      "them; a no resumes them as they were and cancels the orchestrator " +
      "('Plan declined'); an orchestrator that ends unanswered releases " +
      "them. 403 when a picked session is outside the key's grant or bound " +
      "workspace (nothing written). Same service as tRPC " +
      "focusSessions.startOrchestrator and MCP synap_start_orchestrator.",
    request: { body: startOrchestratorInputSchema },
    responses: {
      200: {
        description:
          "Started: { status: 'started', orchestratorSessionId, channelId, children[] }",
        schema: z.object({}).passthrough(),
      },
      202: {
        description:
          "Proposed for review: { status: 'proposed', orchestratorSessionId, proposalId, reviewUrl }",
        schema: z.object({}).passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/focus-sessions/orchestrate", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const raw = await c.req.json().catch(() => null);
    if (!raw) return c.json({ error: "Invalid JSON in request body" }, 400);
    try {
      const result = await startOrchestrator({
        userId: c.get("userId") as string,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
        input: raw,
        // A workspace-bound key picks only sessions in its workspace (403
        // otherwise), as the other session doors confine it.
        boundWorkspaceId: c.get("keyWorkspaceId") ?? null,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "focus-sessions.orchestrate failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /focus-sessions/:id/continue — CONTINUE AT <STAGE>: a run that ended
   * or stopped before its last stage resumes in the SAME session at the stage
   * it stopped on, with a new run turn (an ended session is reopened for it).
   * Same service and body as tRPC `focusSessions.continueRun` and MCP
   * `synap_continue_session`. Refusals: 404 unknown
   * session · 403 an agent credential (a person's move) or a key whose grant
   * does not allow it · 409 nothing to
   * continue / another run live on the record / the session moved.
   */
  registerOpenApi(app, {
    method: "post",
    path: "/focus-sessions/:id/continue",
    tags: ["FocusSessions"],
    summary: "Continue a run that stopped before its last stage",
    description:
      "CONTINUE AT <STAGE>: the SAME session resumes at the stage its run " +
      "stopped on, with a new run turn (an ended session is reopened for it; " +
      "the stopped run keeps its verdict). A person's move: an agent " +
      "credential is refused (403 person_only). Offered by statusOf " +
      "include work as `continue`, with `canAct` from the same check. " +
      "Same service as tRPC focusSessions.continueRun and MCP " +
      "synap_continue_session.",
    request: {
      params: z.object({ id: z.string().uuid() }),
    },
    responses: {
      200: {
        description:
          "Continued: { ok, sessionId, runId, runStatus, at, reopenedFrom, warnings }",
        schema: z.object({}).passthrough(),
      },
      403: {
        description:
          "Refused: an agent credential (person_only) or the key's grant (denied)",
        schema: z.object({}).passthrough(),
      },
      404: { description: "Not found", schema: z.object({}).passthrough() },
      409: {
        description:
          "Refused: nothing to continue, another run live on the record (already_running), or the session moved (conflict)",
        schema: z.object({}).passthrough(),
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/focus-sessions/:id/continue", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    try {
      const { continueStoppedRun } =
        await import("../../../services/focus-sessions/continue-run.js");
      const result = await continueStoppedRun({
        sessionId: id,
        userId: c.get("userId") as string,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
      });
      if (result.ok) return c.json(result, 200);
      const status =
        result.reason === "not_found"
          ? 404
          : result.reason === "person_only" || result.reason === "denied"
            ? 403
            : 409;
      return c.json(result, status);
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.continue failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /focus-sessions/:id/recall — "recall again": re-run session recall
   * now (same runner as the start doors and the sweep). Mirrors tRPC
   * `focusSessions.recallAgain`. Owner-floored; 404 for a foreign/unknown
   * session. 200 with `{ status: "ok" | "empty" | "failed" | "skipped" }` —
   * a failed recall is a reported outcome, not a 5xx.
   */
  app.post("/focus-sessions/:id/recall", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    try {
      const { recallSessionAgain } =
        await import("../../../services/focus-sessions/session-recall.js");
      const result = await recallSessionAgain({
        sessionId: id,
        userId: c.get("userId") as string,
      });
      if (result.status === "skipped" && result.reason === "not_found") {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.recall failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /focus-sessions/:id/inputs — attach an entity to an OPEN session as
   * an INPUT (`session --targets--> entity`, metadata role input): the confirm
   * of a "session" route suggestion. Mirrors tRPC `focusSessions.attachInput`.
   * Governed like `POST /links` — an agent caller may get `proposed`.
   * 404 unknown session / entity · 409 session no longer open · 403 denied.
   */
  app.post("/focus-sessions/:id/inputs", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const parsed = z
      .object({
        entityId: z.string().uuid(),
        via: z.enum(["capture", "manual"]).optional(),
        reasoning: z.string().max(2000).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    try {
      const { attachSessionInput } =
        await import("../../../services/focus-sessions/session-inputs.js");
      const result = await attachSessionInput({
        sessionId: id,
        entityId: parsed.data.entityId,
        userId: c.get("userId") as string,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
        via: parsed.data.via ?? "capture",
        ...(parsed.data.reasoning ? { reasoning: parsed.data.reasoning } : {}),
      });
      switch (result.status) {
        case "not_found":
          return c.json(
            {
              error:
                result.what === "session"
                  ? `Focus session ${id} not found`
                  : `No entity ${parsed.data.entityId} you can access`,
            },
            404
          );
        case "closed":
          return c.json(
            {
              error: `This session is ${result.sessionStatus}; it no longer takes inputs.`,
            },
            409
          );
        case "denied":
          return c.json({ error: result.reason }, 403);
        case "proposed":
          return jsonGoverned(c, result);
        default:
          return c.json(result, 200);
      }
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.inputs failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /focus-sessions/:id/used — record a capability invocation as
   * `session --used--> {tool|skill|command}`. This is PROVENANCE, written at the
   * moment the agent USES a capability (the IS tool-wrapper fires it), so it is
   * auto (not governance-gated) — it asserts what happened, it doesn't mutate
   * user data. Idempotent via the links unique edge. Powers the session room's
   * "Tools & skills" Frame and promoteSessionToPlaybook's capability re-grant.
   */
  app.post("/focus-sessions/:id/used", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = UsedCapabilityBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    const { capabilityKind, capabilityId } = parsed.data;
    try {
      // Load by id, bind to the row's workspace (membership check).
      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, id),
      });
      if (!session)
        return c.json({ error: `Focus session ${id} not found` }, 404);
      const acting = await resolveRowActingContext(c, session, {
        notFound: `Focus session ${id} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      if (!isAiService(c) && !(await takesPart(c, session, acting.userId)))
        return c.json({ error: `Focus session ${id} not found` }, 404);

      await createLinks([
        {
          workspaceId: session.workspaceId,
          fromType: "session",
          fromId: session.id,
          toType: capabilityKind,
          toId: capabilityId,
          linkType: "used",
          metadata: { usedAt: new Date().toISOString() },
        },
      ]);
      return c.json({ status: "recorded" as const });
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.used failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/channel — MINT the session's room if it has none.
   * Parity door for the tRPC `focusSessions.ensureChannel`.
   *
   * NEVER a second channel writer: the insert, the title derivation and the
   * `focus_sessions.channel_id` write all stay inside `ensureSessionChannel`.
   * Idempotent by construction — an existing `channelId` is returned as-is, so
   * a retry cannot mint two rooms.
   *
   * Ungoverned like `/used`: minting the room a session already implies is
   * provenance plumbing, not a mutation of user data. Bounded by the key's
   * grant like every other session write: `session.update` where the session
   * counts (its space, or its project's spaces: `answerGrantWrite`), so a
   * person's app token passes only where it may take part in the session.
   */
  app.post("/focus-sessions/:id/channel", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const denial = await grantWriteDenial(await answerGrantWrite(id));
    if (denial) return c.json({ error: denial }, 403);
    try {
      // Load by id, bind to the row's workspace (membership check) — the same
      // two steps `/used` and PATCH take.
      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, id),
      });
      if (!session)
        return c.json({ error: `Focus session ${id} not found` }, 404);
      const acting = await resolveRowActingContext(c, session, {
        notFound: `Focus session ${id} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      if (!isAiService(c) && !(await takesPart(c, session, acting.userId)))
        return c.json({ error: `Focus session ${id} not found` }, 404);

      const { ensureSessionChannel } =
        await import("../../../services/focus-sessions/ensure-session-channel.js");
      const channelId = await ensureSessionChannel({
        sessionId: session.id,
        // The room belongs to the session's person, whoever asks for it.
        userId: (await ownerAndActor(db, session.userId)).ownerId,
        workspaceId: session.workspaceId,
        goal: session.goal,
      });
      if (!channelId) {
        return c.json(
          { error: "Could not create a room for this session" },
          500
        );
      }
      return c.json({ channelId });
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.ensureChannel failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/outputs
   *
   * Record an EXISTING object as this session's output. Parity door for the
   * tRPC `focusSessions.attachOutput`.
   *
   * FLOOR — A PART IN THE SESSION (`mayWriteInSession`): its owner or their
   * agent; or, with the right to write in its space, an agent it was handed to
   * (which records what it made on a session it did not open) or a person seated
   * in its room, themselves. Anybody else: "not found".
   *
   * The row's OWNER is still `session.userId`. The object must be visible to
   * that owner and to whoever attaches it.
   *
   * Ungoverned, like `POST .../used` directly above: both write a PROVENANCE
   * row about work that already happened, not a domain mutation. Routing this
   * through `checkPermissionOrPropose` would mint a `focus_session/update`
   * proposal no executor re-applies — a silent no-op on approval, which is
   * worse than an honest ungoverned ledger write. The scope and the
   * floor above hold, and the row records WHO produced it either way.
   */
  /**
   * POST /focus-sessions/:id/outputs/delegate
   *
   * The Hub twin of `focusSessions.delegateOutput`. Registered BEFORE the
   * 3-segment `/outputs` route — Hono is first-match, and keeping the more
   * specific path first is the house rule even where the segment counts differ.
   *
   * OWNER-FLOORED, identically to the tRPC door: the service takes the acting
   * user as the floor, so a caller who is not the session's owner gets 404 (the
   * "missing" and "not yours" cases stay indistinguishable). Deliberately
   * TIGHTER than the sibling `/outputs` route's membership floor — delegating
   * spends an agent turn and speaks in someone's room, which is not a thing a
   * co-member of the workspace should be able to do to another person's session.
   */
  app.post("/focus-sessions/:id/outputs/delegate", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    // A key bounded by a grant must hold `session.update` on the session's
    // own place (the rung the unblock, complete and answer doors run):
    // delegating starts an agent turn and posts in the session's room, which
    // workspace membership alone must not let a narrowed key do.
    const denial = await grantWriteDenial(await answerGrantWrite(id));
    if (denial) return c.json({ error: denial }, 403);
    const raw = await c.req.json().catch(() => null);
    const parsed = DelegateOutputBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    try {
      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, id),
      });
      if (!session) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      const acting = await resolveRowActingContext(c, session, {
        notFound: `Focus session ${id} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const result = await delegateExpectedOutput({
        sessionId: session.id,
        userId: acting.userId,
        expectedLabel: parsed.data.expectedLabel,
        agentType: parsed.data.agentType,
        // An agent key handing the slot to another agent meets the ONE
        // hand-off gate (`agent-hand-off.ts`): refused or proposed.
        actingAgentUserId: (c.get("agentUserId") as string | undefined) ?? null,
      });
      switch (result.status) {
        case "not_found":
          return c.json({ error: `Focus session ${id} not found` }, 404);
        case "refused":
          return c.json({ error: result.reason }, 403);
        case "proposed":
          return jsonGoverned(c, {
            status: "proposed" as const,
            message: proposedMessageFor(
              result.proposalType,
              "Handing this deliverable to another agent was proposed for review"
            ),
            proposalId: result.proposalId,
            summary: result.summary,
            reviewPath: result.reviewPath,
            reviewUrl: result.reviewUrl,
          });
        case "unknown_label":
          return c.json(
            {
              error: `This session declares no output labelled "${parsed.data.expectedLabel}"`,
            },
            404
          );
        case "already_done":
          return c.json(
            { error: `"${parsed.data.expectedLabel}" is already delivered` },
            400
          );
        case "no_channel":
          return c.json(
            { error: "Could not open a room for this session" },
            500
          );
        default:
          return c.json({
            ok: true as const,
            expectedLabel: result.expectedLabel,
            kind: result.kind,
            agentType: result.agentType,
            channelId: result.channelId,
            messageId: result.messageId,
            triggered: result.triggered,
            agentAttached: result.agentAttached,
          });
      }
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.delegateOutput failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/outputs/block
   * POST /focus-sessions/:id/outputs/unblock
   *
   * The Hub twins of `focusSessions.blockOutput` / `.unblockOutput`. Registered
   * BEFORE the 3-segment `/outputs` route for the same first-match reason the
   * delegate route is. OWNER-FLOORED identically: the service takes the acting
   * user as the floor, so a co-member of the workspace gets 404 rather than the
   * ability to re-own someone else's slot.
   */
  const slotOwnershipRoute = (
    path: "block" | "unblock",
    run: (args: {
      sessionId: string;
      userId: string;
      /** The verified acting agent (auth context), never a body field. */
      agentUserId: string | undefined;
      body: unknown;
    }) => Promise<BlockExpectedOutputResult>,
    schema: typeof BlockOutputBodySchema | typeof UnblockOutputBodySchema
  ) => {
    app.post(`/focus-sessions/:id/outputs/${path}`, async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
      }
      // The tRPC twin's floor (`focusSessions.unblockOutput`): handing a slot
      // back is the person's "Not mine"; an agent withdraws its question
      // through the relay door instead.
      if (path === "unblock" && c.get("agentUserId")) {
        return c.json(
          {
            error:
              "Only the person can hand a slot back — an agent key cannot.",
          },
          403
        );
      }
      const id = c.req.param("id");
      // The grant rung, on BOTH doors: `session.update` on the session's own
      // space + project (the tRPC twin's rung for unblock). Blocking hands a
      // slot to the person, so a narrowed key may do it only where its grant
      // lets it update the session.
      const denial = await grantWriteDenial(await answerGrantWrite(id));
      if (denial) return c.json({ error: denial }, 403);
      if (!isUuid(id)) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      const raw = await c.req.json().catch(() => null);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          { error: "Invalid request body", details: parsed.error.flatten() },
          400
        );
      }
      try {
        const session = await db.query.focusSessions.findFirst({
          where: eq(focusSessions.id, id),
        });
        if (!session) {
          return c.json({ error: `Focus session ${id} not found` }, 404);
        }
        const acting = await resolveRowActingContext(c, session, {
          notFound: `Focus session ${id} not found`,
        });
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);

        const result = await run({
          sessionId: session.id,
          userId: acting.userId,
          agentUserId: c.get("agentUserId") as string | undefined,
          body: parsed.data,
        });
        switch (result.status) {
          case "not_found":
            return c.json({ error: `Focus session ${id} not found` }, 404);
          case "unknown_label":
            return c.json(
              {
                error: `This session declares no output labelled "${parsed.data.expectedLabel}"`,
              },
              404
            );
          case "already_done":
            return c.json(
              {
                error: `"${parsed.data.expectedLabel}" is already delivered`,
              },
              400
            );
          case "ask_revised":
            return c.json(
              {
                error: describeAnswerRefusal(
                  result,
                  parsed.data.expectedLabel,
                  id
                ).message,
              },
              409
            );
          case "ref_unreachable":
          case "ask_refused":
            // Named, never defaulted: the `default` below is the SUCCESS arm,
            // so an unhandled refusal would answer 200 with no label at all.
            return c.json({ error: result.reason }, 400);
          case "not_asked":
            // Not a refusal: the question was moot before it was asked.
            // Nothing was handed over; the line says why.
            return c.json({
              ok: true as const,
              status: "not_asked" as const,
              expectedLabel: parsed.data.expectedLabel,
              message: result.reason,
              resolvesWhen: result.resolvesWhen,
            });
          default:
            return c.json({
              ok: true as const,
              expectedLabel: result.expectedLabel,
              kind: result.kind,
              ...(result.blockGuidelines
                ? { blockGuidelines: result.blockGuidelines }
                : {}),
              ...("hint" in result && result.hint ? { hint: result.hint } : {}),
              ...("warnings" in result && result.warnings?.length
                ? { warnings: result.warnings }
                : {}),
              // ONE CARD PER QUESTION: the open card it was filed on instead.
              ...("deduped" in result && result.deduped
                ? { deduped: result.deduped }
                : {}),
              ...("resolvesWhen" in result && result.resolvesWhen
                ? { resolvesWhen: result.resolvesWhen }
                : {}),
              ...("derived" in result && result.derived
                ? { derived: result.derived }
                : {}),
            });
        }
      } catch (err) {
        logger.error({ err, id }, `focus-sessions.${path}Output failed`);
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err) as never
        );
      }
    });
  };

  slotOwnershipRoute(
    "block",
    ({ sessionId, userId, agentUserId, body }) =>
      fileAsk({
        sessionId,
        userId,
        ...(body as z.infer<typeof BlockOutputBodySchema>),
        // AFTER the body spread: the actor is the auth context's, never a
        // body field that happens to share the name.
        agentUserId,
      }),
    BlockOutputBodySchema
  );

  slotOwnershipRoute(
    "unblock",
    ({ sessionId, userId, body }) =>
      unblockExpectedOutput({
        sessionId,
        userId,
        ...(body as z.infer<typeof UnblockOutputBodySchema>),
      }),
    UnblockOutputBodySchema
  );

  /**
   * POST /focus-sessions/:id/outputs/complete
   *
   * The Hub door for CLAIMING a declared deliverable. The PATCH door refuses
   * `completeOutput` (it takes no row lock: `unsupportedUpdateFieldError`), so
   * an in-pod run, whose only door is Hub REST, could declare outputs and never
   * claim one (run audit 80005d94, 10 Nov 2026). `claimSessionOutput` calls the
   * ONE service the MCP door calls (`updateFocusSession`, `completeOutput`
   * only): the row lock, the human-slot floor, the evidence verdict and
   * governance are its, never a second copy here.
   * Owner-floored like the block door (`resolveRowActingContext`).
   */
  app.post("/focus-sessions/:id/outputs/complete", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    // A key bounded to a space or project must hold write on the session's
    // own place (the rung the unblock and answer doors run).
    const denial = await grantWriteDenial(await answerGrantWrite(id));
    if (denial) return c.json({ error: denial }, 403);
    const raw = await c.req.json().catch(() => null);
    const parsed = CompleteOutputBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    try {
      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, id),
      });
      if (!session) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      const acting = await resolveRowActingContext(c, session, {
        notFound: `Focus session ${id} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const { claimSessionOutput } =
        await import("../../../services/focus-sessions/claim-output.js");
      const result = await claimSessionOutput({
        sessionId: session.id,
        userId: acting.userId,
        // The verified acting agent (auth context), never a body field.
        agentUserId: c.get("agentUserId") as string | undefined,
        output: parsed.data.output,
      });
      switch (result.status) {
        case "not_found":
          return c.json({ error: `Focus session ${id} not found` }, 404);
        case "denied":
          return c.json({ error: result.reason }, 403);
        case "proposed":
          return jsonGoverned(c, {
            status: "proposed",
            message: proposedMessageFor(
              result.proposalType,
              "The claim was proposed for review"
            ),
            proposalId: result.proposalId,
            ...(result.proposalType
              ? { proposalType: result.proposalType }
              : {}),
            summary: result.summary,
            reviewPath: result.reviewPath,
            reviewUrl: result.reviewUrl,
          });
        case "updated": {
          const report = result.completeOutput;
          return c.json({
            ok: report?.result === "completed" || report?.result === "claimed",
            result: report?.result ?? "no_match",
            output: parsed.data.output,
            ...(report?.message ? { message: report.message } : {}),
          });
        }
        default:
          // A lifecycle conflict: the session moved under the claim.
          return c.json(result, 409);
      }
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.completeOutput failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/outputs/answer
   *
   * The person ANSWERS what an agent asked about a slot — the Hub twin of
   * tRPC `focusSessions.answerOutput`, and the SAME service
   * (`answerSessionSlot`) the owner's room reply reaches, so the tray and the
   * room cannot answer one question two ways. The label rides in the BODY for
   * the reason `DelegateOutputBodySchema` documents.
   *
   * A PERSON'S door: an AGENT key is refused (403). Hub REST is also the
   * agents' door, and an agent answering its own question is the self-graded
   * homework the attestation door refuses for the same reason. Owner-floored
   * by the service (404 for missing and not-yours alike).
   */
  app.post("/focus-sessions/:id/outputs/answer", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    if (c.get("agentUserId")) {
      return c.json(
        { error: "Only the person can answer — an agent key cannot." },
        403
      );
    }
    const id = c.req.param("id");
    // The tRPC twin's grant rung (focusSessions.answerOutput): the session's
    // own space + project name the key's reach.
    const denial = await grantWriteDenial(await answerGrantWrite(id));
    if (denial) return c.json({ error: denial }, 403);
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = AnswerOutputBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      // The role's act `ask.answer`, at the session's own space and project.
      await assertRoleMayAnswerSession(acting.userId, id);
      const label = parsed.data.expectedLabel ?? "";
      if (parsed.data.rejectRelayed) {
        const corrected = await correctRelayedAnswer({
          sessionId: id,
          userId: acting.userId,
          expectedLabel: parsed.data.expectedLabel,
          questionId: parsed.data.questionId,
        });
        if (corrected.status !== "corrected") {
          const refusal = answerRefusal(corrected, label, id);
          return c.json({ error: refusal.error }, refusal.status);
        }
        return c.json({ ok: true as const, ...corrected });
      }
      const result = await answerSessionSlot({
        sessionId: id,
        userId: acting.userId,
        expectedLabel: label,
        text: parsed.data.text,
        value: parsed.data.value,
        askFingerprint: parsed.data.askFingerprint,
        askVersion: parsed.data.askVersion,
        expectedGranteeId: parsed.data.expectedGranteeId,
        secretUses: parsed.data.secretUses,
        confirmRelayed: parsed.data.confirmRelayed,
      });
      if (result.status !== "answered") {
        const refusal = answerRefusal(result, label, id);
        return c.json({ error: refusal.error }, refusal.status);
      }
      return c.json({
        ok: true as const,
        expectedLabel: result.expectedLabel,
        kind: result.kind,
        answer: result.answer,
        handedBack: result.handedBack,
        messageId: result.messageId,
        questionId: result.questionId,
        wokeAgentType: result.wokeAgentType,
        triggered: result.triggered,
        ...(result.decision ? { decision: result.decision } : {}),
        ...(result.secretGrant ? { secretGrant: result.secretGrant } : {}),
      });
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.answerOutput failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/outputs/attest
   *
   * The person closes an `act` ask ("I signed it", "I sent it") — the Hub twin
   * of tRPC `focusSessions.attestOutput`, and the SAME service
   * (`attestSessionSlot`), so the one rule for who may stamp a slot `done`
   * lives in one place. The answer door refuses an `act` ask (it closes
   * through attest), which left a person's app token with no way to close it.
   *
   * A PERSON'S door, as `/outputs/answer`: an AGENT key is refused (403), an
   * agent attesting that a human did the thing is the self-graded homework the
   * attestation exists to refuse. Grant rung: `answerGrantWrite`, the answer
   * doors' (`session.update` on the session's own space and project).
   */
  app.post("/focus-sessions/:id/outputs/attest", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    if (c.get("agentUserId")) {
      return c.json(
        { error: "Only the person can attest — an agent key cannot." },
        403
      );
    }
    const id = c.req.param("id");
    const denial = await grantWriteDenial(await answerGrantWrite(id));
    if (denial) return c.json({ error: denial }, 403);
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = AttestOutputBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const result = await attestSessionSlot({
        sessionId: id,
        userId: acting.userId,
        expectedLabel: parsed.data.expectedLabel,
        askFingerprint: parsed.data.askFingerprint,
        askVersion: parsed.data.askVersion,
      });
      if (result.status !== "attested") {
        const refusal = attestRefusal(result, parsed.data.expectedLabel, id);
        return c.json({ error: refusal.error }, refusal.status);
      }
      return c.json({
        ok: true as const,
        expectedLabel: result.expectedLabel,
        kind: result.kind,
        messageId: result.messageId,
        questionId: result.questionId,
        wokeAgentType: result.wokeAgentType,
        triggered: result.triggered,
      });
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.attestOutput failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/answers/relay
   *
   * An AGENT relays what the person said in a chat to the question it asked —
   * the Hub twin of MCP `synap_relay_answer`, the same service
   * (`relaySessionAnswer`, which documents who may relay what, and the stakes
   * rule). A PERSON's key is refused (403): a person answers through
   * `/outputs/answer`, and a relay with no agent to name would be a tap with
   * a forged label. Owner-floored by the service (the acting person).
   */
  app.post("/focus-sessions/:id/answers/relay", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const agentUserId = c.get("agentUserId") as string | undefined;
    if (!agentUserId) {
      return c.json(
        {
          error:
            "Only an agent relays an answer — a person answers through /outputs/answer.",
        },
        403
      );
    }
    const id = c.req.param("id");
    // The grant rung runs inside the service (`relaySessionAnswer`), so the
    // MCP twin cannot skip it.
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = RelayAnswerBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const result = await relaySessionAnswer({
        sessionId: id,
        userId: acting.userId,
        agentUserId,
        ...parsed.data,
      });
      if (
        result.status !== "relayed" &&
        result.status !== "awaiting_tap" &&
        result.status !== "withdrawn"
      ) {
        const refusal = describeRelayRefusal(result, {
          sessionId: id,
          slotLabel: parsed.data.slotLabel,
        });
        const status =
          refusal.code === "NOT_FOUND"
            ? 404
            : refusal.code === "CONFLICT"
              ? 409
              : refusal.code === "FORBIDDEN"
                ? 403
                : 400;
        return c.json({ error: refusal.message }, status);
      }
      return c.json({ ok: true as const, ...result });
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.relayAnswer failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * GET /focus-sessions/:id/answers?since=<iso>&limit=<n>
   *
   * The POLL door for agents the pod cannot wake (Claude Code, claude.ai,
   * Raycast — `synap session wait` is built on it). Contract:
   * `list-session-answers.ts`. Owner-floored; a failed read is a 500, never
   * an empty page a waiter would sit on.
   */
  app.get("/focus-sessions/:id/answers", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const q = SessionAnswersQuerySchema.safeParse({
      since: c.req.query("since"),
      limit: c.req.query("limit"),
    });
    if (!q.success) {
      return c.json(
        { error: "Invalid query", details: q.error.flatten() },
        400
      );
    }
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const page = await listSessionAnswers({
        sessionId: id,
        userId: acting.userId,
        since: q.data.since ? new Date(q.data.since) : null,
        limit: q.data.limit,
      });
      if (!page) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      // An AGENT reading the answers is the "Picked up" moment (G5); a person
      // polling their own session never stamps it.
      const pickedUpBy = c.get("agentUserId") as string | undefined;
      if (pickedUpBy && page.answers.length > 0) {
        await stampAnswersPickedUp({
          sessionId: id,
          answers: page.answers,
        }).catch((err) =>
          logger.warn({ err, id }, "focus-sessions.answers: receipt failed")
        );
      }
      return c.json(page);
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.answers failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * GET /focus-sessions/:id/answers/wait?since=<iso>&timeoutSeconds=<n>
   *
   * The bounded LONG-POLL twin of `/answers` (V1 G4) — what
   * `synap_wait_for_answer` runs over MCP. Contract: `wait-for-answers.ts`.
   * Static-suffix route on a distinct path, so it cannot shadow `/answers`.
   */
  app.get("/focus-sessions/:id/answers/wait", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const q = SessionAnswersWaitQuerySchema.safeParse({
      since: c.req.query("since"),
      timeoutSeconds: c.req.query("timeoutSeconds"),
      limit: c.req.query("limit"),
      events: c.req.query("events"),
      knownStage: c.req.query("knownStage"),
      stamp: c.req.query("stamp"),
    });
    if (!q.success) {
      return c.json(
        { error: "Invalid query", details: q.error.flatten() },
        400
      );
    }
    const kinds = parseSessionChangeKinds(q.data.events);
    if (!kinds.ok) return c.json({ error: kinds.error }, 400);
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      // A replaced run (0510, the run fence) waits for nothing: told at once.
      const fence = await readRequestRunFence();
      if (fence) {
        return c.json({ superseded: true, ...runSupersededBody(fence) });
      }
      const agentUserId = (c.get("agentUserId") as string | undefined) ?? null;
      const common = {
        sessionId: id,
        userId: acting.userId,
        since: q.data.since ? new Date(q.data.since) : null,
        timeoutSeconds: q.data.timeoutSeconds,
        limit: q.data.limit,
        // An AGENT key's read is the "Picked up" moment; a person's never is;
        // `stamp=false` is a peek (a watcher), which never stamps either.
        stampReceipt: Boolean(agentUserId) && q.data.stamp !== "false",
        agentUserId,
        signal: c.req.raw.signal,
      };
      const result = kinds.kinds
        ? await waitForSessionChanges({
            ...common,
            kinds: kinds.kinds,
            ...(q.data.knownStage !== undefined
              ? { knownStage: q.data.knownStage || null }
              : {}),
          })
        : await waitForSessionAnswers(common);
      if (!result) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      return c.json(result);
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.answers.wait failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/run-claim  `{process: "<host>:<pid>:<launchedAtMs>"}`
   *
   * THE run claim (0510, plan d8d386c6 item 1, `run-fence.ts` `claimRun`):
   * the worker's key claims the session for the run it is about to launch,
   * BEFORE launching it. 200 `{epoch, claimedAt}` (the same again for the
   * same process; a resume is a new process, so a new claim); 409
   * `{code: "RUN_HELD", heldBy: {process, computer, since}}` when another
   * worker run of the session is live and not replaced (do not launch); 409
   * `{code: "RUN_SUPERSEDED", by, epoch, message}` when this process was
   * already replaced; 426 `{code: "cli_outdated", minimum, current,
   * computer}` when its `X-Synap-Runner` is below the minimum CLI (the one
   * check, `cli-minimum.ts`); 403 `{code: "SESSION_NOT_YOURS"}` when the
   * session is not the key's person's, has ended, or does not have the
   * calling agent on its roster (never 404: the CLI reads a 404 as an older
   * pod and launches). Every other worker run is fenced by a claim.
   */
  app.post("/focus-sessions/:id/run-claim", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} is not a session id.` }, 400);
    }
    const apiKeyId = getRequestApiKeyId();
    if (!apiKeyId) {
      return c.json({ error: "A run is claimed with a key." }, 403);
    }
    const agentUserId = (c.get("agentUserId") as string | undefined) ?? null;
    // A CLI below the minimum starts no run (plan d8d386c6 §2, the one check).
    const outdated = cliOutdatedRefusal(c.req.header(RUNNER_PROGRAM_HEADER));
    if (outdated) {
      return c.json(
        { ...outdated, computer: await computerOfAgent(agentUserId) },
        426
      );
    }
    const body = RunClaimBodySchema.safeParse(
      await c.req.json().catch(() => null)
    );
    const proc = body.success ? parseProcessIdentity(body.data.process) : null;
    if (!proc) {
      return c.json(
        {
          error:
            'process must be the run\'s "<host>:<pid>:<launchedAtMs>" (its X-Synap-Process).',
        },
        400
      );
    }
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      // The claim is a write on the session: the key's grant must allow a
      // session update where the session counts (the PATCH door's check,
      // `sessionGrantWorkspaceId`). A session that is not the person's is
      // `claimRun`'s refusal (SESSION_NOT_YOURS below, never 404).
      const [place] = await db
        .select({
          workspaceId: focusSessions.workspaceId,
          projectId: focusSessions.projectId,
          metadata: focusSessions.metadata,
        })
        .from(focusSessions)
        .where(
          and(eq(focusSessions.id, id), eq(focusSessions.userId, acting.userId))
        )
        .limit(1);
      if (place) {
        const write = {
          subjectType: "focus_session",
          action: "update",
          projectId: place.projectId,
          data: { id },
        } as const;
        const denial = await grantWriteDenial({
          ...write,
          workspaceId: await sessionGrantWorkspaceId(place, write),
        });
        if (denial) return c.json({ error: denial }, 403);
      }
      // The row's client: the request's named conversation, else the key's.
      const requestKey = getRequestClientKey();
      const named = parseRunnerClientKey(requestKey);
      const result = await claimRun({
        sessionId: id,
        ownerId: acting.userId,
        agentUserId,
        apiKeyId,
        processKey: proc.key,
        clientKey:
          named && requestKey ? requestKey : `key:${apiKeyId.toLowerCase()}`,
        harness: named?.harness ?? "",
        conversationId: named?.conversationId ?? "",
        launchedBy: getRequestRunReport()?.launchedBy,
      });
      switch (result.status) {
        case "claimed":
          return c.json({ epoch: result.epoch, claimedAt: result.claimedAt });
        case "held":
          return c.json({ code: "RUN_HELD", heldBy: result.heldBy }, 409);
        case "superseded":
          return c.json(runSupersededBody(result.fence), 409);
        case "not_yours":
          return c.json(
            {
              code: "SESSION_NOT_YOURS",
              error: `Focus session ${id} is not this key's person's, has ended, or does not have this agent on it (or does not exist): no run is claimed on it.`,
            },
            403
          );
      }
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.run-claim failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:id/code-pass    `{process, epoch, repos?}`
   * POST /focus-sessions/:id/github-pass  `{process, epoch, repositories?}`
   *
   * THE code pass (design 2763e190 G2b, `services/github/github-pass.ts`): a
   * token narrowed to the person's allowed repositories, for the live claimed
   * run only. `Cache-Control: no-store`; the token is never logged. The two
   * doors differ by their words alone (`door`): the body's repositories key
   * and the answer's shape.
   */
  const passDoor =
    (door: "code-pass" | "github-pass") =>
    async (c: Context<{ Variables: HubVariables }>) => {
      c.header("Cache-Control", "no-store");
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
      }
      const id = c.req.param("id") ?? "";
      if (!isUuid(id)) {
        return c.json(
          { error: `Focus session ${id} is not a session id.` },
          400
        );
      }
      const apiKeyId = getRequestApiKeyId();
      const agentUserId = (c.get("agentUserId") as string | undefined) ?? null;
      if (!apiKeyId || !agentUserId) {
        return c.json(
          {
            code: "SESSION_NOT_YOURS",
            error: "A code pass is for an agent's run, asked with its key.",
          },
          403
        );
      }
      const raw: unknown = await c.req.json().catch(() => null);
      const code = CodePassBodySchema.safeParse(raw);
      const github = GithubPassBodySchema.safeParse(raw);
      const ask =
        door === "code-pass"
          ? code.success && { ...code.data, asked: code.data.repos }
          : github.success && {
              ...github.data,
              asked: github.data.repositories,
            };
      const proc = ask ? parseProcessIdentity(ask.process) : null;
      if (!ask || !proc) {
        return c.json(
          {
            error: `Send {process: "<host>:<pid>:<launchedAtMs>", epoch: <the run-claim epoch>, ${door === "code-pass" ? "repos" : "repositories"}?: ["owner/name", ...]}.`,
          },
          400
        );
      }
      try {
        const acting = await resolveActingContext(c, {});
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);
        const [place] = await db
          .select({
            workspaceId: focusSessions.workspaceId,
            projectId: focusSessions.projectId,
            metadata: focusSessions.metadata,
          })
          .from(focusSessions)
          .where(
            and(
              eq(focusSessions.id, id),
              eq(focusSessions.userId, acting.userId)
            )
          )
          .limit(1);
        if (place) {
          // The pass leads to writes on the session's work: the key's grant
          // must allow a session update where it counts (the claim's check).
          const write = {
            subjectType: "focus_session",
            action: "update",
            projectId: place.projectId,
            data: { id },
          } as const;
          const denial = await grantWriteDenial({
            ...write,
            workspaceId: await sessionGrantWorkspaceId(place, write),
          });
          if (denial) return c.json({ error: denial }, 403);
        }
        const pass = await mintGithubPass({
          sessionId: id,
          ownerId: acting.userId,
          agentUserId,
          apiKeyId,
          processKey: proc.key,
          epoch: ask.epoch,
          repositories: ask.asked,
          workspaceId: place?.workspaceId ?? null,
        });
        return c.json(
          door === "code-pass"
            ? {
                host: GITHUB_HOST,
                username: GITHUB_TOKEN_USERNAME,
                secret: pass.token,
                expiresAt: pass.expiresAt,
                repos: pass.repositories,
              }
            : pass
        );
      } catch (err) {
        if (err instanceof GithubPassError) {
          if (err.code === "RUN_SUPERSEDED" && err.fence) {
            return c.json(runSupersededBody(err.fence), 409);
          }
          return c.json(
            {
              code: err.code,
              error: err.message,
              ...(err.cpCode ? { cpCode: err.cpCode } : {}),
            },
            err.status
          );
        }
        logger.error({ id }, `focus-sessions.${door} failed`);
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err) as never
        );
      }
    };
  app.post("/focus-sessions/:id/code-pass", passDoor("code-pass"));
  app.post("/focus-sessions/:id/github-pass", passDoor("github-pass"));

  app.post("/focus-sessions/:id/outputs", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = c.req.param("id");
    if (!isUuid(id)) {
      return c.json({ error: `Focus session ${id} not found` }, 404);
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = AttachOutputBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    const {
      kind,
      refId,
      label,
      expectedLabel,
      workspaceId: fallbackWorkspaceId,
    } = parsed.data;
    if (isReservedOutputLabel(expectedLabel)) {
      return c.json({ error: RESERVED_OUTPUT_LABEL_REFUSAL }, 400);
    }
    try {
      // Load by id, bind to the row's workspace (membership check) — the same
      // two steps `/used` and the PATCH door take.
      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, id),
      });
      if (!session) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }
      const acting = await resolveRowActingContext(c, session, {
        notFound: `Focus session ${id} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      // Who takes part in the session: its owner (or a key that may name them),
      // an agent it was handed to, a person seated in its room.
      const forOwner = namesOwner(c, session);
      if (!forOwner && !(await takesPart(c, session, acting.userId))) {
        return c.json({ error: `Focus session ${id} not found` }, 404);
      }

      // MEMBERSHIP FLOOR on the FALLBACK lens. `resolveRowActingContext` above
      // membership-checks the SESSION's workspace, but the body's
      // `workspaceId` is bare request input and was never checked: a caller
      // could file the row into a workspace they do not belong to, and the
      // `artifacts` visibility rule (workspace rows follow membership) would
      // hand it to that workspace's members. Gated on the ACTING user.
      if (!session.workspaceId && fallbackWorkspaceId) {
        try {
          await assertWorkspaceWrite(db, acting.userId, {
            workspaceId: fallbackWorkspaceId,
          });
        } catch {
          return c.json(
            { error: "You are not a member of this resource's workspace." },
            403
          );
        }
      }

      // The object the output POINTS AT must already be visible to the SESSION
      // OWNER — otherwise attaching it and re-reading the room leaks its live
      // title. Same floor, same reason, as the tRPC door. Somebody else who
      // attaches it must see it too: the room says its title to them.
      const refVisible = async (userId: string) =>
        isOutputRefVisible({ userId, kind, refId });
      if (
        !(await refVisible(session.userId)) ||
        (!forOwner && !(await refVisible(acting.userId)))
      ) {
        return c.json({ error: `No ${kind} ${refId} you can access` }, 404);
      }

      const outputId = await recordSessionArtifact({
        sessionId: session.id,
        // A pod-personal session files a pod-personal output; the body's
        // `workspaceId` is only a fallback for a session with no lens.
        workspaceId: session.workspaceId ?? fallbackWorkspaceId ?? null,
        // Owner of the ledger row is the session's owner, even when an agent
        // acted — the same rule `recordSessionArtifact` documents.
        userId: session.userId,
        kind,
        refId,
        title: label ?? refId,
        expectedLabel,
        agentUserId: c.get("agentUserId") as string | undefined,
      });
      if (!outputId) {
        return c.json({ error: "Could not record the session output" }, 500);
      }
      return c.json({ ok: true as const, outputId });
    } catch (err) {
      logger.error({ err, id }, "focus-sessions.outputs failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /focus-sessions/:sessionId/complete-run
   *
   * The IS ends a turn on a session-scoped channel: settle the session's LIVE
   * playbook_run from how the turn ended (`run-turn-end.ts`, B8 2026-10-21).
   * No body / `outcome: 'completed'` → the run completes (the old behaviour).
   * `outcome: 'stopped'` + `reason: 'turn_budget' | 'max_steps'` → the run stays LIVE: it
   * continues on its own up to N times, then the person is asked.
   * `outcome: 'failed'` + `reason: 'read_failed' | 'turn_error' |
   * 'budget_exceeded'` → the run ends failed and its session closes failed.
   * Best-effort on "no run": a session that is not a playbook run is a
   * normal 200.
   */
  app.post("/focus-sessions/:sessionId/complete-run", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }

    const sessionId = c.req.param("sessionId");
    if (!isUuid(sessionId)) {
      return c.json({ error: `Focus session ${sessionId} not found` }, 404);
    }

    // An empty body is an IS that predates the report: `completed`.
    const rawText = await c.req.text().catch(() => "");
    let raw: unknown = {};
    if (rawText.trim()) {
      try {
        raw = JSON.parse(rawText);
      } catch {
        return c.json({ error: "Body is not valid JSON" }, 400);
      }
    }
    const parsed = completeRunBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          error: `Invalid complete-run body: ${parsed.error.issues
            .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
            .join("; ")}`,
        },
        400
      );
    }

    try {
      // Load the session to resolve the acting context (membership check).
      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, sessionId),
      });
      if (!session) {
        return c.json({ error: `Focus session ${sessionId} not found` }, 404);
      }

      const acting = await resolveRowActingContext(c, session, {
        notFound: `Focus session ${sessionId} not found`,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      if (!isAiService(c) && !(await takesPart(c, session, acting.userId)))
        return c.json({ error: `Focus session ${sessionId} not found` }, 404);

      // Only the run's OWN turn ends its run. A parallel branch's turn (a
      // sub-agent's task, posted into a child channel and answered later)
      // carries the parent's session so its writes keep the run's rule, so it
      // could report the parent run ended mid-work. The turn's channel is the
      // one its pod-signed delegation was minted for (never the caller's
      // word): a child channel that is not the session's own room is a
      // branch, and is refused. Nothing is settled.
      const turnChannelId = getTurnChannelId();
      if (turnChannelId && turnChannelId !== session.channelId) {
        const turnChannel = await db.query.channels.findFirst({
          where: eq(channels.id, turnChannelId),
          columns: { parentChannelId: true },
        });
        if (turnChannel?.parentChannelId) {
          return c.json(
            {
              error:
                "A branch's turn cannot end its parent's run: only the run's own turn ends it. Nothing was settled.",
              code: "BRANCH_TURN_CANNOT_END_RUN",
            },
            409
          );
        }
      }

      // Find the running playbook_run for this session.
      const [run] = await db
        .select()
        .from(playbookRuns)
        .where(
          and(
            eq(playbookRuns.sessionId, sessionId),
            // LIVE (running | waiting_on_you) — a parked run completes too.
            liveRunStatusWhere(playbookRuns.status)
          )
        )
        .limit(1);

      if (!run) {
        return c.json({ status: "no-running-run" as const });
      }

      const status = await settleRunTurnEnd({
        run,
        session: {
          id: session.id,
          userId: session.userId,
          channelId: session.channelId ?? null,
        },
        body: parsed.data,
        askingAgentUserId: (c.get("agentUserId") as string | undefined) ?? null,
      });
      return c.json({ status });
    } catch (err) {
      logger.error({ err, sessionId }, "focus-sessions.complete-run failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });
}
