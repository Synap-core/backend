/**
 * Focus Sessions tRPC Router
 *
 * Goal-bound user work sessions — workflow-side, not data-side.
 * Uses `protectedProcedure` (Kratos session cookie) since sessions
 * span workspaces and are owned by the authenticated user.
 */

import { assertKeyMayWrite } from "../utils/assert-key-may-write.js";
import { z } from "zod";
import { router, protectedProcedure, credentialProcedure } from "../trpc.js";
import { doorMeta } from "../access/door-rule.js";
import { TRPCError } from "@trpc/server";
import { SESSION_START_PROPOSED } from "@synap-core/types/cell-bridge";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import {
  and,
  assertGrantScoped,
  capabilities,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  links,
  vaultGrants,
  workUnitActorOf,
  writeSessionPatch,
  type RosterReplaced,
} from "@synap/database";
import type { FocusSession } from "@synap/database/schema";
import { withParentSessionId } from "../services/focus-sessions/parent-lineage.js";
import {
  readLeanSession,
  readSessionDeploys,
} from "../services/focus-sessions/session-lean.js";
import { sessionListConditions } from "../services/focus-sessions/session-list-conditions.js";
import { SESSION_QUERY_MAX_CHARS } from "../services/focus-sessions/session-topics.js";
import {
  resolveSessionSubject,
  sessionSubjectInputSchema,
} from "../services/focus-sessions/session-subject.js";
import { paginatedInput, buildPaginatedResponse } from "../utils/pagination.js";

import { createFocusSession } from "../services/focus-sessions/create-session.js";
import {
  objectRoomOf,
  roomRefusal,
} from "../services/focus-sessions/session-room.js";
import {
  startOrchestrator,
  startOrchestratorInputSchema,
} from "../services/focus-sessions/start-orchestrator.js";
import {
  goalCriterionKeysSchema,
  sessionEvidenceSchema,
  storedSessionCriteriaSchema,
} from "../schemas/session-criteria.js";
import { criteriaWithGoalKeys } from "../services/tracks/goal-run-criteria.js";
import { playbookStagesSchema } from "../schemas/playbook-stage.js";
import {
  normalizeSessionTitle,
  SESSION_TITLE_MAX,
  titleSourcePatch,
  type SessionVerdict,
  projectSessionRecall,
} from "@synap-core/types/focus-sessions";
import {
  closedRunRefusal,
  isCancelledRunReopen,
  isTerminalSessionStatus,
  SESSION_STATUSES,
  UPDATABLE_SESSION_STATUSES,
} from "../services/focus-sessions/session-statuses.js";
import {
  listSessionOutputsWithOutcomes,
  listOutputsForSessions,
} from "../services/focus-sessions/session-outputs.js";
import { attachLastAgentActivity } from "../services/focus-sessions/agent-activity.js";
import { sessionSettledAtSql } from "../services/focus-sessions/session-status-filter.js";
import {
  LANDED_SESSION_STATUSES,
  LANDED_SINCE_MAX,
  summarizeSessionOutputs,
  type SessionLiveness,
} from "@synap-core/types/landed";
import { readSessionUsage } from "../services/focus-sessions/session-usage.js";
import { loadSessionActivity } from "../services/runs/session-activity.js";
import {
  SESSION_WORKING_WINDOW_MS,
  type SessionActivityLive,
} from "@synap-core/types/run-activity";
import {
  recordSessionArtifact,
  SESSION_ARTIFACT_KINDS,
} from "../services/focus-sessions/record-session-artifact.js";
import { isOutputRefVisible } from "../services/focus-sessions/assert-output-ref-visible.js";
import { sessionTargetsSchema } from "../services/focus-sessions/session-targets-wire.js";
import type { SessionTargetsWrite } from "../services/focus-sessions/session-targets.js";
import type { FollowOutcome } from "../services/focus-sessions/follow-playbook.js";
import type { StageSubjectStatusOutcome } from "../services/focus-sessions/stage-subject-status.js";
import { delegateExpectedOutput } from "../services/focus-sessions/delegate-output.js";
import { IMPORT_RUN_ITEM_STATUSES } from "../services/focus-sessions/import-run-model.js";
import { type BlockExpectedOutputResult } from "../services/focus-sessions/block-output.js";
import { fileAsk } from "../services/focus-sessions/file-ask.js";
import { fileAskList } from "../services/focus-sessions/file-ask-list.js";
import { BLOCKED_REASONS, readCriteria } from "@synap/playbooks";
import {
  answerDoorInputIssue,
  answerGrantWrite,
  answerSessionSlot,
  attestSessionSlot,
  correctRelayedAnswer,
  describeAnswerRefusal,
  notMineSessionSlot,
  type AttestSessionSlotResult,
} from "../services/focus-sessions/session-answer.js";
import {
  describeProvideRefusal,
  loadOwedProvideAsk,
  readProvideOptions,
} from "../services/focus-sessions/provide-options.js";
import { readProvideSecretUse } from "../services/focus-sessions/provide-secret-use.js";
import {
  askAboutSlot,
  ASK_ABOUT_SLOT_NOTE_MAX,
} from "../services/focus-sessions/ask-about-slot.js";
import {
  AskAnswerValueSchema,
  ASK_CHANGED_PREFIX,
  ASK_INVALID_PREFIX,
  PROVIDE_SECRET_USES,
  SLOT_MOVED_ON_PHRASES,
  askSlotAnswer,
} from "@synap-core/types/ask";
import { SLOT_ANSWER_TEXT_MAX } from "../services/focus-sessions/answer-slot.js";
import {
  listSessionAnswers,
  SESSION_ANSWERS_MAX_LIMIT,
} from "../services/focus-sessions/list-session-answers.js";
import { listOwedSlots } from "../services/focus-sessions/owed-outputs.js";
import { readSessionDocument } from "../services/session-document/upsert-section.js";
import {
  isReservedOutputLabel,
  RESERVED_OUTPUT_LABEL_REFUSAL,
} from "../services/session-document/label.js";

import {
  expectedOutputWireSchema,
  outputRefWireSchema,
  mergeExpectedOutputs,
  dedupeOpenQuestions,
} from "../services/focus-sessions/update-session.js";
import {
  addSessionBlocker,
  removeSessionBlocker,
  attachSessionEdges,
  type SessionEdges,
} from "../services/focus-sessions/session-blocked-by.js";
import { recordSessionSpawn } from "@synap/database";
import { recordSessionEdited } from "../services/focus-sessions/session-edited-event.js";
import {
  attachSessionOutputDependencies,
  type SessionOutputDependencies,
} from "../services/focus-sessions/session-output-edges.js";
import {
  acceptFromTriage,
  discardFromTriage,
  projectTriage,
  type TriageProjection,
} from "../services/focus-sessions/triage.js";
import {
  SESSION_KINDS,
  projectSessionKind,
  type SessionKind,
} from "../services/focus-sessions/session-kind.js";
import { spawnProjectFromSession } from "../services/focus-sessions/spawn-project.js";
import { revertConversion } from "../services/focus-sessions/session-conversion.js";
import { revertSession } from "../services/focus-sessions/revert-session.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { getDb } from "@synap/database";
import {
  getLinksFor,
  createLinks,
  getCapabilityMemberParts,
} from "../services/links/links-service.js";
import { writeSessionGrantApprovalRows } from "../services/capabilities/grant-approval-rows.js";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import {
  attachSessionWorkedBy,
  resolveSessionWorkedByFilter,
  sessionWorkedByInputShape,
  type SessionWorkedBy,
} from "../services/focus-sessions/session-worked-by.js";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { ScopeFilterShape, resolveScope } from "../utils/scope-filter.js";
import { requireUserId } from "../utils/user-scoped.js";
import {
  clearAskLater,
  setAskLater,
} from "../services/focus-sessions/ask-later.js";
import { loadVisibleProject } from "../services/projects/load-visible-project.js";
import { canUserSeeChannel } from "../utils/channel-visibility.js";
import {
  assertRoleMayAnswerSession,
  assertRoleMayInteract,
} from "../utils/role-interaction.js";
import {
  attachNextMove,
  type SessionUnitCounts,
} from "../services/focus-sessions/session-path-sections.js";
import {
  attachSessionInteractions,
  type SessionInteractionsSection,
} from "../services/focus-sessions/session-interactions.js";
import type { ContinuationNextMove } from "../services/focus-sessions/continuation-packet.js";
import { aiRateLimitMiddleware } from "../middleware/ai-rate-limit.js";
import {
  rosterReadFor,
  sessionReadableWhere,
} from "../access/session-visibility.js";
import {
  withViewerRole,
  type SessionViewerRole,
} from "../services/focus-sessions/viewer-role.js";
import {
  withSessionParticipants,
  type SessionParticipants,
} from "../services/focus-sessions/participants.js";
import {
  attachSessionLiveness,
  projectSessionRows,
  queryUserSessions,
} from "../services/focus-sessions/session-list-rows.js";
import {
  attachSessionHolder,
  type SessionHolderSection,
} from "../services/focus-sessions/session-holder.js";
import {
  buildWorkGraph,
  toWorkGraphAppNode,
  WORK_GRAPH_DEFAULT_WINDOW_HOURS,
  WORK_GRAPH_MAX_WINDOW_HOURS,
} from "../services/focus-sessions/work-graph.js";
import { moveHoldInputShape } from "../services/lifecycle/hold-input.js";
import {
  lifecycleConflictError,
  lifecycleConflictOf,
} from "../services/lifecycle/conflict.js";
import { sessionMoveRefusal } from "../services/focus-sessions/update-session.js";
import {
  REMOVE_AS,
  removalCause,
  tellRoomOfRosterReplace,
} from "../services/focus-sessions/child-run-acts.js";

// ── Shared input fragment ──────────────────────────────────────────────────

// The ONE wire shape for a declared deliverable, imported rather than
// re-declared: a narrower local copy STRIPS the server-owned slot fields
// (`delegatedTo`, `returnedReason`, `satisfiedByProposalId`, …) out of any
// array a client echoes back, before `mergeExpectedOutputs` can carry them.
const expectedOutputItemSchema = expectedOutputWireSchema;

/**
 * The ONE error mapping for the slot-ownership doors — `blockOutput` and
 * `unblockOutput` answer the same four failures for the same reasons, so they
 * share one translation rather than two that can drift into two different
 * sentences about the same missing label.
 */
function slotOwnershipResult(
  result: BlockExpectedOutputResult | AttestSessionSlotResult,
  input: { sessionId: string; expectedLabel: string }
) {
  switch (result.status) {
    case "not_found":
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `Focus session ${input.sessionId} not found`,
      });
    case "unknown_label":
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `This session ${SLOT_MOVED_ON_PHRASES.unknownLabel} "${input.expectedLabel}"`,
      });
    case "already_done":
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `"${input.expectedLabel}" ${SLOT_MOVED_ON_PHRASES.alreadyDone}`,
      });
    case "ref_unreachable":
    case "ask_refused":
    case "not_asked":
      // Block only. The `default` below returns SUCCESS, so a refusal with no
      // case here would report `ok: true` while the pointer was dropped. A
      // question NOT ASKED (its fact already happened) handed nothing over:
      // said, like a refusal, with its line.
      throw new TRPCError({ code: "BAD_REQUEST", message: result.reason });
    case "not_owed_by_you":
      // Attestation only. A slot an AGENT still owes is not the human's to
      // close — and saying so out loud is the point: a bare 200 on an unchanged
      // row reads as "delivered" to whoever asked.
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `"${input.expectedLabel}" ${SLOT_MOVED_ON_PHRASES.notOwedByYou} — an agent still owes it`,
      });
    case "retired":
      // Attestation only. The `default` below returns SUCCESS, so a refusal
      // that is not named here reports `ok: true` with an undefined label —
      // exactly the "guard works, report lies" shape. Every refusal gets a case.
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `"${input.expectedLabel}" ${SLOT_MOVED_ON_PHRASES.retired}: there is nothing left to attest`,
      });
    case "ask_revised":
      // "I did this" and "Not mine": the answer doors' own words.
      throw new TRPCError(
        describeAnswerRefusal(result, input.expectedLabel, input.sessionId)
      );
    case "ask_changed":
      // Attestation only, when the caller bound it to a fingerprint (the
      // lock-screen "I did it"): the agent re-asked in between.
      throw new TRPCError({
        code: "CONFLICT",
        message: `${ASK_CHANGED_PREFIX} the question on "${input.expectedLabel}" changed since you opened it — here is the current one`,
      });
    case "answer_required":
      // Attestation only. The slot's ask wants the person's INPUT (a yes/no,
      // a pick, a form, a reference) — "I did this" would close it with the
      // agent's question unanswered.
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `${ASK_INVALID_PREFIX} "${input.expectedLabel}" asks for an answer — answer it rather than marking it done`,
      });
    default:
      return {
        ok: true as const,
        expectedLabel: result.expectedLabel,
        kind: result.kind,
      };
  }
}

/**
 * `focusSessions.answerOutput` input (W2 door contract — FE lanes code against
 * these names). `text` alone is today's free-text answer; `value` is the typed
 * answer to the slot's ask (`@synap-core/types/ask`), parsed — and a form's
 * secrets redacted — by `AskAnswerValueSchema`; `text` is then an optional
 * note. `askFingerprint` is `askFingerprint(ask)` of the ask the client showed.
 */
const AnswerOutputInputSchema = z
  .object({
    sessionId: z.string().uuid(),
    /** Required, except on a "Not what I said" that names `questionId`. */
    expectedLabel: z.string().min(1).max(500).optional(),
    text: z.string().max(SLOT_ANSWER_TEXT_MAX).optional(),
    value: AskAnswerValueSchema.optional(),
    askFingerprint: z.string().min(1).max(64).optional(),
    /** The `askVersion` of the card answered (absent there = 1). */
    askVersion: z.number().int().positive().optional(),
    /**
     * A secret answer: `provideOptions`' `secret.grant.agentUserId`, the
     * agent the person was told will read it. No read for anyone else.
     */
    expectedGranteeId: z.string().min(1).max(200).optional(),
    /**
     * A secret answer: the reads the person picked (`once` | `session`);
     * absent, the ask's own. `provideOptions`' `secret.grant.uses` is the
     * ask's.
     */
    secretUses: z.enum(PROVIDE_SECRET_USES).optional(),
    /**
     * The one-tap Confirm of a relay waiting on the slot (`pendingRelay`):
     * the relayed answer becomes the person's. Send no `text` / `value`.
     */
    confirmRelayed: z.literal(true).optional(),
    /**
     * "Not what I said": drop what an agent relayed (a pending relay, or a
     * relayed answer nobody confirmed) and give the question back to the
     * person (`correctRelayedAnswer`).
     */
    rejectRelayed: z.literal(true).optional(),
    /** With `rejectRelayed`: a slotless room question (its message id). */
    questionId: z.string().uuid().optional(),
    /**
     * Answer only a question that is still OPEN (the person's, not answered,
     * no relay waiting), checked under the answer's lock: an answer given
     * meanwhile refuses this one (CONFLICT, nothing written), never written
     * over it. A block's action sends it (`@synap-core/types/actions`
     * `answer-ask`); absent, a re-answer archives the first as before.
     */
    requireOpen: z.literal(true).optional(),
  })
  .superRefine((v, ctx) => {
    const issue = answerDoorInputIssue(v);
    if (issue) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue });
  });

// DERIVED from the ONE status vocabulary (`@synap-core/types/focus-sessions`),
// never hand-mirrored: a new `focus_sessions.status` value reaches this filter
// automatically instead of being silently unfilterable. `"all"` is a filter
// sentinel, not a stored state.
const statusFilterSchema = z
  .union([
    z.enum([...SESSION_STATUSES, "all"]),
    /**
     * A SET of statuses, because the alternative is narrowing AFTER the limit.
     *
     * ⚠️ MEASURED ON THE LIVE POD. Relay's Work tab shows the sessions that
     * still want you — the open four plus `stale` and `failed` — which this
     * filter could not express, so it asked for `"all"` and filtered on the
     * phone. The limit is applied HERE, before that filter: of 29 `work` rows,
     * the page of 20 carried 9 visible ones while 14 qualified, so FIVE
     * sessions that pass the rule never reached the device. Silently: no
     * error, no "load more", just a working list missing a third of itself.
     *
     * This is the same reasoning `sessionKindWhere` already states one file
     * over — "a page of runs must not consume the 50 slots a person's work
     * needs" — and it was never applied to the status axis.
     */
    z.array(z.enum(SESSION_STATUSES)).nonempty(),
  ])
  .default("all");

/**
 * Per-status recency windows: admit `stale` / `closed` rows whose last activity
 * (`coalesce(closedAt, updatedAt)`) is at or after the given instant, ORed with
 * `status`. A status already selected ignores its window. Shared by `list` and
 * `browse` so the two doors cannot interpret a window differently. See
 * `services/focus-sessions/session-status-filter.ts`.
 */
const statusSinceSchema = z
  .object({
    stale: z.string().datetime({ offset: true }).optional(),
    closed: z.string().datetime({ offset: true }).optional(),
  })
  .optional();

/** The states a client may write — the ONE list, shared with the Hub REST PATCH door. */
const updatableStatusSchema = z.enum(UPDATABLE_SESSION_STATUSES);

