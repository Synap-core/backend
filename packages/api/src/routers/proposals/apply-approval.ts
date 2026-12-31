/**
 * `applyProposalApproval` — the ONE door both `approve` and `batchApprove` go
 * through to MATERIALIZE an approved proposal, plus its fire-and-forget review
 * side-effect helpers (notification-actioned, project-membership stamp,
 * realtime "reviewed" broadcast, IS telemetry). Extracted verbatim from
 * proposals.ts (Wave 5 router-decomposition). Preserves the
 * `assertPodAdmin` governance floor gating every `governance.*` proposal
 * before the privileged `governance_rules` insert (see the comment inline).
 */

import { connectionMatchRule } from "../../services/event-sync/private-landing.js";
import { isImportGraphProposalType } from "../../services/import/import-graph-proposal-types.js";
import { withProposalTargetPlace } from "../../access/proposal-target-place.js";
import { settleGenerateRunOnDecision } from "../../services/playbooks/generate-run-decision.js";
import { TRPCError } from "@trpc/server";
import { twinsShownOnCard } from "../../services/duplicates/find-duplicate-candidates.js";
import {
  db,
  eq,
  and,
  ne,
  isNull,
  channels,
  getWorkspaceMembership,
  claimDocumentRevision,
  emitDocumentContentReplaced,
  links,
  type LinkEndpointType,
  type LinkType,
  linkEntityToProject,
  resolveProjectPlacement,
  setChannelBranchPurpose,
  ChannelFirewallImmutableError,
  ProfileResolutionService,
  drizzleSql,
  governanceRules,
  governanceCeilings,
  createGuideline,
  type GovernanceScope,
  type GovernanceTarget,
  transitionProposal,
  UNDECIDED_PROPOSAL_STATUSES,
  canTransitionProposal,
  APPLIED_PROPOSAL_STATUSES,
  listUndeliveredOwedOf,
  proposalReviewFactType,
  ACTS_WITH_ACCOUNT_OF_KEY,
  isRunRequest,
  personalRequestOwner,
  runAsApprovedRequest,
} from "@synap/database";
import { proposals } from "@synap/database/schema";
import { resolveDailyWriteCeiling } from "@synap/database/agent-governance";
import { deliverOwedProposalMove } from "../../notifications/proposal-settle-reactor.js";
import type { PropertyDecisionMap } from "@synap/database";
import {
  storedSessionSource,
  proposalProjectExplicitOnly,
} from "@synap/database";
import type { StoredProposalData } from "@synap-core/types";
import {
  isDocumentContentProposalData,
  isCompositeProposalData,
  isPlanBatch,
  normalizeProposalSource,
  isRequestShapedProposalData,
  opRef,
  PROPOSAL_ITEM_FILED_OFF,
  buildApprovalComment,
  buildRequestFromProposal,
  type Proposal,
} from "@synap-core/types/proposals";
import type { IdentityResolutionInput } from "./executors/identity-resolution.js";
import type {
  CompositeProposalOperation,
  CompositeCreateEntityOp,
} from "@synap-core/types/proposals";
import {
  dispatchProposalApproval,
  type ProposalExecutorDeps,
  type ProposalExecutorResult,
} from "./execution-registry.js";
import {
  classifyThrownFailure,
  failureRecord,
  safeFailureSentence,
} from "./failure-classification.js";
import { recordProposalFault } from "../../services/server-faults/record.js";
import { assertFreshAuthentication } from "../../utils/device-session.js";
import {
  assertPresenceForApproval,
  type ApprovalSetProof,
} from "../../services/presence/gate.js";
import {
  decidesAsRecordOwner,
  stampDecidedAsRecordOwner,
} from "../../services/proposals/record-gate.js";
import type { PresenceProof } from "@synap-core/types/presence";
import {
  redactDeepForStorage,
  redactForStorage,
} from "../../utils/redact-secrets.js";
import { registerApproveExecutors } from "./approve-executors.js";
import { assertAppSignInMayApprove } from "../../services/app-sign-in-policy.js";
import {
  ordinaryPassHolds,
  type OrdinaryApprovalPass,
} from "../../services/proposals/ordinary-pass.js";
import { liveKindsOfImport } from "../../services/capabilities/connection-live.js";
import {
  assertMayDecideProposal,
  assertMayDecideProposalAt,
  computeCanReviewApproval,
  refuseAgentProposalApprover,
  reviewRefusalMessage,
} from "./review-authority.js";
import { rosterReadFor } from "../../access/session-visibility.js";
import { personIsApproving } from "../../services/capabilities/skill-born-approved.js";
import {
  applyGovConfigChange,
  type SettingsUpdateProposalData,
} from "../../services/proposals/gov-config.js";
import {
  assertDocumentBaseRevision,
  assertDocumentBaseVersion,
  readProposalBaseRevision,
  readProposalBaseVersion,
} from "../../utils/document-base-version.js";
import {
  applyGraphDispositions,
  survivingEntityDecisionSlices,
  survivingEntityFacetSlices,
  foldFacetsIntoOps,
  type GraphDispositionMap,
  type FacetSpec,
} from "./graph-dispositions.js";
import { ProposalStatus } from "@synap/database/schema";
import { assertPodAdmin } from "../../trpc.js";
import type { Context } from "../../context.js";
import { emitAiCorrection } from "../../utils/ai-feedback-events.js";
import { AI_KIND } from "../../lib/ai-events.js";
import {
  CompositePlanApplyError,
  materializeCompositeGraph,
  readPartialMaterialization,
  type MaterializeOptions,
} from "../../utils/materialize-composite.js";
import { buildPlanCallers } from "../../utils/plan-callers.js";
import { approvalIdempotency } from "../../services/proposals/approval-idempotency.js";
import { DELETE_PACK_PROPOSAL_TYPE } from "@synap-core/types/proposals/item-pack";
import { handOffBackgroundApproval } from "../../services/proposals/approval-runs.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "../../services/proposals/proposal-class.js";
import {
  buildMaterializedRecord,
  failedPlanRecord,
  resumeStoppedOperations,
  stampMaterialized,
  stampStoppedReceipt,
  stoppedRunRecordOf,
  type ReviewedPlan,
} from "../../services/proposals/stamp-materialized.js";
import { partialApplyOf } from "../../services/proposals/member-fixes.js";
import { mayApproveOwn } from "../../connectors/askers-account.js";
import { approvedRequestOf } from "../../services/proposals/approved-request.js";
import { stampLanded } from "../../services/proposals/stamp-landed.js";
import {
  attachSourceBlob,
  discardProposalSourceBlob,
  stagedSourceBlobFrom,
} from "../../utils/store-entity-source-blob.js";
import { buildRuleLoopCallers } from "../../utils/rule-loop-callers.js";
import { reconcileApprovedProperties } from "../../services/proposals/reconcile-proposal-properties.js";
import { completeKnowledgeProposalProperties } from "../../services/proposals/complete-knowledge-proposal.js";
import {
  approveStructureGuidelineProposal,
  assertCanApproveStructureGuideline,
  governanceApprovalFloorFor,
} from "../../services/guidelines/guideline-versions.js";
import { createLogger } from "@synap-core/core";
import { entitiesRouter as regularEntitiesRouter } from "../entities.js";
import { relationsRouter } from "../relations.js";
import { emitChatEvent } from "../../utils/chat-realtime-broadcast.js";
import { SERVER_CONVERSATION_EVENTS } from "../../realtime/socket-events.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { documentWriteActor } from "../../services/document-patch/document-write-actor.js";
import { messages } from "@synap/database/schema";
import { getDefaultActiveService } from "../../utils/intelligence-routing.js";
import {
  satisfyExpectedOutputs,
  readProposalEntityProfileSlug,
  readProposalExpectedLabel,
} from "../../services/focus-sessions/satisfy-expected-output.js";
import { recordSessionArtifact } from "../../services/focus-sessions/record-session-artifact.js";
import { readProposalExpectedKey } from "../../services/focus-sessions/slot-keys.js";
import { displayLabelFromRecord } from "./helper-functions.js";
import {
  assertMayDecidePersonalRequest,
  settledRunRequest,
} from "../../utils/proposal-visibility.js";
import {
  normalizeObjectKind,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";

const logger = createLogger({ module: "proposals" });

// Register every approve executor against the proposal-execution registry.
// Idempotent — the dispatch table `dispatchProposalApproval` below resolves
// against. Runs once, from this module (imported unconditionally by every
// path into `applyProposalApproval`).
registerApproveExecutors();

/**
 * Stamp `entity --belongs_to_project--> project` membership for entities created
 * on the synchronous approve path (the worker hook does the same for the async
 * path). Resolves the project with the lens-context priority: the proposal's
 * explicit `projectId` first, then the producing session's `projectId`.
 *
 * No-op when the proposal carries neither. Idempotent (relations unique index).
 */
async function stampProjectMembership(
  proposal: {
    projectId: string | null;
    sessionId: string | null;
    workspaceId: string | null;
    /** Carries the persisted `sessionSource` marker (A1). */
    data?: unknown;
  },
  entityIds: string[],
  userId: string
): Promise<void> {
  if (entityIds.length === 0) return;
  // The ONE deterministic door (explicit proposal.projectId → producing
  // session's project). Only real context stamps membership on approve.
  const placement = await resolveProjectPlacement(db, {
    userId,
    explicitProjectId: proposal.projectId,
    sessionId: proposal.sessionId,
    sessionSource: storedSessionSource(proposal.data),
    explicitOnly: proposalProjectExplicitOnly(proposal.data),
  });
  if (!placement.projectId) return;
  for (const entityId of entityIds) {
    await linkEntityToProject(db, {
      entityId,
      projectId: placement.projectId,
      userId,
      workspaceId: proposal.workspaceId ?? null,
    });
  }
}

/**
 * Fire-and-forget: notify connected clients that a proposal was reviewed.
 * The bell panel uses this to remove the item immediately without a refetch.
 * Also enqueues automation-trigger-match for the proposal_event trigger type.
 */
export function emitProposalReviewed(
  proposalId: string,
  workspaceId: string | null | undefined,
  status: "approved" | "rejected" | "reopened" | "withdrawn",
  userId?: string
): void {
  // A one-shot run moves with its draft's decision (approved → completed,
  // discarded → cancelled), whichever door decided it.
  void settleGenerateRunOnDecision(proposalId, status);
  // The review's fact (`proposal.approved` / `.rejected.completed`) was OWED
  // by the move itself (`transitionProposal`, same statement), pod-wide ones
  // too: delivered here, inline.
  if (status === "approved" || status === "rejected") {
    void deliverOwedReview(proposalId, status);
  }
  // The bell settle and the waiting channel's message are reactions on the
  // move itself (`settle-proposal-effect.ts`), owed with it for every door;
  // this only delivers them now. A pause that waits on this decision is
  // checked by hold-resume on the same move.
  void deliverOwedProposalMove(proposalId);
  // A null-workspace (pod-wide) proposal still needs its reviewed event so the
  // bell clears — route it to the user's room instead of a workspace room.
  // Workspace is an optional lens, never a delivery requirement.
  if (!workspaceId && !userId) return;
  void reviewedEventRoom(proposalId, workspaceId, userId).then((room) => {
    if (!room) return;
    emitChatEvent({
      event: SERVER_CONVERSATION_EVENTS.PROPOSAL_REVIEWED,
      data: { proposalId, status, ...(workspaceId ? { workspaceId } : {}) },
      ...room,
    });
  });
}

/**
 * Who hears that a request moved: its space, or the person when it has none. A
 * personal request is told to its person alone, and one that cannot be read
 * now only to whoever moved it.
 */
async function reviewedEventRoom(
  proposalId: string,
  workspaceId: string | null | undefined,
  userId: string | null | undefined
): Promise<{ workspaceId: string } | { userId: string } | null> {
  const mover = userId ? { userId } : null;
  try {
    const row = await db.query.proposals.findFirst({
      where: eq(proposals.id, proposalId),
      columns: {
        targetType: true,
        proposalType: true,
        subjectUserId: true,
        workspaceId: true,
        createdBy: true,
        data: true,
      },
    });
    const owner = row ? personalRequestOwner(row) : undefined;
    if (owner !== undefined) return owner ? { userId: owner } : null;
  } catch (err) {
    logger.warn({ err, proposalId }, "review event: request could not be read");
    return mover;
  }
  return workspaceId ? { workspaceId } : mover;
}

/**
 * Deliver the review fact `transitionProposal` owed with the move, right
 * after it (durable events W-d, E-β2). The move's statement does not hand
 * the outbox row's id back, so it is read by its subject and type, bounded
 * to the last minutes. Never throws, and never the floor: a fact this misses
 * (a crash, a failed read) stays owed and the outbox sweeper delivers it
 * within a minute. Not awaited by `emitProposalReviewed`, a synchronous
 * helper with ~150 callers: the fact is durable already, only its latency
 * rides on this.
 */
export async function deliverOwedReview(
  proposalId: string,
  status: "approved" | "rejected"
): Promise<number> {
  try {
    const ids = await listUndeliveredOwedOf(
      db,
      `proposal:${proposalId}`,
      proposalReviewFactType(status)
    );
    return ids.length > 0 ? await dispatchOwed(ids) : 0;
  } catch (err) {
    logger.warn(
      { err, proposalId, status },
      "review fact not delivered inline — left owed for the sweeper"
    );
    return 0;
  }
}

/**
 * Fire-and-forget: report a proposal outcome to the IS telemetry endpoint.
 * The IS records a Langfuse score on the originating conversation trace.
 * Never awaited — never throws — never blocks the user response.
 */
export function reportProposalOutcome(params: {
  proposalId: string;
  outcome: "approved" | "rejected";
  sourceMessageId: string | null | undefined;
  agentUserId: string | null | undefined;
  targetType: string | null | undefined;
  proposalType?: string | null | undefined;
  source?: string | null | undefined;
  rejectionReason?: string | null | undefined;
}): void {
  // Fire for AI proposals (have an agentUserId) AND for capture proposals
  // (no agentUserId, identified by proposalType 'capture.graph' or source 'capture')
  // so rejected captures also feed the IS learning sink.
  const isCaptureProposal =
    params.proposalType === "capture.graph" || params.source === "capture";
  if (!params.agentUserId && !isCaptureProposal) return;

  void (async () => {
    try {
      // Resolve hub endpoint + per-connection key from DB (registered IS)
      const { endpoint: hubUrl, apiKey } = await getDefaultActiveService();
      if (!apiKey) return; // No registered IS — skip telemetry (non-fatal)

      // Resolve channelId (= Langfuse traceId) from sourceMessageId
      let traceId: string | undefined;
      if (params.sourceMessageId) {
        const [msg] = await db
          .select({ channelId: messages.channelId })
          .from(messages)
          .where(eq(messages.id, params.sourceMessageId))
          .limit(1);
        traceId = msg?.channelId ?? undefined;
      }

      await fetch(`${hubUrl}/api/telemetry/proposal-outcome`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": apiKey,
        },
        body: JSON.stringify({
          traceId,
          proposalId: params.proposalId,
          outcome: params.outcome,
          targetType: params.targetType,
          proposalType: params.proposalType,
          source: params.source,
          rejectionReason: params.rejectionReason,
        }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (err) {
      // Non-fatal — telemetry must never affect proposal approval UX
      logger.warn(
        { err, proposalId: params.proposalId },
        "Failed to report proposal outcome to IS telemetry"
      );
    }
  })();
}

/**
 * Resolve the user's messaging account for a given platform (linkedin / gmail /
 * whatsapp / telegram / slack). Reads the `messaging_accounts` table. Returns
 * null when no account is connected for that platform.
 *
 * `named` is the account the request was filed for: that one of the user's, or
 * null, never another. With none named and several on the platform it refuses:
 * the pod does not choose which mailbox speaks.
 *
 * `externalId` is the PROVIDER's account id (e.g. the Unipile `account_id`) —
 * the one a connector sends with; `id` is only the pod's row id.
 */
export async function resolveMessagingAccountForPlatform(
  database: typeof db,
  userId: string,
  platform?: string,
  named?: string | null
): Promise<{ id: string; externalId: string } | null> {
  if (!platform && !named) return null;
  await import("@synap/database/schema");
  const accounts = await database.query.messagingAccounts.findMany({
    where: (fields, { and, eq }) =>
      and(
        eq(fields.userId, userId),
        // The column is 'provider' (e.g. 'linkedin', 'gmail'); we resolve from
        // the proposal's `data.platform` which matches the same value.
        named
          ? eq(fields.externalId, named)
          : eq(fields.provider, platform as string)
      ),
    columns: { id: true, externalId: true },
    limit: 2,
  });
  if (!named && accounts.length > 1) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Couldn't apply — several accounts of yours are connected and this message names none. Nothing was sent; ask for it again, naming the account to send from.",
    });
  }
  return accounts[0] ?? null;
}

/**
 * Apply an APPROVED proposal — the ONE door both `approve` and `batchApprove`
 * go through, so a batch approve is exactly N single approves.
 *
 * Callers own AUTHORITY (who may approve) and STATUS eligibility; this owns
 * MATERIALIZATION. Order is the historical top-down if-chain:
 *   1. composite (multi-op graph)  — keyed off PAYLOAD SHAPE, not a type string
 *   2. document-content (AI edit)  — same
 *   3. the inline `governance.*` executors — keyed off proposalType
 *   4. the proposal-execution registry (every typed key + the catch-all)
 *
 * Extracted because `batchApprove` used to inline ONLY step 3's generic
 * `.validated`-emit tail and never resolved an executor at all: "Approve all"
 * flipped the row to APPROVED and silently did nothing for every proposal type
 * the materializer has no case for (automation/execute, document/create,
 * project/create, playbook/*, capability.*, provider.action, …) and ran the
 * WRONG generic path for the ~13 it does. A second implementation that drifts
 * from the first is exactly the bug class that produced this — hence one door,
 * not two.
 */

/**
 * `governance.tighten_lane` proposal payload — the TIGHTEN mirror of the
 * retired `governance.widen_lane` (S3). Emitted ONLY by the tighten recommender
 * (`services/proposals/recommend-tighten.ts`); approval here is the ONE door
 * that turns it into a `governance_rules` row. `verdict` is always "propose": a
 * tighten proposal only ever pins a motif to review, never widens (floor-safe by
 * construction — rung 2.8 sits below every floor). `evidence` differs from widen
 * (per-shape reject signal, not per-agent scorecard) and is not read here.
 */
export interface GovernanceTightenLaneProposalData {
  agentUserId: string;
  targetKind: GovernanceTarget;
  targetPattern: string;
  targetProfile?: string | null;
  scopeKind: GovernanceScope;
  workspaceId?: string | null;
  verdict: "propose";
  evidence: {
    clusterSize: number;
    rejectRate: number;
    totalForShape: number;
    sampleProposalIds: string[];
  };
}

/**
 * `governance.advisory` proposal payload — the MECHANICAL-fault sibling of
 * `GovernanceTightenLaneProposalData`. Emitted ONLY by the tighten recommender
 * (`services/proposals/recommend-tighten.ts`) when a motif's DOMINANT rejection
 * reason says the agent produced a MALFORMED write (duplicate / wrong
 * kind-or-facet / wrong link type) rather than an unwanted one.
 *
 * Approving it writes NOTHING — it is a pure acknowledgement. A `propose` rule
 * cannot deduplicate or repair a malformed payload; the remedy lives in code (an
 * existence check, a tool schema, a description). The proposal exists so a HUMAN
 * SEES the finding on the same review surface as every other governance item —
 * an event nobody reads is not a finding.
 *
 * Note the DELIBERATE absence of a `verdict` field: a distinct type with no
 * verdict can never be misread as rule-writing, whereas a `tighten_lane` payload
 * carrying an `advisory:true` flag would be turned into a `governance_rules` row
 * by the B4b branch above, which keys on `proposalType` alone.
 */
export interface GovernanceAdvisoryProposalData {
  agentUserId: string;
  targetKind: GovernanceTarget;
  targetPattern: string;
  scopeKind: GovernanceScope;
  advisoryKind: "mechanical_fault";
  suggestedRemedy: string;
  evidence: {
    clusterSize: number;
    rejectRate: number;
    totalForShape: number;
    sampleProposalIds: string[];
    dominantReason: string;
    reasonHistogram: Record<string, number>;
    faultClass: "mechanical" | "judgment";
  };
}

/**
 * `governance.raise_ceiling` proposal payload — the numeric-limit twin of
 * `GovernanceTightenLaneProposalData`. Emitted ONLY by the raise-ceiling
 * recommender (`services/proposals/recommend-raise-ceiling.ts`); approval here is
 * the ONE door that turns it into a `governance_ceilings` row. Always pod-scoped
 * (the daily-write ceiling is a per-agent pod-wide budget). Floor-safe: a ceiling
 * can only downgrade execute→propose at rung 2.56, so raising one can never widen
 * a delete/admin/scope-change.
 */
export interface GovernanceRaiseCeilingProposalData {
  agentUserId: string;
  scopeKind: "pod";
  workspaceId?: string | null;
  /**
   * Which ceiling axis this proposal raises. Defaults to `daily_write_count`
   * (the recommender's own axis). `pending_proposal_cap` raises the F2
   * proposal cap instead — the axis `resolvePendingProposalCap` reads.
   */
  axis?: "daily_write_count" | "pending_proposal_cap";
  currentLimit: number;
  proposedLimit: number;
  evidence: {
    daysAtCeiling: number;
    sampleDays: Array<{ day: string; count: number }>;
  };
}

/**
 * `governance.tighten_posture` proposal payload — the channel-scoped twin of
 * `GovernanceTightenLaneProposalData`. Emitted ONLY by the tighten-posture
 * recommender (`services/proposals/recommend-tighten-posture.ts`); approval here
 * is the ONE door that turns it into a `config_settings` guideline
 * (posture:'propose', scopeKind:'channel'). Posture is channel-scoped +
 * agent-independent — the one structural divergence from tighten_lane. Floor-safe
 * by construction: a posture only tightens origin trust at rung 2.55.
 */
export interface GovernanceTightenPostureProposalData {
  channelId: string;
  workspaceId?: string | null;
  rejectRate: number;
  clusterSize: number;
  sampleProposalIds: string[];
}

/**
 * `governance.work_guideline` proposal payload — emitted ONLY by the
 * blocked-slot recurrence scanner
 * (`packages/jobs/src/workers/blocked-slot-recurrence-scanner.ts`, which keeps
 * the authoritative copy of this interface; jobs cannot import api, so the two
 * are hand-mirrored).
 *
 * Approval here is the ONE door that turns it into a `config_settings`
 * guideline at `scopeKind:'workKind'`.
 *
 * IT CARRIES NO `posture`, AND MUST NOT. `resolveMostSpecificPosture` (rung
 * 2.55) reads only `posture`, so a text-only guideline cannot move an origin
 * between trusted and untrusted. That is what keeps this producer outside the
 * governance trust decision: it writes standing INTENT for the interpret pass,
 * never a trust verdict. Adding a posture here would make an automatically
 * proposed row able to flip trust, which is a different and much larger
 * decision than the one this wave made.
 */
export interface GovernanceWorkGuidelineProposalData {
  userId: string;
  blockedReason: string;
  text: string;
  workspaceId?: string | null;
  evidence?: {
    occurrences: number;
    sessions: number;
    signature: string;
    windowDays: number;
    sampleSessionIds: string[];
  };
}

/**
 * The composite `identityResolutionByRef` an approval applies: the approver's
 * choices, over what the PROPOSAL proposed. A proposal may only propose
 * `separate` (create a same-name row as a distinct subject — the create
 * door's one weak-gate bypass, which a person accepts by approving); any
 * other proposed verb, or a malformed map, is ignored. Only this human
 * door reads it (`refuseAgentProposalApprover` above every apply).
 */
export function withProposedIdentityResolutions(
  proposed: unknown,
  chosen: Record<string, IdentityResolutionInput> | undefined
): { identityResolutionByRef?: Record<string, IdentityResolutionInput> } {
  const merged: Record<string, IdentityResolutionInput> = {};
  if (proposed && typeof proposed === "object" && !Array.isArray(proposed)) {
    for (const [ref, value] of Object.entries(
      proposed as Record<string, unknown>
    )) {
      if (
        value &&
        typeof value === "object" &&
        (value as { verb?: unknown }).verb === "separate"
      ) {
        merged[ref] = { verb: "separate" };
      }
    }
  }
  Object.assign(merged, chosen ?? {});
  return Object.keys(merged).length > 0
    ? { identityResolutionByRef: merged }
    : {};
}