/**
 * WHICH SESSIONS. Orthogonal to `status`, which is the row's own lifecycle.
 *
 *   - `default` — the working list: everything EXCEPT sessions still waiting to
 *     be triaged. This is a deliberate behaviour change; an agent-opened session
 *     no longer appears in the working list until a person accepts it.
 *   - `triage`  — only those: agent/automation-originated, still open, not yet
 *     accepted (`services/focus-sessions/triage.ts` owns the predicate).
 *   - `all`     — the pre-triage behaviour, kept addressable so nothing has to
 *     union two calls to count everything.
 */
const sessionLensSchema = z
  .enum(["default", "triage", "all"])
  .default("default");

/**
 * WHICH POPULATION. Orthogonal to BOTH `status` (the row's own lifecycle) and
 * `lens` (accepted vs waiting-to-be-triaged): `services/focus-sessions/
 * session-kind.ts` owns the predicate. Default `work` — a person's session
 * surfaces are about work, so machine runs and agent-write receipts leave them.
 * That is a deliberate behaviour change at this HUMAN door; the agent-facing
 * Hub REST door defaults to `all`.
 */
const sessionKindFilterSchema = z
  .enum([...SESSION_KINDS, "all"])
  .default("work");

// ── Links sub-router (read-only) ───────────────────────────────────────────

const sessionLinksRouter = router({
  /**
   * Return all `links` edges where fromType='session' AND fromId=sessionId,
   * plus reverse edges where toType='session' AND toId=sessionId.
   *
   * Groups results by `linkType` so the frontend can render "tools used",
   * "skills used", "produced entities", "targets", etc. without reshaping.
   *
   * Scoping: reuses getLinksFor which applies userVisibleWhere (pod-wide OR
   * workspace the user belongs to). The session ownership check mirrors the
   * get procedure — we verify ownership before exposing the link graph.
   */
  bySession: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      // Verify the caller may READ the session before exposing its link graph.
      const session = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          sessionReadableWhere({
            userId: requireUserId(ctx.userId),
            roster: rosterReadFor(ctx),
          })
        ),
      });

      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }

      const edges = await getLinksFor(ctx.userId, "session", input.sessionId);

      // Group by linkType for convenient frontend consumption.
      const grouped: Record<string, typeof edges> = {};
      for (const edge of edges) {
        const key = edge.linkType;
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push(edge);
      }

      return { edges, grouped };
    }),
});

// ── Shared read body ─────────────────────────────────────────────────────────

/**
 * `includeTrackedRuns` widens the `work` population, so it is a caller error
 * with any other kind — one refusal for `list` and `browse`.
 */
function assertTrackedRunsKind(input: {
  includeTrackedRuns?: boolean;
  kind?: string;
}): void {
  if (input.includeTrackedRuns && input.kind !== "work") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        'includeTrackedRuns widens the "work" population; it cannot combine with another kind',
    });
  }
}

// ── Router ─────────────────────────────────────────────────────────────────

/**
 * One row of `focusSessions.list`. The edge fields are OPTIONAL on the type
 * and PRESENT on the wire only under `edges: true` — see the note inside the
 * procedure for why this must be spelled out rather than inferred.
 */
type SessionListRow = FocusSession & { parentSessionId: string | null } & {
  triage: TriageProjection;
  kind: SessionKind;
} & SessionParticipants & { verdict?: SessionVerdict } & Partial<SessionEdges> &
  Partial<SessionOutputDependencies> & {
    nextMove?: ContinuationNextMove;
    /** Present with `nextMove: true` — the counts a state mark reads. */
    unitFacts?: SessionUnitCounts;
    /**
     * Present with `nextMove: true` — the liveness facts the "working right
     * now" rule reads. `null` = the liveness read FAILED (never "quiet").
     */
    live?: SessionActivityLive | null;
    /**
     * Present with `nextMove: true` — who has it now, through the session
     * read's own derivation (`attachSessionHolder`): `unavailable` when a fact
     * it needs could not be read, never "nobody".
     */
    holder?: SessionHolderSection;
    interactions?: SessionInteractionsSection;
    /**
     * `owner` | `member` (decision C) — present on every row the door returns;
     * optional on the type only because the intermediate projections build it.
     */
    viewerRole?: SessionViewerRole;
  } & Partial<SessionWorkedBy>;

/**
 * Merge `metadata.titleSource` into the row — never assign over metadata. A
 * human rename is stamped "human" so the background titler never overwrites
 * it; a CLEAR stamps "derived", handing the name back to it.
 */