export async function applyProposalApproval(args: {
  proposal: NonNullable<
    Awaited<ReturnType<typeof db.query.proposals.findFirst>>
  >;
  userId: string;
  input: {
    proposalId: string;
    comment?: string;
    /** Composite-only per-item dispositions. Absent on the batch door. */
    dispositions?: GraphDispositionMap;
    /** Single-entity per-field property reconciliation decisions (entity/create + entity/update). */
    propertyDecisions?: PropertyDecisionMap;
    /**
     * Composite per-ENTITY property reconciliation, nested by the composite
     * item's ref (`entities[].ref` — `$opN`/op `ref` — the SAME key
     * `dispositions` uses). Each inner map is a single-entity `PropertyDecisionMap`.
     * Honored only by the composite branch; absent ref-slice ⇒ defaults apply.
     */
    propertyDecisionsByRef?: Record<string, PropertyDecisionMap>;
    /**
     * Approve-time FACET channel (domain-agnostic). Caller-NAMED facets to
     * attach to the entities this approval creates: `facetsByRef` (composite,
     * keyed by the SAME entity ref `op.ref ?? "$op<index>"` `dispositions` uses)
     * and `facets` (single `entity/create`). Attached verbatim — no defaults,
     * no kind/relation eligibility. An absent ref ⇒ no facets for that entity.
     */
    facets?: FacetSpec[];
    facetsByRef?: Record<string, FacetSpec[]>;
    /**
     * Single entity/create weak same-name choice. The composite branch does
     * not apply this onto every op — that map is `identityResolutionByRef`.
     */
    identityResolution?: IdentityResolutionInput;
    /** Composite per-create choice, keyed by the disposition ref. */
    identityResolutionByRef?: Record<string, IdentityResolutionInput>;
    /** Composite: one answer for every twin no per-ref choice covers. */
    identityResolutionForTwins?: "keep_existing" | "separate";
    /** A path status move: approve up to this step (`entity/transition`). */
    stopAt?: string;
  };
  ctx: Context;
  /**
   * The caller can take a QUEUED answer: a composite proposal of at least
   * `BACKGROUND_APPROVAL_MIN_OPERATIONS` operations is then applied by the
   * `proposal-approve` job after the gates below, and this returns at once
   * with `queued: true` and the run (`services/proposals/approval-runs.ts`).
   * Only the interactive approve door opts in; every other caller (batch,
   * import.apply, app-connect) keeps the synchronous apply it was written for.
   */
  background?: boolean;
  /**
   * Proof of presence (W3): the person's fresh signature over a challenge that
   * names THIS proposal. Required for a sensitive approval
   * (`services/presence/gate.ts`); ignored for an everyday one.
   */
  presence?: PresenceProof | null;
  /**
   * ONE proof the batch door verified for a set of approvals, when it covers
   * THIS one (`setProofCovers`, decision d3bf0b7b). Only `batchApprove`
   * passes it.
   */
  presenceSet?: ApprovalSetProof | null;
  /** Which door approves, for the presence audit. */
  door?: string;
  /**
   * The pass of an ordinary approval inside a trusted app (`ordinary-pass.ts`),
   * issued only by `approve-in-app.ts`. Nothing else may pass it.
   */
  ordinary?: OrdinaryApprovalPass;
  /**
   * The ONE door that checked the proof itself, for a request it decides in
   * the same call (the OAuth consent's `app/connect`, W3 slice 2). Nothing
   * else may pass it: the tripwire `presence-gate-every-door` pins its callers.
   * `oauth.podApproved`: the same door, for an app a pod admin approved for
   * the whole pod; the admin's approval was the setup act (consent.ts).
   */
  presenceChecked?: "oauth.consent" | "oauth.podApproved";
  /**
   * The approval also sets the run mode the person ticked ("allow without
   * review" on an agent-made verb, `services/governance/verb-allow.ts`): the
   * presence gate then asks what `governanceRules.setActionMode` asks.
   */
  setsActionMode?: boolean;
}): Promise<ProposalExecutorResult> {
  // Approval is the human step — an agent caller (agent key, the IS internal
  // key, or an acting agent in the ALS) never applies one, whichever door.
  refuseAgentProposalApprover(args.ctx);
  // An ORDINARY approval inside a trusted pod app (`approve-in-app.ts`) already
  // asked the narrower `proposal.approve_ordinary` right on this proposal's own
  // space; its pass is the only way past `proposal.approve`, and is bound to
  // this one proposal (`ordinary-pass.ts`).
  if (!ordinaryPassHolds(args.ordinary, args.proposal.id)) {
    assertMayDecideProposal("approve");
    // D3: this door has the proposal, so it NAMES it — a key bounded to some
    // spaces / projects / objects approves only there (a person's app sign-in
    // token "cannot approve outside these spaces"). A signed-in session holds
    // no grant and is unaffected.
    assertMayDecideProposalAt(
      "approve",
      "approve",
      await withProposalTargetPlace(args.proposal)
    );
  }
  // A person signed in to an app may approve its OWN AI's proposals unless
  // the app's owner turned that off (PR #29 M2, app-sign-in-policy.ts).
  const viaApp = await assertAppSignInMayApprove(args.proposal);
  // The status door's table says which proposals an approval may still move.
  // Before it, approving a rejected, withdrawn, expired or reverted proposal
  // re-ran its executor and flipped it to approved.
  assertProposalMayBeApproved(args.proposal);
  // A source switched to live after this import was filed keeps nothing.
  await assertImportNotLive(args.proposal);
  // Proof of presence (W3): a sensitive approval needs the person's fresh
  // signature over a challenge naming THIS proposal — before anything applies,
  // and before a large graph is handed to the background job.
  if (
    args.presenceChecked !== "oauth.consent" &&
    args.presenceChecked !== "oauth.podApproved"
  ) {
    await assertPresenceForApproval({
      userId: args.userId,
      proposal: args.proposal,
      proof: args.presence,
      door: args.door ?? "applyProposalApproval",
      ...(args.setsActionMode ? { setsActionMode: true } : {}),
      ...(args.presenceSet ? { setProof: args.presenceSet } : {}),
    });
  }

  // A PERSON'S APPROVAL STARTS FRESH: the approval a failed request kept for
  // a run without them (`data.autoApply`, `auto-apply-failed.ts`: who, with
  // what input, how many retries) is the previous approval's, and only the
  // pod writes it. Dropped before anything applies, so a failure of THIS
  // approval keeps this one, and nothing else in `data` can pose as it.
  args = await withoutKeptApproval(args);

  // A LARGE graph, a removal of many records, or a run of a verb that declares itself async (report
  // 48dbf93b: the run outlived the approve request), is applied by the
  // background job — every gate above has already run, here, in the request.
  // One being applied right now is joined (background caller) or refused
  // (synchronous caller), never applied a second time alongside.
  if (
    isCompositeProposalData(args.proposal.data as StoredProposalData) ||
    args.proposal.proposalType === CAPABILITY_RUN_PROPOSAL_TYPE ||
    args.proposal.proposalType === DELETE_PACK_PROPOSAL_TYPE
  ) {
    const handedOff = await handOffBackgroundApproval({
      proposal: args.proposal,
      userId: args.userId,
      input: args.input,
      ctx: args.ctx,
      viaApp,
      background: args.background === true,
    });
    if (handedOff) return handedOff;
  }

  return completeProposalApproval(args, viaApp);
}

/**
 * Refuse the approval of a connection's import for a kind the source now reads
 * live: nothing of a live source is copied into the pod, so the person rejects
 * the request instead (PRECONDITION_FAILED).
 */
async function assertImportNotLive(proposal: { data: unknown }): Promise<void> {
  const live = await liveKindsOfImport(proposal.data);
  if (live.length === 0) return;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      "This source is read live now, so what it found earlier is not kept in the pod. Reject this request.",
  });
}

/** {@link applyProposalApproval}'s args, the row without `data.autoApply`. */
async function withoutKeptApproval<
  A extends { proposal: { id: string; data: unknown } },
>(args: A): Promise<A> {
  const data = args.proposal.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object" || !("autoApply" in data)) return args;
  const { autoApply: _kept, ...rest } = data;
  await db
    .update(proposals)
    .set({ data: drizzleSql`${proposals.data} - 'autoApply'` })
    .where(eq(proposals.id, args.proposal.id));
  return { ...args, proposal: { ...args.proposal, data: rest } };
}

/**
 * A request applies only as the person it showed: whose it is (the account a
 * run uses, whose records a request touches) is read again, with the filing
 * door's function, from what the row says now. Somebody else's now, or
 * several people's: nothing runs and the request is asked again. The
 * approver's own now: stamped so, and it goes on. Nobody's alone now: stamped
 * so, and the ordinary ladder decides whether this approver may approve it.
 */
/**
 * Does this request use `person`'s account (a run), or a thing of theirs that
 * exists and only they read? What it makes new is not counted.
 */
async function usesAccountOrOwnRecords(
  proposal: {
    targetType: string;
    proposalType: string;
    targetId: string | null;
    workspaceId: string | null;
    data: Record<string, unknown>;
  },
  person: string
): Promise<boolean> {
  if (isRunRequest(proposal)) return true;
  const { personWhoseOwnRecordsRequestTouches } =
    await import("../../services/proposals/own-records.js");
  const existing = await personWhoseOwnRecordsRequestTouches(
    {
      workspaceId: proposal.workspaceId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      targetId: proposal.targetId ?? "",
      data: proposal.data,
      asUserId: person,
    },
    undefined,
    { existingOnly: true }
  );
  return existing !== undefined && existing !== null;
}

async function requestAsShown<
  P extends {
    id: string;
    targetType: string;
    proposalType: string;
    targetId: string | null;
    workspaceId: string | null;
    subjectUserId: string | null;
    createdBy: string | null;
    sessionId: string | null;
    data: unknown;
  },
>(proposal: P, userId: string, ctx: Context): Promise<P> {
  if (!proposal.subjectUserId) return proposal;
  const data = (proposal.data ?? {}) as Record<string, unknown>;
  if (!Object.hasOwn(data, ACTS_WITH_ACCOUNT_OF_KEY)) return proposal;
  const { personWhoseAccountRequestUses } =
    await import("../../services/proposals/request-account.js");
  const now = await personWhoseAccountRequestUses({
    workspaceId: proposal.workspaceId,
    targetType: proposal.targetType,
    proposalType: proposal.proposalType,
    targetId: proposal.targetId ?? "",
    data,
    asUserId: proposal.subjectUserId,
  });
  if (now === undefined || now === data[ACTS_WITH_ACCOUNT_OF_KEY]) {
    return proposal;
  }
  // Now somebody else's, or several people's: nothing runs. Now the
  // approver's own: it goes on only when it was theirs for what it makes, not
  // for their account or a private record of theirs that exists: their yes
  // was given to a request shown as nobody's.
  if (
    now !== null &&
    (now !== userId ||
      (await usesAccountOrOwnRecords({ ...proposal, data }, userId)))
  ) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Whose this request is has changed since it was shown, so nothing ran. Ask for it again.",
    });
  }
  // Now nobody's alone, or the approver's own: stamped so, and it goes on.
  await db
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(coalesce(${proposals.data}, '{}'::jsonb), '{${drizzleSql.raw(ACTS_WITH_ACCOUNT_OF_KEY)}}', ${JSON.stringify(now)}::jsonb, true)`,
    })
    .where(eq(proposals.id, proposal.id));
  const { requestChangedPerson } =
    await import("../../services/proposals/request-changed-person.js");
  await requestChangedPerson(proposal.id, proposal.subjectUserId);
  const stamped = {
    ...proposal,
    data: { ...data, [ACTS_WITH_ACCOUNT_OF_KEY]: now },
  };
  // Their own: theirs to approve. Nobody's alone: the ordinary ladder decides.
  if (now === userId) return stamped;
  const { allowed, reason } = await computeCanReviewApproval({
    proposal: stamped,
    userId,
    roster: rosterReadFor(ctx),
    purpose: "approve",
    actingAgentUserId: ctx.agentUserId,
  });
  if (!allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: reviewRefusalMessage(reason, "approve"),
    });
  }
  return stamped;
}

/**
 * The approval AFTER its gates: apply, then the reviewer's note, the
 * "approved in <app>" stamp and the session's expected outputs. The request
 * runs it for a small proposal; the `proposal-approve` job runs it for a large
 * one (`runApprovalJob`), with `onProgress` to report as it goes. Never call
 * it from a door: the gates live in `applyProposalApproval`.
 */
export async function completeProposalApproval(
  args: Omit<Parameters<typeof applyProposalApproval>[0], "background">,
  viaApp: { publicId: string; name: string } | null,
  options?: { onProgress?: MaterializeOptions["onProgress"] }
): Promise<ProposalExecutorResult> {
  // A personal request runs only as its person: only its person can approve
  // it (`personal-proposal-targets.ts`). Every door and the background job
  // reach this. A run whose account was never read is read first, with the
  // filing door's function.
  args = { ...args, proposal: await settledRunRequest(args.proposal) };
  await assertMayDecidePersonalRequest(args.proposal, args.userId, "approve");
  args = {
    ...args,
    proposal: await requestAsShown(args.proposal, args.userId, args.ctx),
  };
  // Read before it applies: a delete takes the record this right hangs on.
  const asRecordOwner = await decidesAsRecordOwner(args.proposal, args.userId);
  // Whose request it is goes with the run, to where an account is resolved
  // (`refusesAccountOf`): the background job and a retry come through here too.
  const request = await approvedRequestOf(args.proposal, args.userId);
  const result = await runAsApprovedRequest(
    request.personId && request.personId !== args.userId
      ? {
          ...request,
          personMayApprove: await mayApproveOwn(
            args.proposal,
            request.personId
          ),
        }
      : request,
    () => applyProposalApprovalInner(args, options?.onProgress)
  );

  // THE POSTCONDITION: an approval that applied leaves the proposal approved
  // (or applied as a receipt), whichever of the ~100 branches ran. Checked
  // before the stamps below, so a failure here stamps no deliverable.
  if (result.success && !result.queued) {
    await assertApprovalLanded(args.proposal, args.userId);
    await stampLanded(args.proposal.id, result);
  }

  if (asRecordOwner && result.success && !result.alreadyApproved) {
    await stampDecidedAsRecordOwner(args.proposal.id);
  }

  // VISIBLE: an approval made inside an app is recorded as such on the
  // proposal ("approved in <app>"), whoever's proposal it was.
  if (viaApp && result.success && !result.alreadyApproved) {
    await db
      .update(proposals)
      .set({
        data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object('approvedInApp', jsonb_build_object('publicId', ${viaApp.publicId}::text, 'name', ${viaApp.name}::text))`,
      })
      .where(eq(proposals.id, args.proposal.id));
  }

  // THE REVIEWER'S NOTE. `approve` / `batchApprove` accepted `comment` and,
  // outside two executors' event payloads, dropped it: the proposal record
  // never held it, so neither the page nor the agent (`synap_get_proposal`
  // reads this row) could see what the person said. A rejection's words land
  // on `rejectionReason`; an approval's land HERE, on the ONE door both
  // approve paths share. Only once the approval applied — a note on a refused
  // approval would read as an approval that happened, and a re-approve of a
  // proposal already decided is not this reviewer's decision.
  if (result.success && !result.alreadyApproved) {
    const note = buildApprovalComment(args.input.comment, args.userId);
    if (note) {
      await db
        .update(proposals)
        .set({
          comments: drizzleSql`COALESCE(${proposals.comments}, '[]'::jsonb) || ${JSON.stringify([note])}::jsonb`,
        })
        .where(eq(proposals.id, args.proposal.id));
    }
  }

  // HONEST DELIVERABLE SIGNAL. A session-scoped proposal that actually applied
  // is the one thing about a session's expected outputs a human really vouched
  // for — so the stamp hangs off approval, never off the agent's own say-so.
  // Deliberately AFTER the inner call and outside its control flow: the inner
  // door returns from ~20 branches, and a provenance stamp must not be able to
  // fail an approval that already succeeded (hence the swallow + log).
  //
  // Only when it DID apply: an executor that returns `success: false` refused
  // the approval, and stamping the slot `done` + listing the target as an
  // output would claim a deliverable that does not exist. `alreadyApproved`
  // still re-stamps — both writes are idempotent (the slot is already `done`
  // with this proposal's lineage; the artifact insert is keyed), and a re-run
  // heals a first stamp that failed and was swallowed below.
  if (result.success && args.proposal.sessionId) {
    try {
      await satisfyExpectedOutputs({
        sessionId: args.proposal.sessionId,
        targetType: args.proposal.targetType,
        proposalId: args.proposal.id,
        // The SLOT CLAIM the proposal carried (`data.expectedLabel`, written by
        // `checkPermissionOrPropose`). Without it a session owing two documents
        // stamps the FIRST one whatever this draft was actually for.
        expectedLabel: readProposalExpectedLabel(args.proposal.data),
        // The same claim by slot KEY — tried first; absent on proposals filed
        // before keys existed, which still resolve by the label above.
        expectedKey: readProposalExpectedKey(args.proposal.data),
        // The PROFILE of the entity this approval produced. `targetType` can
        // only say `entity`, while a slot is declared `knowledge` / `task` —
        // without it a `kind: "knowledge"` slot satisfied by a PROPOSED capture
        // stayed pending forever. Same field the auto-approve half forwards.
        entityProfileSlug: readProposalEntityProfileSlug(args.proposal.data),
      });
      // `satisfyExpectedOutputs` stamps the expected-output SLOT `done`, but
      // the session outputs board (`session-outputs.ts`) reads the
      // `artifacts` ledger — which only ever got a row when an agent write
      // door called `recordSessionArtifact` itself. Approval is the ONE
      // moment a human vouches that the agent's output is real, so it is the
      // safe place to write the provenance row: the entity already exists
      // (the materializer ran above), and a failure here must not unwind an
      // approval that already succeeded. Same non-fatal contract as the
      // `satisfyExpectedOutputs` swallow above.
      // What a personal request made is read with that request
      // (`recordSessionArtifact`): judged when outputs are read, not now.
      const requestId =
        personalRequestOwner(args.proposal) === undefined
          ? undefined
          : args.proposal.id;
      await recordSessionArtifact({
        requestId,
        sessionId: args.proposal.sessionId,
        workspaceId: args.ctx.workspaceId ?? null,
        userId: args.userId,
        kind: normalizeObjectKind(args.proposal.targetType ?? "entity") as any,
        refId: args.proposal.targetId ?? "",
        // The slot CLAIM the proposal carried first — the same label the
        // `satisfyExpectedOutputs` call above matched against. Then the name
        // the proposal gives its target, read the way the proposal card reads
        // it (`targetName`, then `displayLabelFromRecord` over the request's
        // payload): a track create carries no slot label, only `data.name`, and
        // stamping "Untitled output" over it is what every such session showed.
        // The outputs read prefers the object's LIVE name where it has one
        // (`resolveTitles`); this stored title is what it falls back to.
        title: approvedOutputTitle(args.proposal),
        agentUserId: args.ctx.agentUserId ?? null,
        // Forward the claim, so the room joins this output to the slot the
        // approval just satisfied (key first, label as the alias).
        expectedLabel: readProposalExpectedLabel(args.proposal.data),
        expectedKey: readProposalExpectedKey(args.proposal.data),
      });
      // A FILE an agent attached to another thing while working here is also
      // what this session MADE (decision 79eb0b7b, L3): the attach door
      // records its document when it applies at once (`agent-upload.ts`), so
      // the approved attach records it too. Above, the session got the thing
      // the file was attached TO; without this its own "Made" never shows the
      // file. Same non-fatal contract; the insert is keyed, so a re-run heals.
      const attachedFile = stagedSourceBlobFrom(
        proposalPatchOf(args.proposal.data)
      );
      if (attachedFile) {
        await recordSessionArtifact({
          requestId,
          sessionId: args.proposal.sessionId,
          workspaceId: args.ctx.workspaceId ?? null,
          userId: args.userId,
          kind: "document",
          refId: attachedFile.documentId,
          title: attachedFile.filename ?? approvedOutputTitle(args.proposal),
          agentUserId: args.ctx.agentUserId ?? null,
          // The slot the attach was filed against names the FILE (the
          // immediate attach records it with the same claim).
          expectedLabel: readProposalExpectedLabel(args.proposal.data),
          expectedKey: readProposalExpectedKey(args.proposal.data),
        });
      }
    } catch (err) {
      logger.warn(
        { err, proposalId: args.proposal.id },
        "expected-output stamp failed after a successful approval"
      );
    }
  }

  // AN IMPORT RUN REACHES ITS LAST STAGE when its last graph is decided and
  // one applied (the Import playbook's `commit`), and its `items-accounted`
  // criterion is graded across the run's graphs. Only a run the import door
  // minted moves (`run-stage.ts` checks the session); never throws.
  if (
    result.success &&
    !result.queued &&
    args.proposal.sessionId &&
    isImportGraphProposalType(args.proposal.proposalType)
  ) {
    const { commitImportRun } =
      await import("../../services/import/run-commit.js");
    await commitImportRun({
      sessionId: args.proposal.sessionId,
      approved: {
        proposalId: args.proposal.id,
        dispositions: args.input.dispositions ?? null,
      },
    });
  }

  return result;
}

/**
 * Refuse, before anything runs, an approval of a proposal the transition table
 * does not let become approved (rejected, withdrawn, expired, reverted). A
 * rejected or reverted one is reopened first; the others are final.
 */
export function assertProposalMayBeApproved(proposal: {
  status?: string | null;
}): void {
  const status = proposal.status as ProposalStatus | null | undefined;
  if (!status || canTransitionProposal(status, ProposalStatus.APPROVED)) return;
  throw alreadyDecidedApprovalError(status);
}

/**
 * THE refusal of approving a request someone already decided (CONFLICT): the
 * status door's (`assertProposalMayBeApproved`) and an in-place approval's
 * (`proposals.approve` `requireUndecided`), one sentence.
 */
export function alreadyDecidedApprovalError(status: string): TRPCError {
  const reopen =
    status === ProposalStatus.REJECTED || status === ProposalStatus.REVERTED
      ? " Reopen it first."
      : "";
  return new TRPCError({
    code: "CONFLICT",
    message: `This proposal was already decided (${resolveStatusLabel(status)}), so it cannot be approved.${reopen}`,
  });
}

/**
 * The approval tail's postcondition. Executors flip the status themselves, and
 * #427 found three that never did: the change applied while the proposal stayed
 * pending, so it sat in the queue and a second approve re-ran it. A per-file
 * source scan could not see that; this reads the row.
 *
 * Still pending (or failed) after a successful apply: a defect, logged as one,
 * and the status door marks it approved by the approver. Moved elsewhere
 * meanwhile (rejected, withdrawn): the approval fails loudly. No row to read
 * back: logged, since nothing can sit pending. Never a silent pending.
 */
export async function assertApprovalLanded(
  proposal: {
    id: string;
    targetType?: string | null;
    proposalType?: string | null;
  },
  userId: string
): Promise<void> {
  const row = await db.query.proposals.findFirst({
    where: eq(proposals.id, proposal.id),
    columns: { status: true },
  });
  const status = row?.status as ProposalStatus | undefined;
  if (status && APPLIED_PROPOSAL_STATUSES.includes(status)) return;
  if (!status) {
    // No row to read: nothing can sit pending, and nothing can be marked.
    logger.error(
      { proposalId: proposal.id },
      "approval postcondition: the approved proposal's row could not be read back"
    );
    return;
  }
  logger.error(
    {
      proposalId: proposal.id,
      status,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
    },
    "approval postcondition: the executor reported success but left the proposal unapproved"
  );
  const healed = await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    from: UNDECIDED_PROPOSAL_STATUSES,
    set: { reviewedBy: userId, reviewedAt: new Date(), updatedAt: new Date() },
    where: eq(proposals.id, proposal.id),
  }).returning({ id: proposals.id });
  if (healed.length > 0) return;
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: `The approval ran, but the proposal now reads ${resolveStatusLabel(status)} instead of approved.`,
  });
}

/**
 * The stored title of the session output an approval records: the slot claim,
 * else the name the proposal gives its target, else "Untitled output".
 */
/**
 * The stored patch of a proposal: request-shaped (`data.data`) first, flat for
 * proposals filed before that shape (the entity executors read it the same way).
 */
function proposalPatchOf(data: unknown): unknown {
  if (!data || typeof data !== "object") return undefined;
  return (data as { data?: unknown }).data ?? data;
}

function approvedOutputTitle(proposal: Proposal): string {
  const label = readProposalExpectedLabel(proposal.data);
  if (label) return label;
  const request = buildRequestFromProposal(proposal);
  const payload =
    request.data && typeof request.data === "object"
      ? (request.data as Record<string, unknown>)
      : undefined;
  const named = request.targetName?.trim() || displayLabelFromRecord(payload);
  return named || "Untitled output";
}

/**
 * A capture that applied part of itself on approval (`applyWhatItCan`): the
 * request is recorded as `approval_failed` (the existing "partly applied"
 * state: undecided, so its failed members stay pending on it) with what
 * landed, every member that could not be filed (each with its class and the
 * inputs of its fix) and the links waiting on them, then handed to whoever
 * fixes it (`handBackFailedApproval`). The approver gets `success: false`
 * with `partial`, so the receipt says what landed and what needs them,
 * never "nothing changed".
 */
async function recordPartialApply(args: {
  proposal: { id: string; data: unknown; agentUserId?: string | null };
  userId: string;
  err: unknown;
  older: unknown;
  /** The plan as filed, when the reviewer left some of it out. */
  reviewed?: ReviewedPlan;
  /** The approve input, kept for a run without the person (`auto-apply-failed.ts`). */
  input: unknown;
}): Promise<ProposalExecutorResult> {
  const { proposal, userId, err } = args;
  const meta = classifyThrownFailure(err);
  const sentence = safeFailureSentence(err, meta);
  const materialized = stoppedRunRecordOf(
    err,
    meta,
    sentence,
    args.older,
    args.reviewed
  );
  const errorId = await recordProposalFault({
    proposalId: proposal.id,
    err,
    meta,
    userId,
    agentUserId: proposal.agentUserId,
  });
  const data = {
    ...((proposal.data as Record<string, unknown> | null) ?? {}),
    ...(materialized ? { materialized } : {}),
    failure: failureRecord({ ...meta, errorId }),
  };
  await transitionProposal(db, {
    to: ProposalStatus.APPROVAL_FAILED,
    set: {
      rejectionReason: sentence,
      data: data as never,
      reviewedBy: userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    },
    where: and(
      eq(proposals.id, proposal.id),
      ne(proposals.status, ProposalStatus.APPROVED)
    ),
  });
  await (
    await import("../../services/proposals/hand-back-failure.js")
  ).handBackFailedApproval(proposal.id, { approvedWith: args.input });
  const partial = partialApplyOf(data);
  return {
    success: false,
    ...(partial ? { partial } : {}),
  };
}