export function titleSourceMetadataSql(source: "human" | "derived") {
  return drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(
    titleSourcePatch(source)
  )}::jsonb`;
}

export const focusSessionsRouter = router({
  links: sessionLinksRouter,
  /**
   * THE one door for focus sessions (collapses the old list/listAll split).
   *
   * Floor = `sessionReadableWhere` (the owner's sessions, plus — on this human
   * door — the sessions whose room roster seats the caller; each row carries
   * `viewerRole`). No lens → ALL the user's
   * sessions across workspaces, INCLUDING project-only sessions (null
   * workspaceId). A workspace and/or project lens only NARROWS:
   *   - no `workspaceId` (and no active-ws header) → all my sessions
   *   - active-ws header / a `workspaceId` → that workspace's sessions
   *   - `workspaceId: null` → pod-personal (workspaceId IS NULL) sessions
   *   - `workspaceId: [a, b]` → those workspaces (union)
   *   - `projectId: "<id>"` / `[a, b]` → that project (across workspaces)
   * Most recent first.
   */
  list: protectedProcedure
    .input(
      z.object({
        workspaceId: ScopeFilterShape.workspaceId,
        projectId: ScopeFilterShape.projectId,
        status: statusFilterSchema,
        /**
         * Admit `stale` / `closed` rows by recency, ORed with `status`, in SQL.
         * Fetching them by status and filtering the window on the device let
         * long-concluded rows fill the page — measured on the live pod as 11
         * rendered of 19 qualifying. See `session-status-filter.ts`.
         */
        statusSince: statusSinceSchema,
        /**
         * NARROW to sessions settled at or after this instant
         * (`coalesce(closed_at, updated_at) >= settledSince`) — the Landed
         * band's "Show all". `statusSince` WIDENS and cannot say this.
         */
        settledSince: z.string().datetime({ offset: true }).optional(),
        limit: z.number().int().min(1).max(50).default(20),
        /**
         * Also project the dependency edges for the page. TWO kinds, on the
         * one flag because a consumer drawing "what is this waiting on" needs
         * both or neither:
         *   - DECLARED — `blockedBy` / `unblocks`, the `blocked_by` edges.
         *   - DERIVED — `waitsOnOutputs` / `outputsWaitedOnBy`, from
         *     `targets` ∩ `produced` over the same entity
         *     (`session-output-edges.ts`). No edge type of its own.
         * Opt-in because most callers do not draw them. This was once the
         * reason there was no `graph` procedure ("a second door would be a
         * second shape to keep in lockstep"). The founder overruled that on
         * 2026-10-26 (decision 1 A): four readers on three transports needed
         * the WHOLE graph, and a 50-row newest-first page cannot be one (the
         * pod-wide map held 14 of 49 open sessions; the devbox map paid one
         * call per card). `graph` below is that door. The lockstep risk is
         * answered by construction rather than by care: it reads through the
         * same WHERE and projects through the same helpers as this door
         * (`services/focus-sessions/work-graph.ts`), pinned by
         * `work-graph-one-where.test.ts`.
         */
        edges: z.boolean().optional(),
        /**
         * Also project each row's `nextMove` — THE continuation rule
         * (`deriveNextMove`), whose inputs are gathered for the whole page by
         * `attachNextMove` (`session-path-sections.ts`), the same batch the
         * project path reads. Opt-in: four more indexed reads for the page.
         * The work map needs it to mark who owns each session's next move.
         * Also projects `unitFacts` (owed-by-you and pending-decision counts)
         * from the same reads, so a state mark needs no second request — and
         * `live` (turn in flight + newest activity, `loadSessionLiveness`, the
         * SAME read the activity door uses), so the row's "working" mark obeys
         * the one rule (D1, `isSessionWorkingNow`) the session page does —
         * and `holder` (who has it now, `attachSessionHolder`, the session
         * read's own derivation over that same `live`; sessions cockpit C5).
         */
        nextMove: z.boolean().optional(),
        /**
         * Also project the DERIVED session→session interactions among the
         * page's rows — `triggered` (a run fired by an event another session
         * wrote) and `updated` (a session wrote to another's output). See
         * `session-interactions.ts`. Both ends are on the page by
         * construction. A failed read is `{ status: "unavailable" }` on every
         * row, never an empty list. The work map draws them.
         */
        interactions: z.boolean().optional(),
        /** Which sessions — see `sessionLensSchema`. Default EXCLUDES triage. */
        lens: sessionLensSchema,
        /** Which population — see `sessionKindFilterSchema`. Default `work`. */
        kind: sessionKindFilterSchema,
        /** Only sessions filed in no project — see `SessionListQuery.unfiled`. */
        unfiled: z.boolean().optional(),
        /**
         * Widen `kind: "work"` by the RUN sessions filed in a track — the
         * PROJECT PATH's session set (`workAndTrackedRunsWhere`, the ONE
         * predicate `projects.path` / `projects.outputs` use). With
         * `projectId`, this door returns exactly the path's population, so the
         * work map and the path cannot show different sessions. Refused with
         * any kind other than `work`.
         */
        includeTrackedRuns: z.boolean().optional(),
        /** Only sessions filed in this track — see `SessionListQuery.trackId`. */
        trackId: z.string().uuid().optional(),
        /**
         * `started` (default): newest-started first — unchanged for every
         * existing consumer. `open_first`: every OPEN session before every
         * settled one, so the cap can never drop a running or waiting session
         * in favour of a recently closed one. See `queryUserSessions`.
         */
        order: z.enum(["started", "open_first"]).default("started"),
        /**
         * Only sessions ON these things (`session-subject.ts`): their subject
         * entity, or a worker session targeting one. `{ profileSlug }` = every
         * thing of a kind / carrying a role (the board's rule); `{ entityIds }`
         * = those things. Worker sessions are `run`-kind: pass `kind: "all"`
         * to list them beside the person's work.
         */
        subject: sessionSubjectInputSchema.optional(),
        /**
         * Only sessions run FROM this playbook definition (the session's own
         * `playbookId` column). Pair with `kind: "run"` or `kind: "all"` — the
         * default `work` lens excludes playbook-linked sessions except the
         * `scheduled` ones (an appointment is a person's, see
         * `services/focus-sessions/session-kind.ts`), so `playbookId` alone
         * returns a playbook's pending appointments and nothing else.
         */
        playbookId: z.string().uuid().optional(),
        /**
         * Only sessions run FROM this automation definition
         * (`metadata.automationId`). Same pairing note as `playbookId`.
         */
        automationId: z.string().uuid().optional(),
        /**
         * Who worked it, on which computer, in which repository
         * (`session-worked-by.ts`): `workedBy: true` attaches `agentTypes`,
         * `machines` and `repos` to every row; `agentId`, `agentType`,
         * `machine` and `repo` narrow in SQL by the same derivation, ANDed.
         */
        ...sessionWorkedByInputShape,
      })
    )
    .query(async ({ ctx, input }): Promise<SessionListRow[]> => {
      // The explicit return type is LOAD-BEARING: with an inferred union of
      // `A[]` (no edges) and `(A & Edges)[]` (edges), TypeScript's subtype
      // reduction DROPS the wider member because arrays are covariant — so
      // `blockedBy`/`waitsOnOutputs` were erased from the api-types snapshot
      // and no typed client could see a dependency edge. Optional here means
      // "present when `edges: true`", which is the true contract.
      assertTrackedRunsKind(input);
      const scope = resolveScope(ctx, input);
      const workedBy = await resolveSessionWorkedByFilter(input);
      const sessions = await queryUserSessions(
        {
          userId: ctx.userId,
          scope,
          status: input.status,
          lens: input.lens,
          kind: input.kind,
          flow: {
            playbookId: input.playbookId,
            automationId: input.automationId,
          },
          statusSince: input.statusSince,
          settledSince: input.settledSince,
          unfiled: input.unfiled,
          includeTrackedRuns: input.includeTrackedRuns,
          trackId: input.trackId,
          // Shared sessions (human roster of the room) list too — decision C.
          roster: rosterReadFor(ctx),
          subject: input.subject
            ? await resolveSessionSubject(input.subject)
            : undefined,
          workedBy,
        },
        input.limit,
        input.order
      );
      const projectedRows = await projectSessionRows(sessions, ctx.userId);
      const withParticipants: SessionListRow[] = input.workedBy
        ? await attachSessionWorkedBy(projectedRows)
        : projectedRows;
      const withMove: SessionListRow[] = input.nextMove
        ? await attachSessionHolder(
            await attachSessionLiveness(
              await attachNextMove(withParticipants, {
                userId: requireUserId(ctx.userId),
                logContext: { door: "focusSessions.list" },
              }),
              { userId: requireUserId(ctx.userId), roster: rosterReadFor(ctx) }
            ),
            { userId: requireUserId(ctx.userId), roster: rosterReadFor(ctx) }
          )
        : withParticipants;
      const withInteractions: SessionListRow[] = input.interactions
        ? await attachSessionInteractions(withMove)
        : withMove;
      // `viewerRole` LAST: on a member row it also neutralises the
      // owner-directed `unitFacts`, so a shared session never counts toward
      // the member's needs-you (see `viewer-role.ts`).
      const viewer = requireUserId(ctx.userId);
      if (!input.edges)
        return withInteractions.map((r) => withViewerRole(r, viewer));
      // Second batch projection, ONE more links query for the whole page.
      const withEdges = await attachSessionEdges(withInteractions);
      // Third: the DERIVED output dependencies. Owner-floored explicitly —
      // unlike `blocked_by`, these edges have no single producer that floors
      // both ends, so the counterparty can belong to another user.
      const withDeps = await attachSessionOutputDependencies(
        withEdges,
        ctx.userId
      );
      return withDeps.map((r) => withViewerRole(r, viewer));
    }),
  /**
   * THE WORK GRAPH — open work, plus work settled in the last `windowHours`,
   * plus the far end of every edge, as `{ nodes, edges, sections, window }`
   * (`services/focus-sessions/work-graph.ts`). Same floor as `list` (owner,
   * plus the room roster on this human door), same WHERE, same row
   * projection, each node then narrowed to the fields the apps draw
   * (`WORK_GRAPH_APP_NODE_FIELDS`; Hub REST `detail=full` and MCP `full`
   * send it whole);
   * edges flat. At most 500 window sessions, and `window` says
   * when it cut. Same defaults as `list`: `kind: "work"`, `lens: "default"`.
   * `trackId` narrows it to one goal's sessions, `rootSessionId` to one wave
   * (the root and every session spawned under it); one or the other. It also
   * carries the PRs, holds and goals its sessions point at.
   * `playbookId` narrows it to the sessions that follow a playbook (run from
   * it, or filed in a goal whose method it is; each node's `playbookMatch`
   * says which), `subjectEntityId` to the sessions on one thing. Both are
   * clauses of the list's WHERE; goal-filed and worker sessions are often
   * `run`-kind, so pair them with `kind: "all"`. `query` narrows it to the
   * sessions found by words (topics split on commas) or by meaning
   * (`session-meaning.ts`), settled work of any age included; `topics` says
   * what each topic found.
   */
  graph: protectedProcedure
    .input(
      z
        .object({
          workspaceId: ScopeFilterShape.workspaceId,
          projectId: ScopeFilterShape.projectId,
          windowHours: z
            .number()
            .int()
            .min(1)
            .max(WORK_GRAPH_MAX_WINDOW_HOURS)
            .default(WORK_GRAPH_DEFAULT_WINDOW_HOURS),
          kind: sessionKindFilterSchema,
          lens: sessionLensSchema,
          trackId: z.string().uuid().optional(),
          rootSessionId: z.string().uuid().optional(),
          /** Only the sessions that follow this playbook (see above). */
          playbookId: z.string().uuid().optional(),
          /** Only the sessions on this thing: its subject, or a worker targeting it. */
          subjectEntityId: z.string().uuid().optional(),
          /**
           * Only the sessions found by these words: topics split on commas,
           * every word of a topic in the title or goal (`session-topics.ts`).
           */
          query: z.string().max(SESSION_QUERY_MAX_CHARS).optional(),
        })
        .refine((i) => !(i.trackId && i.rootSessionId), {
          message: "Pass trackId or rootSessionId, not both.",
        })
    )
    .query(async ({ ctx, input }) => {
      const graph = await buildWorkGraph({
        userId: requireUserId(ctx.userId),
        scope: resolveScope(ctx, input),
        windowHours: input.windowHours,
        kind: input.kind,
        lens: input.lens,
        // Shared sessions (human roster of the room) too, as `list` — decision C.
        roster: rosterReadFor(ctx),
        focus: input.trackId
          ? { trackId: input.trackId }
          : input.rootSessionId
            ? { rootSessionId: input.rootSessionId }
            : undefined,
        playbookId: input.playbookId,
        subjectEntityId: input.subjectEntityId,
        query: input.query,
      });
      // The apps draw the map from a few fields of each node: the rest of
      // the row stays on the pod (`WORK_GRAPH_APP_NODE_FIELDS`).
      return { ...graph, nodes: graph.nodes.map(toWorkGraphAppNode) };
    }),
  /**
   * TIMELINE — what happened to a goal, a session or a pull request, newest
   * first (`TimelineWire`, `@synap-core/types/units`): the tRPC door of the
   * ONE read behind Hub `GET /timeline` and MCP `synap_get_timeline`
   * (`services/timeline/read-timeline.ts`), so the Work view's Activity line
   * (`@synap-core/types/work-view` `activityLine`) reads it on a person's
   * sign-in too. Same subject parser (`timelineSubjectOf`: exactly one of
   * `goalId`, `sessionId`, `pr`), same reader and floors as those doors:
   * sessions owner-only, a goal through the goal history's own floor. A
   * subject that is not the caller's is NOT_FOUND, never an empty timeline.
   */
  timeline: protectedProcedure
    .input(
      z.object({
        goalId: z.string().optional(),
        sessionId: z.string().optional(),
        pr: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // Loaded on call, as the MCP door does: the read pulls the goal history
      // and status reads, which this router must not load at import.
      const { readTimeline, timelineSubjectOf } =
        await import("../services/timeline/read-timeline.js");
      const subject = timelineSubjectOf(input);
      if (!subject.ok) {
        throw new TRPCError({ code: "BAD_REQUEST", message: subject.error });
      }
      const timeline = await readTimeline(subject.subject, {
        userId: requireUserId(ctx.userId),
        agentUserId: ctx.agentUserId ?? null,
        isHubProtocol: ctx.isHubProtocol,
      });
      if (!timeline) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
      }
      return timeline;
    }),
  /**
   * BROWSE — the full, searchable, paged session list behind "See all".
   *
   * `list` feeds home surfaces: newest-started first, capped at 50, returning a
   * bare array that browser's SessionsApp and PodHomeApp type their caches on.
   * A collection screen needs three things `list` cannot give without breaking
   * those consumers: text search, paging past the cap, and "is there more".
   * This door adds exactly those and reuses the SAME WHERE clause
   * (`sessionListConditions`) and the SAME row projection
   * (`projectSessionRows`), so the two cannot disagree about which sessions
   * match or what a row contains.
   *
   * Ordered by LAST ACTIVITY (`updatedAt`), not by start: a person scanning
   * everything wants what moved recently, and ordering by start is exactly how
   * a session begun long ago but closed today fell off `list`'s page. `id` is
   * the tie-break, so offset paging never repeats or skips a row between pages.
   *
   * Every filter — status, windows, kind, lens, search — is a WHERE clause
   * applied BEFORE the limit. Filtering a fetched page is the bug this codebase
   * has now shipped twice on this table.
   */
  browse: protectedProcedure
    .input(
      paginatedInput.extend({
        workspaceId: ScopeFilterShape.workspaceId,
        projectId: ScopeFilterShape.projectId,
        status: statusFilterSchema,
        statusSince: statusSinceSchema,
        /**
         * NARROW to sessions settled at or after this instant
         * (`coalesce(closed_at, updated_at) >= settledSince`) — the Landed
         * band's "Show all". `statusSince` WIDENS and cannot say this.
         */
        settledSince: z.string().datetime({ offset: true }).optional(),
        lens: sessionLensSchema,
        kind: sessionKindFilterSchema,
        q: z.string().trim().max(200).optional(),
        /** Only sessions filed in no project — see `SessionListQuery.unfiled`. */
        unfiled: z.boolean().optional(),
        /**
         * Widen `kind: "work"` by the RUN sessions filed in a track — the same
         * flag and population as `list` (`workAndTrackedRunsWhere`), so a
         * search finds a tracked run the list shows. Refused with any kind
         * other than `work`.
         */
        includeTrackedRuns: z.boolean().optional(),
        /** Only sessions filed in this track — see `SessionListQuery.trackId`. */
        trackId: z.string().uuid().optional(),
        /**
         * Only sessions ON these things (`session-subject.ts`): their subject
         * entity, or a worker session targeting one. `{ profileSlug }` = every
         * thing of a kind / carrying a role (the board's rule); `{ entityIds }`
         * = those things. Worker sessions are `run`-kind: pass `kind: "all"`
         * to list them beside the person's work.
         */
        subject: sessionSubjectInputSchema.optional(),
        /**
         * Only the direct children of this session (`spawned_from`), the
         * "Show all" behind the continuation packet's `children` section.
         * Pass `kind: "all"`, `lens: "all"` and `status: "all"` with it to
         * list the population that section's `total` counts. See
         * `SessionListQuery.parentSessionId`.
         */
        parentSessionId: z.string().uuid().optional(),
        /**
         * Attach `live` on every row — the D1 liveness facts the "working
         * right now" rule (`isSessionWorkingNow`) reads, the same batched
         * read `list` attaches under `nextMove`, BOUNDED to the working
         * window (`lastAt` is null for a session quiet since). `null` on a
         * row = the read FAILED, never "quiet". Absent = not requested.
         */
        liveness: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).default(30),
        /** Same as `list` (`session-worked-by.ts`): the fields and the filters. */
        ...sessionWorkedByInputShape,
      })
    )
    .query(async ({ ctx, input }) => {
      assertTrackedRunsKind(input);
      // A session's children are a SELECTION, like `ids`: the packet counts
      // them in every space, so the ambient active-space header must not
      // narrow them (a child filed in another space would vanish from
      // "Show all"). An explicit `workspaceId` still narrows.
      const scope = resolveScope(
        input.parentSessionId ? { workspaceId: null } : ctx,
        input
      );
      const subject = input.subject
        ? await resolveSessionSubject(input.subject)
        : undefined;
      const workedBy = await resolveSessionWorkedByFilter(input);
      const rows = await db
        .select()
        .from(focusSessions)
        .where(
          and(
            ...sessionListConditions({
              userId: ctx.userId,
              scope,
              status: input.status,
              lens: input.lens,
              kind: input.kind,
              statusSince: input.statusSince,
              settledSince: input.settledSince,
              q: input.q,
              unfiled: input.unfiled,
              includeTrackedRuns: input.includeTrackedRuns,
              trackId: input.trackId,
              parentSessionId: input.parentSessionId,
              roster: rosterReadFor(ctx),
              subject,
              workedBy,
            })
          )
        )
        .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id))
        // One extra row tells `buildPaginatedResponse` whether there is more.
        .limit(input.limit + 1)
        .offset(input.offset);
      const { items, pagination } = buildPaginatedResponse(rows, input);
      const viewer = requireUserId(ctx.userId);
      const rowsOfPage = await projectSessionRows(items, ctx.userId);
      const projected: Array<
        Awaited<ReturnType<typeof projectSessionRows>>[number] & {
          live?: SessionActivityLive | null;
        } & Partial<SessionWorkedBy>
      > = input.workedBy ? await attachSessionWorkedBy(rowsOfPage) : rowsOfPage;
      const withLive = input.liveness
        ? await attachSessionLiveness(
            projected,
            { userId: viewer, roster: rosterReadFor(ctx) },
            { since: new Date(Date.now() - SESSION_WORKING_WINDOW_MS) }
          )
        : projected;
      return {
        items: withLive.map((r) => withViewerRole(r, viewer)),
        pagination,
      };
    }),

  /**
   * LANDED — the sessions that SETTLED since a moment, each as its RESULT
   * (relay Home "Landed since you looked", browser Home "Landed today").
   *
   * The selection is `landedSince` (`@synap-core/types/landed`) applied in
   * SQL: status in `LANDED_SESSION_STATUSES` (closed / failed / cancelled —
   * failures are results too), settle clock `coalesce(closed_at, updated_at)`
   * at or after `since`, newest settled first, capped at `LANDED_SINCE_MAX`.
   * The population is the path's (work + tracked runs, default triage lens) —
   * the same one `outputs.landed` scans, so a landed session's objects and the
   * session itself come from one set.
   *
   * Rows are `browse`'s (`projectSessionRows`: participants, verdict,
   * viewerRole) PLUS `lastAgentActivityAt` (liveness — attached here and on
   * `get` only, never on the 30s-polled `list`/`browse`) PLUS
   * `outputsSummary` — counts by kind
   * and the newest object, from the SAME three-ledger join
   * (`listOutputsForSessions`) the Produced board reads, batched for the page.
   * It is attached HERE and not in `projectSessionRows` because the join costs
   * eight reads and only a SETTLED session's product is the point of the row;
   * `list` is polled every 30s by four surfaces.
   */
  landed: protectedProcedure
    .input(
      z.object({
        since: z.string().datetime({ offset: true }),
        workspaceId: ScopeFilterShape.workspaceId,
        projectId: ScopeFilterShape.projectId,
        limit: z
          .number()
          .int()
          .min(1)
          .max(LANDED_SINCE_MAX)
          .default(LANDED_SINCE_MAX),
      })
    )
    .query(async ({ ctx, input }) => {
      // Absent workspace = the whole floor, like `signals` — a landing band
      // carries no lens chip, so the active-workspace header must not narrow it.
      const scope = resolveScope(ctx, {
        ...input,
        workspaceId: input.workspaceId === undefined ? [] : input.workspaceId,
      });
      const settledAt = sessionSettledAtSql();
      const rows = await db
        .select()
        .from(focusSessions)
        .where(
          and(
            ...sessionListConditions({
              userId: ctx.userId,
              scope,
              status: [...LANDED_SESSION_STATUSES],
              lens: "default",
              kind: "work",
              includeTrackedRuns: true,
              roster: rosterReadFor(ctx),
              // The SAME narrowing `list`/`browse` take as `settledSince`.
              settledSince: input.since,
            })
          )
        )
        .orderBy(desc(settledAt), desc(focusSessions.id))
        .limit(input.limit);
      const viewer = requireUserId(ctx.userId);
      const [projected, outputs] = await Promise.all([
        projectSessionRows(rows, ctx.userId).then((r) =>
          attachLastAgentActivity(r, viewer)
        ),
        listOutputsForSessions(db, rows, [viewer]),
      ]);
      return projected.map((r) => ({
        ...withViewerRole(r, viewer),
        outputsSummary: summarizeSessionOutputs(
          outputs.get(r.id)?.outputs ?? []
        ),
      }));
    }),

  /**
   * Declare that a session is blocked by another — `session --blocked_by-->
   * session`.
   *
   * There is NO `blocked` status to set: blocked-ness is derived from the
   * edges whose target is still open (see `session-blocked-by.ts`). Ownership
   * is floored on BOTH endpoints inside the producer, mirroring the spawn
   * door; a handle the caller does not own is reported, never thrown.
   */
  addBlocker: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        blockerSessionId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const session = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, ctx.userId)
        ),
        columns: { id: true },
      });
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      // `addSessionBlocker` derives the edge's workspace from the blocked
      // session's own row — never pass one in.
      return addSessionBlocker({
        sessionId: input.sessionId,
        blockerSessionId: input.blockerSessionId,
        userId: ctx.userId,
      });
    }),

  /** Drop a `blocked_by` edge. Reports whether one was actually there. */
  removeBlocker: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        blockerSessionId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const session = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, ctx.userId)
        ),
        columns: { id: true },
      });
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return removeSessionBlocker({
        sessionId: input.sessionId,
        blockerSessionId: input.blockerSessionId,
        userId: ctx.userId,
      });
    }),

  /**
   * Declare that `childSessionId` was forked from `sessionId` — a
   * `session --spawned_from--> session` edge. Same owner-floor rules as
   * `addBlocker`: both ends must belong to the caller.
   */
  addChild: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        parentSessionId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [child, parent] = await Promise.all([
        db.query.focusSessions.findFirst({
          where: and(
            eq(focusSessions.id, input.sessionId),
            eq(focusSessions.userId, ctx.userId)
          ),
          columns: { id: true, workspaceId: true },
        }),
        db.query.focusSessions.findFirst({
          where: and(
            eq(focusSessions.id, input.parentSessionId),
            eq(focusSessions.userId, ctx.userId)
          ),
          columns: { id: true },
        }),
      ]);
      if (!child) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      if (!parent) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Parent session ${input.parentSessionId} not found`,
        });
      }
      const result = await recordSessionSpawn({
        childSessionId: input.sessionId,
        parentSessionId: input.parentSessionId,
        userId: ctx.userId,
        workspaceId: child.workspaceId,
      });
      return result;
    }),

  /** Drop a `spawned_from` edge. Reports whether one was actually there. */
  removeChild: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        parentSessionId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const session = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, ctx.userId)
        ),
        columns: { id: true },
      });
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      const [removed] = await db
        .delete(links)
        .where(
          and(
            eq(links.fromType, "session"),
            eq(links.fromId, input.sessionId),
            eq(links.toType, "session"),
            eq(links.toId, input.parentSessionId),
            eq(links.linkType, "spawned_from")
          )
        );
      return { removed: removed !== undefined };
    }),

  // ── Triage ───────────────────────────────────────────────────────────────
  // A session an agent or an automation opened is a SUGGESTION until a person
  // says otherwise. Two verbs, no stored status: acceptance is a receipt on
  // `metadata.triage`, discard routes to the existing terminal `cancelled`.

  /**
   * "Accept as ready" — take ownership of a triage session. Stamps
   * `metadata.triage.acceptedAt`/`acceptedBy`; changes NO status.
   *
   * Returns `{ accepted, session? , reason? }`. `reason: "not_pending"` means
   * the session was never in triage (or somebody accepted it first) — a fact,
   * not a fault, so it is not a 4xx.
   */
  acceptFromTriage: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // Accepting a draft is the PERSON's act (B6: an agent-started run does
      // not execute until they accept it). An agent key reads as its person,
      // so the owner floor alone would let the agent accept its own draft.
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the person can accept a draft session.",
        });
      }
      // The refusal above is agent-only: every other key is still bounded by
      // its grant (as `askAboutSlot`).
      await assertKeyMayWrite({
        subjectType: "focus_session",
        action: "update",
      });
      const result = await acceptFromTriage({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
      });
      if (!result.ok) {
        if (result.reason === "not_found") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Focus session ${input.sessionId} not found`,
          });
        }
        return { accepted: false as const, reason: result.reason };
      }
      return {
        accepted: true as const,
        session: result.session,
        ...(result.heldRun ? { heldRun: result.heldRun } : {}),
      };
    }),

  /**
   * Discard a triage session — cancel it (nothing is deleted) and retire the
   * ephemeral proposals bound to work that is now not happening.
   *
   * Returns `{ discarded, session?, expiredEphemerals?, reason? }`.
   * `expiredEphemerals` is reported, never silent: a retirement the person does
   * not learn about is the lying-count defect wearing a different hat.
   */
  discardFromTriage: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const result = await discardFromTriage({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
      });
      if (!result.ok) {
        if (result.reason === "not_found") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Focus session ${input.sessionId} not found`,
          });
        }
        return { discarded: false as const, reason: result.reason };
      }
      return {
        discarded: true as const,
        session: result.session,
        expiredEphemerals: result.expiredEphemerals,
      };
    }),

  // ── Conversions ──────────────────────────────────────────────────────────

  /**
   * Spawn a PROJECT from this session — the container half of the conversion
   * pair (promote → playbook is the other, and lives on `playbooks.promote`).
   *
   * Governance mirrors promote exactly: load by id, `assertWorkspaceWrite` on
   * the LOADED row's workspace, then `checkPermissionOrPropose` — a human caller
   * executes, an agent caller files a `project/spawn_from_session` proposal that
   * re-runs THIS procedure on approval.
   *
   * Returns `{ status, projectId, receipt, ... }`. The receipt carries
   * `created: {kind,id,name}`, `renamedFrom` and `undoUntil`; undo is
   * `focusSessions.revertConversion`.
   */
  spawnProject: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        name: z.string().min(1).max(255).optional(),
        description: z.string().max(4000).optional(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();
      // Load by id + owner floor, gate on the LOADED row (never on a
      // request-supplied workspaceId).
      const session = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, requireUserId(ctx.userId))
        ),
      });
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: session.workspaceId,
      });

      const perm = await checkPermissionOrPropose({
        userId: requireUserId(ctx.userId),
        agentUserId: input.agentUserId,
        workspaceId: session.workspaceId ?? undefined,
        subjectType: "project",
        // Its OWN verb, not `create`: the two are materialized by different
        // executors (a raw create takes a name; this takes a sessionId and
        // carries the mapping + the rename + the lineage edge), and one
        // proposalType cannot materialize both. `requiredPermissionFor`
        // fail-closes an unknown verb to "write", so RBAC is identical to
        // create — only the apply key forks. Same split promote made.
        action: "spawn_from_session",
        source: input.source,
        reasoning: input.reasoning,
        data: {
          sessionId: input.sessionId,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          projectId: null as string | null,
          proposalId: perm.proposalId,
          receipt: null,
        };
      }

      const result = await spawnProjectFromSession({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        name: input.name,
        description: input.description,
        agentUserId: input.agentUserId ?? null,
        door: "trpc",
      });
      if (result.status === "refused") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: result.message,
          cause: result.reason,
        });
      }
      return {
        status: "spawned" as const,
        projectId: result.projectId as string | null,
        proposalId: null as string | null,
        deduped: result.deduped,
        expectedOutputsCarried: result.expectedOutputsCarried,
        ...(result.subjectBound !== undefined
          ? { subjectBound: result.subjectBound }
          : {}),
        receipt: result.receipt,
      };
    }),

  /**
   * UNDO a conversion — the inverse verb, one door for both promote and spawn.
   *
   * Restores the session's goal, ARCHIVES the created playbook/project (never
   * deletes: an undo that destroys rows is a worse failure than one that hides
   * them) and drops the lineage edge. Refuses with a typed reason once the
   * window has passed or the created object has been used.
   */
  revert: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        reason: z.string().max(2000).optional(),
        /** Revert only these proposals of the session; omit for all of them. */
        proposalIds: z.array(z.string().uuid()).min(1).max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await revertSession({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        reason: input.reason,
        proposalIds: input.proposalIds,
        callerContext: ctx,
      });
      if (!result.ok) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return {
        sessionId: result.sessionId,
        proposals: result.proposals,
        counts: result.counts,
      };
    }),

  /**
   * CANCEL a session (a run) — the ONE close door with `cancelled`: stops the
   * work still in flight where a real stop exists, and records what was
   * stopped, what will finish, and what already applied on
   * `metadata.run.cancel` (also returned as `cancel`). Undo what finished with
   * `revert`. A session already closed returns as it stands, with no `cancel`.
   */
  cancel: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        reason: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { cancelSession } =
        await import("../services/focus-sessions/cancel-session.js");
      const result = await cancelSession({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        reason: input.reason,
      });
      if (!result) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return {
        status: result.session.status,
        session: result.session,
        cancel: result.cancel ?? null,
        alreadyClosed: result.cancel === undefined,
        counts: result.counts,
        warnings: result.warnings,
      };
    }),

  /**
   * RERUN a session (a run) — a NEW session `spawned_from` this one that
   * re-analyses its stored sources with the current guidelines. `replace`
   * reverts this session's applied work first (skips listed); `add` runs on
   * top. `dryRun` answers the counts + cap verdict and writes nothing. A
   * refusal (still open, over cap, no stored sources…) comes back as
   * `{ ok: false, reason, message }` for the run bar to show; only an unknown
   * session throws.
   */
  rerun: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        mode: z.enum(["replace", "add"]),
        scope: z
          .object({
            sourceDocumentIds: z.array(z.string().uuid()).min(1).max(500),
          })
          .optional(),
        dryRun: z.boolean().optional(),
        reason: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { rerunSession } =
        await import("../services/focus-sessions/rerun-session.js");
      const result = await rerunSession({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        mode: input.mode,
        scope: input.scope,
        dryRun: input.dryRun,
        reason: input.reason,
        agentUserId: ctx.agentUserId ?? null,
        callerContext: ctx,
      });
      if (!result.ok && result.reason === "not_found") {
        throw new TRPCError({ code: "NOT_FOUND", message: result.message });
      }
      return result;
    }),

  /**
   * CONTINUE AT <STAGE> — a run that ended or stopped before its last stage
   * resumes in the SAME session at the stage it stopped on, with a new run
   * turn (`continue-run.ts`; an ended session is reopened for it). A
   * person's move: an agent key is refused. Offered when `statusOf`
   * `include: ["work"]` says `continue`. A refusal (nothing to continue,
   * another run live on the record, the session moved) comes back as
   * `{ ok: false, reason, message }`; only an unknown session throws.
   * Same service and body as Hub `POST /focus-sessions/:id/continue` and MCP
   * `synap_continue_session`.
   */
  continueRun: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { continueStoppedRun } =
        await import("../services/focus-sessions/continue-run.js");
      const result = await continueStoppedRun({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        agentUserId: ctx.agentUserId ?? null,
      });
      if (!result.ok && result.reason === "not_found") {
        throw new TRPCError({ code: "NOT_FOUND", message: result.message });
      }
      return result;
    }),

  /**
   * START AN ORCHESTRATOR (founder decision D5): ONE session that coordinates
   * the picked running sessions — links each (`orchestrated_by`), pauses each
   * running one until the person approves its merged plan, and posts a note
   * in each room. Governed (`focus_session/orchestrate`): an agent gets
   * `{ status: "proposed" }`, a person `{ status: "started" }`. Same service
   * and input schema as Hub `POST /focus-sessions/orchestrate` and MCP
   * `synap_start_orchestrator`.
   */
  startOrchestrator: protectedProcedure
    .input(startOrchestratorInputSchema)
    .mutation(async ({ ctx, input }) => {
      return startOrchestrator({
        userId: requireUserId(ctx.userId),
        agentUserId: ctx.agentUserId ?? null,
        input,
      });
    }),

  /**
   * "Recall again" — re-run session recall now (the same runner the start
   * doors and the sweep use): retrieves raw captures / notes that could help
   * this session, REPLACES `metadata.recalled`, and posts one room message
   * when the set is new. Owner-floored. A failed recall is returned as
   * `{ status: "failed" }` (and recorded on the session), never thrown.
   */
  recallAgain: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { recallSessionAgain } =
        await import("../services/focus-sessions/session-recall.js");
      const result = await recallSessionAgain({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
      });
      if (result.status === "skipped" && result.reason === "not_found") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return result;
    }),

  /**
   * Confirm a "session" route suggestion: attach a captured entity to an OPEN
   * session as an INPUT (`session --targets--> entity`, metadata role input),
   * governed like `POST /links`, and say so in the session's room. Sibling of
   * `playbooks.run({ subjectId })`, the confirm of a "playbook" suggestion.
   */
  attachInput: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        entityId: z.string().uuid(),
        via: z.enum(["capture", "manual"]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { attachSessionInput } =
        await import("../services/focus-sessions/session-inputs.js");
      const result = await attachSessionInput({
        sessionId: input.sessionId,
        entityId: input.entityId,
        userId: requireUserId(ctx.userId),
        agentUserId: ctx.agentUserId ?? null,
        via: input.via ?? "capture",
      });
      switch (result.status) {
        case "not_found":
          throw new TRPCError({
            code: "NOT_FOUND",
            message:
              result.what === "session"
                ? `Focus session ${input.sessionId} not found`
                : `No entity ${input.entityId} you can access`,
          });
        case "closed":
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `This session is ${result.sessionStatus}; it no longer takes inputs.`,
          });
        case "denied":
          throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
        default:
          return result;
      }
    }),

  /**
   * A run's stored sources ("What came in") — the rows the rerun plan counts,
   * so a room can select some and pass their ids to `rerun({ scope })`.
   * Owner-floored; a failed read throws (never an empty list).
   */
  runSources: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const { listRunSources } =
        await import("../services/focus-sessions/run-sources.js");
      const result = await listRunSources({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        roster: rosterReadFor(ctx),
      });
      if (!result) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return result;
    }),

  /**
   * STRUCTURE AGAIN — run an entity's text (title + preview + content) through
   * the capture door as a NEW intake run whose subject is that entity. The
   * source is kept on the run before structuring, so Rerun works from there.
   * Returns the run's `sessionId` for the host to open its room. A refusal
   * (no text, source not kept…) RETURNS `{ ok: false, reason, message }`; only
   * an entity the caller cannot read throws.
   */
  structureAgain: protectedProcedure
    .use(aiRateLimitMiddleware)
    .input(z.object({ entityId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { structureAgain } =
        await import("../services/intake/structure-again.js");
      const result = await structureAgain({
        entityId: input.entityId,
        userId: requireUserId(ctx.userId),
        agentUserId: ctx.agentUserId ?? null,
        callerContext: ctx,
      });
      if (!result.ok && result.reason === "not_found") {
        throw new TRPCError({ code: "NOT_FOUND", message: result.message });
      }
      return result;
    }),

  revertConversion: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const result = await revertConversion({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
      });
      if (!result.ok) {
        if (result.reason === "not_found") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Focus session ${input.sessionId} not found`,
          });
        }
        return { reverted: false as const, reason: result.reason };
      }
      return {
        reverted: true as const,
        goal: result.goal,
        retired: result.retired,
      };
    }),

  /**
   * WHAT IS RUNNING: every live conversation of the person's agents, across
   * their sessions, with its computer, state, last seen and, where its program
   * can, how to reopen it (`loadLiveRunners`, which says what it cannot see);
   * and `seen`, the agents with no runner that wrote lately
   * (`loadSeenWriting`): nothing to reopen.
   * The PERSON's read: an agent key is refused (it reads as its person, and
   * another agent's folders and conversations are not its to list).
   */
  liveRunners: protectedProcedure.query(async ({ ctx }) => {
    if (ctx.agentUserId) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only the person can list what is running.",
      });
    }
    const { loadLiveRunners, loadSeenWriting } =
      await import("../services/focus-sessions/session-runners.js");
    const userId = requireUserId(ctx.userId);
    const runners = await loadLiveRunners(userId);
    const seen = await loadSeenWriting(userId, {
      without: new Set(runners.flatMap((r) => r.agentUserId ?? [])),
    });
    return { runners, seen };
  }),

  /**
   * EVERY pull request and branch a session recorded, each PR with its state:
   * the session page's "Show all" (its packet carries the first few). The same
   * rule and state read as the packet's `workUnits` (`readAllWorkUnits`),
   * under the same read floor as `get`.
   */
  workUnits: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const roster = rosterReadFor(ctx);
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          sessionReadableWhere({ userId: requireUserId(ctx.userId), roster })
        ),
      });
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      const { readAllWorkUnits } =
        await import("../services/focus-sessions/continuation-packet.js");
      return readAllWorkUnits(row, {
        database: db,
        userId: requireUserId(ctx.userId),
        roster,
      });
    }),

  /**
   * EVERY devbox job a session ran (its test runs), each its newest run: the
   * session page's "Show all" (its packet carries the first few). The SAME
   * reader as the packet's `devboxJobs` (`readSessionDevboxJobs`, uncapped),
   * under the same read floor as `get`. A failed read throws, never `[]`.
   */
  devboxJobs: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const roster = rosterReadFor(ctx);
      const userId = requireUserId(ctx.userId);
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          sessionReadableWhere({ userId, roster })
        ),
      });
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      const { readSessionDevboxJobs } =
        await import("../services/focus-sessions/session-notify.js");
      const read = await readSessionDevboxJobs(db, { userId, roster }, row, {
        uncapped: true,
      });
      return { status: "ok" as const, ...read };
    }),

  /**
   * THE REVIEW BUNDLE of ONE output (`review-bundle.ts`): what changed, its
   * checks, how the run went and the decision left to the person, in one
   * read: the "Review a result" page. A composition of the readers `get`
   * uses, under the same read floor. A session the viewer cannot read, or an
   * output key it does not declare as an outcome (an input slot is not one),
   * is NOT_FOUND; a section that failed is
   * `unavailable` inside the bundle, never an error of the whole read.
   */
  reviewBundle: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        outputKey: z.string().min(1).max(200),
      })
    )
    .query(async ({ ctx, input }) => {
      const roster = rosterReadFor(ctx);
      const userId = requireUserId(ctx.userId);
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          sessionReadableWhere({ userId, roster })
        ),
      });
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      const { readSessionReviewBundle } =
        await import("../services/focus-sessions/review-bundle.js");
      const bundle = await readSessionReviewBundle(row, input.outputKey, {
        database: db,
        userId,
        roster,
      });
      if (!bundle) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `This session declares no output with key "${input.outputKey}"`,
        });
      }
      return bundle;
    }),

  /**
   * Get a single focus session by ID.
   * Scoped to the authenticated user — cannot read another user's session.
   *
   * Returns `participants` — everyone STAFFED on this session, unioned from the
   * declared and the derived store. The derivation lives in
   * `services/focus-sessions/participants.ts` and is SHARED with `list`, which
   * is the whole reason it is no longer inline here: a detail page and a list
   * row must never name different agents for the same session.
   */
  get: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const roster = rosterReadFor(ctx);
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.id),
          sessionReadableWhere({ userId: requireUserId(ctx.userId), roster })
        ),
      });

      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      }

      // Derived detour lineage (see `services/focus-sessions/parent-lineage.ts`)
      // — mirrors `synap_get_session` (mcp/handlers/session.ts) so the two
      // doors can never disagree.
      // Same projection the list door attaches (pure, no query) so a detail
      // page never re-derives triage-pending from origin + metadata + status.
      const staffed = await withSessionParticipants(
        row,
        requireUserId(ctx.userId)
      );
      // The continuation packet (`continuation-packet.ts`) — the SAME projection
      // MCP `synap_get_session` and Hub `GET /focus-sessions/:id` return. It
      // carries the rerun door's OWN rule (`assessRerunAvailability`), so
      // `rerun` is read from it rather than computed a second time.
      const { projectContinuationPacket } =
        await import("../services/focus-sessions/continuation-packet.js");
      const continuation = await projectContinuationPacket(row, {
        database: db,
        userId: requireUserId(ctx.userId),
        roster,
      });
      // Liveness — when an agent last acted here (`agent-activity.ts`). A
      // SECTION of the detail page, so it degrades like the continuation's
      // sections: a failed read is `unavailable`, never folded into `null`
      // ("no agent ever acted") and never allowed to take the page down.
      let liveness: SessionLiveness;
      try {
        const [live] = await attachLastAgentActivity(
          [row],
          requireUserId(ctx.userId)
        );
        liveness = {
          status: "ok",
          lastAgentActivityAt: live!.lastAgentActivityAt,
        };
      } catch {
        liveness = {
          status: "unavailable",
          reason: "When an agent last acted here could not be read.",
        };
      }
      // How the session is worked (code | work-folder): what its playbook
      // DECLARES (decision 6b4012f0), the ONE read the hand-off and a
      // computer's worker use too (`work-fit.ts`).
      const { readSessionWork } =
        await import("../services/agent-dispatch/work-fit.js");
      const work = await readSessionWork(row.id);
      return withParentSessionId({
        ...staffed,
        work,
        liveness,
        // `owner` | `member` — a member reads, never writes (decision C).
        viewerRole: withViewerRole(row, requireUserId(ctx.userId)).viewerRole,
        triage: projectTriage(row),
        kind: projectSessionKind(row),
        rerun: continuation.rerun,
        continuation,
        // What recall found for this session — the SAME projection MCP
        // `synap_get_session` and Hub `GET /focus-sessions/:id` return, so a
        // client never re-parses `metadata.recalled` by hand.
        recall: projectSessionRecall(row.metadata),
        // The contract + grade, lifted from the packet so a detail page reads
        // them off the session: normalized criteria, the verdict, and the
        // CURRENT evaluation per criterion. Absent when the read failed —
        // `continuation.evaluation` then says so.
        ...(continuation.evaluation.status === "ok"
          ? {
              criteria: continuation.evaluation.criteria,
              verdict: continuation.evaluation.verdict,
              evaluations: continuation.evaluation.evaluations,
            }
          : {}),
      });
    }),

  /**
   * The LEAN read of one session (C8): what a wake needs (outcomes, next move,
   * asks, work units, the room's last 3 + unread, own gates) with none of the
   * owner's other deploys. Same projection as Hub `GET /focus-sessions/:id`
   * `?detail=lean` and MCP `synap_get_session` `detail:'lean'`. A procedure of
   * its own, not a `detail` input on `get`, so `get`'s output type stays one
   * shape for its typed callers.
   */
  getLean: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const roster = rosterReadFor(ctx);
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.id),
          sessionReadableWhere({ userId, roster })
        ),
      });
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      }
      return readLeanSession(row, { userId, roster });
    }),

  /**
   * What a session's ROOM shows of its work (lane E of the channel wave,
   * founder 16 Dec 2026; the frame read `sessions.room`, frame contract 49):
   * the cards of the session the ONE channel `channelId` belongs to
   * (`roomCards`: a plan to approve, its child work, its results, its other
   * proposals), read on the viewer's floor (the channel's rule, then the
   * session's). A channel the viewer may not read, or whose session they may
   * not read, is NOT_FOUND; a channel that is no session's room answers
   * `sessionId: null` and no cards. A section that failed to read is in
   * `cards.unavailable`, never "no cards".
   */
  room: protectedProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const { readSessionRoom } =
        await import("../services/focus-sessions/session-room-read.js");
      return readSessionRoom(
        {
          userId: requireUserId(ctx.userId),
          agentUserId: ctx.agentUserId,
          isHubProtocol: ctx.isHubProtocol,
          roster: rosterReadFor(ctx),
        },
        input.channelId
      );
    }),

  /**
   * ONE question of a session, LEAN (the frame read `sessions.ask`, frame
   * contract 23): the stored slot (its answer included), the asker and the
   * viewer's role, what `getLean` leaves out and an ask card draws from
   * (`askEmbedRead`). The same floor and the same role as `get`
   * (`sessionReadableWhere`, `withViewerRole`), the same participants
   * (`withSessionParticipants`), folded by `askSlotAnswer` so nothing else
   * of the session crosses. A session the viewer cannot read, or a slot it
   * does not name (or names twice), is NOT_FOUND: an error, never an empty
   * question.
   */
  askSlot: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        slot: z.string().trim().min(1).max(500),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.id),
          sessionReadableWhere({ userId, roster: rosterReadFor(ctx) })
        ),
      });
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      }
      const staffed = await withSessionParticipants(row, userId);
      const answer = askSlotAnswer(
        { ...staffed, viewerRole: withViewerRole(row, userId).viewerRole },
        input.slot
      );
      if (!answer) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} has no one question "${input.slot}"`,
        });
      }
      // What it is about (`ref`) and what the agent looked at, named through
      // THIS reader's floor (finding 38e385c9).
      const { nameAskSlotForReader } =
        await import("../services/focus-sessions/looked-at.js");
      const slot = await nameAskSlotForReader(
        userId,
        answer.expectedOutputs[0]
      );
      return { ...answer, expectedOutputs: [slot] } satisfies typeof answer;
    }),

  /**
   * The deploys a person approved on any of the owner's sessions, by commit
   * (C8): the gate read that `getLean` leaves out. Same read as Hub
   * `?detail=deploys` and MCP `detail:'deploys'`.
   */
  deploys: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        commitSha: z.string().min(1).max(64).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.id),
          sessionReadableWhere({ userId, roster: rosterReadFor(ctx) })
        ),
      });
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      }
      return readSessionDeploys(row, { userId, commitSha: input.commitSha });
    }),

  /**
   * A session's criteria, its verdict, the CURRENT evaluation per criterion
   * (human wins) and the full append-only `history` of attempts.
   */
  evaluations: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          sessionReadableWhere({ userId, roster: rosterReadFor(ctx) })
        ),
      });
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      const { listSessionEvaluations, summarizeEvaluations } =
        await import("../services/focus-sessions/evaluations/record.js");
      // The session row is the authorization (read above); its evaluations
      // carry the OWNER's user id — same contract as
      // `loadSessionEvaluationSummary`.
      const { gradesForReader } =
        await import("../services/tracks/goal-count-reader.js");
      const history = await gradesForReader(
        await listSessionEvaluations({
          sessionId: row.id,
          userId: row.userId,
        }),
        readCriteria(row.criteria),
        userId
      );
      return { ...summarizeEvaluations(row.criteria, history), history };
    }),

  /**
   * Run the session's pending criteria (evidence → capability → judge). The
   * evaluation never blocks anything by itself; a check-gated pause resumes
   * when the left stage's required criteria now pass (`resumed`).
   */
  evaluate: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        evidence: sessionEvidenceSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { evaluateSession } =
        await import("../services/focus-sessions/evaluations/evaluate.js");
      const result = await evaluateSession({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        evidence: input.evidence,
      });
      if (result.status === "not_found") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return result;
    }),

  /**
   * The OWNER's verdict on one criterion — final, and it overrides every
   * evidence / capability / judge row. Discharges the criterion's grade slot
   * when it has one, and resumes a check-gated pause it clears.
   */
  grade: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        criterionKey: z.string().min(1).max(80),
        verdict: z.enum(["pass", "fail"]),
        rationale: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // A grade is the PERSON's verdict, and it can accept a draft (the attest
      // it discharges accepts on engagement, B6). An agent key reads as its
      // person, so refuse it here as `acceptFromTriage` does.
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the person can grade a criterion.",
        });
      }
      // The refusal above is agent-only: every other key is still bounded by
      // its grant (as `askAboutSlot`).
      await assertKeyMayWrite({
        subjectType: "focus_session",
        action: "update",
      });
      const userId = requireUserId(ctx.userId);
      const { loadSessionEvaluationSummary } =
        await import("../services/focus-sessions/evaluations/record.js");
      const { gradeCriterionAsOwner } =
        await import("../services/focus-sessions/evaluations/evaluate.js");
      const { out, resumed } = await gradeCriterionAsOwner({
        sessionId: input.sessionId,
        userId,
        criterionKey: input.criterionKey,
        verdict: input.verdict,
        rationale: input.rationale ?? null,
      });
      if (out.status === "not_found" || out.status === "unknown_criterion") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            out.status === "not_found"
              ? `Focus session ${input.sessionId} not found`
              : `No criterion "${input.criterionKey}" on this session`,
        });
      }
      if (out.status !== "recorded") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "reason" in out ? out.reason : out.status,
        });
      }
      const row = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, input.sessionId),
      });
      const summary = row ? await loadSessionEvaluationSummary(row) : undefined;
      return { evaluation: out.evaluation, resumed, ...summary };
    }),

  /**
   * Get a focus session by IS correlation ID.
   * Used by IS to link proposals and events back to the session.
   */
  getByCorrelationId: protectedProcedure
    .input(z.object({ correlationId: z.string() }))
    .query(async ({ ctx, input }) => {
      const row = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.correlationId, input.correlationId),
          eq(focusSessions.userId, ctx.userId)
        ),
      });

      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No focus session found for correlationId ${input.correlationId}`,
        });
      }

      return row;
    }),

  /**
   * Create a new focus session.
   */
  create: protectedProcedure
    .input(
      z.object({
        // A session can start on the personal floor. Space and project are
        // optional associations, not a required parent hierarchy.
        workspaceId: z.string().nullish(),
        /** Short one-line NAME; `goal` is the outcome. Blank ⇒ untitled. */
        title: z.string().max(SESSION_TITLE_MAX).nullish(),
        goal: z.string().min(1).max(2000),
        /**
         * The PARENT — this session is its child (a detour or a planned
         * sub-session). The parent stays open and lists its children. A miss
         * is reported on `parentLink`, never silently dropped.
         */
        parentSessionId: z.string().uuid().optional(),
        /**
         * With `parentSessionId`: the key of the parent's outcome this session
         * delivers (W7), as on the MCP and Hub start doors. Checked and
         * recorded by `createFocusSession` (blank or parentless is refused;
         * the edge records it only when the caller may write the parent and
         * the parent declares it); `parentLink.forOutput` says which.
         */
        forOutput: z.string().min(1).max(120).optional(),
        /** Sessions this one waits on — `blocked_by` edges, reported per id. */
        blockedBySessionIds: z.array(z.string().uuid()).max(20).optional(),
        templateId: z.string().optional(),
        /**
         * Answers to the template's declared params (only meaningful with
         * `templateId`). Validated against the declaration by the service.
         */
        params: z.record(z.string(), z.unknown()).optional(),
        expectedOutputs: z.array(expectedOutputItemSchema).default([]),
        channelId: z.string().uuid().optional(),
        agentIds: z.array(z.string()).default([]),
        /**
         * With `agentIds`: the ROLE the agents it is handed to wear for its
         * work (a personality slug the person can wear, `hand-role.ts`).
         * Checked by `createFocusSession` (`UNKNOWN_ROLE`; refused with no
         * agent handed), never dropped.
         */
        role: z.string().min(1).max(200).optional(),
        // Optional project association. The active work context stays
        // independent from this persisted association.
        projectId: z.string().uuid().nullish(),
        /**
         * The TRACK (a method running in a project, 0272) this session is born
         * inside. Names its project; a different `projectId` is refused.
         */
        trackId: z.string().uuid().nullish(),
        /**
         * The STAGE of that track the session is filed at (0274). Absent ⇒
         * the track's current stage; a key the track does not declare is
         * refused; refused without `trackId`. Same rule as the MCP / Hub doors.
         */
        trackStage: z.string().min(1).max(120).nullish(),
        /**
         * WHICH of its goal's criteria it works on, by key: copied onto the
         * session, never required there, so a pass counts for the goal
         * (`goal-run-criteria.ts`). An unknown key is refused.
         */
        goalCriterionKeys: goalCriterionKeysSchema.optional(),
        /**
         * The entity this session is ABOUT — the subject-spine anchor. The
         * service has always accepted it; this door did not declare it, so
         * every browser-started session landed subject-less and the room's
         * Subject row could only ever read "No subject". Floored below through
         * the SAME predicate the output doors use.
         */
        subjectEntityId: z.string().uuid().nullable().optional(),
        /**
         * The things this session works on as a BATCH (`session-targets.ts`):
         * floored and written by `createFocusSession`, reported on `targets`.
         */
        targets: sessionTargetsSchema.optional(),
        /**
         * Open a NEW session even when an open session of the same goal and
         * scope exists. Without it the door returns that session, marked
         * `deduped: true`.
         */
        forceCreate: z.boolean().optional(),
        /**
         * Keep an agent's start the person's DRAFT (`CreateFocusSessionParams.
         * draft`). A person's start is never a draft, so it changes nothing
         * for one.
         */
        draft: z.boolean().optional(),
        /**
         * The FRAMED VIEW asking (frame contract 39: a command bar drawn by a
         * renderer cell starts work), as pod admin's frame host stamps it:
         * an IDENTITY, never a trust claim. Its trust is resolved below from
         * the pod's own rows (`resolveViewTrust`) and handed to the gate as
         * the issuer: a view that cannot be proven trusted files a proposal.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().max(200).optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // The role's act `session.start`: asked at the space and project this
      // door was GIVEN (a space the service resolves itself is not known here).
      await assertRoleMayInteract(ctx.userId, "session.start", {
        workspaceId: input.workspaceId ?? null,
        projectId: input.projectId ?? null,
      });
      // A framed view's start: its trust from the pod's own rows.
      const issuer = input.viewContext
        ? await (
            await import("../services/view-trust-service.js")
          ).resolveViewTrust(
            input.viewContext,
            ctx.userId,
            input.workspaceId ?? null
          )
        : undefined;
      // The subject floor (an entity the caller cannot see → NOT_FOUND) lives
      // in `createFocusSession`, for every start door.
      // ONE create door (`createFocusSession`): the bare insert this replaced
      // stamped every human-started session `origin: "agent"`, which is the
      // exact mislabel the triage lens keys on. The service derives origin
      // from the caller (no agentUserId here ⇒ "human") and runs the same
      // membership membrane every other start door runs.
      const result = await createFocusSession({
        userId: ctx.userId,
        workspaceId: input.workspaceId ?? null,
        projectId: input.projectId ?? null,
        trackId: input.trackId ?? null,
        trackStage: input.trackStage ?? null,
        goalCriterionKeys: input.goalCriterionKeys,
        subjectEntityId: input.subjectEntityId ?? null,
        title: input.title ?? null,
        goal: input.goal,
        templateId: input.templateId ?? null,
        params: input.params,
        expectedOutputs: input.expectedOutputs,
        channelId: input.channelId ?? null,
        agentIds: input.agentIds,
        ...(input.role !== undefined ? { role: input.role } : {}),
        parentSessionId: input.parentSessionId ?? null,
        forOutput: input.forOutput ?? null,
        blockedBySessionIds: input.blockedBySessionIds ?? [],
        targets: input.targets,
        forceCreate: input.forceCreate,
        ...(input.draft === true ? { draft: true } : {}),
        ...(issuer ? { issuer } : {}),
      });
      if (result.status === "proposed") {
        // Not started: it waits for review. The request it filed rides the
        // error (`data.pendingProposalId`, `data.reasonCode`), so a caller
        // (a frame host's `start_session`) says "sent for review" with its
        // door, never "refused".
        throw new TRPCError({
          code: "FORBIDDEN",
          message: result.message,
          cause: {
            reasonCode: SESSION_START_PROPOSED,
            pendingProposalId: result.proposalId,
          },
        });
      }
      if (result.status === "deduped") {
        // The EXISTING session — flagged, never silent. The row's own `status`
        // is the session's lifecycle, so reuse rides as `deduped: true`.
        // NO `template` here, on purpose: nothing was created, so no matching
        // ran; carrying a report would claim an application that never
        // happened. `CreateFocusSessionResult`'s deduped arm has none either.
        return {
          ...(result.session as FocusSession),
          deduped: true as const,
          ...(result.goalCriteria ? { goalCriteria: result.goalCriteria } : {}),
          ...(result.candidates.length > 0
            ? { dedupCandidates: result.candidates }
            : {}),
        };
      }
      // Edge outcomes ride the returned row, only when they were asked for.
      // `playbooks` + `adopted` are the SAME blocks the MCP and Hub start doors
      // already return: the pod's processes ranked against this session's words
      // (suggestions — nothing is applied), and whether an auto-opened session
      // was adopted instead of a row created. This door used to drop both, so a
      // browser-started session could never offer the pod's playbooks. The
      // shape comes from `CreateFocusSessionResult` and is never restated here.
      return {
        ...(result.candidates ? { dedupCandidates: result.candidates } : {}),
        ...(result.session as FocusSession),
        ...(result.roomNote ? { roomNote: result.roomNote } : {}),
        ...(result.parentLink ? { parentLink: result.parentLink } : {}),
        ...(result.blockerLinks ? { blockerLinks: result.blockerLinks } : {}),
        ...(result.playbooks ? { playbooks: result.playbooks } : {}),
        ...(result.adopted ? { adopted: result.adopted } : {}),
        ...(result.goalCriteria ? { goalCriteria: result.goalCriteria } : {}),
        ...(result.targets ? { targets: result.targets } : {}),
        // Born into a stage that moves the subject: what the move did.
        ...(result.subjectMove ? { subjectMove: result.subjectMove } : {}),
      };
    }),

  /**
   * APPEND one agent to the session's roster — a person staffing their own
   * session (relay "Give to agent", pod admin "Hand to another agent").
   *
   * Separate from `update` on purpose. `update.agentIds` REPLACES the array —
   * the only shape the column ever had, and the reason nothing could staff a
   * session already in flight without first re-reading and re-sending the whole
   * list (a lost-update race between any two callers). This door appends, is
   * idempotent, and is the ONE writer that may do so; see
   * `services/focus-sessions/attach-session-agent.ts`.
   *
   * THE route's refusal first (`sessionHandOffRefusal`, the rule every hand-off
   * door asks): a paused agent, one that does not act for the person, or one
   * whose template and computer do not take this session's work
   * (`wrong_work`) is refused by name, its reason as `data.reasonCode`, and
   * nothing is written.
   *
   * `removeAgentId` HANDS OVER: the agent it replaces (the one nobody runs)
   * comes off the roster in the same act and the same transaction as the
   * append (`reassignSessionAgent`, the door MCP and Hub PATCH use for a
   * person's reassign).
   *
   * A person's act, signed in (`assertSignedInPerson`): a key, an agent's
   * included, is refused here; an agent's hand-off asks its own door.
   *
   * `role` names the role the agent wears for this work (a personality slug
   * the person can wear, `resolveHandRole`); one nobody can wear is refused
   * (`UNKNOWN_ROLE` as `data.reasonCode`) before anything is written.
   */
  attachAgent: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        agentId: z.string().min(1),
        removeAgentId: z.string().min(1).optional(),
        role: z.string().max(200).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // A person's act, signed in, as its Undo (`detachAgent`): an agent
      // hands work on through synap_update_session addAgentId, which asks.
      assertSignedInPerson(
        ctx,
        "Handing a session to an agent here is a person's act, signed in. An agent asks through synap_update_session addAgentId."
      );
      const userId = requireUserId(ctx.userId);
      const [owned] = await db
        .select({ id: focusSessions.id })
        .from(focusSessions)
        .where(
          and(eq(focusSessions.id, input.id), eq(focusSessions.userId, userId))
        )
        .limit(1);
      if (!owned) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      }
      const { sessionHandOffRefusal } =
        await import("../services/focus-sessions/agent-hand-off.js");
      const refused = await sessionHandOffRefusal({
        ownerId: userId,
        sessionId: input.id,
        agentId: input.agentId,
      });
      if (refused) {
        // The typed reason rides `data.reasonCode` (init-trpc.ts), so a
        // person's surface words it (`resolveRouteRefusalLine`, en + fr);
        // the message stays the agent-facing sentence for other callers.
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: refused.line,
          cause: { reasonCode: refused.reason },
        });
      }
      const { assertHandRole } =
        await import("../services/focus-sessions/hand-role.js");
      const role = await assertHandRole(userId, input.role);
      const { attachSessionAgent, reassignSessionAgent } =
        await import("../services/focus-sessions/attach-session-agent.js");
      const notFound = () =>
        new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      const removing = input.removeAgentId?.trim();
      if (!removing || removing === input.agentId.trim()) {
        const result = await attachSessionAgent({
          sessionId: input.id,
          agentId: input.agentId,
          userId,
          role: role?.slug ?? null,
        });
        if (result.status === "not_found") throw notFound();
        return {
          agentIds: result.agentIds,
          added: result.added,
          removed: false,
        };
      }
      // A REASSIGN (plan 50e1ee8e W2): the new agent on and the old one off
      // in ONE transaction (`reassignSessionAgent`), the old run fenced as
      // such, the person named, and the room hears "Handed to <agent>".
      const { attached, detached } = await reassignSessionAgent({
        sessionId: input.id,
        agentId: input.agentId,
        removeAgentId: removing,
        userId,
        role: role?.slug ?? null,
        actor: { userId },
      });
      if (attached.status === "not_found") throw notFound();
      return detached.status === "detached"
        ? {
            agentIds: detached.agentIds,
            added: attached.added,
            removed: detached.removed,
          }
        : {
            agentIds: attached.agentIds,
            added: attached.added,
            removed: false,
          };
    }),

  /**
   * Take ONE agent off a session you own, through the ONE detach door
   * (`detachSessionAgent`), the others left as they are: what undoes a
   * hand-over that replaced no one (pod admin's "Hand it to an agent").
   * Idempotent: an agent not on it changes nothing (`removed: false`). A
   * person's act, signed in: an agent taking another off a session asks its
   * own door (`focus_session/remove_agent`, `gateAgentRemoval`).
   */
  detachAgent: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        agentId: z.string().min(1),
        /**
         * What the removal IS (plan 50e1ee8e W2, child acts): `stop` (the
         * agent's run ends now) or `take_over` (the person takes the session
         * over). Its run is fenced with that cause, the person named, and the
         * room says it. Absent: a plain removal.
         */
        removeAs: z.enum(REMOVE_AS).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Taking an agent off a session here is a person's act, signed in. An agent asks through synap_update_session removeAgentId."
      );
      const userId = requireUserId(ctx.userId);
      const { detachSessionAgent } =
        await import("../services/focus-sessions/attach-session-agent.js");
      const detached = await detachSessionAgent({
        sessionId: input.id,
        agentId: input.agentId,
        userId,
        fence: {
          cause: removalCause({ removeAs: input.removeAs }),
          actor: { userId },
        },
      });
      if (detached.status === "not_found")
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      return { agentIds: detached.agentIds, removed: detached.removed };
    }),

  /**
   * Update an existing focus session.
   * Caller must own the session (userId check).
   */
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        status: updatableStatusSchema.optional(),
        /**
         * With `status`: the status the caller SAW. A session that moved
         * meanwhile is a CONFLICT and nothing is written (compare-and-set).
         */
        expectedStatus: z.enum(SESSION_STATUSES).optional(),
        /** With a pause: what it waits on, and when the move happened (W4). */
        ...moveHoldInputShape,
        progress: z.number().int().min(0).max(100).optional(),
        channelId: z.string().uuid().optional(),
        correlationId: z.string().optional(),
        /** Rename; `null` or blank CLEARS (untitled). */
        title: z.string().max(SESSION_TITLE_MAX).nullable().optional(),
        goal: z.string().min(1).max(2000).optional(),
        agentIds: z.array(z.string()).optional(),
        expectedOutputs: z.array(expectedOutputItemSchema).optional(),
        // First-class stages: advance the active playbook stage (PlaybookStage.key).
        currentStage: z.string().min(1).optional(),
        /**
         * Re-point (or CLEAR, with an explicit `null`) the entity this session
         * is about. Omitted leaves the anchor alone; `null` is the un-set.
         */
        subjectEntityId: z.string().uuid().nullable().optional(),
        /**
         * ADD things this session works on as a batch (`session-targets.ts`):
         * add-only, idempotent, floored like the subject and refused on a
         * session that is not in flight (or that this call ends).
         */
        targets: sessionTargetsSchema.optional(),
        /**
         * FILE the session into a project (Home's "Unfiled" → File), or
         * UNFILE it with an explicit `null`. Floored through
         * `loadVisibleProject`, the same check the agent door applies.
         */
        projectId: z.string().uuid().nullable().optional(),
        /**
         * ADOPT the session into a track step, or UNFILE it from its track
         * with an explicit `null`. Resolved by `resolveSessionTrackFiling` —
         * the same rules as the MCP and Hub doors and the approval replay.
         */
        trackId: z.string().uuid().nullable().optional(),
        /** The step key the track pinned. Absent ⇒ the track's current stage. */
        trackStage: z.string().min(1).max(120).nullable().optional(),
        /**
         * Goal criteria the session works on, ADDED by key (its goal's, or
         * this call's `trackId`): the create door's field on live work.
         */
        goalCriterionKeys: goalCriterionKeysSchema.optional(),
        /**
         * WHOLESALE replace of the session's binary acceptance criteria: the
         * whole list, its playbook's and its own.
         */
        criteria: storedSessionCriteriaSchema.optional(),
        /**
         * WHOLESALE replace of the session's OWN phases (`focus_sessions.
         * stages`, migration 0270 — the session's snapshot, not the playbook's
         * live list).
         *
         * The column shipped with a reader that PREFERS it over the playbook
         * (`session-continuation`'s `stagesFromPlaybookRead`, so a session
         * running NO playbook can have phases at all) and a writer that only
         * ran at birth (`create-session.ts`). Nothing could fill it afterwards,
         * so the "start work from a capture" door — which seeds a playbook's
         * phases onto a live session WITHOUT binding it as a run — had no way
         * to write what the UI was already built to render.
         *
         * Validated by the same `playbookStagesSchema` the playbook write doors
         * use, so a session's snapshot can never hold a shape a playbook could
         * not: `category` required, stage `key` unique (a bare key is what
         * `currentStage` stores, so a duplicate makes the active stage
         * ambiguous), `gate` strict.
         *
         * Deliberately NOT paired with a `currentStage` seed. Seeding stage 1
         * onto work already in flight is the unmapped-status failure
         * `follow-playbook.ts` documents; the caller names the stage or the
         * session stays at NULL.
         */
        stages: playbookStagesSchema.optional(),
        /**
         * FOLLOW a playbook with this live session; `null` RELEASES it.
         * The session joins that playbook's runs and STAYS in the work lens
         * (follow ≠ run, 2026-10-12). Applied by the ONE implementation
         * (`follow-playbook.ts`), never inline here.
         */
        followPlaybookId: z.string().uuid().nullable().optional(),
        /**
         * Which stage this work is ALREADY in. Omitted ⇒ the stage is left
         * alone (never seeded to stage 1); an unknown key is REFUSED with the
         * valid keys.
         */
        followStageKey: z.string().min(1).nullable().optional(),
        /** @see UpdateSessionParams.params — only with followPlaybookId. */
        params: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // VISIBILITY FLOOR before the load, same predicate and same refusal as
      // the create door above. `null` clears and names nothing, so it skips.
      if (input.subjectEntityId) {
        const visible = await isOutputRefVisible({
          userId: ctx.userId,
          kind: "entity",
          refId: input.subjectEntityId,
        });
        if (!visible) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `No entity ${input.subjectEntityId} you can access`,
          });
        }
      }

      // Same floor for a filing target; `null` unfiles and names nothing.
      if (input.projectId) {
        const project = await loadVisibleProject(
          db,
          input.projectId,
          ctx.userId
        );
        if (!project) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `No project ${input.projectId} you can access`,
          });
        }
      }

      // Same floor as `createFocusSession` for the session ROOM: a pointer,
      // not a grant — a room the caller cannot read is refused, never stored.
      if (
        input.channelId &&
        !(await canUserSeeChannel(db, input.channelId, ctx.userId))
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No channel ${input.channelId} you can access`,
        });
      }

      // Load first to verify ownership
      const existing = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.id),
          eq(focusSessions.userId, ctx.userId)
        ),
      });

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      }

      // A session's room is its own (`session-room.ts`). Only a CHANGE is
      // judged: a session already there keeps working.
      if (input.channelId && input.channelId !== existing.channelId) {
        const objectRoom = await objectRoomOf(db, input.channelId);
        if (objectRoom) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: roomRefusal(objectRoom),
          });
        }
      }

      const { id: _id, expectedStatus, targets: rawTargets, ...patch } = input;

      // TARGETS: the ONE floor (`checkSessionTargets`) on the loaded row —
      // visible entities, a session in flight that this call does not end.
      const {
        checkSessionTargets,
        normalizeSessionTargets,
        writeSessionTargets,
      } = await import("../services/focus-sessions/session-targets.js");
      const targets = normalizeSessionTargets(rawTargets);
      if (targets.length > 0) {
        const refusal = await checkSessionTargets({
          userId: ctx.userId,
          targets,
          sessionStatus: existing.status,
          closing: isTerminalSessionStatus(patch.status),
        });
        if (refusal) {
          throw new TRPCError({ code: refusal.code, message: refusal.message });
        }
      }

      // A stale move: the caller decided on a status the session left.
      if (expectedStatus && expectedStatus !== existing.status) {
        throw lifecycleConflictError(expectedStatus, existing.status);
      }

      // R8 — a closed run stays closed: never moved back to an open status,
      // except a PERSON reopening a cancelled run (decision 3da00cda). An
      // agent key reads as its person, so `agentUserId` is what tells them
      // apart (as `acceptFromTriage`).
      const reopening = closedRunRefusal(
        existing.status,
        patch.status,
        ctx.agentUserId ? "agent" : "person"
      );
      if (reopening) {
        throw new TRPCError({ code: "BAD_REQUEST", message: reopening });
      }
      // W4: what a pause waits on, and when it happened — refused up front.
      const moveRefusal = sessionMoveRefusal(
        existing.status,
        patch,
        ctx.agentUserId
      );
      if (moveRefusal) {
        throw new TRPCError({ code: "BAD_REQUEST", message: moveRefusal });
      }

      // ONE CARD PER QUESTION — the MCP and Hub doors' rule
      // (`dedupeOpenQuestions`): an agent driving this door does not hand the
      // person a second card for a question an open one already asks. This
      // door's reply is the row (the person's door), so the twin left out is
      // seen there: no card was added. Not a gate (nothing is refused or
      // proposed here): the write and its governance below are unchanged.
      if (patch.expectedOutputs !== undefined && ctx.agentUserId) {
        // This door's list is WHOLESALE (a slot it omits is deleted): only
        // the cards it keeps can be a twin.
        patch.expectedOutputs = dedupeOpenQuestions(
          (existing.expectedOutputs as typeof patch.expectedOutputs) ?? [],
          patch.expectedOutputs,
          { wholesale: true }
        ).incoming as typeof patch.expectedOutputs;
      }

      // DECLARED STAGES ONLY — the advance door's rule (`stage-declared.ts`),
      // asked before this door's own multi-field UPDATE below.
      if (patch.currentStage !== undefined) {
        const { refuseUndeclaredStage } =
          await import("@synap/jobs/utils/stage-declared.js");
        const undeclared = await refuseUndeclaredStage(
          existing,
          patch.currentStage
        );
        if (undeclared) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: undeclared.reason,
          });
        }
      }

      // TRACK FILING — the ONE resolution (throws the refusal as a TRPCError).
      const trackFilingModule =
        await import("../services/tracks/session-track-filing.js");
      const trackFiling = trackFilingModule.hasTrackFilingPatch(patch)
        ? await trackFilingModule.resolveSessionTrackFiling({
            session: existing,
            patch: { trackId: patch.trackId, trackStage: patch.trackStage },
            projectId: patch.projectId,
            actor: { userId: ctx.userId },
          })
        : undefined;

      let goalNotes: string[] = [];
      if (patch.goalCriterionKeys?.length) {
        const named = await criteriaWithGoalKeys({
          session: existing,
          patch,
          userId: ctx.userId,
        });
        patch.criteria = named.criteria as typeof patch.criteria;
        goalNotes = named.notes;
      }

      // Build only the fields that were supplied
      const set: Partial<typeof focusSessions.$inferInsert> = {
        updatedAt: new Date(),
      };

      if (patch.status !== undefined) set.status = patch.status;
      if (patch.progress !== undefined) set.progress = patch.progress;
      if (patch.channelId !== undefined) set.channelId = patch.channelId;
      if (patch.correlationId !== undefined)
        set.correlationId = patch.correlationId;
      if (patch.goal !== undefined) set.goal = patch.goal;
      if (patch.title !== undefined) {
        set.title = normalizeSessionTitle(patch.title);
        set.metadata = titleSourceMetadataSql(set.title ? "human" : "derived");
      }
      if (patch.agentIds !== undefined) set.agentIds = patch.agentIds;
      // Merge, never assign: the surfaces that patch this list read it, edit
      // one slot, and send the whole array back — so a wholesale assignment
      // erased every server-owned field (`delegatedTo`, `returnedReason`, the
      // `satisfiedByProposalId` lineage) the client did not echo. ONE merge,
      // shared with the MCP + Hub REST doors (`mergeExpectedOutputs`), so the
      // three cannot disagree about what a patch destroys.
      if (patch.expectedOutputs !== undefined) {
        const stored =
          (existing.expectedOutputs as typeof patch.expectedOutputs) ?? [];
        set.expectedOutputs = fileAskList(
          stored,
          mergeExpectedOutputs(stored, patch.expectedOutputs),
          { door: "person_update" }
        );
      }
      if (patch.currentStage !== undefined)
        set.currentStage = patch.currentStage;
      // `undefined` leaves the anchor; `null` is the CLEAR. Assigned rather
      // than `?? existing` so "no subject" is expressible at all.
      if (patch.subjectEntityId !== undefined)
        set.subjectEntityId = patch.subjectEntityId;
      // `undefined` leaves the filing; `null` unfiles.
      if (patch.projectId !== undefined) set.projectId = patch.projectId;
      if (trackFiling) Object.assign(set, trackFiling.set);
      if (patch.criteria !== undefined) set.criteria = patch.criteria;
      // The session's own phase snapshot. Assigned, not merged: unlike
      // `expectedOutputs` (whose slots carry server-owned delegation and owed
      // clocks a naive echo would erase), a stage list is inert display
      // structure with no per-stage server state, so there is nothing a
      // wholesale write can destroy.
      if (patch.stages !== undefined) set.stages = patch.stages;

      // The person's reopen of a cancelled run funnels through the ONE reopen
      // door (status + closedAt + the slots and run the cancel ended + the
      // room line), the mirror of the close door below. The rest of the patch
      // is then an ordinary field write on the reopened row.
      if (isCancelledRunReopen(existing.status, patch.status)) {
        const { reopenCancelledSession } =
          await import("../services/focus-sessions/reopen-session.js");
        const reopened = await reopenCancelledSession({
          sessionId: input.id,
          userId: ctx.userId,
        }).catch((err: unknown) => {
          // Left `cancelled` meanwhile: the door's own (raw) conflict.
          const stale = err as {
            code?: unknown;
            expectedFrom?: string | null;
            actual?: string | null;
          };
          if (stale?.code === "LIFECYCLE_STALE") {
            throw lifecycleConflictError(
              stale.expectedFrom ?? null,
              stale.actual ?? null
            );
          }
          throw err;
        });
        if (!reopened) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Focus session ${input.id} not found`,
          });
        }
        delete set.status;
      }

      // Any terminal status via update funnels through completeFocusSession —
      // the ONE close door (pack + run close + ephemeral expiry + close event).
      // A bare `status: "cancelled"` write used to skip all four.
      if (
        isTerminalSessionStatus(patch.status) &&
        !isTerminalSessionStatus(existing.status)
      ) {
        const { completeFocusSession } =
          await import("../services/focus-sessions/complete-session.js");
        try {
          // The criteria this call sends are the session's BEFORE it closes:
          // the close grades itself against them and says what did not pass.
          if (patch.criteria !== undefined) {
            await db
              .update(focusSessions)
              .set({
                criteria: patch.criteria,
                ...(trackFiling ? trackFiling.set : {}),
              })
              .where(eq(focusSessions.id, input.id));
          }
          const result = await completeFocusSession({
            sessionId: input.id,
            userId: ctx.userId,
            terminalStatus: patch.status,
          });
          if (!result) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: `Focus session ${input.id} not found`,
            });
          }
          // Apply any non-status fields still in the patch onto the closed row.
          const extra: Partial<typeof focusSessions.$inferInsert> = {
            updatedAt: new Date(),
          };
          if (patch.progress !== undefined) extra.progress = patch.progress;
          if (patch.goal !== undefined) extra.goal = patch.goal;
          if (patch.title !== undefined) {
            extra.title = normalizeSessionTitle(patch.title);
            extra.metadata = titleSourceMetadataSql(
              extra.title ? "human" : "derived"
            );
          }
          if (patch.subjectEntityId !== undefined)
            extra.subjectEntityId = patch.subjectEntityId;
          if (patch.projectId !== undefined) extra.projectId = patch.projectId;
          if (trackFiling) Object.assign(extra, trackFiling.set);
          if (patch.expectedOutputs !== undefined) {
            const stored =
              (existing.expectedOutputs as typeof patch.expectedOutputs) ?? [];
            extra.expectedOutputs = fileAskList(
              stored,
              mergeExpectedOutputs(stored, patch.expectedOutputs),
              { door: "person_update_governed" }
            );
          }
          const said = [...goalNotes, ...result.warnings];
          const warnings = said.length > 0 ? { warnings: said } : {};
          if (Object.keys(extra).length > 1) {
            const [merged] = await db
              .update(focusSessions)
              .set(extra)
              .where(eq(focusSessions.id, input.id))
              .returning();
            return {
              ...(merged ?? result.session),
              ...warnings,
            } as FocusSession;
          }
          return { ...result.session, ...warnings } as FocusSession;
        } catch (err) {
          const e = err as { code?: string; message?: string };
          if (e.code === "FORBIDDEN") {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: e.message ?? "Session completion not allowed",
            });
          }
          throw err;
        }
      }

      // A wholesale roster replace that took an agent off: said in the room
      // after the write, as every door that takes an agent off says it.
      const rosterChange: { replaced?: RosterReplaced } = {};
      const [updated] = await writeSessionPatch(db, {
        sessionId: input.id,
        set,
        actor: workUnitActorOf(ctx.userId, ctx.agentUserId),
        hold: patch.hold,
        occurredAt: patch.occurredAt ? new Date(patch.occurredAt) : null,
        expectedStatus: expectedStatus ?? null,
        onRosterReplaced: (change) => {
          rosterChange.replaced = change;
        },
      }).catch((err: unknown) => {
        // Moved between the read above and the write: the same CONFLICT.
        const stale = lifecycleConflictOf(err);
        if (stale) {
          throw lifecycleConflictError(
            stale.conflict.expectedStatus,
            stale.conflict.currentStatus
          );
        }
        throw err;
      });
      if (rosterChange.replaced) {
        await tellRoomOfRosterReplace(input.id, rosterChange.replaced);
      }

      // GRADES DECLARED UP FRONT (W5): a written criteria change keeps the
      // grade slots in step, as every criteria door does. Never throws.
      if (updated && patch.criteria !== undefined) {
        const { fileDeclaredGradeSlots } =
          await import("../services/focus-sessions/evaluations/record.js");
        await fileDeclaredGradeSlots(updated.id);
      }

      // The TARGETS, after the row write, through THE writer every door uses.
      const targetsWrite =
        updated && targets.length > 0
          ? await writeSessionTargets({
              sessionId: updated.id,
              workspaceId: updated.workspaceId ?? null,
              entityIds: targets,
            })
          : undefined;

      // The spine record of this edit — the signal "touched by a person
      // since" reads (`isOwnFreshWork`, FB1020 B3). Without it a person
      // re-filing, renaming or re-scoping the session in the app left no
      // trace, and the agent could re-file it on its own within 24 h (w2
      // review M8). Attributed to the acting agent when an agent key made
      // the call, so an agent's edit never reads as the person's.
      if (updated) {
        await recordSessionEdited({
          sessionId: updated.id,
          userId: ctx.userId,
          agentUserId: ctx.agentUserId ?? null,
          workspaceId: updated.workspaceId ?? null,
          fields: [
            ...Object.keys(patch).filter(
              (k) => (patch as Record<string, unknown>)[k] !== undefined
            ),
            ...(targets.length > 0 ? ["targets"] : []),
          ],
        });
      }

      if (trackFiling && updated) {
        await trackFilingModule.stampTrackFilingUses({
          filing: trackFiling,
          sessionWorkspaceId: updated.workspaceId ?? null,
          projectId: updated.projectId ?? null,
          userId: ctx.userId,
        });
      }

      // ── STAGE ADVANCE ─────────────────────────────────────────────────────
      // ONE door owns the `stage_changed` fan-out AND the human stage gate
      // (`services/focus-sessions/advance-stage.ts`). This router used to carry
      // a hand-copy of the emit and NO gate at all, so a `gate: { kind: "human" }`
      // stage advanced from the browser walked straight through the approval it
      // was declared to require.
      //
      // `stageWrite: "caller"` — the stage was already written by the UPDATE above.
      let stageGated = false;
      let subjectMove: StageSubjectStatusOutcome | undefined;
      if (patch.currentStage !== undefined) {
        const { advanceSessionStage } =
          await import("../services/focus-sessions/advance-stage.js");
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
          userId: ctx.userId,
          stageWrite: "caller",
        });
        stageGated = advance.paused;
        // What the advance did to the subject (the MCP door's `subjectMove`).
        const { reportedSubjectMove } =
          await import("../services/focus-sessions/stage-subject-status.js");
        subjectMove = reportedSubjectMove(advance.subjectStatus);
      }

      // ── FOLLOW / RELEASE A PLAYBOOK ───────────────────────────────────────
      // ONE implementation, shared with the Hub PATCH, the MCP door and the
      // approval executor. AFTER the field write, so the playbook's criteria
      // and deliverables merge onto whatever this call just wrote.
      //
      // A refusal THROWS here, unlike at the MCP door: this is the browser
      // door, the follow is the whole point of the click, and a caller that
      // asked to follow a playbook and got a 200 with an unchanged row has no
      // way to tell a refusal from a bug.
      let followed = updated;
      let follow: FollowOutcome | undefined;
      if (input.followPlaybookId !== undefined) {
        const { followPlaybook, followRefusalError } =
          await import("../services/focus-sessions/follow-playbook.js");
        const result = await followPlaybook({
          sessionId: input.id,
          userId: ctx.userId,
          followPlaybookId: input.followPlaybookId,
          followStageKey: input.followStageKey,
          params: input.params,
        });
        if (result.status === "refused")
          throw followRefusalError(result.reason);
        if (result.status === "proposed") {
          throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
        }
        if (result.status === "not_found") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Focus session ${input.id} not found`,
          });
        }
        followed = result.session as typeof updated;
        follow = result.follow;
      }

      // Return the status the ROW now holds. A caller handed `active` while the
      // gate has just paused the session would step past the approval it opened.
      const row = (
        stageGated ? { ...followed, status: "paused" } : followed
      ) as FocusSession;
      // `follow` rides the row so the surface can confirm WHAT happened —
      // which playbook, which stage, how much structure merged — rather than
      // inferring it from a `playbookId` that appeared.
      return {
        ...row,
        ...(follow ? { follow } : {}),
        // What `targets` did: which were added, which already were.
        ...(targetsWrite ? { targets: targetsWrite } : {}),
        // What a stage advance did to the subject, when the stage asked for a
        // move: moved, waiting on a person, skipped or failed, with why.
        ...(subjectMove ? { subjectMove } : {}),
        // A named goal criterion that was not simply added: what was done.
        ...(goalNotes.length > 0 ? { warnings: goalNotes } : {}),
      } as FocusSession & {
        warnings?: string[];
        follow?: FollowOutcome;
        targets?: SessionTargetsWrite;
        subjectMove?: StageSubjectStatusOutcome;
      };
    }),

  /**
   * Complete a focus session (canonical close).
   * Delegates to completeFocusSession — pack + playbook_run + verification recap.
   * Prefer this over update({ status: "closed" }).
   */
  close: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        /** Short human recap — stored on verificationReport.summary */
        summary: z.string().max(4000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { completeFocusSession } =
        await import("../services/focus-sessions/complete-session.js");
      try {
        const result = await completeFocusSession({
          sessionId: input.id,
          userId: ctx.userId,
          summary: input.summary,
        });
        if (!result) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Focus session ${input.id} not found`,
          });
        }
        // `verdict` rides alongside the row exactly as the MCP and Hub close
        // doors return it — absent when the session declared no criteria, so
        // it is never "unknown" — together with the close `warnings` (the
        // unmet-criteria sentence among them) this door used to drop.
        return {
          ...(result.session as FocusSession),
          warnings: result.warnings,
          ...(result.verdict ? { verdict: result.verdict } : {}),
        };
      } catch (err) {
        const e = err as { code?: string; message?: string };
        if (e.code === "FORBIDDEN") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: e.message ?? "Session completion not allowed",
          });
        }
        throw err;
      }
    }),

  /**
   * Grant a capability (tool/skill/command) to a live session — the runtime
   * counterpart to a playbook's static grants. Writes `session --grants-->
   * {capability}` so the session room's "add tool/skill" affordance has a
   * backing edge. Gated by checkPermissionOrPropose (AI grants route to a
   * reviewable proposal). Idempotent via the links unique-edge index.
   */
  grantCapability: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "focus_sessions", field: "sessionId" },
      })
    )
    .input(
      z.object({
        sessionId: z.string().uuid(),
        // "capability" grants a CONTAINER — expanded to per-part enforcement
        // rows below (the gate stays per-tool/skill/command).
        capabilityKind: z.enum(["tool", "skill", "command", "capability"]),
        capabilityId: z.string(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Load by id ONLY, then gate on the loaded row's workspace.
      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, input.sessionId),
      });
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }

      // Guard the latent project-scope hole: a session with a null workspace
      // would make checkPermissionOrPropose treat the grant as a personal
      // resource and AUTO-GRANT it, skipping workspace governance. No path
      // creates such a session today (P4b), so fail loud rather than silently
      // bypass — cross-workspace grant governance is not yet defined.
      if (!session.workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Project-scoped sessions (no workspace) cannot grant capabilities yet.",
        });
      }

      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: session.workspaceId,
        subjectType: "focus_session",
        action: "grant_capability",
        source: input.source,
        reasoning: input.reasoning,
        data: {
          sessionId: input.sessionId,
          capabilityKind: input.capabilityKind,
          capabilityId: input.capabilityId,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          granted: false,
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };
      }

      await createLinks([
        {
          workspaceId: session.workspaceId,
          fromType: "session",
          fromId: session.id,
          toType: input.capabilityKind,
          toId: input.capabilityId,
          linkType: "grants",
          metadata: { grantedAt: new Date().toISOString() },
        },
      ]);

      // Write the ENFORCEMENT rows alongside the `links{grants}` provenance edge
      // (G1 §4 convergence): the link is descriptive (graph view); the
      // capability grant says the agent MAY USE it, and the approval row
      // (`governance_rules`, the ONE store the capability gate reads for "runs
      // without asking", decision D2) says it runs without asking — the
      // verdict the grant's `exec_mode = 'auto'` carried before 0435. Both
      // are scoped to the session's workspace (and the specific agent when one
      // was named). Session-grants are 'session' scope (unlimited within the
      // session window). The canonical wildcard firewall runs here too — a
      // grant must bind to an agent and/or a workspace.
      assertGrantScoped({
        grantedTo: input.agentUserId ?? null,
        workspaceId: session.workspaceId,
      });
      // Enforcement rows are ALWAYS per runnable part — the gate is per-(kind,id)
      // and has no notion of a container. Granting a "capability" expands to one
      // vault_grants row per member part; a direct tool/skill/command grant is
      // the single part. (An empty container grants nothing enforceable yet; new
      // parts added later are not retroactively granted.)
      // For a capability CONTAINER grant, confirm the caller can actually SEE
      // the container before fanning its members out into grant rows — the
      // fan-out helper is a pure graph lookup with no visibility filter, so the
      // check belongs here (mirrors `containers.get`'s userVisibleWhere gate).
      if (input.capabilityKind === "capability") {
        const [container] = await db
          .select({ id: capabilities.id })
          .from(capabilities)
          .where(
            and(
              eq(capabilities.id, input.capabilityId),
              userVisibleWhere(capabilities.workspaceId, ctx.userId)
            )
          );
        if (!container) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Capability not found",
          });
        }
      }

      const grantParts =
        input.capabilityKind === "capability"
          ? await getCapabilityMemberParts([input.capabilityId])
          : [{ kind: input.capabilityKind, id: input.capabilityId }];
      // The grant's rows and its event (durable-events E2, FULL) commit
      // together: the fact is OWED in the grant's transaction and delivered
      // after commit (its history row, then every reactor). An empty
      // container writes no grant row: its transaction owes the fact alone,
      // after the `grants` edge above (the link door has no executor yet).
      const workspaceId = session.workspaceId;
      const granted = await db.transaction(async (tx) => {
        if (grantParts.length > 0) {
          await tx.insert(vaultGrants).values(
            grantParts.map((p) => ({
              grantableType: p.kind,
              grantableId: p.id,
              grantedTo: input.agentUserId ?? null,
              workspaceId,
              scope: "session" as const,
              createdBy: ctx.userId,
            }))
          );
          await writeSessionGrantApprovalRows(tx, {
            grantedTo: input.agentUserId ?? null,
            workspaceId,
            sessionId: session.id,
            partIds: grantParts.map((p) => p.id),
          });
        }
        return oweEvent(tx, {
          subjectType: "focus_session",
          action: "grant_capability",
          subjectId: session.id,
          userId: ctx.userId,
          workspaceId,
          sessionId: session.id,
          data: {
            capabilityKind: input.capabilityKind,
            capabilityId: input.capabilityId,
          },
          delivery: "full",
        });
      });
      await dispatchOwed(granted);

      return { granted: true, status: "granted" as const };
    }),

  /**
   * MINT the session's room, if it has none — the browser-reachable half of the
   * one channel writer.
   *
   * `ensureSessionChannel` has existed since the session spine landed, but only
   * the CREATE paths called it, so an ad-hoc session that started channel-less
   * stayed channel-less forever and its room rendered a permanently disabled
   * composer. This door lets the composer mint the room on first send.
   *
   * NEVER a second channel writer: the insert, the title derivation and the
   * `focus_sessions.channel_id` write all stay inside that service. This is the
   * owner floor plus a call.
   *
   * Idempotent by construction — the service returns the existing `channelId`
   * when one is already set, so a double-send cannot mint two rooms.
   */
  ensureChannel: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // Owner floor — the same predicate `get`/`update`/`attachOutput` use.
      const session = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, ctx.userId)
        ),
        columns: { id: true, workspaceId: true, goal: true, channelId: true },
      });
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }

      const { ensureSessionChannel } =
        await import("../services/focus-sessions/ensure-session-channel.js");
      const channelId = await ensureSessionChannel({
        sessionId: session.id,
        userId: ctx.userId,
        workspaceId: session.workspaceId,
        goal: session.goal,
      });
      if (!channelId) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Could not create a room for this session",
        });
      }
      return { channelId };
    }),

  /**
   * Record an EXISTING object as something this session produced — the human
   * counterpart to the agent write doors, which reach `recordSessionArtifact`
   * only as a side effect of creating the object themselves. A person looking
   * at a document/view/entity they made by hand had no way to say "this is the
   * session's output"; the room could only ever show what an agent made.
   *
   * Ungoverned on purpose, exactly like `update` above: `protectedProcedure` IS
   * the person, and a provenance row is not an AI mutation.
   *
   * `expectedLabel` names WHICH declared deliverable this satisfies. It is a
   * claim about the slot, stored on the artifact and honoured by
   * `joinSessionOutputs` (rule 3) — it does NOT stamp `status: "done"`, which
   * only `satisfyExpectedOutputs` may write (an approval, not an assertion).
   */
  attachOutput: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        // DERIVED from the artifacts ledger's own kind list, never re-typed.
        kind: z.enum(SESSION_ARTIFACT_KINDS),
        refId: z.string().min(1),
        /** Display title. Live titles still win on read for backed kinds. */
        label: z.string().min(1).max(500).optional(),
        /** A declared `expectedOutputs[].label` this output is claimed against. */
        expectedLabel: z.string().min(1).max(500).optional(),
        /**
         * FALLBACK lens, used ONLY when the session itself has none. The
         * session's own workspace always wins — this can never re-file an
         * output away from the session that produced it. Omitted on a
         * pod-personal session ⇒ the row is recorded pod-personal (NULL), which
         * `artifacts.workspace_id` has allowed since 0245.
         */
        workspaceId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (isReservedOutputLabel(input.expectedLabel)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: RESERVED_OUTPUT_LABEL_REFUSAL,
        });
      }
      // Owner floor — the same predicate `get`/`update`/`outputs` use.
      const session = await db.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, ctx.userId)
        ),
        columns: { id: true, workspaceId: true },
      });
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      // A pod-personal session files a pod-personal output. `input.workspaceId`
      // is only a fallback for a session that has no lens of its own.
      const workspaceId = session.workspaceId ?? input.workspaceId ?? null;

      // MEMBERSHIP FLOOR on the FALLBACK lens. The session's own workspace is
      // already gated by the owner floor above, but `input.workspaceId` is bare
      // request input: without this, a caller could file an artifact row into a
      // workspace they do not belong to, and the `artifacts` visibility rule
      // (workspace rows follow membership) would then show that row to THAT
      // workspace's members — a write-side leak into someone else's lens.
      if (!session.workspaceId && input.workspaceId) {
        await assertWorkspaceWrite(db, ctx.userId, {
          workspaceId: input.workspaceId,
        });
      }

      // The object the output POINTS AT must already be visible to the caller —
      // otherwise attaching it and re-reading the room returns its live title.
      const refVisible = await isOutputRefVisible({
        userId: ctx.userId,
        kind: input.kind,
        refId: input.refId,
      });
      if (!refVisible) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No ${input.kind} ${input.refId} you can access`,
        });
      }

      const outputId = await recordSessionArtifact({
        sessionId: session.id,
        workspaceId,
        userId: ctx.userId,
        kind: input.kind,
        refId: input.refId,
        title: input.label ?? input.refId,
        expectedLabel: input.expectedLabel,
        // No agentUserId — a person did this, so the ledger says originKind
        // "user" and the join reports `producedBy: "human"`.
      });
      if (!outputId) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Could not record the session output",
        });
      }
      return { ok: true as const, outputId };
    }),

  /**
   * DELEGATE one declared deliverable to an agent — the verb a slot never had.
   *
   * Composed entirely from existing doors (see
   * `services/focus-sessions/delegate-output.ts` for the order and the reasons):
   * the roster append, the ONE message door, the ONE turn starter, and the
   * row-locked `expectedOutputs` write. It stamps `delegatedTo`/`delegatedAt`
   * and NEVER `status` — a delegation is the moment the work has not been done.
   *
   * Ungoverned on purpose, exactly like `update` and `attachOutput` above:
   * `protectedProcedure` IS the person, asking on their own session.
   */
  delegateOutput: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        /** The declared `expectedOutputs[].label` to hand over. */
        expectedLabel: z.string().min(1).max(500),
        /**
         * Specialist agent type for the turn. Omitted ⇒ the orchestrator
         * ("meta"), which is `triggerAutoRespond`'s own default — not a second
         * one declared here.
         */
        agentType: z.string().min(1).max(100).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await delegateExpectedOutput({
        sessionId: input.sessionId,
        userId: ctx.userId,
        expectedLabel: input.expectedLabel,
        agentType: input.agentType,
        actingAgentUserId: ctx.agentUserId ?? null,
      });
      switch (result.status) {
        case "not_found":
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Focus session ${input.sessionId} not found`,
          });
        // Only an AGENT caller meets the hand-off gate; this door is the
        // person's, so both are refusals here, never a silent success.
        case "refused":
          throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
        case "proposed":
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `Handing this to another agent was proposed for review (${result.proposalId}).`,
          });
        case "unknown_label":
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `This session declares no output labelled "${input.expectedLabel}"`,
          });
        case "already_done":
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `"${input.expectedLabel}" is already delivered`,
          });
        case "no_channel":
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Could not open a room for this session",
          });
        default:
          return {
            ok: true as const,
            expectedLabel: result.expectedLabel,
            kind: result.kind,
            agentType: result.agentType,
            channelId: result.channelId,
            messageId: result.messageId,
            triggered: result.triggered,
            agentAttached: result.agentAttached,
          };
      }
    }),

  /**
   * BLOCK one declared deliverable ON THE HUMAN — the other verb a slot needed.
   *
   * The twin of `delegateOutput`: that one hands a slot to an AGENT, this one
   * hands it to the PERSON, with the class of blocker and one line saying which
   * thing is missing. Both are targeted stampers rather than array patches, for
   * the reason `services/focus-sessions/block-output.ts` sets out — a wholesale
   * `update` cannot express "unset this field" at all.
   *
   * Never stamps `status`: declaring you cannot do the work is the opposite of
   * having done it.
   *
   * Ungoverned on purpose, exactly like `update`, `attachOutput` and
   * `delegateOutput`: `protectedProcedure` IS the person, on their own session.
   */
  blockOutput: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        /** The declared `expectedOutputs[].label` to hand over. */
        expectedLabel: z.string().min(1).max(500),
        blockedReason: z.enum(BLOCKED_REASONS),
        /** ONE line naming WHICH thing is missing, not its class. */
        why: z.string().max(500).optional(),
        /**
         * WHAT MOVES when the person answers (decision E) — the slot wire's
         * own field. Required from an agent unless the slot already says it.
         */
        unblocks: expectedOutputWireSchema.shape.unblocks,
        /**
         * WHERE to go — the card's title becomes a door. `null` clears a stored
         * pointer; omitted leaves it alone. Refused when it names an object the
         * caller cannot already see (`isOutputRefVisible`, the one floor).
         */
        ref: outputRefWireSchema.nullable().optional(),
        /**
         * HOW the person can answer — the slot wire's own `ask` schema (one
         * definition). `null` clears a stored ask; omitted leaves it alone.
         */
        ask: expectedOutputWireSchema.shape.ask,
        /**
         * What answers the question without the person (A7) — the slot
         * wire's own field, checked by the ONE rule (`vetAskResolvesWhen`).
         * Already happened: nothing is handed over, and the call says so.
         */
        resolvesWhen: expectedOutputWireSchema.shape.resolvesWhen.nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await fileAsk({
        sessionId: input.sessionId,
        userId: ctx.userId,
        // Set only when an agent drives this caller; the person's own block
        // notifies nobody.
        agentUserId: ctx.agentUserId ?? null,
        expectedLabel: input.expectedLabel,
        blockedReason: input.blockedReason,
        why: input.why,
        unblocks: input.unblocks,
        ref: input.ref,
        ask: input.ask,
        ...(input.resolvesWhen !== undefined
          ? { resolvesWhen: input.resolvesWhen }
          : {}),
      });
      return slotOwnershipResult(result, input);
    }),

  /**
   * UNBLOCK — the agent reclaiming a slot it can now do. Clears `owner`,
   * `blockedReason`, `why` and `owedSince` together; the deliverable itself is
   * unchanged and still owed.
   */
  unblockOutput: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        expectedLabel: z.string().min(1).max(500),
        /** The `askVersion` of the card handed back (absent there = 1). */
        askVersion: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // The person's "Not mine". An agent key handing the slot back to itself
      // would drop the person's turn with no answer and no record; an agent
      // whose need is gone withdraws its question (`synap_relay_answer`
      // `disposition: 'withdrawn'`), or relays the answer it got in a chat.
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person can hand a slot back — an agent key cannot.",
        });
      }
      // A person-only door still bounds a scoped key by its grant: the
      // session's own space + project, as on the answer doors.
      await assertKeyMayWrite(await answerGrantWrite(input.sessionId));
      // The hand-back, its history row and its room line ("Not mine: …").
      const result = await notMineSessionSlot({
        sessionId: input.sessionId,
        userId: ctx.userId,
        expectedLabel: input.expectedLabel,
        askVersion: input.askVersion,
      });
      return slotOwnershipResult(result, input);
    }),

  /**
   * ATTEST — "I did this". The human owner of a blocked slot discharging it.
   *
   * The DISCHARGE half of the pair the owed board needs; the other verb is
   * "Not mine", which is `unblockOutput` above and is NOT rebuilt here. There is
   * deliberately no third verb and no DISMISS: a row may be closed or handed
   * back, never merely hidden — GitHub's ambiguous "Done" is the precedent this
   * refuses to repeat.
   *
   * Runs through `attestSessionSlot` → `attestExpectedOutput`, which lives inside
   * `satisfy-expected-output.ts` because `status: "done"` has ONE write door.
   * Once stamped it also emits `focus_session.slot_attested.completed`, posts
   * "Done: <label>" into the session room as the person, and wakes the pod-run
   * agent that handed the work over (`triggerAutoRespond`). Refused
   * (`ask_invalid:`) on a slot whose ask wants an ANSWER — attest is for `act`
   * asks and ask-less slots.
   *
   * tRPC ONLY, and that is a floor rather than an omission: `protectedProcedure`
   * IS the person, on their own session. There is no Hub REST twin because Hub
   * REST is the intelligence service's door, and an agent attesting that a human
   * did the thing the agent said it could not do is exactly the self-graded
   * homework this whole subsystem exists to prevent.
   */
  attestOutput: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        expectedLabel: z.string().min(1).max(500),
        /**
         * `askFingerprint(ask)` of the ask the person saw. Sent by the
         * lock-screen quick answer (`@synap-core/types/push`); a mismatch is
         * refused `ask_changed:` instead of attesting a different question.
         */
        askFingerprint: z.string().min(1).max(64).optional(),
        /** The `askVersion` of the card marked done (absent there = 1). */
        askVersion: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Symmetric with `answerOutput`: an agent key attesting its own
      // hand-over is the self-graded homework this door exists to refuse.
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the person can attest — an agent key cannot.",
        });
      }
      // The session's own space + project name the key's reach (D3), as on
      // the answer doors (PR #29).
      await assertKeyMayWrite(await answerGrantWrite(input.sessionId));
      // Marking an ask done is an answer to it: the act `ask.answer`.
      await assertRoleMayAnswerSession(
        requireUserId(ctx.userId),
        input.sessionId
      );
      // The stamp, then the room receipt + the agent's wake
      // (`attestSessionSlot`, session-answer.ts).
      const result = await attestSessionSlot({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        expectedLabel: input.expectedLabel,
        askFingerprint: input.askFingerprint,
        askVersion: input.askVersion,
      });
      return slotOwnershipResult(result, input);
    }),

  /**
   * LATER — the person sets one owed ask aside until `until` (founder
   * decision 9bc9f75c): Review later for them until then, back on its own
   * after it. The same act and limits as a request's Later
   * (`proposals.later`); the ask stays owed and the agent still waits.
   * `expectedLabel` is the slot's key or label, as `answerOutput` takes it.
   * The session's OWNER only, and never an agent key: an agent that could
   * set an ask aside would move its own ask in the person's list.
   */
  askLater: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        expectedLabel: z.string().trim().min(1),
        until: z.coerce.date(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the person can put an ask off — an agent key cannot.",
        });
      }
      await assertKeyMayWrite(await answerGrantWrite(input.sessionId));
      return setAskLater({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        expectedLabel: input.expectedLabel,
        until: input.until,
      });
    }),

  /** Take back the person's Later on an owed ask (the receipt's Undo). */
  clearAskLater: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        expectedLabel: z.string().trim().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person can take back a Later — an agent key cannot.",
        });
      }
      await assertKeyMayWrite(await answerGrantWrite(input.sessionId));
      return clearAskLater({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        expectedLabel: input.expectedLabel,
      });
    }),

  /**
   * ANSWER — the person answers what an agent asked about a slot (the
   * needs-you tray's reply verb). The SAME service the owner's reply in the
   * session room reaches (`answerSessionSlot`, `session-answer.ts`), so the
   * tray and the room cannot answer one question two ways.
   *
   * Not a delivery: `status` is untouched. A slot handed to the person goes
   * back to the agent with `answer` attached; the answer is also posted into
   * the room as the person; a pod-run agent that asked is woken. A session's
   * OWNER only (the service's floor) — and never an agent key, which would be
   * an agent answering its own question.
   */
  answerOutput: protectedProcedure
    .input(AnswerOutputInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the person can answer — an agent key cannot.",
        });
      }
      // The session's own space + project name the key's reach (D3).
      await assertKeyMayWrite(await answerGrantWrite(input.sessionId));
      // The role's act `ask.answer`, at the session's own space and project.
      await assertRoleMayAnswerSession(
        requireUserId(ctx.userId),
        input.sessionId
      );
      const label = input.expectedLabel ?? "";
      if (input.rejectRelayed) {
        const corrected = await correctRelayedAnswer({
          sessionId: input.sessionId,
          userId: requireUserId(ctx.userId),
          expectedLabel: input.expectedLabel,
          questionId: input.questionId,
        });
        if (corrected.status === "corrected") {
          return { ok: true as const, ...corrected };
        }
        throw new TRPCError(
          describeAnswerRefusal(corrected, label, input.sessionId)
        );
      }
      const result = await answerSessionSlot({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        expectedLabel: label,
        text: input.text,
        value: input.value,
        askFingerprint: input.askFingerprint,
        askVersion: input.askVersion,
        expectedGranteeId: input.expectedGranteeId,
        secretUses: input.secretUses,
        confirmRelayed: input.confirmRelayed,
        ...(input.requireOpen ? { requireOpenAsk: true } : {}),
      });
      if (result.status === "answered") return { ok: true as const, ...result };
      throw new TRPCError(
        describeAnswerRefusal(result, label, input.sessionId)
      );
    }),

  /**
   * PROVIDE OPTIONS — what the person can hand over for one `provide` ask:
   * their own vault secrets by name (and what handing one over lets the
   * asking agent read), the connections they can use for the asked service
   * (with account hints, and whether a new one can start here), or where an
   * uploaded file lands. Owner-floored on the slot the answer door would take;
   * reads only (`provide-options.ts`). The person answers through
   * `answerOutput` with a reference from here; a NEW connection goes through
   * `connectors.session` with `answerFor`, which answers on its own.
   */
  provideOptions: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        expectedLabel: z.string().min(1).max(500),
        /** `askFingerprint(ask)` of the ask the person is looking at. */
        askFingerprint: z.string().min(1).max(64).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // The person's own sheet: it names their vault entries and accounts,
      // which an agent key never reads through this door.
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person can hand something over — an agent key cannot.",
        });
      }
      const userId = requireUserId(ctx.userId);
      const owed = await loadOwedProvideAsk({
        sessionId: input.sessionId,
        userId,
        expectedLabel: input.expectedLabel,
        askFingerprint: input.askFingerprint,
      });
      if ("status" in owed) {
        throw new TRPCError(
          describeProvideRefusal(owed, input.expectedLabel, input.sessionId)
        );
      }
      return readProvideOptions(owed, userId);
    }),

  /**
   * WHAT BECAME OF A SECRET handed over for one slot — the card's line after
   * the answer: how often the agent read it, when last, until when, and the
   * grant Take back revokes (`secretsVault.revokeGrant`). Owner only, on the
   * person's own session and secret; never a value (`provide-secret-use.ts`).
   */
  provideSecretUse: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        expectedLabel: z.string().min(1).max(500),
      })
    )
    .query(async ({ ctx, input }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the person reads what became of their secret.",
        });
      }
      const read = await readProvideSecretUse({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        expectedLabel: input.expectedLabel,
      });
      if (read.status === "not_found") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found",
        });
      }
      return read;
    }),

  /**
   * ASK ABOUT IT — the person opens a thread with the agent about one slot it
   * asked of them (the slot twin of `proposals.askAi`). A seed message
   * anchored to the slot (`session_slot`) in the session's own room, and a
   * turn of the owning agent through `triggerAutoRespond` with the slot
   * resolved into its context. Owner only; never an agent key. Idempotent
   * under double-tap. Service: `ask-about-slot.ts`.
   */
  askAboutSlot: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        expectedLabel: z.string().min(1).max(500),
        note: z.string().max(ASK_ABOUT_SLOT_NOTE_MAX).optional(),
        /** `askFingerprint(ask)` of the ask the person was looking at. */
        askFingerprint: z.string().min(1).max(64).optional(),
        /** The `askVersion` of that ask (absent there = 1). */
        askVersion: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person can ask about a slot — an agent key cannot.",
        });
      }
      await assertKeyMayWrite({
        subjectType: "focus_session",
        action: "update",
      });
      const result = await askAboutSlot({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        expectedLabel: input.expectedLabel,
        note: input.note,
        askFingerprint: input.askFingerprint,
        askVersion: input.askVersion,
      });
      if (result.status !== "asked") {
        throw new TRPCError(
          describeAnswerRefusal(result, input.expectedLabel, input.sessionId)
        );
      }
      return {
        channelId: result.channelId,
        messageId: result.messageId,
        threadId: result.threadId,
        seeded: result.seeded,
        triggered: result.triggered,
      };
    }),

  /**
   * ANSWERS — the owner's answers on this session since a cursor. The tRPC
   * twin of Hub `GET /focus-sessions/:id/answers` (contract:
   * `list-session-answers.ts`).
   */
  answers: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        since: z.string().datetime({ offset: true }).optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(SESSION_ANSWERS_MAX_LIMIT)
          .optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const page = await listSessionAnswers({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        // A human roster member reads the owner's answers too (decision C).
        roster: rosterReadFor(ctx),
        since: input.since ? new Date(input.since) : null,
        limit: input.limit,
      });
      if (!page) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return page;
    }),

  /**
   * OWED — every deliverable blocked on YOU, across every session you own.
   *
   * NOT composed over `list`, and it must never become so: `list` is capped at
   * 50 rows in SQL, while owed slots accumulate on OLD CLOSED sessions — exactly
   * the rows that fall off page one. The predicate is a WHERE clause
   * (`owed-outputs.ts`) for the same reason the triage and kind lenses are.
   *
   * No status filter: a slot outlives its session on `closed`/`failed`/`stale`,
   * and `cancelled` retires it with a stamp rather than a delete.
   *
   * Same lenses as `list` and the SAME application of them
   * (`sessionScopeConditions`), so "pod-wide" means one population, not two.
   * Oldest first — blocks never expire, and `owedSince` is the ordering key.
   */
  owed: protectedProcedure
    .input(
      z.object({
        workspaceId: ScopeFilterShape.workspaceId,
        projectId: ScopeFilterShape.projectId,
        /** Cap on SLOTS, not sessions. */
        limit: z.number().int().min(1).max(200).default(50),
        /** Leave out slots on undecided agent drafts — see `ListOwedSlotsParams`. */
        excludeDrafts: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return listOwedSlots({
        userId: requireUserId(ctx.userId),
        scope: resolveScope(ctx, input),
        limit: input.limit,
        ...(input.excludeDrafts ? { excludeDrafts: true } : {}),
      });
    }),

  /**
   * THE one door for "what did this session produce?" — the join of the three
   * output ledgers (`produced` edges, `artifacts` rows, `expected_outputs`).
   *
   * Consumers must navigate with `refId`, never an artifact row id.
   *
   * Also carries the session's `outcomes` / `inputs` / `unattached` /
   * `outcomeCounts` (`projectSessionOutcomes`, `@synap-core/types/units`) —
   * render from these; never re-derive the split on a surface.
   */
  outputs: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const result = await listSessionOutputsWithOutcomes({
        db,
        userId: ctx.userId,
        sessionId: input.sessionId,
        roster: rosterReadFor(ctx),
      });
      if (!result) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return result;
    }),

  /**
   * THE one door for "what did agents DO in this session?" — IS turns (tool
   * steps through the shared projection), governed writes by any agent
   * (events.session_id), decisions, asks handed back, agent notes; merged by
   * time, bounded, each source read on its own. A source that failed is NAMED
   * in `unreadable`, never folded into an empty list. Derive the view with
   * `deriveRunActivity` (`@synap-core/types/run-activity`); never re-derive it.
   * `runs.get` serves the SAME read for session / playbook runs.
   */
  activity: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const result = await loadSessionActivity(
        { userId: requireUserId(ctx.userId), roster: rosterReadFor(ctx) },
        input.id
      );
      if (!result) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      }
      return result;
    }),

  /**
   * THE one door for "what did this session USE?" — the capability runs it
   * made (counted per skill), the connectors those runs are INFERRED to have
   * gone through (`via` says how), the `used` provenance edges, what it was
   * GRANTED (kept apart — a grant is not usage), its playbook and its agents.
   * All derivation lives in `readSessionUsage`; a failed read throws.
   */
  usage: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const result = await readSessionUsage({
        userId: requireUserId(ctx.userId),
        sessionId: input.id,
        roster: rosterReadFor(ctx),
      });
      if (!result) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.id} not found`,
        });
      }
      return result;
    }),

  /**
   * THE session's designated document: id, current version (the `baseVersion`
   * a section write must pass), content, and each section's owner + stamps.
   *
   * Pod tRPC mirror of the hub-protocol `getSessionDocument` procedure
   * (`routers/hub-protocol/documents.ts`) — both call the same
   * `readSessionDocument`, never a re-implementation. A session the caller
   * cannot read (or a malformed id) is NOT_FOUND, enforced by
   * `loadReadableSession` inside `readSessionDocument` (owner, or a human
   * roster member on this human door).
   */
  document: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) =>
      readSessionDocument({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        roster: rosterReadFor(ctx),
      })
    ),

  /**
   * THE read of an import run's ITEMS (pod admin's session page, "Items"):
   * counts that reconcile what the source held with what was staged,
   * proposed, created, left unchanged, skipped and failed; each status's rows
   * (the overview: a few of each; `status`: a page of one); what needs a
   * home, a re-import's changes and the folder handling, when the run's
   * proposals carry them. Items are read as the session's owner once the
   * session read lets the caller in. `{ status: "not_import" }` for any other session.
   * All derivation lives in `readImportRun` / `deriveImportRun`; a failed
   * read throws.
   */
  importRun: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        status: z.enum(IMPORT_RUN_ITEM_STATUSES).optional(),
        // Clamped to the page ceiling by the model, once.
        limit: z.number().int().min(1).optional(),
        cursor: z.number().int().min(0).nullish(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { readImportRun } =
        await import("../services/focus-sessions/import-run.js");
      const result = await readImportRun({
        sessionId: input.sessionId,
        userId: requireUserId(ctx.userId),
        roster: rosterReadFor(ctx),
        page: {
          ...(input.status ? { status: input.status } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.cursor != null ? { cursor: input.cursor } : {}),
        },
      });
      if (!result) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Focus session ${input.sessionId} not found`,
        });
      }
      return result;
    }),
});