async function applyProposalApprovalInner(
  args: Omit<Parameters<typeof applyProposalApproval>[0], "background">,
  onProgress?: MaterializeOptions["onProgress"]
): Promise<ProposalExecutorResult> {
  const { proposal, userId, input, ctx } = args;

  const payload = proposal.data as StoredProposalData | null | undefined;

  // B0: Composite (multi-op) GRAPH proposal — one approval creates N
  // entities AND M relations among them, atomically validated as a unit
  // (e.g. an imported note graph, or a Question + links to its captures).
  // Checked BEFORE the single-op branches. Pass 1 creates every
  // create_entity op via the canonical entity path (full side effects),
  // building a ref→realId map; pass 2 creates relations resolving each
  // sourceRef/targetRef ($opN / op `ref` / PRIMARY_REF / real UUID).
  // Linking is best-effort — an individual relation failure is logged but
  // never discards the (valid) created entities.
  if (isCompositeProposalData(payload)) {
    let compositeCtx: {
      db: typeof db;
      authenticated: true;
      userId: string;
      workspaceId: string | null;
      workspaceRole: string;
      // The session this proposal belongs to (import.graph carries it).
      // entities.create reads ctx.sessionId to write the
      // `session --produced--> entity` link and stamp the side-effect so
      // playbook automations fire for these entities. Mirrors the import
      // orchestrator's apply() path for the governed-approval route.
      sessionId: string | null;
      // The proposal being applied. `entities.create` stamps it onto
      // `events.proposal_id` so every entity this approval materializes names
      // its authorizer on the event spine — the same linkage the single-entity
      // door gets from its own auto-approve receipt, and what the object graph's
      // `via: "governed"` fold reads.
      governanceProposalId: string;
      // DELEGATION, not impersonation (RFC 8693): the AGENT that authored this
      // proposal remains the ACTOR of every row the approval materializes; the
      // approving human is the AUTHORIZER, and lands on `createdByUserId` +
      // `proposals.reviewedBy`. Without this the sync approve path stamped
      // `createdByKind: 'human'` / `agent_user_id: NULL` on entities an agent
      // wrote — while the ASYNC materializer path (jobs/workers/materializer.ts
      // :398/:435/:528, same envelope) stamped `ai_agent`. Provenance forked on
      // governance state, which is exactly what a governance system must not do.
      // `Context.agentUserId` already exists (types/context.ts:95) and
      // `entities.create` already reads it — this only stops dropping it.
      agentUserId: string | null;
      // An import graph's records file only into the projects their ops name
      // (see `Context.projectPlacementExplicitOnly`).
      projectPlacementExplicitOnly?: true;
    };
    const explicitOnlyCtx = proposalProjectExplicitOnly(proposal.data)
      ? ({ projectPlacementExplicitOnly: true } as const)
      : {};
    if (proposal.workspaceId) {
      const membership = await getWorkspaceMembership(
        db,
        proposal.workspaceId,
        userId
      );
      if (!membership) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "No workspace access",
        });
      }
      compositeCtx = {
        db,
        authenticated: true as const,
        userId,
        workspaceId: proposal.workspaceId,
        workspaceRole: membership.role,
        sessionId: proposal.sessionId ?? null,
        governanceProposalId: proposal.id,
        agentUserId: proposal.agentUserId ?? null,
        ...explicitOnlyCtx,
      };
    } else {
      compositeCtx = {
        db,
        authenticated: true as const,
        userId,
        workspaceId: null,
        workspaceRole: "owner",
        sessionId: proposal.sessionId ?? null,
        governanceProposalId: proposal.id,
        agentUserId: proposal.agentUserId ?? null,
        ...explicitOnlyCtx,
      };
    }

    const entityCaller = regularEntitiesRouter.createCaller(
      compositeCtx as unknown as Context
    );
    const relationCaller = relationsRouter.createCaller(
      compositeCtx as unknown as Context
    );

    // Phase 2 — per-item dispositions (partial apply). When the reviewer
    // sent a `dispositions` map, filter the ops BEFORE materialize: drop
    // rejected entities, merge edits, cascade-drop relations/facets whose
    // endpoint is a rejected entity. Absent map ⇒ apply-all (byte-identical
    // to the whole-proposal path). `materializeCompositeGraph` is already
    // per-op resilient and needs no internal change — the cascade guarantees
    // no dangling ref reaches it.
    // Source of truth = the dispositions persisted incrementally by
    // `rejectItem` (immediate-commit deny), MERGED with any map the client
    // sends on Approve (which wins for last-second changes). Either alone
    // works — a purely staged client, or a purely immediate-commit flow.
    const persistedDisp = (payload as { dispositions?: GraphDispositionMap })
      .dispositions;
    const clientDisp = input.dispositions as GraphDispositionMap | undefined;
    const dispositions: GraphDispositionMap | undefined =
      persistedDisp || clientDisp
        ? { ...(persistedDisp ?? {}), ...(clientDisp ?? {}) }
        : undefined;
    // A connected PLAN applies whole (founder D3). A per-item reject would
    // leave a session pointing at a dropped project, a blocker at a dropped
    // session — so a plan takes no dispositions: ask for the plan to be
    // REVISED instead (the pending plan is revisable, and every revision is
    // re-validated), then approve the whole.
    const isPlanApproval = isPlanBatch(payload.operations);
    if (
      isPlanApproval &&
      dispositions &&
      Object.values(dispositions).some((d) => d.status !== "accept")
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "This proposal is a connected plan: it applies as a whole, so individual steps cannot be rejected or edited at approval. Ask for the plan to be revised (it stays pending and is re-validated), then approve it.",
      });
    }
    // A capture applies what it can (founder, 3 Dec 2026): a member that
    // cannot be filed is recorded with its fix, every member that does not
    // depend on it lands, and a link to it waits. This revises "stop at the
    // first failure" (decision D2) for captures only; a connected plan stays
    // all-or-none (above), and other graphs (imports, rebuilds) keep it.
    const appliesWhatItCan =
      !isPlanApproval && proposal.proposalType === "capture.graph";
    // Approved again after part of it landed: what landed is LINKED by the id
    // its record names, and only what failed or waited is filed now. Keyed by
    // the record, not by an idempotency key (the auto-apply door keys its rows
    // differently), so nothing is created twice.
    const sourceOperations = isPlanApproval
      ? payload.operations
      : resumeStoppedOperations(
          payload.operations,
          (payload as { materialized?: unknown }).materialized
        );
    // The plan as filed, when per-item choices drop ops from the run: the
    // receipt still names every op the reviewer saw.
    let reviewedPlan: ReviewedPlan | undefined;
    let operationsToMaterialize = sourceOperations;
    if (
      !isPlanApproval &&
      dispositions &&
      Object.keys(dispositions).length > 0
    ) {
      const keptIndexes: number[] = [];
      operationsToMaterialize = applyGraphDispositions(
        sourceOperations,
        dispositions,
        keptIndexes
      );
      reviewedPlan = { operations: payload.operations, keptIndexes };
    }

    // Per-ENTITY property reconciliation (composite path) — the SAME orchestrator
    // the single-entity entity/create executor uses. For each ACCEPTED
    // create_entity op, classify its proposed property keys against the target
    // kind's def slugs: match → keep, high-confidence fuzzy → remap onto the def
    // slug, otherwise → keep as a first-class field (a def is created so it is
    // queryable/rendered) — honoring the reviewer's per-entity decision slice
    // `propertyDecisionsByRef[ref]`. Best-effort / no-data-loss (verbatim
    // fallback on def-create failure) is owned by reconcileApprovedProperties.
    //
    // REF IDENTITY: the outer key is the composite item's ref — `op.ref ??
    // opRef(originalIndex)`, the SAME key `dispositions` and the review UI use.
    // `operationsToMaterialize` preserves original order minus rejected ops, so
    // the surviving create_entity ops zip 1:1 (in order) with the surviving refs
    // recomputed on `payload.operations` — recovering the ref for ref-less
    // (`$opN`) ops after the disposition filter dropped their original index.
    // A refused item is already gone from `operationsToMaterialize` (never
    // reconciled, no def created); propertyDecisions only refine an ACCEPTED
    // item's fields.
    // Surviving entity ops → (ref, per-entity decision slice), in the SAME order
    // `applyGraphDispositions` emits them (pure/DB-free zip source; see helper).
    const decisionSlices = survivingEntityDecisionSlices(
      payload.operations,
      dispositions,
      input.propertyDecisionsByRef
    );
    let reconciledOperations: CompositeProposalOperation[] =
      operationsToMaterialize;
    if (operationsToMaterialize.some((op) => op.op === "create_entity")) {
      const profileService = new ProfileResolutionService(db);
      const rebuilt: CompositeProposalOperation[] = [];
      let survivingIdx = 0;
      for (const op of operationsToMaterialize) {
        if (op.op !== "create_entity") {
          rebuilt.push(op);
          continue;
        }
        const entityOp = op as CompositeCreateEntityOp;
        // Zip 1:1 with the surviving-entity slices (same order, rejects dropped
        // identically) — this recovers the ref for ref-less ($opN) ops.
        const { decisions } = decisionSlices[survivingIdx++] ?? {
          decisions: undefined,
        };
        const props = completeKnowledgeProposalProperties({
          profileSlug: entityOp.profileSlug,
          properties: entityOp.properties,
          title: entityOp.title,
          description: entityOp.description,
          content: entityOp.content,
        });
        if (!props || Object.keys(props).length === 0) {
          rebuilt.push({ ...entityOp, properties: props });
          continue;
        }
        // Def-creation lens for this op: a per-op workspace pin, else the
        // proposal's workspace (null ⇒ pod-wide → reconcile skips def creation
        // and stores new fields verbatim, exactly like the single-entity path).
        const opWorkspaceId =
          entityOp.targetWorkspaceId ?? compositeCtx.workspaceId;
        const profile = await profileService.resolveProfile(
          entityOp.profileSlug,
          userId,
          opWorkspaceId
        );
        const reconciled = await reconcileApprovedProperties({
          properties: props,
          // A profile that did not resolve is NOT an id: pass null so the reconcile
          // service refuses def creation and stores verbatim (a slug in `profileId`
          // only failed later, by a uuid cast error).
          profileId: profile?.id ?? null,
          workspaceId: opWorkspaceId,
          userId,
          decisions,
        });
        rebuilt.push({ ...entityOp, properties: reconciled.properties });
      }
      reconciledOperations = rebuilt;
    }

    // Approve-time FACET channel (domain-agnostic) — attach the caller-NAMED
    // facets (`facetsByRef`, keyed by the SAME ref `dispositions`/
    // `propertyDecisionsByRef` use) to the surviving create_entity ops. Folded
    // into the ops' `.facets` right before materialize; pass 1.5 attaches them
    // through the wired `facetCaller`. Best-effort by construction — a facet
    // attach that fails is logged + skipped inside materialize, never aborting
    // the approve (mirrors the property-reconcile no-abort contract). Slices are
    // computed on the ORIGINAL ops + dispositions so a rejected entity yields no
    // facets. No default/eligibility logic — the backend attaches only what the
    // caller listed.
    if (input.facetsByRef) {
      const facetSlices = survivingEntityFacetSlices(
        payload.operations,
        dispositions,
        input.facetsByRef
      );
      reconciledOperations = foldFacetsIntoOps(
        reconciledOperations,
        facetSlices
      );
    }

    // Disposition ref per surviving create, zipped in the same order as
    // `decisionSlices`. `$opN` is the ORIGINAL index — this array may already
    // have rejected ops removed, so the filtered index is not the ref.
    const entityRefByIndex = new Map<number, string>();
    {
      let sliceIdx = 0;
      reconciledOperations.forEach((op, index) => {
        if (op.op !== "create_entity") return;
        const slice = decisionSlices[sliceIdx++];
        if (slice) entityRefByIndex.set(index, slice.ref);
      });
    }

    // Shared materialization: N entities → ref map → M relations.
    // Same logic the user-import (/import/apply) path uses.
    // A personal connection's import: every record an op would match or link
    // is asked the ONE question again right at the write
    // (`services/event-sync/private-landing.ts`), from the connection the
    // sync door stamped on the proposal.
    const syncStamp = (
      payload as unknown as {
        connectionSync?: {
          connectionId?: string;
          toolId?: string;
          kinds?: string[];
          kindByRef?: Record<string, string>;
        };
      }
    ).connectionSync;
    const matchRule = syncStamp?.connectionId
      ? await connectionMatchRule(
          {
            connectionId: syncStamp.connectionId,
            toolId: syncStamp.toolId,
            kinds: syncStamp.kinds,
          },
          proposal.subjectUserId ?? proposal.createdBy ?? userId
        )
      : null;
    let materializeResult: Awaited<
      ReturnType<typeof materializeCompositeGraph>
    >;
    try {
      materializeResult = await materializeCompositeGraph(
        reconciledOperations,
        entityCaller,
        relationCaller,
        (err, type) =>
          logger.warn(
            { err, type },
            "composite proposal: relation create failed (entities kept)"
          ),
        // Per-op homes (targetWorkspaceId) pin process kinds only — stamped at
        // import/capture submit via stampScopeAwareHomesOnOps. Do NOT blanket
        // workspaceScoped: that re-pinned pod identity into the proposal home.
        // `entityCaller` doubles as facetCaller for op.facets after materialize.
        {
          facetCaller: entityCaller,
          ...(appliesWhatItCan ? { applyWhatItCan: true } : {}),
          // ── Connected-plan callers ──────────────────────────────────────
          // Sessions belong to — and every session edge floors on — the
          // principal the proposal was filed FOR (`subjectUserId`), never an
          // approving admin (see utils/plan-callers.ts). Projects and documents
          // are written as the approver, like their single-object executors.
          planCallers: buildPlanCallers({
            database: db,
            userId,
            sessionOwnerUserId: proposal.subjectUserId ?? userId,
            workspaceId: compositeCtx.workspaceId,
            workspaceRole: compositeCtx.workspaceRole,
            entityCaller,
            proposal: {
              id: proposal.id,
              sessionId: proposal.sessionId ?? null,
              agentUserId: compositeCtx.agentUserId,
              ...(personalRequestOwner(proposal) === undefined
                ? {}
                : { requestId: proposal.id }),
            },
          }),
          // ── Rule Loop callers (NS1) ─────────────────────────────────────
          // ONE factory (utils/rule-loop-callers.ts) — every materialize call
          // site wires the same three canonical doors, re-run as the APPROVER.
          // Was inline here and NOWHERE else, which is how four other call sites
          // ended up silently dropping config ops.
          ...buildRuleLoopCallers({
            database: db,
            userId,
            ownerUserId: (await approvedRequestOf(proposal, userId)).personId,
            workspaceId: compositeCtx.workspaceId,
            auditSource: "rule_loop_approval",
            // The proposal's author (the actor `compositeCtx` already
            // carries), and whether a PERSON is approving (`personIsApproving`,
            // the reading the `skill/create` executor uses too), so an agent's
            // skill is born approved, and its automation and playbook born
            // active, only by a person's approval of the batch that carries
            // it, and its edit of a skill stays approved. Read only when
            // the batch carries one.
            skillAuthor: {
              agentUserId: compositeCtx.agentUserId,
              personApproved:
                reconciledOperations.some(
                  (op) =>
                    op.op === "create_skill" ||
                    op.op === "update_skill" ||
                    op.op === "create_automation" ||
                    op.op === "create_playbook"
                ) && (await personIsApproving(ctx, userId)),
            },
            // A `bind_renderer` op's binding names the proposal that made it.
            sourceProposalId: proposal.id,
          }),
          // Per-op link idempotency keyed by THIS proposal (client-stable): a
          // retried or double-clicked approval links what the first attempt
          // created instead of duplicating it — and `import.apply`, now routed
          // through this door (intake D7), keeps the retry safety it had.
          idempotency: approvalIdempotency(db, { userId, proposal }),
          ...(matchRule
            ? {
                matchRule: {
                  guardFor: (_op, ref) => (entityId) =>
                    matchRule.classify(
                      db,
                      entityId,
                      syncStamp?.kindByRef?.[ref]
                    ),
                  edgeEnds: async (ends) => {
                    const verdicts = await matchRule.classifyMany(
                      db,
                      ends.map((e) => ({
                        id: e.id,
                        kind: syncStamp?.kindByRef?.[e.ref],
                      }))
                    );
                    return new Set(
                      [...verdicts]
                        .filter(([, v]) => v !== "own")
                        .map(([id]) => id)
                    );
                  },
                  held: async (op, ref, entityId) => {
                    const link =
                      op.op === "create_entity"
                        ? op.externalLinks?.[0]
                        : undefined;
                    if (link) {
                      await matchRule.remember(
                        syncStamp?.kindByRef?.[ref],
                        link.provider,
                        link.externalId,
                        entityId
                      );
                    }
                  },
                },
              }
            : {}),
          // Graph submitters persist their origin in proposal data. Reuse it
          // on approval so source attribution survives the proposal boundary.
          // `data.source` carries TWO vocabularies under one name: a graph
          // submitter's ACTOR provenance (`agent`, `cli`, …) and an import's
          // FORMAT (`markdown`, `connector_sync`). Only a provenance value may
          // reach the entity door — anything else normalizes to `user` (the
          // human who filed / approves it; the agent stays attributed through
          // `compositeCtx.agentUserId`).
          ...(typeof payload.source === "string"
            ? { source: normalizeProposalSource(payload.source) }
            : {}),
          // One entry applies only to that ref. A singular identityResolution
          // is intentionally not forwarded here. The producer may PROPOSE
          // `separate` for a same-name row backed by a different strong
          // signal (an import, `planImportIdentities`); approving the proposal
          // accepts it, and the approver's own choice for a ref wins.
          // The reviewer owns a same-name twin (B2b). An item with no verb
          // keeps both for the twins its card SHOWED (approve as proposed —
          // BLOCKER-2: no client could resolve a graph item, so a capture
          // naming any record could only be rejected); a twin the card never
          // showed refuses with its candidates, so the card asks.
          askReviewerOnDuplicate: true,
          reviewedTwinIdsByRef: twinsShownOnCard(proposal.data).byRef,
          ...withProposedIdentityResolutions(
            (payload as unknown as Record<string, unknown>)
              .proposedIdentityResolutionByRef,
            input.identityResolutionByRef
          ),
          // The reviewer's answer for every twin not chosen one by one ("Use
          // existing records and continue" after an import stopped on one).
          ...(input.identityResolutionForTwins
            ? { identityResolutionForTwins: input.identityResolutionForTwins }
            : {}),
          entityRef: (op, index) =>
            entityRefByIndex.get(index) ?? op.ref ?? opRef(index),
          // A background approval reports how far it got (approval-runs.ts).
          ...(onProgress ? { onProgress } : {}),
        }
      );
    } catch (err) {
      // Part of a capture landed and some members could not be filed: the
      // request records exactly that and answers it, instead of throwing a
      // refusal that reads "nothing changed".
      const partial = appliesWhatItCan
        ? readPartialMaterialization(err)
        : undefined;
      if (partial?.memberFailures?.length) {
        return await recordPartialApply({
          proposal,
          userId,
          err,
          older: (payload as { materialized?: unknown }).materialized,
          ...(reviewedPlan ? { reviewed: reviewedPlan } : {}),
          input,
        });
      }
      if (!(err instanceof CompositePlanApplyError)) {
        // An import or a rebuild that stopped (or a twin to answer): the
        // request stays undecided, and says how far this attempt got.
        await stampStoppedReceipt({
          proposalId: proposal.id,
          err,
          older: (payload as { materialized?: unknown }).materialized,
          ...(reviewedPlan ? { reviewed: reviewedPlan } : {}),
        });
        throw err;
      }
      // ALL-OR-NONE failed: every step that had applied was compensated. The
      // proposal is recorded APPROVAL_FAILED (the actionable queue — a retry is
      // allowed) with the per-step reasons and what compensation did, so the
      // reviewer and the agent revising the plan can both see WHY.
      // A failed row ALWAYS carries the same two things, whichever writer made
      // it: a safe `rejectionReason` sentence and a `data.failure.errorClass`.
      // This writer used to record `planFailure` only, so the class-driven
      // recovery affordance and the AI explanation were blind to every plan
      // failure — the one failure shape that is hardest to read unaided.
      const planMeta = classifyThrownFailure(err);
      // The exact cause, for the pod's owner only (plan 8032a127 D5): the
      // row keeps its id, never the text.
      const planErrorId = await recordProposalFault({
        proposalId: proposal.id,
        err,
        meta: planMeta,
        userId,
        agentUserId: proposal.agentUserId,
      });
      // REDACTED at write. `CompositePlanApplyError.message` is built FROM the
      // per-step reasons, and a step's reason is whatever the step threw —
      // including a provider body that echoes the Authorization header that
      // produced it. `rejectionReason` and `planFailure` are both projected
      // verbatim by every user-facing door (the projection floor only reaches
      // inside `data.failure`), so redaction has to happen here.
      const safePlanMessage = redactForStorage(err.message);
      await transitionProposal(db, {
        to: ProposalStatus.APPROVAL_FAILED,
        set: {
          rejectionReason: safePlanMessage,
          data: {
            ...((proposal.data as Record<string, unknown> | null) ?? {}),
            materialized: failedPlanRecord(
              err,
              reconciledOperations,
              (payload as { materialized?: unknown }).materialized
            ),
            failure: failureRecord({ ...planMeta, errorId: planErrorId }),
            planFailure: {
              at: new Date().toISOString(),
              by: userId,
              // Deep-redacted: `steps[].reason` and
              // `compensation.notCompensated[].reason` are raw thrown text.
              // The WHOLE payload goes through one call so a new nested
              // reason-carrying field cannot be missed by a per-field list.
              steps: redactDeepForStorage(err.steps),
              compensation: redactDeepForStorage(err.compensation),
            },
          } as never,
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: and(
          eq(proposals.id, proposal.id),
          ne(proposals.status, ProposalStatus.APPROVED)
        ),
      });
      // Who fixes it now: the AI that filed it, or the person (decision A2).
      // Awaited, so the approver's refreshed page already reads the answer;
      // it never throws.
      await (
        await import("../../services/proposals/hand-back-failure.js")
      ).handBackFailedApproval(proposal.id, { approvedWith: input });
      // Same redacted sentence the row stores — one derivation, so the
      // approver's screen and the queue row can never disagree, and neither
      // carries the raw text.
      throw new TRPCError({ code: "BAD_REQUEST", message: safePlanMessage });
    }
    const {
      created: createdCount,
      linked,
      primaryId,
      entities: createdEntities,
      refToRealId,
      relationsFailed,
      entitiesSkipped,
    } = materializeResult;

    // A proposed capture that carried a file: the bytes were STAGED at propose
    // time (`stageSourceBlob`), only the reference rode in `data.sourceFile`.
    // Now that the entities exist, bind it to the same entity the direct-write
    // path would have chosen — the first freshly CREATED one (never a
    // pre-existing linked entity, which is someone else's document), falling
    // back to the materializer's `primaryId`. Best-effort: the entities are
    // already committed, and losing the attach must not fail the approval.
    const stagedCaptureFile = stagedSourceBlobFrom(payload);
    if (stagedCaptureFile) {
      const fileTargetId =
        createdEntities.find((e) => !e.linked)?.entityId ??
        primaryId ??
        undefined;
      if (fileTargetId) {
        try {
          await attachSourceBlob({
            database: db,
            userId,
            entityId: fileTargetId,
            staged: stagedCaptureFile,
          });
        } catch (err) {
          logger.warn(
            { err, proposalId: input.proposalId, entityId: fileTargetId },
            "composite proposal: source blob attach failed (entities kept)"
          );
        }
      } else {
        // APPROVED with nothing to attach to — every create op was rejected in
        // a partial approval, so `createdEntities` is empty and `primaryId` is
        // unset. The proposal is now terminal on the APPROVE side: no reject
        // will ever run, so "left for reject/cleanup" was a cleanup that could
        // not happen and the bytes orphaned permanently. Discard here.
        logger.warn(
          { proposalId: input.proposalId },
          "composite proposal: no materialized entity to attach the staged source blob to — discarding it (approved, so no reject will follow)"
        );
        // Same door + same refusal semantics every terminal proposal state
        // uses (it logs an ownership refusal loudly and deletes nothing); the
        // approval itself is already committed, so it must not fail on cleanup.
        await discardProposalSourceBlob({
          database: db,
          userId,
          proposalData: payload,
        });
      }
    }

    // Record what we materialized so `revert` can compute the inverse — the
    // COMPLETE record (created entities, relations, facets, config rows, and
    // what a merge overwrote on a pre-existing entity), from the one builder
    // every materializer uses. Pre-existing linked entities are never ours to
    // delete; only their overwritten properties are recorded.
    //
    // Relations are recorded by id because nothing else removes them: entity
    // delete is a SOFT delete (`deletedAt`), it does not cascade, so reverting
    // the entities alone left every relation touching them in place.
    //
    // `data.materialized` reflects ONLY the applied ops (rejected ops never
    // materialize, so they never appear) — `revert`'s planner reads exactly
    // this. The disposition map is persisted alongside (below) so the
    // partial-apply decision is durable (drives the review UI's post-approve
    // state + the item-scoped flywheel).
    //
    // Its `receipt` does name every op of the plan, those left out included.
    const compositeMaterialized = buildMaterializedRecord(
      materializeResult,
      reviewedPlan ? { reviewed: reviewedPlan } : undefined
    );

    // Provenance: record `session --produced--> entity` for every entity this
    // session created (the composite/AI-capture path doesn't flow through the
    // worker's materializeEntity hook). Together with that hook and the explicit
    // BYOA capture-back, the session room's Deliverable surface populates by
    // construction. Idempotent via the links unique-edge index.
    const producedEntityIds = compositeMaterialized.entityIds ?? [];
    if (proposal.sessionId && producedEntityIds.length > 0) {
      await db
        .insert(links)
        .values(
          producedEntityIds.map((entityId) => ({
            workspaceId: proposal.workspaceId ?? null,
            fromType: "session" as LinkEndpointType,
            fromId: proposal.sessionId as string,
            toType: "entity" as LinkEndpointType,
            toId: entityId,
            linkType: "produced" as LinkType,
            metadata: {},
          }))
        )
        .onConflictDoNothing();
      // This path records no artifact, so it says what it created itself.
      const { recordCreatedLine } =
        await import("../../services/focus-sessions/session-record-line.js");
      for (const refId of producedEntityIds) {
        await recordCreatedLine({
          sessionId: proposal.sessionId,
          kind: "entity",
          refId,
        });
      }
    }
    // Membership: project lens (entity → belongs_to_project → project).
    await stampProjectMembership(proposal, producedEntityIds, userId);

    // ONBOARDING bindings: a graph proposal from /capture/graph may carry
    // `bindings` (Discord channel → entity ref + firewall role). Now that the
    // entities are materialized, bind each channel to its real entity id and
    // stamp its branchPurpose — so /whois + the firewall light up on accept.
    // Additive: only onboarding graph proposals carry bindings; every other
    // composite proposal skips this (no bindings) as a no-op.
    const graphBindings = (
      payload as {
        bindings?: Array<{
          externalChannelId: string;
          entityRef: string;
          branchPurpose?: string;
          title?: string;
        }>;
      }
    ).bindings;
    if (
      Array.isArray(graphBindings) &&
      graphBindings.length > 0 &&
      proposal.workspaceId
    ) {
      const { resolveOrCreateExternalChannel } =
        await import("../../services/connectors/inbound-recorder.js");
      for (const b of graphBindings) {
        // Resolve the binding's entity ref to the materialized id. Skip (not
        // fall back to the raw ref) if the entity didn't materialize — binding
        // a channel to a non-id ref string would set a bogus contextObjectId.
        const entityId = refToRealId[b.entityRef];
        if (!b.externalChannelId || !entityId) continue;
        try {
          const { channelId } = await resolveOrCreateExternalChannel({
            provider: "discord",
            externalId: b.externalChannelId,
            userId,
            workspaceId: proposal.workspaceId,
            requireExistingWorkspace: true,
            title: b.title ?? b.externalChannelId,
          });
          await db
            .update(channels)
            .set({
              contextObjectType: "entity",
              contextObjectId: entityId,
              updatedAt: new Date(),
            })
            .where(eq(channels.id, channelId));
          // Firewall role goes through the ONE door (client-comms immutable).
          if (b.branchPurpose) {
            await setChannelBranchPurpose({
              channelId,
              branchPurpose: b.branchPurpose,
            });
          }
        } catch (err) {
          if (err instanceof ChannelFirewallImmutableError) {
            // Fail-SAFE: the channel stays client-comms (the protected
            // outcome). Surface it distinctly so it's not lost in generic
            // bind noise — an onboarding binding tried to reclassify a
            // client-comms channel and was refused.
            logger.warn(
              { channelId: err.channelId, binding: b },
              "onboarding: refused to reclassify a client-comms channel (firewall) — left unchanged"
            );
          } else {
            logger.warn(
              { err, binding: b },
              "onboarding: channel bind failed (entities kept)"
            );
          }
        }
      }
    }

    // One statement: the status flip and the merged record land together.
    await stampMaterialized({
      proposalId: input.proposalId,
      record: compositeMaterialized,
      baseData: payload as unknown as Record<string, unknown>,
      ...(dispositions && Object.keys(dispositions).length > 0
        ? { dataPatch: { dispositions } }
        : {}),
      transition: {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
      },
    });

    // Report to IS telemetry (fire-and-forget — never blocks). This is the
    // CAPTURE lane: `reportProposalOutcome`'s guard is explicitly widened to
    // fire for capture proposals (no agentUserId) "so rejected captures also
    // feed the IS learning sink" — but the approve side never called it, so
    // the sink only ever saw captures the user REJECTED. That asymmetry
    // taught the AI its failures and none of its successes.
    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );

    // Per-item reasoned reject → flywheel, item-scoped (Phase 2, Gap 3).
    // For EACH item the reviewer rejected WITH a reason/reasonCode, emit an
    // item-scoped ai_correction: subjectId = the item's ref (rejected items
    // never materialize, so there is no created id to point at). Mirrors the
    // whole-proposal reject emit — fire on any reasoned rejection (no
    // capture.graph gate). Best-effort: emitAiCorrection swallows + never
    // fails the approve.
    if (dispositions) {
      for (const [itemRef, disp] of Object.entries(dispositions)) {
        if (disp.status !== "reject") continue;
        // Filed off by the producer: nobody denied it.
        if (disp.reasonCode === PROPOSAL_ITEM_FILED_OFF) continue;
        if (!disp.reason && !disp.reasonCode) continue;
        await emitAiCorrection({
          action: "reject",
          userId,
          subjectId: itemRef,
          workspaceId: proposal.workspaceId ?? undefined,
          data: {
            kind: AI_KIND.EXTRACT,
            correlationId: proposal.correlationId ?? input.proposalId,
            itemRef,
            ...(disp.reason ? { reason: disp.reason } : {}),
            ...(disp.reasonCode ? { reasonCode: disp.reasonCode } : {}),
          },
        });
      }
    }

    const identities = createdEntities.flatMap((entity) =>
      entity.identity ? [entity.identity] : []
    );
    // One resolved op can also be read as the singular receipt. More than one
    // must stay on `identities` — copying one object onto every op is the bug.
    const identity =
      identities.length === 1
        ? (({ ref: _ref, ...receipt }) => receipt)(identities[0]!)
        : undefined;

    return {
      success: true,
      primaryId,
      created: createdCount,
      linked,
      // Edges that did not land. Taken off the materializer's result and handed
      // to the caller — dropping it here is what made an approval whose every
      // edge failed read as a clean success.
      ...(relationsFailed.length > 0 ? { relationsFailed } : {}),
      ...(entitiesSkipped?.length ? { entitiesSkipped } : {}),
      ...(identities.length > 0 ? { identities } : {}),
      ...(identity ? { identity } : {}),
    };
  }

  // B3: Document content proposal (hub/chat/user_edit) – apply content directly
  if (
    proposal.targetType === "document" &&
    isDocumentContentProposalData(payload)
  ) {
    const { documents } = await import("@synap/database/schema");
    // The approver writes the document: their own edit floor on it, as the
    // patch path asks.
    const { loadEditableDocument } =
      await import("../../utils/document-edit-access.js");
    await loadEditableDocument(userId, proposal.targetId);

    const document = await db.query.documents.findFirst({
      columns: { workingState: false },
      where: eq(documents.id, proposal.targetId),
    });

    if (!document?.storageKey) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Document not found or has no storage key",
      });
    }

    // BASE: refuse (CONFLICT, nothing written, proposal stays pending) when the
    // document moved past what this edit was drafted against — otherwise a
    // person's save made after the proposal was filed is silently overwritten.
    // A proposal filed with a content revision is compared on it (it sees every
    // save); an older one on its checkpoint version; one with neither applies
    // as before. The pre-check refuses before any write; the claim's
    // compare-and-set below closes the race.
    const baseRevision = readProposalBaseRevision(payload);
    const baseVersion =
      baseRevision === undefined ? readProposalBaseVersion(payload) : undefined;
    if (baseRevision !== undefined) {
      assertDocumentBaseRevision(baseRevision, document.contentRevision);
    } else if (baseVersion !== undefined) {
      assertDocumentBaseVersion(baseVersion, document.currentVersion);
    }

    // PROVENANCE: the agent DRAFTED this text, the human ACCEPTED it. Two
    // different people, and the version row must be able to say so — stamping
    // the accepting human as author erases the agent from the rail and makes
    // the checkpoint a lie about who wrote the words. The row records the
    // AUTHOR only; the accepting human lives on the proposal (`reviewedBy`).
    // The new text and its fact commit together (durable events W-d1). The
    // fact names the person as owner and the drafting agent as actor; who
    // decided it rides in `data.reviewedBy`.
    const actor = await documentWriteActor(
      db,
      document.userId,
      proposal.agentUserId
        ? { kind: "ai", id: proposal.agentUserId }
        : { kind: "user", id: userId }
    );
    const { claimed, owed } = await db.transaction(async (tx) => {
      // Owed BEFORE the claim, whose body upload is the last step.
      const owedUpdate = await oweEvent(tx, {
        subjectType: "document",
        action: "update",
        subjectId: proposal.targetId,
        userId: actor.userId,
        agentUserId: actor.agentUserId,
        workspaceId: document.workspaceId ?? null,
        sessionId: proposal.sessionId ?? null,
        data: {
          id: proposal.targetId,
          title: document.title,
          proposalId: input.proposalId,
          reviewedBy: userId,
        },
        delivery: "full",
      });
      const revision = await claimDocumentRevision(
        tx,
        proposal.targetId,
        baseRevision,
        proposal.agentUserId
          ? { authorKind: "ai", authorId: proposal.agentUserId }
          : { authorKind: "user", authorId: userId },
        {
          content: payload.proposedContent,
          ...(baseVersion !== undefined ? { baseVersion } : {}),
          mimeType: document.mimeType || "text/plain",
          checkpoint: {
            message: proposal.agentUserId
              ? "AI edit accepted"
              : "Edit accepted",
          },
        }
      );
      return { claimed: revision, owed: owedUpdate };
    });

    // Open editors hold the pre-approval text and would autosave it over this
    // edit; tell them (D-open: they block their autosave and offer reload).
    const emitted = await emitDocumentContentReplaced({
      documentId: claimed.documentId,
      revision: claimed.revision,
      workspaceId: claimed.workspaceId,
      ownerUserId: claimed.ownerUserId,
    });
    if (!emitted.ok) {
      logger.warn(
        { documentId: claimed.documentId, error: emitted.error },
        "document:content-replaced emit failed after an approved edit — open editors were not told"
      );
    }
    // Re-index the new text (search reads the stored body) — the same
    // side effect a person's save emits: the owed fact's delivery.
    await dispatchOwed(owed);

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    // Report to IS telemetry (fire-and-forget — never blocks)
    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );
    return {
      success: true,
      // EVIDENCE: the claim RETURNED the document row it compare-and-set, and
      // the checkpoint row it inserted — not "we reached the end of the branch".
      effect: {
        applied: "verified",
        rows: 1 + (claimed.checkpointVersionId ? 1 : 0),
        ids: claimed.checkpointVersionId ? [claimed.checkpointVersionId] : [],
        subject: "document_versions+documents",
      },
    };
  }

  // POD-ADMIN FLOOR for every `governance.*` meta-proposal.
  //
  // Approving one of these INSERTS A `governance_rules` ROW — the same privileged
  // write that `governanceRules.create` gates behind `assertPodAdmin` for
  // `scopeKind:'pod'`. But governance meta-proposals are ALWAYS pod-wide
  // (`workspaceId: null`), and both review-authority helpers short-circuit
  // `if (!proposal.workspaceId) => allowed` — so without this floor the SAME row
  // is pod-admin-only through one door and open to every authenticated pod user
  // through the other. A workspace editor could approve a pending
  // `governance.widen_lane` and widen an agent they don't own, pod-wide.
  //
  // Gated HERE, at the privileged operation, rather than in the route helpers:
  // one chokepoint that every caller (approve, batchApprove, and any future
  // door) must pass, and it covers governance types added later by prefix.
  //
  // ONE NARROW EXCEPTION — `governance.structure_guideline` (founder D1: whoever
  // the guideline applies to decides). It writes guideline TEXT for one owner's
  // or one workspace's extraction, never a governance rule or a posture, so it
  // is gated by that audience instead: the subject (pod-wide) or a workspace
  // editor/admin (workspace-scoped), pod admins always. Exact type match — no
  // other `governance.*` type is widened.
  const governanceFloor = governanceApprovalFloorFor(proposal.proposalType);
  if (governanceFloor === "guideline-audience") {
    await assertCanApproveStructureGuideline({
      userId,
      subjectUserId: proposal.subjectUserId ?? null,
      workspaceId: proposal.workspaceId ?? null,
    });
  } else if (governanceFloor === "pod-admin") {
    await assertPodAdmin(userId);
    // A privileged pod-wide write (a governance rule, a ceiling, a trusted
    // issuer's reach) widens what agents and services may do: a console act,
    // never a Synap app's device token (utils/device-session.ts).
    assertFreshAuthentication(ctx);
  }

  // ═══════════════════════════════════════════════════════════════════════
  // The `governance.*` executors (B4a–B4g) beside the unified `settings.update`
  // door (B5 below, the ONE store-write `applyGovConfigChange`,
  // `services/proposals/gov-config.ts`).
  //
  // LIVE, not only for old pending rows: their recommenders still FILE these
  // types — `recommend-tighten.ts` (`governance.tighten_lane`,
  // `governance.advisory`), `recommend-raise-ceiling.ts`
  // (`governance.raise_ceiling`), `recommend-tighten-posture.ts`
  // (`governance.tighten_posture`), the blocked-slot recurrence and
  // structure guideline scanners in @synap/jobs (`governance.work_guideline`,
  // `governance.structure_guideline`).
  // Only the proposal-cap raise files `settings.update` today. Move a
  // recommender to `settings.update` before deleting its branch here.
  // ═══════════════════════════════════════════════════════════════════════

  // B4: governance.widen_lane is RETIRED (structural plan S3, founder Q3).
  // Its filer, the daily lane scanner, is gone, and no row was pending when it
  // went. A grant is made from the card (`proposeNextRung` → `fileRuleGrant`),
  // the ladder's ONE back half, with its guards. This branch only REFUSES, so
  // a stray row can never widen an agent through a second rule-writing path.
  // The approved rows keep their rules; revoke one from its page.
  if (proposal.proposalType === "governance.widen_lane") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        'This kind of request is retired: an agent\'s lane is widened from a card it earned ("Next time, do it and tell me"), never by approving this. Reject it.',
    });
  }

  // B4b: governance.tighten_lane — the TIGHTEN mirror of the retired B4.
  // Approving inserts ONE governance_rules row with `verdict:'propose'` +
  // source_proposal_id lineage. NB a second direct `governance_rules` insert
  // beside `applyGovConfigChange` — tolerable only because it can only narrow. Floor-safe by construction: a rule resolves
  // at rung 2.8, BELOW every floor, so a propose rule can only pin-to-review,
  // never widen a delete/admin/scope-change. Keyed off proposalType (not payload
  // shape), inline like widen — the recommender that emits this type never
  // writes governance_rules directly.
  if (proposal.proposalType === "governance.tighten_lane") {
    const tightenData = payload as GovernanceTightenLaneProposalData | null;
    if (
      !tightenData ||
      typeof tightenData !== "object" ||
      !tightenData.agentUserId ||
      !tightenData.targetKind ||
      !tightenData.targetPattern ||
      !tightenData.scopeKind
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Malformed governance.tighten_lane proposal data.",
      });
    }

    // EVIDENCE (storage engine): the INSERT's RETURNING row.
    const insertedTightenRules = await db
      .insert(governanceRules)
      .values({
        principalKind: "agent",
        agentUserId: tightenData.agentUserId,
        scopeKind: tightenData.scopeKind,
        workspaceId:
          tightenData.scopeKind === "workspace"
            ? (tightenData.workspaceId ?? null)
            : null,
        targetKind: tightenData.targetKind,
        targetPattern: tightenData.targetPattern,
        targetProfile: tightenData.targetProfile ?? null,
        verdict: "propose",
        sourceProposalId: proposal.id,
        createdBy: userId,
      })
      .returning({ id: governanceRules.id });

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );
    return {
      success: true,
      effect: {
        applied: "verified",
        rows: insertedTightenRules.length,
        ids: insertedTightenRules.map((r) => r.id),
        subject: "governance_rules",
      },
    };
  }

  // B4b': governance.advisory — the NO-OP sibling of B4b. Approving an advisory
  // ACKNOWLEDGES a finding and writes NOTHING: no governance_rules row, no
  // ceiling, no config_setting. The finding says "this agent keeps producing a
  // MALFORMED write" (duplicate / wrong kind-or-facet / wrong link type), and a
  // `propose` rule is the wrong remedy for that — those writes are already
  // pending review; the fix is code (existence check / tool schema). Explicit
  // branch, not a fall-through: without it an advisory would drop into the
  // execution registry's catch-all and emit a generic `.validated` for a
  // proposal that has nothing to materialize.
  if (proposal.proposalType === "governance.advisory") {
    const advisoryData = payload as GovernanceAdvisoryProposalData | null;
    if (
      !advisoryData ||
      typeof advisoryData !== "object" ||
      !advisoryData.agentUserId ||
      !advisoryData.targetPattern
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Malformed governance.advisory proposal data.",
      });
    }

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );
    // NO STORAGE WRITE EXISTS ON THIS BRANCH — and that is the correct
    // outcome, not a severed door (see the branch comment above: an advisory
    // ACKNOWLEDGES a malformed-write finding; a rule is the wrong remedy). So
    // the receipt is `applied: "none"` WITH the reason, which maps to the
    // transport state `no_effect` via `receiptStateForEffect`. The only rows
    // this branch touches are the proposal's own status/reviewedAt columns,
    // which are bookkeeping about the review, never the reviewed change.
    return {
      success: true,
      effect: {
        applied: "none",
        reason:
          "governance.advisory is acknowledgement-only by design: it writes no " +
          "governance_rules row, no ceiling and no config_setting. The finding " +
          "reports a malformed agent write, whose remedy is code (existence " +
          "check / tool schema), not a policy row.",
      },
    };
  }

  // B4b'': automation.health_advisory — the automation-health WARDEN's finding,
  // and the second acknowledgement-only branch, modelled on B4b' above.
  //
  // Approving it writes NOTHING: no automation row is paused, archived or
  // touched. That is deliberate, not an unfinished door. The finding is "this
  // automation is enabled and has NEVER run", and the overwhelmingly common
  // cause is that NOTHING PRODUCES ITS TRIGGER — a `.requested` rule where only
  // `.completed` is emitted downstream, a cron whose queue was never registered,
  // a webhook nobody wired. Pausing the listener is the wrong remedy for a
  // missing producer, and an approval that silently disabled a user's
  // automations would be a destructive write filed by a scanner. The warden
  // proposes; the human disposes, in the automation itself.
  //
  // Per-item dispositions still work through the generic `proposals.rejectItem`
  // door (items are keyed by `zeroRunItemRef(automationId)`), so a reviewer can
  // dismiss individual findings — and the warden's re-nag guard reads the SAME
  // `data.findings[]` array, so it will not re-file what was decided here for
  // RENAG_COOLDOWN_DAYS.
  //
  // Explicit branch, not a fall-through: without it this would drop into the
  // execution registry's catch-all and emit a generic `.validated` for a
  // proposal that has nothing to materialize.
  if (proposal.proposalType === "automation.health_advisory") {
    const wardenData = payload as {
      ownerUserId?: string;
      findings?: unknown[];
    } | null;
    if (
      !wardenData ||
      typeof wardenData !== "object" ||
      !wardenData.ownerUserId ||
      !Array.isArray(wardenData.findings)
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Malformed automation.health_advisory proposal data.",
      });
    }

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );

    return {
      success: true,
      effect: {
        applied: "none",
        reason:
          "automation.health_advisory is acknowledgement-only by design: it " +
          "pauses, archives and edits NOTHING. The finding reports automations " +
          "that are enabled but have never run, whose remedy is wiring the " +
          "missing trigger producer (or retiring the automation), not a write " +
          "made on the reviewer's behalf.",
      },
    };
  }

  // B4d: governance.raise_ceiling — the numeric-limit twin of B4b. Approving
  // INSERTS a `governance_ceilings` row (axis from payload, default
  // daily_write_count) at the proposed higher limit + source_proposal_id
  // lineage, and SUPERSEDES (soft-revokes) the agent's prior active pod-scoped
  // ceiling on that SAME axis so exactly one is effective. Mirrors the ceilings
  // router's `.create` insert shape. Floor-safe: a ceiling can only downgrade
  // execute→propose at rung 2.56 — raising one never widens a floor.
  //
  // A RAISE NEVER LOWERS (daily_write_count): the daily ceiling is opt-in since
  // 2026-10-27 (no row ⇒ no limit). A raise filed while a lower limit was in
  // force may be approved after it went away (no row any more, or a higher
  // pod-wide row): writing the proposed limit then would IMPOSE or LOWER a
  // ceiling under the name of a raise. So when the limit in force for the agent
  // is none, or already at/above the proposed one, nothing is written and the
  // receipt says why.
  if (proposal.proposalType === "governance.raise_ceiling") {
    const raiseData = payload as GovernanceRaiseCeilingProposalData | null;
    if (
      !raiseData ||
      typeof raiseData !== "object" ||
      !raiseData.agentUserId ||
      typeof raiseData.proposedLimit !== "number" ||
      (raiseData.axis != null &&
        raiseData.axis !== "daily_write_count" &&
        raiseData.axis !== "pending_proposal_cap")
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Malformed governance.raise_ceiling proposal data.",
      });
    }
    const axis = raiseData.axis ?? "daily_write_count";
    const limitInForce =
      axis === "daily_write_count"
        ? await resolveDailyWriteCeiling({
            db,
            agentUserId: raiseData.agentUserId,
            workspaceId: null,
          })
        : undefined;
    const nothingToRaise =
      axis === "daily_write_count" &&
      (limitInForce == null || limitInForce >= raiseData.proposedLimit);

    // Supersede the agent's prior active pod-scoped ceiling ON THIS AXIS (if
    // any) so the new one is the single effective row — same soft-revoke the
    // ceilings router uses, scoped to this agent's pod ceilings on this axis.
    // EVIDENCE (storage engine): the supersede UPDATE and the new-ceiling
    // INSERT each RETURN their rows; `rows` is their sum. A supersede that
    // matched nothing (no prior ceiling) is legal and shows as 1, not 2.
    const supersededCeilings = nothingToRaise
      ? []
      : await db
          .update(governanceCeilings)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(governanceCeilings.axis, axis),
              eq(governanceCeilings.principalKind, "agent"),
              eq(governanceCeilings.agentUserId, raiseData.agentUserId),
              eq(governanceCeilings.scopeKind, "pod"),
              isNull(governanceCeilings.revokedAt)
            )
          )
          .returning({ id: governanceCeilings.id });

    const insertedCeilings = nothingToRaise
      ? []
      : await db
          .insert(governanceCeilings)
          .values({
            axis,
            principalKind: "agent",
            agentUserId: raiseData.agentUserId,
            scopeKind: "pod",
            workspaceId: null,
            limitValue: raiseData.proposedLimit,
            sourceProposalId: proposal.id,
            createdBy: userId,
          })
          .returning({ id: governanceCeilings.id });

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );
    if (nothingToRaise) {
      return {
        success: true,
        effect: {
          applied: "none",
          reason:
            limitInForce == null
              ? "This agent has no daily write limit (none is set, the " +
                "default), so there is nothing to raise: no ceiling was written."
              : `This agent's daily write limit is already ${limitInForce}, ` +
                `at or above the proposed ${raiseData.proposedLimit}, so ` +
                "nothing was lowered: no ceiling was written.",
        },
      };
    }
    return {
      success: true,
      effect: {
        applied: "verified",
        rows: supersededCeilings.length + insertedCeilings.length,
        ids: insertedCeilings.map((r) => r.id),
        subject: "governance_ceilings",
      },
    };
  }

  // The unified gov-config settings payload — the ONE door for AI/cron/human to
  // propose a change to `governance_rules` / `governance_ceilings` /
  // `config_settings`. Sensitivity is enforced at the GATE (a loosening change
  // always proposes — see `isLooseningSettingsChange` in permission-check.ts);
  // here, on approval, the change is applied through the same insert/revoke
  // shapes the bespoke B4a–B4d branches use, dispatched on `store` + `op`.
  // B5: settings.update — the unified gov-config settings door. Approving
  // applies a `set` (insert) or `revoke` (soft-delete) to exactly one of the
  // three stores. Floor-safe at apply: a ceiling/rule change never widens a
  // floor beyond what a human-reviewed proposal already implies (the loosening
  // floor at the gate means no loosening change ever auto-applied to get here).
  if (proposal.proposalType === "settings.update") {
    const s = payload as SettingsUpdateProposalData | null;
    if (
      !s ||
      typeof s !== "object" ||
      (s.store !== "governance_rules" &&
        s.store !== "governance_ceilings" &&
        s.store !== "config_settings") ||
      (s.op !== "set" && s.op !== "revoke")
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Malformed settings.update proposal data.",
      });
    }

    const { store, op, ...spec } = s;
    const { rows, ids, subject } = await applyGovConfigChange({
      store,
      op,
      spec,
      sourceProposalId: proposal.id,
      createdBy: userId,
    });

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );
    return {
      success: true,
      effect: { applied: "verified", rows, ids, subject },
    };
  }

  // B4c: governance.tighten_posture — the channel-scoped twin of B4b. Approving
  // creates a `config_settings` guideline (posture:'propose', scopeKind:'channel')
  // via the ONE guideline door `createGuideline` — the read side is
  // `resolveMostSpecificPosture` at rung 2.55. SCOPE RULE: when the channel has a
  // workspaceId, the guideline is WORKSPACE-scoped (a channel property applies to
  // all members, author-independent); a null-workspace channel guideline stays
  // pod-wide and relies on the owner-floor (createGuideline stamps createdBy =
  // this approver, an admin — see the pod-wide floor in config-settings.ts).
  if (proposal.proposalType === "governance.tighten_posture") {
    const postureData = payload as GovernanceTightenPostureProposalData | null;
    if (
      !postureData ||
      typeof postureData !== "object" ||
      !postureData.channelId
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Malformed governance.tighten_posture proposal data.",
      });
    }

    // EVIDENCE (storage engine, one call deep): `createGuideline` is the ONE
    // guideline write door and it returns the row from its own INSERT ...
    // `.returning()` (database/src/utils/config-settings.ts). That row is the
    // engine's, not a service-layer boolean — an insert that produced no row
    // yields `rows: 0` here rather than a green `{success:true}`.
    const guideline = await createGuideline({
      db,
      text: `Auto-tightened: this channel produced ${postureData.clusterSize} rejected agent writes (${Math.round(
        postureData.rejectRate * 100
      )}% reject rate) — new writes here are routed to review.`,
      posture: "propose",
      scopeKind: "channel",
      scopeRef: postureData.channelId,
      workspaceId: postureData.workspaceId ?? null,
      source: "system",
      createdBy: userId,
    });

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );
    return {
      success: true,
      effect: {
        applied: "verified",
        rows: guideline?.id ? 1 : 0,
        ...(guideline?.id ? { ids: [guideline.id] } : {}),
        subject: "config_settings(guideline)",
      },
    };
  }

  // B4d: governance.work_guideline — the WORK-KIND twin of B4c. Approving
  // creates a `config_settings` guideline at `scopeKind:'workKind'`, whose
  // `scopeRef` is the `blockedReason` the recurrence scanner clustered on.
  //
  // THIS BRANCH IS NOT OPTIONAL PLUMBING. Without it the proposal falls to the
  // execution registry's `*/*` catch-all, which flips the row APPROVED and
  // materializes NOTHING — a green receipt for work that never happened, the
  // most-repeated defect in this codebase. A proposal type is only shippable
  // once something executes it.
  //
  // The text is taken from the payload, which the reviewer may EDIT before
  // approving: a draft a human rewrites is the point, not a draft a human
  // rubber-stamps.
  if (proposal.proposalType === "governance.work_guideline") {
    const workData = payload as GovernanceWorkGuidelineProposalData | null;
    if (
      !workData ||
      typeof workData !== "object" ||
      !workData.blockedReason ||
      typeof workData.text !== "string" ||
      !workData.text.trim()
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Malformed governance.work_guideline proposal data.",
      });
    }

    // EVIDENCE: `createGuideline` returns the row from its own INSERT ...
    // RETURNING, so `rows` below is the storage engine's receipt, not a
    // service-layer boolean.
    const workGuideline = await createGuideline({
      db,
      text: workData.text.trim(),
      // NO posture — see the payload interface. A work guideline informs the
      // interpret pass; it never votes on trust.
      scopeKind: "workKind",
      scopeRef: workData.blockedReason,
      workspaceId: workData.workspaceId ?? null,
      source: "system",
      createdBy: userId,
    });

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "approved",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
    });

    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );
    return {
      success: true,
      effect: {
        applied: "verified",
        rows: workGuideline?.id ? 1 : 0,
        ...(workGuideline?.id ? { ids: [workGuideline.id] } : {}),
        subject: "config_settings(guideline)",
      },
    };
  }

  // B4e: governance.structure_guideline — the DATA-TYPE twin of B4d, filed by
  // the structure-guideline scanner from repeated reasoned extraction rejects.
  // Approving writes the reviewed text as the next guideline VERSION at
  // entityKind / sourceKind / default (supersede when one exists, lineage
  // `proposal:<id>`) through `applyStructureGuidelineApproval`. Without this
  // branch the `*/*` catch-all would flip it APPROVED and write nothing.
  if (proposal.proposalType === "governance.structure_guideline") {
    return approveStructureGuidelineProposal({
      proposal: { ...proposal, subjectUserId: proposal.subjectUserId ?? null },
      reviewerId: userId,
      payload,
      reportProposalOutcome,
      emitProposalReviewed,
    });
  }

  // ── Registry dispatch ──────────────────────────────────────────────────
  // Composite (above) and document-content (B3 above) stay inline because
  // they key off PAYLOAD SHAPE, not a type string. Everything else resolves
  // through the proposal-execution registry: exact `${targetType}/${proposalType}`
  // first (e.g. "entity/create", "document/create"), then proposalType-only
  // (e.g. "messaging.external.send", "provider.action"), then the catch-all
  // (the generic request-shaped `.validated`-emit path). Each executor's body
  // is the verbatim former branch — same callers, same db updates, same
  // emitProposalReviewed/reportProposalOutcome calls, same returns and
  // idempotency guards. NOT_IMPLEMENTED now fires ONLY for a truly-unregistered
  // key (the catch-all itself throws for non-request-shaped payloads),
  // eliminating the silent forgotten-branch failure mode.
  const approveDeps: ProposalExecutorDeps = {
    db,
    emitProposalReviewed,
    reportProposalOutcome,
    stampProjectMembership,
    resolveMessagingAccountForPlatform: (uid, platform, named) =>
      resolveMessagingAccountForPlatform(db, uid, platform, named),
    isRequestShapedProposalData,
  };

  // The executor flips status → APPROVED only on success. If it throws (e.g.
  // the target project/entity was deleted after the proposal was filed), the
  // proposal would otherwise stay PENDING forever — a zombie the user clicked
  // Approve on but can never resolve. We do NOT reject (the user's Approve
  // intent is real and feeds the AI flywheel); instead we record the terminal
  // failure as APPROVAL_FAILED + rejectionReason, then RE-THROW so the caller
  // still sees it: single approve → frontend toast; batch approve → that
  // item's `error` field, with every other item still attempted. A retry is
  // allowed — there is no PENDING-only status guard, so re-approving an
  // APPROVAL_FAILED proposal re-runs the executor and flips to APPROVED on
  // success.
  return await dispatchProposalApproval(
    {
      proposal: proposal as never,
      payload,
      userId,
      input,
      ctx,
      deps: approveDeps,
      ...(ordinaryPassHolds(args.ordinary, proposal.id)
        ? { thisRunOnly: true as const }
        : {}),
      ...(onProgress ? { onProgress } : {}),
    },
    async (proposalId, errorMessage, failure, err) => {
      // Guard against a concurrent winner: if another approval attempt already
      // flipped this proposal to APPROVED (a confirmed external dispatch), do NOT
      // clobber it back to APPROVAL_FAILED. Only non-approved rows record failure.
      //
      // "Every failure carries a next action": stash the structured failure
      // scalars into the proposal's existing `data` JSONB under a `failure` key
      // so the client can derive a one-click action ("Reconnect Google", "Fill
      // in what's missing") and the AI can EXPLAIN it. `rejectionReason` (the
      // safe, classified human sentence) is written alongside, never replaced.
      // Free-form JSONB, no migration.
      //
      // `detail` is the redacted RAW error text and is AGENT-ONLY: it is read
      // by `render-for-prompt.ts` on the server-side prompt path and stripped
      // from every user-facing read door by `projectProposalDataForViewer`.
      //
      // The classifier ALWAYS returns an errorClass now (`unknown` at worst),
      // so a failed row can no longer be written with no class at all — that
      // absence is what made a whole population of failures unexplainable.
      //
      // The exact cause (error and stack, redacted) goes to the owner-only
      // `server_faults` and the row keeps only its id (plan 8032a127 D5,
      // finding 7ca4953f): agents and members still read the safe sentence.
      const errorId = failure
        ? await recordProposalFault({
            proposalId,
            err,
            meta: failure,
            userId,
            agentUserId: proposal.agentUserId,
          })
        : undefined;
      //
      // No receipt here: a graph (the only payload with a plan of ops) returned
      // or threw in the composite branch above and never reaches this dispatch.
      //
      // Merged into the row as it is NOW, never the copy this approval read:
      // an item pack wrote what it applied (`data.outcomes`) while it ran, and
      // writing the old copy back lost it, so neither a second approval nor an
      // undo knew what the first had done.
      const nextData = failure
        ? drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || ${JSON.stringify({ failure: failureRecord({ ...failure, errorId }) })}::jsonb`
        : undefined;
      await transitionProposal(db, {
        to: ProposalStatus.APPROVAL_FAILED,
        set: {
          rejectionReason: errorMessage,
          ...(nextData !== undefined ? { data: nextData as never } : {}),
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: and(
          eq(proposals.id, proposalId),
          ne(proposals.status, ProposalStatus.APPROVED)
        ),
      });
      // Who fixes it now: the AI that filed it, or the person (decision A2,
      // `hand-back-failure.ts`). Awaited, so the approver's refreshed page
      // already reads the answer; it never throws.
      await (
        await import("../../services/proposals/hand-back-failure.js")
      ).handBackFailedApproval(proposalId, { approvedWith: input });
    }
  );
}
