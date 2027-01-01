/**
 * Universal Proposals Router
 *
 * Handles listing, approving, and rejecting proposals for ALL entity types.
 * Replaces legacy document_proposals logic.
 *
 * Wave 5 router-decomposition (2026-08-12): the review-authority ladder,
 * display enrichment, change-diff builder, revert planner, and the
 * `applyProposalApproval` materialization orchestrator now live in
 * `./proposals/{review-authority,display,changes,revert,apply-approval}.ts`.
 * This file is the thin barrel: the `proposalsRouter` itself (every procedure,
 * verbatim) plus re-exports of everything an external importer needs.
 */

import { requestEventData } from "../lib/event-helpers.js";
import { withProposalTargetPlace } from "../access/proposal-target-place.js";
import {
  isPresenceCode,
  presenceProofSchema,
  type PresenceRefusalCode,
} from "@synap-core/types/presence";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import { readLatestApprovalRun } from "../services/proposals/approval-runs.js";
import { leanListRow } from "../services/proposals/list-lean.js";
import {
  allowVerbWithoutReview,
  assertMayAllowVerbWithoutReview,
  verbAllowOffer,
} from "../services/governance/verb-allow.js";
import { reviewLaterProposalWhere } from "../services/proposals/proposal-fate.js";
import { z } from "zod";
import { resolveSheetTarget } from "../services/proposal-sheet-target.js";
import { randomUUID } from "crypto";
import {
  router,
  podAdminProcedure,
  protectedProcedure,
  workspaceProcedure,
} from "../trpc.js";
import type { Context } from "../context.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  proposals,
  proposalClusterMutes,
  eq,
  and,
  asc,
  desc,
  gt,
  inArray,
  isNull,
  isNotNull,
  lt,
  ne,
  or,
  notInArray,
  entities,
  channels,
  users,
  getWorkspaceMembership,
  unmergeEntities,
  drizzleSql,
  type SQL,
  type MergeMaterializedStamp,
  transitionProposal,
  declinedStateSet,
  UNDECIDED_PROPOSAL_STATUSES,
  personalRequestVisibleWhere,
} from "@synap/database";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { proposalItemRefs } from "@synap-core/types/whiteboard";
import type { PlanStepOutcome } from "@synap-core/types/proposals";
import { readClusterTargets } from "../services/proposals/cluster-targets.js";
import { ProposalStatus } from "@synap/database/schema";
import type {
  StoredProposalData,
  ProposalMaterializedRecord,
} from "@synap-core/types";
import {
  buildFallbackTitle,
  PAGE_ONLY_REASON_CODE,
  PAGE_ONLY_REVISION_REASON_CODE,
  PAGE_ONLY_SENTENCE,
  PROPOSAL_BATCH_MAX,
  sessionApprovalOrder,
  PROPOSAL_REJECTION_REASONS,
  PROPOSAL_ITEM_REJECTION_REASONS,
  PROPOSAL_ITEM_FILED_OFF,
  pageOnlyReasonActs,
  proposalPageOnlyReason,
} from "@synap-core/types/proposals";
import {
  PROPOSAL_STATUSES,
  SESSION_BOOKKEEPING_PROPOSAL_TYPES,
  SESSION_BOOKKEEPING_TARGET_TYPE,
  isProposalUndecided,
  resolveProposalAttention,
} from "@synap-core/types/proposals/attention";
import {
  assertReopenable,
  mergeProposalRevision,
} from "../services/proposals/proposals-service.js";
import { withProposalApplyLock } from "../services/proposals/item-pack.js";
import {
  describeProposalRepair,
  entityProposalInner,
  findEffectiveField,
  isRepairableKind,
} from "../services/proposals/repair-options.js";
import {
  buildSetupRepair,
  setupRepairCreatesSecret,
  setupRepairInputSchema,
  setupRepairKind,
} from "../services/proposals/repair-setup.js";
import { repairProposalMember } from "../services/proposals/repair-member.js";
import { updatePropertyDef } from "../services/profiles/update-property-def.js";
import {
  addEnumOptionRefusal,
  withAddedEnumOption,
  getActingAgentUserId,
  isUniqueViolation,
  getRequestGrant,
  workUnitActorOf,
} from "@synap/database";
import type { ProposalRevision } from "@synap/database";
import { assertFreshAuthentication } from "../utils/device-session.js";
import { scanApprovalPatterns } from "../services/proposals/approval-patterns.js";
import { pauseRuleOfUndoneReceipt } from "../services/proposals/recommend-tighten.js";
import {
  askedForIt,
  assertNotPersonalRequestOfAnother,
  assertMayDecidePersonalRequest,
  assertProposalVisibleTo,
} from "../utils/proposal-visibility.js";
import {
  PROPOSAL_SUBJECT_KINDS,
  findCreatingProposalId,
  proposalSubjectCondition,
} from "../services/proposals/object-subject.js";
import { resolveThingsLens } from "../services/focus-sessions/session-subject.js";
import { markProposalNotificationsActioned } from "../notifications/mark-proposal-notifications-actioned.js";
import {
  assertReviewedRevision,
  assertRevisedProposalBound,
} from "../utils/reviewed-revision.js";
import { requireUserId } from "../utils/user-scoped.js";
import { allById, WHOLE_LIST_MAX } from "../utils/pages-by-id.js";
import {
  PROPOSAL_KEPT_KEY,
  reconciledWaitId,
  type ProposalKeptStamp,
} from "@synap-core/types/proposals/ended";
import { auditLog } from "../utils/audit-log.js";
import { discardProposalSourceBlob } from "../utils/store-entity-source-blob.js";
import { emitAiCorrection } from "../utils/ai-feedback-events.js";
import { returnDelegatedSlot } from "../services/focus-sessions/return-delegated-slot.js";
import {
  setProofCovers,
  verifyPresenceForApprovalSet,
  type ApprovalSetProof,
} from "../services/presence/gate.js";
import { readProposalExpectedLabel } from "../services/focus-sessions/satisfy-expected-output.js";
import { readProposalExpectedKey } from "../services/focus-sessions/slot-keys.js";
import { AI_KIND } from "../lib/ai-events.js";
import { createEventBackedProposal } from "../utils/event-backed-proposal.js";
import {
  loadPatchDocument,
  readPatchDocumentContent,
  suggestDocumentPatch,
} from "../services/document-patch/apply-document-patch.js";
import { loadEditableDocument } from "../utils/document-edit-access.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import {
  buildProposalScopeConditions,
  proposalIdsFilterSchema,
  proposalIdsWhere,
  resolveAutomationStepRunIds,
} from "./proposals/scope-conditions.js";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { dispatchProposalMoves } from "../services/proposals/dispatch-proposal-moves.js";
import { paginatedInput, buildPaginatedResponse } from "../utils/pagination.js";
import {
  collapseProposalsToClusters,
  type ClusterInputRow,
} from "../services/proposals/fingerprint.js";
import {
  automationStepRuns,
  automationRuns,
  automations,
  focusSessions,
  playbooks,
  skills,
} from "@synap/database";

import {
  computeCanReviewApproval,
  resolveViewerReviewVerdicts,
  assertCanRetargetProposalDestination,
  assertCanReviewProposal,
  assertMayDecideProposal,
  assertMayDecideProposalAt,
  refuseAgentKeepingProposal,
  refuseAgentProposalApprover,
  reviewRefusalMessage,
} from "./proposals/review-authority.js";
export { type ReviewAuthorityReason } from "./proposals/review-authority.js";
import {
  enrichProposalsForDisplay,
  actorDisplayName,
  findFlowNode,
  proposalTitleReview,
} from "./proposals/display.js";
import {
  loadKeyComputerNames,
  loadMachineNames,
} from "../services/machine-roster.js";
import {
  rosterReadFor,
  sessionReadableWhere,
} from "../access/session-visibility.js";
import {
  decidesAsRecordOwner,
  stampDecidedAsRecordOwner,
} from "../services/proposals/record-gate.js";
import { redactUnreadableSessionTargets } from "../services/proposals/session-content-redaction.js";
import { placeDoublesOf } from "../services/projects/place-double.js";
import { roleUndoRefusal } from "../services/proposals/role-content-redaction.js";
import {
  REVIEW_PACKAGES,
  reviewPackageOfRow,
} from "../services/proposals/review-package-of-row.js";
import {
  classifyPendingProposals,
  clusterFoldCounts,
} from "../services/proposals/proposal-needs-you.js";
import { isNeedsYou } from "@synap-core/types/needs-you/rule";
import {
  setRequestLater,
  clearRequestLater,
} from "../services/proposals/request-later.js";
export { buildProposalChanges } from "./proposals/changes.js";
import {
  planProposalRevert,
  planProposalOpRevert,
  revertableForRow,
} from "./proposals/revert.js";
import {
  revertProposalCreations,
  describeRevertTarget,
  revertSkipView,
} from "../services/proposals/revert-creations.js";
import {
  hasAppliedItems,
  outcomesAfterRestore,
  readDeletePack,
} from "@synap-core/types/proposals/item-pack";
import {
  notRestoredSentence,
  restoreDeletePack,
  undoUnfinishedRemoval,
} from "../services/entities/delete-pack.js";
import { assertMayPutRecordsBack } from "../services/proposals/undo-record-rule.js";
import {
  mergeMaterializedRecords,
  markOpsReverted,
  type CompleteMaterializedRecord,
} from "../services/proposals/stamp-materialized.js";
import { proposalUnchangedSince } from "../services/proposals/proposal-cas.js";
import { notUnderTriagePendingSessionWhere } from "../services/focus-sessions/triage.js";
export {
  planProposalRevert,
  type ProposalRevertPlan,
  type RevertPlannerInput,
} from "./proposals/revert.js";
import { claimInPlaceApproval } from "./proposals/in-place-approval.js";
import { approveOrdinaryInApp } from "./proposals/approve-in-app.js";
import { readRefusableInApp } from "./proposals/reject-in-app.js";
import { ordinaryApprovalVerdict } from "../services/proposals/ordinary-approval.js";
import {
  alreadyDecidedApprovalError,
  applyProposalApproval,
  emitProposalReviewed,
  reportProposalOutcome,
} from "./proposals/apply-approval.js";
import {
  identityResolutionByRefInput,
  identityResolutionForTwinsInput,
  identityResolutionInput,
} from "./proposals/executors/identity-resolution.js";
import { weakDedupFailureFields } from "../utils/weak-dedup-wire.js";
export { type GovernanceTightenLaneProposalData } from "./proposals/apply-approval.js";
import type { ProposalExecutorResult } from "./proposals/execution-registry.js";
import { askAiAboutProposal } from "./proposals/ask-ai.js";
import {
  allowAgentForRestOfUtcDay,
  assertCanAllowAgentToday,
} from "./governance-ceilings.js";
import {
  HELD_WRITES_PROPOSAL_TYPE,
  HELD_WRITES_TARGET_TYPE,
} from "../utils/permission-check.js";
import {
  isScrubbedGuestPayload,
  scrubGuestPayloads,
} from "../services/forms/guest-retention.js";
import { wakeAgentOnDevDecision } from "../services/agent-dispatch/wake-external-agent.js";
import { undoBodyEdits } from "../services/proposals/undo-body-edits.js";
import {
  loadApprovedStartWorkOffers,
  loadProposalStartWorkOffers,
  type StartWorkOffers,
} from "../services/routing/start-work-offers.js";
import { AccessContext } from "../access/context.js";
import { scopedDb } from "../access/scoped-db.js";

const logger = createLogger({ module: "proposals" });

/**
 * The reject doors' call into the ONE guest scrub (`guest-retention.ts`). A
 * failure is logged, never thrown: the rejection itself already committed, and
 * the proposal sweeper re-runs the same scrub by state on its next pass.
 */
async function scrubRejectedGuestPayloads(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await scrubGuestPayloads({ proposalIds: ids });
  } catch (err) {
    logger.warn(
      { err, count: ids.length },
      "reject: guest payload scrub failed (the sweeper retries it)"
    );
  }
}

/**
 * A facet to attach at approve time (approve-time FACET channel). The subset of
 * `entities.attachFacet` input a caller may supply per entity — domain-agnostic.
 */
const facetSpecInput = z.object({
  profileSlug: z.string(),
  status: z.string().optional(),
});

/**
 * The `proposals.target_type` values the LIST filters accept.
 *
 * ONE definition, consumed by both `list` and `groups`: the two were
 * hand-mirrored eight-value `z.enum`s, and a filter enum that drifts silently
 * drops a whole target type out of one surface while the other still shows it.
 *
 * Widened beyond the original 5 materialized-object types to also accept the
 * config-object proposal targets (automation / playbook / skill). Those rows
 * are ALREADY stored — automation-governance and permission-check write
 * `targetType: singularType` — so this is pure filter widening; no downstream
 * code assumes only 5.
 *
 * NOT the same list as `submit`'s input enum: that one names what a caller may
 * CREATE, which is a narrower authority question than what it may filter on.
 */
const LIST_TARGET_TYPES = [
  "document",
  "entity",
  "whiteboard",
  "view",
  "profile",
  "automation",
  "playbook",
  "skill",
  // An agent's Library organisation (`library/organize`): the Library lists
  // its pending ones (proposalType "organize"); the visibility floor below
  // still applies, so a person sees only their own.
  "library",
] as const;

/**
 * The editor+ read gate for a CONCRETE workspace on a proposal list.
 *
 * One door: `list` and `groups` each carried a hand-copied membership lookup
 * plus role check. Two copies of an authorization predicate is one tightening
 * away from a surface that stays open.
 *
 * A `null`/absent `workspaceId` is NOT gated here — that is the pod-wide /
 * unfiltered lens, whose floor is the visibility predicate applied downstream,
 * not workspace membership.
 */
export async function assertProposalWorkspaceRead(
  workspaceId: string,
  userId: string
): Promise<void> {
  const { workspaceMembers } = await import("@synap/database/schema");
  const membership = await db.query.workspaceMembers.findFirst({
    where: and(
      eq(workspaceMembers.workspaceId, workspaceId),
      eq(workspaceMembers.userId, userId)
    ),
  });
  if (!membership || !["owner", "admin", "editor"].includes(membership.role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Editor or higher role required to view proposals",
    });
  }
}

/**
 * A rejected proposal hands its claimed deliverable back to the session board.
 *
 * ONE helper, called by BOTH reject doors (`reject` and `batchReject`). They
 * have drifted before — `reasonCode` reached the durable column on one and not
 * the other, so a reviewer who rejected twelve proposals in a batch produced
 * twelve NULLs — and a slot that comes back on a single reject but stays stuck
 * "in progress" on a batch would be the same defect wearing a new hat.
 *
 * Best-effort in the strongest sense: the rejection has ALREADY been written
 * when this runs, and nothing here may undo or fail it (the service swallows its
 * own errors; this wrapper catches whatever escapes).
 */
async function returnRejectedSlot(
  proposal: { sessionId?: string | null; data?: unknown },
  reason: string | undefined
): Promise<void> {
  const expectedLabel = readProposalExpectedLabel(proposal.data);
  if (!proposal.sessionId || !expectedLabel) return;
  try {
    await returnDelegatedSlot({
      sessionId: proposal.sessionId,
      expectedLabel,
      expectedKey: readProposalExpectedKey(proposal.data),
      reason,
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: proposal.sessionId, expectedLabel },
      "slot return failed after a rejection — the rejection stands"
    );
  }
}

/**
 * The per-item doors (`rejectItem` / `restoreItem`) act on a PENDING proposal
 * only — a disposition written after approval is a decision nobody reads. And
 * when the proposal carries an item list whose entries name a `ref` (an item
 * pack: the cleanup pack, the update pack; a board change's shapes), the ref
 * must be one of them (`proposalItemRefs`): a typo or a shape the change does
 * not touch would otherwise persist a disposition that silently matches
 * nothing. A composite graph has no `items[].ref` and keeps its existing
 * `$opN` / op-ref keys unchecked here.
 */
function assertItemDoorWritable(
  proposal: {
    status: string;
    data: unknown;
    proposalType: string | null;
    targetType: string | null;
  },
  itemRef: string
): void {
  if (proposal.status !== ProposalStatus.PENDING) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Items can only be reviewed on a pending proposal (this one is ${proposal.status}).`,
    });
  }
  const refs = proposalItemRefs(proposal);
  if (refs.length > 0 && !refs.includes(itemRef)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `No item "${itemRef}" in this proposal.`,
    });
  }
}

/** Nothing matched the pending-only write: the proposal was decided meanwhile. */
function itemDoorRaceConflict(): TRPCError {
  return new TRPCError({
    code: "CONFLICT",
    message:
      "Items can only be reviewed on a pending proposal (it was decided meanwhile).",
  });
}

/**
 * SQL twin of `isSessionBookkeeping` (+ the attention rule that bookkeeping
 * never demotes a decision): keeps a row unless it targets a session with a
 * bookkeeping verb AND its status is not a decision. Built from the SAME
 * constants the types leaf reads, never restated. The columns are NOT NULL,
 * so the `or` has no NULL arm to fall through.
 */
const DECIDE_STATUSES = PROPOSAL_STATUSES.filter(
  (status) => resolveProposalAttention({ status }) === "decide"
);
function notSessionBookkeepingWhere() {
  return or(
    ne(proposals.targetType, SESSION_BOOKKEEPING_TARGET_TYPE),
    notInArray(proposals.proposalType, [...SESSION_BOOKKEEPING_PROPOSAL_TYPES]),
    inArray(proposals.status, DECIDE_STATUSES)
  )!;
}

/**
 * `batchApprove`'s typed refusals, read off the error it threw: the page-only
 * one, and a proof of presence missing or refused (W3) so the client asks for
 * a proof for that item and retries it.
 */
function pageOnlyFailureFields(error: unknown): {
  reasonCode?: "REVIEW_ON_ITS_PAGE" | PresenceRefusalCode;
} {
  if (!(error instanceof TRPCError)) return {};
  const code = (error.cause as { reasonCode?: unknown } | undefined)
    ?.reasonCode;
  if (code === PAGE_ONLY_REASON_CODE) {
    return { reasonCode: PAGE_ONLY_REASON_CODE };
  }
  return isPresenceCode(code) ? { reasonCode: code } : {};
}

/** One item of `batchReject`, settled alone (additive beside `rejectedIds`). */
type RejectManyItem = {
  proposalId: string;
  success: boolean;
  outcome: "rejected" | "skipped" | "failed";
  error?: string;
  errorCode?: TRPCError["code"];
};

function notFoundError(): TRPCError {
  return new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
}

function rejectItemFailure(proposalId: string, error: unknown): RejectManyItem {
  return {
    proposalId,
    success: false,
    outcome: "failed",
    error: error instanceof Error ? error.message : "Could not reject",
    errorCode:
      error instanceof TRPCError ? error.code : "INTERNAL_SERVER_ERROR",
  };
}

/** Rows a `package` filter on `list` scans (the `groups` default scan). */
const PACKAGE_SCAN_LIMIT = 1000;

/**
 * Who a REJECTION is recorded as. `reviewedBy` is the person who decided
 * (#1089: an agent's automatic receipt names no reviewer). An agent key that
 * rejects (an agent withdrawing its own proposal through the CLI) is remapped
 * to its person (`userId`), so stamping `userId` recorded and announced the
 * agent's act as the person's decision (ticket 006ce859). For an agent caller
 * — `ctx.agentUserId`, or the acting-agent ALS every key door enters — the
 * row names no reviewer and the transition names the agent.
 */
function rejectionReviewer(
  ctx: { agentUserId?: string | null },
  userId: string
) {
  const agentUserId = ctx.agentUserId ?? getActingAgentUserId() ?? null;
  return {
    reviewedBy: agentUserId ? null : userId,
    actor: workUnitActorOf(userId, agentUserId),
  };
}

/**
 * THE ONE REJECTION of a proposal whose door already let the caller decide it
 * (`reject`, `rejectInApp`): the status move, then what a no owes: the
 * notification, a stranger's answers, held writes, a staged file, the report,
 * the feedback signal, the claimed slot and a waiting agent. It checks no right.
 *
 * `asSeen`: the revision count the person saw, for a door that holds the write
 * to it. The row then moves only from pending and only while still at that
 * revision, whatever landed since the door read it.
 */
async function applyRejection(args: {
  ctx: Context;
  userId: string;
  proposal: Pick<
    typeof proposals.$inferSelect,
    | "status"
    | "sourceMessageId"
    | "agentUserId"
    | "targetType"
    | "targetId"
    | "workspaceId"
    | "proposalType"
    | "correlationId"
    | "data"
    | "sessionId"
  >;
  input: {
    proposalId: string;
    reason?: string;
    reasonCode?: (typeof PROPOSAL_REJECTION_REASONS)[number];
  };
  asSeen?: number;
  /** The app the person tapped in, kept on the row as `approvedInApp` is for a yes. */
  inApp?: { clientId: string; appName: string };
}): Promise<{ success: boolean }> {
  const { ctx, userId, proposal, input, asSeen, inApp } = args;
  const reviewer = rejectionReviewer(ctx, userId);
  const declined = declinedStateSet(proposal);
  const rejected = await transitionProposal(db, {
    to: ProposalStatus.REJECTED,
    set: {
      rejectionReason: input.reason,
      // Structured cause (0232) persisted ALONGSIDE the free-text reason —
      // null when the caller omits it (back-compat).
      reasonCode: input.reasonCode ?? null,
      reviewedBy: reviewer.reviewedBy,
      reviewedAt: new Date(),
      updatedAt: new Date(),
      // What a rule's card was about, as it is at the no.
      ...declined,
      ...(inApp
        ? {
            data: drizzleSql`(${declined.data ?? drizzleSql`coalesce(${proposals.data}, '{}'::jsonb)`}) || jsonb_build_object('rejectedInApp', jsonb_build_object('clientId', ${inApp.clientId}::text, 'name', ${inApp.appName}::text))`,
          }
        : {}),
    },
    actor: reviewer.actor,
    ...(asSeen !== undefined ? { from: [ProposalStatus.PENDING] } : {}),
    where:
      asSeen !== undefined
        ? and(
            eq(proposals.id, input.proposalId),
            drizzleSql`jsonb_array_length(coalesce(${proposals.revisionHistory}, '[]'::jsonb)) = ${asSeen}`
          )
        : eq(proposals.id, input.proposalId),
  }).returning({ id: proposals.id });
  // The status door matched nothing: the proposal was already approved,
  // withdrawn, expired or reverted. A rejection used to overwrite that
  // decision; now it is refused, before any side effect below.
  if (proposal && rejected.length === 0) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        asSeen !== undefined
          ? "This request changed while you were answering. Read it again, then decide."
          : `This proposal was already decided (${resolveStatusLabel(proposal.status)}), so it cannot be rejected.`,
    });
  }
  if (
    !ctx.agentUserId &&
    (await decidesAsRecordOwner(
      { id: input.proposalId, workspaceId: proposal.workspaceId },
      userId
    ))
  ) {
    await stampDecidedAsRecordOwner(input.proposalId);
  }
  // Same door the approve path uses — a rejected proposal's notification
  // used to stay unread forever (Approve/Reject still offered on a decided row).
  markProposalNotificationsActioned([input.proposalId]);
  // A rejected PUBLIC-FORM submission keeps no answers: the owner said no,
  // so the stranger's personal data has nothing left to be reviewed for.
  await scrubRejectedGuestPayloads([input.proposalId]);
  // A rejected held-writes pack drops the writes it was keeping: each one
  // is recorded as `rejected` so the agent reading it sees why it never ran.
  if (
    proposal?.targetType === "agent" &&
    proposal.proposalType === "held_writes"
  ) {
    const { recordRejectedDeferredWrites } =
      await import("../services/governance/deferred-writes.js");
    await recordRejectedDeferredWrites(input.proposalId);
  }

  // A refused proposal that was holding a STAGED source blob must not leave
  // the bytes (and their `documents` row) behind: nothing else will ever
  // decide their fate, and a rejected proposal is never deleted, so the
  // orphan would be permanent. A no-op for every proposal without a
  // `data.sourceFile`, which is nearly all of them.
  if (proposal) {
    await discardProposalSourceBlob({
      database: db,
      userId,
      proposalData: proposal.data,
    });
  }

  // Report to IS telemetry (fire-and-forget — never blocks)
  if (proposal) {
    reportProposalOutcome({
      proposalId: input.proposalId,
      outcome: "rejected",
      sourceMessageId: proposal.sourceMessageId,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      proposalType: proposal.proposalType,
      source: (proposal.data as Record<string, unknown> | null)?.source as
        string | undefined,
      rejectionReason: input.reason,
    });
    emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "rejected",
      userId
    );

    // Feedback signal — a human rejected an AI-proposed write WITH a reason,
    // i.e. corrected the AI. Emit whenever a reason/reasonCode is present.
    // DOGFOOD 2026-07-13: the earlier `capture.graph`-only gate (mirrored from
    // `revert`) NEVER fired — capture.graph proposals are auto-approved, so
    // they are never rejected; real rejects are delete/attach/update/graph.
    // correlationId falls back to the proposal id so the correction is always
    // keyed for the `byReasonCode` breakdown; it only joins routing-threshold
    // tuning when it matches a real ROUTE decision (a proposal id never does),
    // so this can never pollute the confidence gate. Best-effort.
    if (input.reason || input.reasonCode) {
      await emitAiCorrection({
        action: "reject",
        userId,
        subjectId: input.proposalId,
        workspaceId: proposal.workspaceId ?? undefined,
        data: {
          kind: AI_KIND.EXTRACT,
          correlationId: proposal.correlationId ?? input.proposalId,
          ...(input.reason ? { reason: input.reason } : {}),
          ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
        },
      });
    }

    // RETURN THE SLOT. The mirror of the approval path's
    // `satisfyExpectedOutputs` call: a rejected proposal that CLAIMED a
    // declared deliverable hands it back to the session board with the
    // reviewer's reason, and un-delegates it. Same shape as its sibling —
    // outside the rejection's control flow, best-effort, and reading the
    // claim through the ONE reader (`readProposalExpectedLabel`) so the
    // approve and reject halves can never disagree about where it lives.
    await returnRejectedSlot(proposal, input.reason);
    // A dispatched external agent that filed a dev gate hears the "no".
    await wakeAgentOnDevDecision({
      proposal,
      proposalId: input.proposalId,
      decision: "rejected",
      note: input.reason,
    });
  }

  return { success: true };
}

/**
 * THE ONE WITHDRAW DOOR: the author of an undecided proposal takes it back
 * (`proposals.withdraw`, and a replace rerun taking back the run it replaces).
 * `end` says why: an author's own words ride `withdrawReason`; a helper
 * that ends a proposal names its reason (`superseded`), never English stored
 * as if its author wrote it (finding 156068a6). Authority is the procedure's
 * (see `proposals.withdraw`).
 */
export type OwnWithdrawEnd =
  | { reason: "author"; withdrawReason?: string }
  | { reason: "superseded"; supersededBy?: string }
  /** A cleanup pack item undone by the person who approved the pack: its
   * request ends "Cleared by a cleanup you approved", never as their words. */
  | { reason: "cleanup_pack" };

const PARTLY_DONE =
  "Part of this request was already applied. The person who reviews it finishes it, undoes it or rejects it.";

export async function withdrawOwnProposal(
  ctx: Pick<Context, "userId" | "agentUserId">,
  proposalId: string,
  end: OwnWithdrawEnd
): Promise<{ success: boolean }> {
  const userId = requireUserId(ctx.userId);

  const proposal = await db.query.proposals.findFirst({
    where: eq(proposals.id, proposalId),
    columns: {
      targetType: true,
      subjectUserId: true,
      status: true,
      workspaceId: true,
      proposedByUserId: true,
      agentUserId: true,
      createdBy: true,
      // Needed only to discard a staged source blob on withdrawal — see below.
      data: true,
      // An import's run settles once its proposal ends — see below.
      proposalType: true,
      sessionId: true,
    },
  });
  // A personal request is its person's alone to read and decide; whoever
  // asked for it may still take it back.
  if (proposal && !askedForIt(proposal, userId))
    assertNotPersonalRequestOfAnother(proposal, userId);
  if (!proposal) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Proposal not found",
    });
  }
  // A failed approval is as undecided as a pending one: its author may
  // take it back (plan 8032a127 D2).
  const from = proposal.status as ProposalStatus;
  if (!UNDECIDED_PROPOSAL_STATUSES.includes(from)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Only a proposal still waiting for a decision (pending, or whose approval failed) can be withdrawn.",
    });
  }

  const isHumanProposer =
    !!proposal.proposedByUserId && proposal.proposedByUserId === userId;
  // RENAMED 2026-09-07 (was `isAgentOwner`) — BEHAVIOUR UNCHANGED, the name
  // was lying. It reads "the human who OWNS the agent", but the predicate
  // tests `proposal.createdBy === userId`, and on every agent-authored path
  // `createdBy` IS the agent's own user row
  // (`services/proposals/dev-approval.ts:210`,
  // `services/playbooks/stage-gate.ts:223` both write
  // `createdBy: input.agentUserId ?? input.userId`). So this rung fires for
  // the ACTING AGENT itself, not for its owner.
  //
  // ⚠️ Do not confuse it with `isAgentOwner` in
  // `routers/proposals/review-authority.ts:163` — that one resolves
  // `users.createdByUserId` off the acting agent and genuinely DOES mean
  // "the human who owns the agent". Two different principals, one name,
  // until this rename. See the `data.sourceId` contract note in
  // `@synap-core/types` for the full actor table.
  //
  // The predicate is CORRECT as-is, but it does NOT have the same REACH as
  // the revise author rung, and the two must not be conflated:
  //   · here      — matches `proposal.createdBy === ctx.userId`. For the
  //     ORDINARY agent key `ctx.userId` is the HUMAN (the key's
  //     `linkedUserId`), so this rung fires ONLY for an UNLINKED agent
  //     principal acting as itself.
  //   · revise    — matches `ctx.agentUserId === proposals.agentUserId`,
  //     which DOES fire for the ordinary agent key.
  // The ordinary agent key withdraws its own proposal through the
  // author-agent rung below (plan 8032a127 D2), not through this one.
  const isActingAgent = !!proposal.agentUserId && proposal.createdBy === userId;
  // The human CREATOR of an agent-less proposal: most capture/import doors
  // file through `createEventBackedProposal`, which stamps `createdBy` but
  // never `proposedByUserId`, so the creator failed both rungs above. With
  // no agent on the row, `createdBy === userId` is the same person as the
  // proposer — not a widening to other users or to session owners.
  const isHumanCreator = !proposal.agentUserId && proposal.createdBy === userId;
  // THE AUTHOR AGENT (plan 8032a127 D2): the agent IDENTITY (the key's
  // agent), never the session, matched as the revise author rung matches.
  const actingAgentUserId = getActingAgentUserId() ?? ctx.agentUserId ?? null;
  const isAuthorAgent =
    !!actingAgentUserId && proposal.agentUserId === actingAgentUserId;

  if (!isHumanProposer && !isActingAgent && !isHumanCreator && !isAuthorAgent) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the proposer can withdraw this proposal.",
    });
  }

  // Its approval removed some records: withdrawing would close the request over
  // them, whether it failed or a crashed run left it pending. A PERSON may
  // still withdraw a pending one, which stops the run (`applyDeletePack`).
  if (
    (from === ProposalStatus.APPROVAL_FAILED || actingAgentUserId) &&
    hasAppliedItems(proposal.data)
  ) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: PARTLY_DONE });
  }

  const now = new Date();
  // WHO withdraws, named to the door (wave-2 code review 6): an agent
  // key's call is the agent's act, whichever rung let it in. Its
  // `ctx.userId` is the key's HUMAN, so the human-proposer rung matches an
  // agent row a person was stamped proposer of (`permission-check`), and
  // the door's default (the reviewer, else the request's acting agent)
  // then stamped `ended.by: person` for an agent's withdrawal.
  const actor = workUnitActorOf(userId, actingAgentUserId);
  const movedSince = new Date(Date.now() - 60_000);
  const withdrawn = await transitionProposal(db, {
    to: ProposalStatus.WITHDRAWN,
    // The status it was read and authorized in: a proposal decided, or
    // retried into another status, meanwhile keeps that.
    from: [from],
    actor,
    ended: end,
    set: {
      // An agent taking it back names no person (decision F2); a person
      // withdrawing is named.
      reviewedBy: actor.kind === "agent" ? null : userId,
      reviewedAt: now,
      updatedAt: now,
      // An author's own words also on `data.withdrawReason` (the
      // `data.revertReason` precedent), NEVER `rejectionReason`: the agent
      // scorecard buckets that column for every row, so a withdrawal would
      // read as a "top rejection reason". Only an author's: a helper's end is
      // its `ended.reason`, never words stored as if someone wrote them.
      ...(end.reason === "author" && end.withdrawReason
        ? {
            data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object('withdrawReason', ${end.withdrawReason}::text)`,
          }
        : {}),
    },
    where: eq(proposals.id, proposalId),
  }).returning({ id: proposals.id });
  if (withdrawn.length === 0) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This proposal was decided while you were withdrawing it, so it was left as it is.",
    });
  }
  // Committed (the move ran on the pod's db, outside any transaction): its
  // owed transition is delivered now, not at the sweeper's next pass.
  await dispatchProposalMoves([proposalId], movedSince);

  // WITHDRAWN is terminal — so no reject can ever follow to clean up
  // after it. A staged source blob left here is orphaned
  // permanently, exactly as it would be after a rejection. Same one door
  // `reject`/`batchReject`/the expiry scanners use.
  await discardProposalSourceBlob({
    database: db,
    userId,
    proposalData: proposal.data,
  });

  // Realtime + notification clear only (no approve/reject automation side
  // effects — see emitProposalReviewed): removes it from the pending queue.
  emitProposalReviewed(proposalId, proposal.workspaceId, "withdrawn", userId);

  // An import's run with nothing left to review closes, naming the run that
  // replaced it when a re-run superseded it, instead of staying "working"
  // (finding 9ac8772b). Never throws.
  if (proposal.proposalType === "import.graph") {
    const { settleImportRunOfEndedProposal } =
      await import("../services/import/run-replaced.js");
    await settleImportRunOfEndedProposal({
      proposalId,
      sessionId: proposal.sessionId ?? null,
      userId,
      supersededBy:
        end.reason === "superseded" ? (end.supersededBy ?? null) : null,
    });
  }

  return { success: true };
}

/**
 * Per-item outcome of a many-proposal approval. `errorCode` is the tRPC error CODE the failure
 * actually carried — the same machine token single `approve` refuses
 * with, so a client can tell "this changed since you reviewed it"
 * (`CONFLICT` ⇒ reload and re-decide) from "the pod refused for another
 * reason" WITHOUT matching prose. Before it existed, relay's grouped
 * approve had to regex the message, and rewording the guard would have
 * silently disabled the branch.
 *
 * The code is never hand-assigned per branch. EVERY refusal below throws
 * a real `TRPCError` and the ONE catch at the bottom of the loop reads
 * `.code` off it — so the code and the sentence are authored in the same
 * place and cannot drift into two tables.
 */
type ApproveManyItem = {
  proposalId: string;
  success: boolean;
  /**
   * `approveSession` only: `applied`, `queued` (a large plan handed to the
   * background job, as single approve does), `failed`, or `not_attempted`
   * (an earlier step did not apply, or is still being applied).
   */
  outcome?: PlanStepOutcome;
  /** The approval was handed to the background job (`applyProposalApproval`). */
  queued?: true;
  error?: string;
  errorCode?: TRPCError["code"];
  /** Edges of an approved graph that did not land — see ProposalExecutorResult. */
  relationsFailed?: ProposalExecutorResult["relationsFailed"];
  /** Parts the executor declined to apply, each a reviewer sentence — see ProposalExecutorResult. */
  refusals?: ProposalExecutorResult["refusals"];
  /**
   * Set only when the request ended with nothing applied because it was no
   * longer needed (`applied: "none"`, with why): counted apart from the
   * approved and the failed. `approveSession` goes on past such a step.
   */
  effect?: { applied: "none"; reason: string };
  /** A new invitation's email: did it go — see ProposalExecutorResult. */
  invitation?: ProposalExecutorResult["invitation"];
  /**
   * A capture that applied PART of itself (`success: false`): what landed,
   * each member that needs a fix with the fix to offer, and how many links
   * wait — see ProposalExecutorResult. Carried with `errorCode`
   * `PRECONDITION_FAILED` and `reasonCode` `PARTIAL_APPLY`.
   */
  partial?: ProposalExecutorResult["partial"];
  /**
   * `ENTITY_WEAK_DEDUP`: set only when this item's CONFLICT is the weak
   * same-name gate. A revision-guard CONFLICT has no reasonCode —
   * clients must not treat every CONFLICT as "changed after you opened
   * this". `REVIEW_ON_ITS_PAGE` (`BAD_REQUEST`): only the proposal's own
   * page may approve it (`proposalPageOnlyReason`); it stays pending.
   * `PARTIAL_APPLY` (`PRECONDITION_FAILED`): part of a capture landed, the
   * rest waits on the fixes `partial` names; approving again files it.
   */
  reasonCode?:
    | "ENTITY_WEAK_DEDUP"
    | "REVIEW_ON_ITS_PAGE"
    | "PARTIAL_APPLY"
    | PresenceRefusalCode;
  candidates?: Array<{ id: string; title: string | null; type: string }>;
  opRef?: string;
  identity?: ProposalExecutorResult["identity"];
  identities?: ProposalExecutorResult["identities"];
};

/**
 * One item of a many-proposal approval (`batchApprove`, `approveSession`): the
 * SAME door and checks a single `approve` runs, settled per item — a refusal
 * is that item's result, never the whole call's.
 */
async function approveOneOfMany(args: {
  ctx: Parameters<typeof applyProposalApproval>[0]["ctx"];
  userId: string;
  proposalId: string;
  expectedRevision: number | undefined;
  resolution: z.infer<typeof identityResolutionByRefInput>[string] | undefined;
  presence: z.infer<typeof presenceProofSchema> | null | undefined;
  /**
   * The batch's ONE set proof (`presenceSet`): verified before the loop, or
   * the refusal it got. Applied to this item only when the item is in the
   * signed set at the revision this call binds it to.
   */
  presenceSet?:
    | { proof: ApprovalSetProof }
    | { refusal: Error; signed: readonly string[] }
    | null;
  comment: string | undefined;
  door: string;
  /**
   * An item that acts on its own may pass when its approval is bound to the
   * revision the person saw (`expectedRevision`). Both many-proposal doors
   * set it: the session page shows each such item whole, and "Approve all"
   * takes everything (founder, 15 Dec 2026, decision d3bf0b7b).
   */
  actingBound?: boolean;
  /** Hand a large plan to the background job, as single approve does. */
  background?: boolean;
}): Promise<ApproveManyItem> {
  const { ctx, userId, proposalId } = args;
  try {
    // Approval is the human step: an agent caller (agent key or the IS
    // internal key) fails each item FORBIDDEN, before the item is read.
    refuseAgentProposalApprover(ctx);
    const proposal = await db.query.proposals.findFirst({
      where: eq(proposals.id, proposalId),
    });
    // A personal request is its person's alone: anyone else gets NOT_FOUND.
    if (proposal)
      await assertMayDecidePersonalRequest(proposal, userId, "approve");

    if (!proposal) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
    }

    // Diff-scoped approval, before ANY state transition — the same
    // ordering single `approve` uses (assert, then act), so a stale row is
    // refused rather than half-applied. Per-item: one stale proposal fails
    // its own entry and the rest of the batch proceeds, which matches this
    // door's established shape (record the failure, continue the batch).
    //
    // The guard's own `TRPCError` (code `CONFLICT`) propagates to the
    // loop's catch UNCAUGHT here on purpose: it already carries both the
    // sentence and the code, and re-wrapping it locally is exactly how a
    // second, drifting code table gets born.
    const expectedRevision = args.expectedRevision;
    if (expectedRevision !== undefined) {
      assertReviewedRevision(expectedRevision, proposal.revisionHistory);
    } else {
      // Revised by someone else: only against the revision seen (F1).
      assertRevisedProposalBound({
        status: proposal.status,
        revisionHistory: proposal.revisionHistory,
        approverUserId: userId,
      });
    }

    // PENDING or APPROVAL_FAILED are the retryable states (both surface in
    // the actionable queue). A previously-failed approval can be retried in
    // a batch just like a single Retry; every terminal state is skipped.
    //
    // `PRECONDITION_FAILED`, deliberately NOT `CONFLICT`: this row is in
    // a terminal state, which is a settled fact the client should absorb
    // — not the diff-scoped review conflict, which means the human has
    // not seen the current version and must re-read before deciding.
    // Collapsing the two would make "already approved" demand a reload it
    // does not need, and would blunt the one signal the revision binding
    // exists to send. `CONFLICT` here is the revision guard OR a weak
    // same-name create (`reasonCode: "ENTITY_WEAK_DEDUP"` on the item).
    // Clients must branch on reasonCode, not on CONFLICT alone.
    if (!isProposalUndecided(proposal.status)) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Already ${proposal.status}`,
      });
    }

    // Ownership check — SAME computation as single `approve`; a refusal is
    // this item's result.
    const { allowed: canApprove, reason: batchReason } =
      await computeCanReviewApproval({
        proposal,
        userId,
        roster: rosterReadFor(ctx),
        purpose: "approve",
        actingAgentUserId: ctx.agentUserId,
      });
    if (!canApprove) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          batchReason === "session-only" ||
          batchReason === "record-only" ||
          batchReason === "not-shown"
            ? reviewRefusalMessage(batchReason, "approve")
            : "Not authorized",
      });
    }

    // Page-only (`@synap-core/types` page-only.ts, the rule every
    // surface reads): every reason is refused here, per item, before
    // anything is applied, and left pending. One exception: a twin
    // whose verb the caller sends (`resolutions`) was chosen, so it
    // may pass.
    const resolution = args.resolution;
    // Asked for THIS person: the request itself never says it. Not checked is
    // not "no twin": this one item waits, and the sentence tells nothing.
    const placeDoubles = await placeDoublesOf(db, proposal, userId).catch(
      (err: unknown) => {
        logger.warn({ err, proposalId }, "batch approve: twin NOT checked");
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This could not be checked just now. Open it to approve it.",
          cause: { reasonCode: PAGE_ONLY_REASON_CODE },
        });
      }
    );
    const pageOnly = proposalPageOnlyReason({ ...proposal, placeDoubles });
    // An item that acts on its own may pass when bound to the revision the
    // person saw (session page, "Approve all": decision d3bf0b7b). A twin
    // still waits for the person's choice: that is input, not an approval.
    const shownWholeOnItsPage =
      args.actingBound === true &&
      pageOnlyReasonActs(pageOnly) &&
      expectedRevision !== undefined;
    if (
      pageOnly !== null &&
      !(pageOnly === "identity_choice" && resolution) &&
      !shownWholeOnItsPage
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: PAGE_ONLY_SENTENCE[pageOnly],
        cause: { reasonCode: PAGE_ONLY_REASON_CODE },
      });
    }

    // The batch's set proof (decision d3bf0b7b): an item of the signed set
    // at the bound revision rides it; a refused set refuses its items (a
    // tampered set is a different digest: never stretched to cover them).
    let setProof: ApprovalSetProof | null = null;
    if (args.presenceSet && "refusal" in args.presenceSet) {
      if (args.presenceSet.signed.includes(proposalId)) {
        throw args.presenceSet.refusal;
      }
    } else if (
      args.presenceSet &&
      setProofCovers(args.presenceSet.proof, proposalId, expectedRevision)
    ) {
      setProof = args.presenceSet.proof;
    }

    // ONE door — the SAME `applyProposalApproval` single approve runs.
    //
    // One item at a time, by the caller: executors do real writes (entity
    // creates that dedup against each other, project membership stamps,
    // workspace provisioning), so items settle in the caller's order, the
    // order N single approves would produce. A throw is caught below and
    // reported as this item's result (the shared dispatch already flipped it
    // to APPROVAL_FAILED, as single approve does); whether the next item is
    // attempted is the caller's call. Idempotency is layered: the status
    // guard above skips terminal rows, and each executor keeps its own
    // already-APPROVED short-circuit.
    const result = await applyProposalApproval({
      proposal,
      userId,
      input: {
        proposalId,
        ...(args.comment !== undefined ? { comment: args.comment } : {}),
        ...(resolution ? { identityResolution: resolution } : {}),
      },
      ctx,
      ...(args.background ? { background: true } : {}),
      presence: args.presence ?? null,
      ...(setProof ? { presenceSet: setProof } : {}),
      door: args.door,
    });
    if (result.success) {
      return {
        proposalId,
        success: true,
        ...(result.queued ? { queued: true as const } : {}),
        ...(result.relationsFailed?.length
          ? { relationsFailed: result.relationsFailed }
          : {}),
        // What the executor declined to apply — dropping it made a partial
        // application read as a clean one on the batch door.
        ...(result.refusals?.length ? { refusals: result.refusals } : {}),
        ...(result.invitation ? { invitation: result.invitation } : {}),
        ...(result.identity ? { identity: result.identity } : {}),
        ...(result.identities?.length ? { identities: result.identities } : {}),
      };
    } else if (result.partial) {
      // Part of a capture landed; the rest waits on fixes the person can
      // press. The same answer single approve gives, never a 500: a code
      // (what the background job throws for it) and its reason, `partial`.
      return {
        proposalId,
        success: false,
        errorCode: "PRECONDITION_FAILED",
        reasonCode: "PARTIAL_APPLY",
        partial: result.partial,
      };
    } else if (result.effect?.applied === "none") {
      // Nothing was applied, on purpose, and the executor says why (a request
      // whose records moved on): nothing went wrong, so it is not a failure,
      // and `effect` says it is not an approval either.
      return {
        proposalId,
        success: true,
        effect: result.effect,
        refusals: [result.effect.reason],
      };
    } else {
      // The shared door returned a falsy `success` WITHOUT throwing, so
      // there is no `TRPCError` to read a code off. This is the one
      // explicitly-chosen fallback — the same one the catch below uses —
      // and it carries no invented sentence: the door reported no reason,
      // and manufacturing one would be a claim about what happened that
      // nothing verified.
      return {
        proposalId,
        success: false,
        errorCode: "INTERNAL_SERVER_ERROR",
      };
    }
  } catch (error) {
    // THE single derivation site. Every refusal above throws a real
    // `TRPCError`, so its own `.code` is what lands on the wire — no
    // branch→code lookup table exists to drift from the messages.
    // A non-TRPCError throw (a bug, a driver error) has no code of its
    // own: it falls back to INTERNAL_SERVER_ERROR, the honest reading of
    // "this was not a governance refusal".
    return {
      proposalId,
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
      errorCode:
        error instanceof TRPCError ? error.code : "INTERNAL_SERVER_ERROR",
      ...weakDedupFailureFields(error),
      ...pageOnlyFailureFields(error),
    };
  }
}

export const proposalsRouter = router({
  /**
   * List proposals (Inbox)
   * Can be filtered by workspace, targetType, or specific targetId
   */
  list: protectedProcedure
    .input(
      paginatedInput.extend({
        /**
         * Workspace filter — three-state:
         *   - `string`     → only proposals for that workspace
         *   - `null`       → only pod-wide proposals (workspaceId IS NULL)
         *                    used by the Pod Admin Overview which previously
         *                    fetched all proposals and filtered client-side
         *   - `undefined`  → no filter (every workspace + pod-wide)
         */
        workspaceId: z.string().nullish(),
        targetType: z.enum(LIST_TARGET_TYPES).optional(),
        targetId: z.string().optional(),
        /**
         * Every proposal ABOUT this object: those targeting it PLUS the one
         * that created it (its `source_proposal_id`), which a composite or a
         * body-document create files under another target id. Use this for
         * an object's Lineage "Decided by" — see
         * `services/proposals/object-subject.ts`.
         */
        subject: z
          .object({
            kind: z.enum(PROPOSAL_SUBJECT_KINDS),
            id: z.string().uuid(),
          })
          .optional(),
        /**
         * Resolve a bounded notification batch through the normal list path.
         * This remains a filter only: workspace/user visibility predicates are
         * still applied below before any proposal can be returned.
         */
        proposalIds: proposalIdsFilterSchema.optional(),
        /** Filter to proposals originating from a specific chat thread */
        threadId: z.string().uuid().optional(),
        /** Filter to proposals linked to a specific focus session via correlationId */
        correlationId: z.string().optional(),
        /** Filter to proposals linked to a specific focus session via session_id FK */
        sessionId: z.string().uuid().optional(),
        /**
         * Filter to proposals belonging to a PROJECT (`proposals.project_id`).
         *
         * A pure filter on an existing, indexed column
         * (`proposals_project_id_idx`) — the same column `activity.summary`
         * already groups by to produce per-project attention counts. It exists
         * so a project surface can show the REAL pending proposals rather than
         * only a number: a count tells you something is waiting, an object lets
         * you go and decide it.
         *
         * Adds no reach — every visibility predicate below still applies.
         */
        projectId: z.string().uuid().optional(),
        /**
         * Only proposals ON the things of this kind or role — targeting one,
         * creating one / attaching the role, or filed in a session on one
         * (`proposalOnThingsWhere`). An intent surface's "Needs you". An
         * unknown slug is NOT_FOUND, never an empty queue.
         */
        profileSlug: z.string().min(1).optional(),
        /** Filter to proposals created by a specific agent */
        agentUserId: z.string().optional(),
        /** When true, only return proposals where agentUserId is not null */
        agentOnly: z.boolean().optional(),
        /**
         * Leave out session BOOKKEEPING receipts — an agent keeping its own
         * session record current (`isSessionBookkeeping`), which is never work
         * done for the person. Filtered in SQL, so a page is never a full page
         * of receipts a notice surface then throws away. A PENDING session
         * create is a decision and is always kept.
         */
        excludeBookkeeping: z.boolean().optional(),
        /**
         * Leave out proposals filed under an undecided agent DRAFT session,
         * as `groups` does for the needs-you count
         * (`notUnderTriagePendingSessionWhere`, the one triage rule): a queue
         * that lists or approves everything waiting must not reach into a
         * draft nobody accepted. In SQL, so drafts never fill the page.
         */
        excludeDraftSessions: z.boolean().optional(),
        /**
         * Filter to proposals produced by a specific automation's runs.
         * Resolved through `automation_step_runs`/`automation_runs`
         * (`proposals.stepRunId` → `runId` → `automationId`) — `proposals`
         * carries no `automationId` column of its own.
         */
        automationId: z.string().uuid().optional(),
        /**
         * Stamp each PENDING item with THE needs-you rule's class
         * (`needsYouClass`, decision E6) — the SAME `classifyPendingProposals`
         * call `groups` makes, so a page of proposals and the Inbox's clusters
         * fold one proposal the same way. Absent ⇒ no class (the review queue:
         * every pending proposal is its to decide).
         */
        classifyNeedsYou: z.boolean().optional(),
        /**
         * `validated` = approved ∪ auto_approved (the applied set, kept for its
         * existing readers). `auto_approved` = ONLY the writes that executed
         * without anyone deciding them — the "notice" tier of
         * `resolveProposalAttention` (`@synap-core/types/proposals/attention`).
         */
        status: z
          .enum([
            "pending",
            "validated",
            "auto_approved",
            "rejected",
            "reverted",
            "all",
          ])
          .default("pending"),
        /** Cursor-based pagination: ISO timestamp of the last item's createdAt */
        cursor: z.string().optional(),
        /**
         * Only proposals of this REVIEW PACKAGE — the decision they ask
         * (`reviewPackageOf`, founder B-1). Decided per row (a create's kind,
         * a held-writes pack's writes), so it filters a bounded scan of the
         * newest {@link PACKAGE_SCAN_LIMIT} matching rows; `nextCursor` goes on
         * past a scan that filled no page. Every row also carries `package`.
         */
        package: z.enum(REVIEW_PACKAGES).optional(),
        /**
         * `lean` (default): a proposal past the list bound leaves out its
         * stored operations and its review graph's links, marked
         * (`listDetail: "lean"`, `listOmitted`): its review reads it whole
         * through `get` (`services/proposals/list-lean.ts`). `full`: every
         * row whole. `summary`: the lean row, and also without any text past
         * `LIST_SUMMARY_TEXT_MAX` (a document body, a surface's page, a
         * skill's text), each named in `listOmitted.texts`: for a reader
         * that draws only a row's heading (pod admin's Requests page).
         */
        detail: z.enum(["lean", "full", "summary"]).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      // Shared with `groups` — see scope-conditions.ts. The two doors must
      // never disagree on which rows a given scope admits.
      const conditions = buildProposalScopeConditions(
        {
          ...input,
          onThings: input.profileSlug
            ? await resolveThingsLens(input.profileSlug)
            : undefined,
        },
        requireUserId(ctx.userId)
      );

      if (input.targetId) {
        conditions.push(eq(proposals.targetId, input.targetId));
      }

      if (input.subject) {
        conditions.push(await proposalSubjectCondition(input.subject));
      }

      if (input.proposalIds && input.proposalIds.length > 0) {
        conditions.push(proposalIdsWhere(input.proposalIds));
      }

      if (input.excludeBookkeeping) {
        conditions.push(notSessionBookkeepingWhere());
      }

      if (input.excludeDraftSessions) {
        conditions.push(notUnderTriagePendingSessionWhere(proposals.sessionId));
      }

      /** Filter to proposals with a specific correlationId (used to link back to focus sessions) */
      if (input.correlationId) {
        conditions.push(eq(proposals.correlationId, input.correlationId));
      }

      if (input.automationId) {
        const stepRunIds = await resolveAutomationStepRunIds(
          input.automationId
        );
        conditions.push(inArray(proposals.stepRunId, stepRunIds));
      }

      if (input.status === "pending") {
        // "Pending" = the actionable queue. APPROVAL_FAILED belongs here: the
        // user clicked Approve but execution failed, so the proposal is still
        // UNRESOLVED and needs their attention (retry or dismiss). Hiding it
        // (as a plain PENDING-only filter would) is exactly the zombie the user
        // can't see. Terminal states (approved/rejected/reverted/withdrawn) are
        // excluded as before.
        conditions.push(
          inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES])
        );
      } else if (input.status === "validated") {
        // "Approved" tab = applied proposals: BOTH human-approved AND
        // auto-approved (both are revertable, and the board's count folds
        // them together). Auto-approved AI mutations are the primary revert
        // target, so they must surface here, not only under "All".
        conditions.push(
          inArray(proposals.status, [
            ProposalStatus.APPROVED,
            ProposalStatus.AUTO_APPROVED,
          ])
        );
      } else if (input.status === "auto_approved") {
        // Unseen writes only. `validated` mixes in the person's OWN approvals,
        // which belong to history, not to "what agents did on your behalf".
        conditions.push(eq(proposals.status, ProposalStatus.AUTO_APPROVED));
      } else if (input.status === "rejected") {
        conditions.push(eq(proposals.status, ProposalStatus.REJECTED));
      } else if (input.status === "reverted") {
        // REVERTED only. `validated` folds approved + auto_approved because a
        // revert is available from both, but once a proposal HAS been reverted
        // it is no longer "applied" and a history surface needs to say so — it
        // was reachable only through `all`, mixed in with everything else.
        conditions.push(eq(proposals.status, ProposalStatus.REVERTED));
      }

      // NOTE: proposals no longer carry a functional expiry (C2 lifecycle-hygiene
      // fix) — `expiresAt` is never set on new rows and is not filtered on here,
      // so a proposal never silently vanishes from this list while still being
      // counted elsewhere (e.g. `synap_orient`'s pending-review summary).

      // Verify user has editor+ access to the workspace
      if (input.workspaceId) {
        await assertProposalWorkspaceRead(
          input.workspaceId,
          requireUserId(ctx.userId)
        );
      }

      // An explicitly empty batch is a valid no-results filter, rather than an
      // unbounded list request. This intentionally happens AFTER the concrete
      // workspace authorization check above, so it cannot turn an unauthorized
      // workspace probe into a successful response.
      if (input.proposalIds?.length === 0) {
        const { items, pagination } = buildPaginatedResponse([], input);
        return {
          items,
          pagination: { ...pagination, nextCursor: undefined },
          /** @deprecated Use `items` instead */
          proposals: items,
        };
      }

      // Cursor-based pagination: when cursor is provided, add a createdAt < cursor
      // condition and ignore offset.
      if (input.cursor) {
        conditions.push(lt(proposals.createdAt, new Date(input.cursor)));
      }

      // A package filter scans, then pages over the matches (see `package`).
      let scanCursor: string | undefined;
      let pageRows: Array<typeof proposals.$inferSelect>;
      if (input.package) {
        const scanned = await db.query.proposals.findMany({
          where: conditions.length > 0 ? and(...conditions) : undefined,
          orderBy: [desc(proposals.createdAt), desc(proposals.id)],
          limit: PACKAGE_SCAN_LIMIT,
        });
        const start = input.cursor ? 0 : input.offset;
        pageRows = scanned
          .filter((r) => reviewPackageOfRow(r) === input.package)
          .slice(start, start + input.limit + 1);
        // The scan stopped at its cap before the page filled: there may be
        // more past it, so the page says so and the cursor resumes there.
        if (
          scanned.length >= PACKAGE_SCAN_LIMIT &&
          pageRows.length <= input.limit
        )
          scanCursor = scanned[scanned.length - 1]!.createdAt.toISOString();
      } else {
        pageRows = await db.query.proposals.findMany({
          where: conditions.length > 0 ? and(...conditions) : undefined,
          orderBy: [desc(proposals.createdAt), desc(proposals.id)],
          limit: input.limit + 1,
          offset: input.cursor ? 0 : input.offset,
        });
      }

      // SUBJECT ⇒ the CREATING proposal is PINNED on the first page, whatever
      // the limit: newest-first paging otherwise drops the one row Lineage's
      // "Decided by" exists to show once the object has had `limit` edits.
      // Same derivation as the Landed row (`findCreatingProposalId`), fetched
      // through the SAME conditions — so the pin adds no reach, and a
      // `status` filter that excludes it still excludes it.
      const pinnedId =
        input.subject && !input.cursor && !input.offset
          ? await findCreatingProposalId(
              db,
              input.subject,
              requireUserId(ctx.userId)
            )
          : null;
      const pinned =
        pinnedId && !pageRows.some((r) => r.id === pinnedId)
          ? await db.query.proposals.findFirst({
              where: and(...conditions, eq(proposals.id, pinnedId)),
            })
          : undefined;
      const rows = pinned ? [...pageRows, pinned] : pageRows;

      // Enrich each proposal with a pre-formed `request` object and resolved
      // display metadata. Eve/Studio can render useful labels without leaking
      // raw UUIDs into the main review surface.
      const reviewerId = requireUserId(ctx.userId);
      const enriched = await enrichProposalsForDisplay(rows, reviewerId, {
        roster: rosterReadFor(ctx),
      });

      // Page over the PAGE rows only; the pin rides after them, outside the
      // limit, so it can never push a real row off the page or be sliced away.
      const pinnedEnriched = pinned
        ? enriched.filter((e) => e.id === pinned.id)
        : [];
      const { items: pageItems, pagination } = buildPaginatedResponse(
        pinned ? enriched.filter((e) => e.id !== pinned.id) : enriched,
        input
      );
      const items = [...pageItems, ...pinnedEnriched];

      // viewerCanReview — per proposal, "may this viewer APPROVE this row?",
      // decided by the SHARED ladder (`computeCanReviewApprovalFromFacts`) that
      // `approve` / `batchApprove` / `revert` / `revise` also reach, so the
      // Approve button shows iff the mutation would succeed. This block USED to
      // inline its own copy of the rungs, which meant it never applied the
      // agent-class floor and could promise an approval the mutation refuses.
      //
      // ONE boolean, and it is the APPROVE bar — that is the button it gates,
      // and approve is the strictly narrower of the two purposes (approve's
      // grants ⊆ reject's). An agent principal therefore now sees `false` here
      // even for a reject it could still perform; surfacing the looser reject
      // bar would need a SECOND field, not a looser single flag.
      //
      // The merge fixes the "iff" in BOTH directions. Too PERMISSIVE before:
      // pod-wide rows were `!hasWorkspace ? true`, an unconditional review
      // affordance for every authenticated pod user on someone else's proposal.
      // Too RESTRICTIVE before: the agent-owner rung was never resolved, so the
      // human who owns the acting agent — whom the mutation admits — saw no
      // Approve button at all, with no error to explain it.
      //
      // Query budget is fixed per request, NOT per row — see
      // `resolveBatchedReviewAuthorityFacts`: the two batched queries this block
      // already did (workspace settings + memberships, `inArray` over the page's
      // distinct workspaces), plus one `users` select for the viewer's agent
      // class, plus one `inArray` over the page's distinct `agentUserId`s, plus
      // `isPodAdmin` only when the page carries a pod-wide row.
      //
      // The helper also carries the SESSION rung (founder decision 2026-09-27):
      // a row about a session the viewer may not read is `false` with reason
      // `session-only`, so browser and relay hide the verdict.
      const reviewVerdicts = await resolveViewerReviewVerdicts({
        userId: reviewerId,
        roster: rosterReadFor(ctx),
        actingAgentUserId: ctx.agentUserId,
        rows,
      });
      // revertable — per proposal, "is this proposal's effect undoable?" —
      // computed by `revertableForRow` from the SAME planner the revert mutation
      // uses (:1903), so the UI never hand-mirrors the backend's revert logic
      // (SSOT). Purely a function of the proposal's own stored data — no extra
      // DB round-trip. For a LIVE row (pending / approval_failed) it means
      // "would revert succeed once applied": the answer a reviewer needs before
      // deciding. See `revertableForRow` for the status matrix.
      const revertableById = new Map<string, boolean>();
      for (const r of rows) {
        revertableById.set(
          r.id,
          revertableForRow({
            status: r.status,
            targetType: r.targetType,
            targetId: r.targetId,
            proposalType: r.proposalType,
            data: r.data,
          })
        );
      }
      // THE needs-you rule per pending row (decision E6): the groups door's
      // own call, on the UNREDACTED rows (the waits read floors sessions).
      const needsYouClasses = input.classifyNeedsYou
        ? await classifyPendingProposals(rows, {
            userId: reviewerId,
            roster: rosterReadFor(ctx),
          })
        : null;
      const itemsWithPermission = items.map((full) => {
        // A list row leaves out what grows without bound (lean by default).
        const it = leanListRow(full, {
          whole: input.detail === "full",
          texts: input.detail === "summary",
        });
        const verdict = reviewVerdicts.get(it.id);
        const viewerCanReview = verdict?.viewerCanReview ?? false;
        const viewerCanReviewReason =
          verdict?.viewerCanReviewReason ?? "not-authorized";
        const viewerCanRefuse = verdict?.viewerCanRefuse ?? false;
        const revertable = revertableById.get(it.id) ?? false;
        const needsYouClass = needsYouClasses?.get(it.id);
        return {
          ...it,
          viewerCanReview,
          viewerCanReviewReason,
          // Only when it is on offer: absent means no, so a client that
          // predates the field still types against this read.
          ...(viewerCanRefuse ? { viewerCanRefuse: true as const } : {}),
          revertable,
          // Read on the whole row: a package can be decided by its writes.
          package: reviewPackageOfRow(full),
          ...(needsYouClass ? { needsYouClass } : {}),
        };
      });

      const nextCursor = scanCursor
        ? (itemsWithPermission.at(-1)?.createdAt.toISOString() ?? scanCursor)
        : pagination.hasMore && itemsWithPermission.length > 0
          ? itemsWithPermission[
              itemsWithPermission.length - 1
            ]!.createdAt.toISOString()
          : undefined;

      return {
        items: itemsWithPermission,
        pagination: {
          ...pagination,
          hasMore: pagination.hasMore || scanCursor !== undefined,
          nextCursor,
        },
        /** @deprecated Use `items` instead */
        proposals: itemsWithPermission,
      };
    }),

  /**
   * Pending proposals collapsed to ONE cluster card per FINGERPRINT — the
   * redesigned inbox centerpiece. A fingerprint = proposalType × targetType × a
   * normalized target-signature (see `computeProposalFingerprint`): identical
   * "update entity X" repeats, or repeated "create company Y" attempts, fold
   * into a single reviewable group with a count + sample + distinct sources.
   *
   * Access: reuses the EXACT scoping `list` uses — `userVisibleWhere` for the
   * user floor + the same workspaceId three-state + optional agentUserId filter,
   * and the same editor+ gate when a concrete workspace is named. No new access
   * logic: a cluster never counts a proposal the caller can't already see in
   * `list`. Grouping defaults to the PENDING actionable queue (PENDING +
   * APPROVAL_FAILED), the same set `list`'s default `status: "pending"` returns.
   *
   * `status: "rejected"` is the same clustering over REJECTED rows instead —
   * the governance "rejection patterns" panel's read. That lens is always
   * agent-authored (mirrors how `agent-scorecard.ts`'s `allAgentsScorecard`
   * excludes humans via `isNotNull(agentUserId)`): a human's own rejected
   * drafts aren't a "pattern" an agent needs to learn from, so it is forced
   * regardless of the `agentOnly` input.
   */
  groups: protectedProcedure
    .input(
      z.object({
        /** Same three-state as `list`: string = that workspace, null = pod-wide
         *  only, undefined = the full user floor. */
        workspaceId: z.string().nullish(),
        /** Only proposals authored by this agent. */
        agentUserId: z.string().optional(),
        /** Only agent-authored proposals (agentUserId not null). */
        agentOnly: z.boolean().optional(),
        /** Same scope filters `list` exposes, so a container package can show
         *  a pending/decided COUNT for the same scope its rows come from. */
        targetType: z.enum(LIST_TARGET_TYPES).optional(),
        threadId: z.string().uuid().optional(),
        sessionId: z.string().uuid().optional(),
        projectId: z.string().uuid().optional(),
        /** Only proposals filed in this track's sessions — see scope-conditions.ts. */
        trackId: z.string().uuid().optional(),
        /**
         * Only proposals ON the things of this kind or role — targeting one,
         * creating one / attaching the role, or filed in a session on one
         * (`proposalOnThingsWhere`). An intent surface's "Needs you". An
         * unknown slug is NOT_FOUND, never an empty queue.
         */
        profileSlug: z.string().min(1).optional(),
        /** Same automationId → stepRunId walk as `list` — see scope-conditions.ts. */
        automationId: z.string().uuid().optional(),
        /** Which queue to cluster: the actionable pending queue (default), or
         *  the terminal rejected queue for the rejection-patterns panel. */
        status: z.enum(["pending", "rejected"]).default("pending"),
        /** Max clusters returned (newest-active first). */
        limit: z.number().min(1).max(100).optional(),
        /** Max proposals scanned before grouping — guards a huge inbox. */
        scanLimit: z.number().min(1).max(2000).optional(),
        /**
         * Leave out proposals filed under an undecided agent DRAFT session
         * (`notUnderTriagePendingSessionWhere`, the one triage rule). The
         * needs-you count and tray pass it: a draft never counts as needs-you.
         * In SQL, so drafts cannot eat the scan.
         */
        excludeDraftSessions: z.boolean().optional(),
        /**
         * One cluster per (shape, SESSION) — see `collapseProposalsToClusters`.
         * The needs-you union passes it so every session's decisions sit in
         * that session's block; `distinct` then counts the parts.
         */
        splitBySession: z.boolean().optional(),
        /**
         * Only clusters of this REVIEW PACKAGE — the decision they ask
         * (`reviewPackageOf`, founder B-1). A cluster's package is its
         * highest-stakes member's, decided in the collapse; `distinct` counts
         * the clusters of that package.
         */
        package: z.enum(REVIEW_PACKAGES).optional(),
        /**
         * Class every pending member by THE needs-you rule
         * (`classifyPendingProposal`, decision E6): only a proposal something
         * waits on stays in the headline; the rest are Review later or
         * Changes to review (`reviewLater` on the cluster, `needsYouClass`
         * names which). The needs-you union passes it; the review queue does
         * not (every pending proposal is its to decide).
         */
        classifyNeedsYou: z.boolean().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const userId = requireUserId(ctx.userId);
      const limit = ctx.wholeList ? WHOLE_LIST_MAX : (input.limit ?? 50);
      const scanLimit = ctx.wholeList
        ? WHOLE_LIST_MAX
        : (input.scanLimit ?? 1000);

      // Shared with `list` — see scope-conditions.ts. The two doors must never
      // disagree on which rows a given scope admits.
      const conditions = buildProposalScopeConditions(
        {
          ...input,
          onThings: input.profileSlug
            ? await resolveThingsLens(input.profileSlug)
            : undefined,
        },
        userId
      );
      if (input.automationId) {
        const stepRunIds = await resolveAutomationStepRunIds(
          input.automationId
        );
        conditions.push(inArray(proposals.stepRunId, stepRunIds));
      }
      if (input.status === "rejected") {
        conditions.push(eq(proposals.status, ProposalStatus.REJECTED));
        // Forced agent-only for the rejection-patterns lens — see the doc
        // comment above. Redundant (harmless) if `agentOnly` was already set.
        conditions.push(isNotNull(proposals.agentUserId));
      } else {
        // The actionable pending queue — identical membership to `list`'s
        // `status: "pending"` branch (PENDING keeps a user's Approve intent
        // visible even when execution later failed).
        conditions.push(
          inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES])
        );
      }
      // NOTE: no expiry filter — see the matching note in `list` (C2 fix).
      if (input.excludeDraftSessions) {
        conditions.push(notUnderTriagePendingSessionWhere(proposals.sessionId));
      }

      // Same editor+ gate as `list` when a concrete workspace is named.
      if (input.workspaceId) {
        await assertProposalWorkspaceRead(input.workspaceId, userId);
      }

      const read = (after: string | null, order: SQL, size: number) =>
        db
          .select({
            id: proposals.id,
            status: proposals.status,
            proposalType: proposals.proposalType,
            targetType: proposals.targetType,
            targetId: proposals.targetId,
            data: proposals.data,
            agentUserId: proposals.agentUserId,
            // The key that filed it names the computer (B7) — "on MacBook".
            apiKeyId: proposals.apiKeyId,
            sessionId: proposals.sessionId,
            stepRunId: proposals.stepRunId,
            workspaceId: proposals.workspaceId,
            subjectUserId: proposals.subjectUserId,
            createdBy: proposals.createdBy,
            createdAt: proposals.createdAt,
            // The escalation cause. NOT type-determined — an `entity/update` that
            // reached review only because rung 2.55 flagged its instruction as
            // untrusted-origin fingerprints identically to a routine one, so
            // without this column a cluster cannot warn that it contains an item
            // the injection floor exists to surface.
            governanceReason: proposals.governanceReason,
            // Review later: THE count predicate, in SQL — the same
            // clause orient's `pendingReview` reads. Pending queue only: a
            // rejected proposal has no fate.
            reviewLater:
              input.status === "pending"
                ? reviewLaterProposalWhere(new Date())
                : drizzleSql<boolean>`false`,
          })
          .from(proposals)
          .where(
            and(...conditions, after ? gt(proposals.id, after) : undefined)
          )
          .orderBy(order)
          .limit(size);
      const rows = ctx.wholeList
        ? (
            await allById((after, size) => read(after, asc(proposals.id), size))
          ).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        : await read(null, desc(proposals.createdAt), scanLimit);

      // Resolve provenance labels ONCE, batched, so the pure collapse stays
      // DB-free: stepRunId → automationId (the workflow-attribution chain) and
      // agentUserId → display name (same precedence the review UI uses). Each
      // read below needs only `rows`, so they run together; any one failing
      // fails the read, as before.
      const stepRunIds = [
        ...new Set(
          rows.map((r) => r.stepRunId).filter((x): x is string => Boolean(x))
        ),
      ];
      const agentIds = [
        ...new Set(
          rows.map((r) => r.agentUserId).filter((x): x is string => Boolean(x))
        ),
      ];
      const [
        automationByStepRun,
        keyComputers,
        agents,
        readableRows,
        needsYouClasses,
      ] = await Promise.all([
        stepRunIds.length > 0
          ? db
              .select({
                stepRunId: automationStepRuns.id,
                automationId: automationRuns.automationId,
              })
              .from(automationStepRuns)
              .innerJoin(
                automationRuns,
                eq(automationRuns.id, automationStepRuns.runId)
              )
              .where(inArray(automationStepRuns.id, stepRunIds))
              .then(
                (arows) =>
                  new Map(arows.map((a) => [a.stepRunId, a.automationId]))
              )
          : Promise.resolve(new Map<string, string>()),
        loadKeyComputerNames(rows.map((r) => r.apiKeyId)),
        agentIds.length > 0
          ? (async () => {
              const urows = await db
                .select({
                  id: users.id,
                  name: users.name,
                  email: users.email,
                  userType: users.userType,
                  agentMetadata: users.agentMetadata,
                  hostUserId: users.hostUserId,
                })
                .from(users)
                .where(inArray(users.id, agentIds));
              const hostNames = await loadMachineNames(
                urows
                  .map((u) => u.hostUserId)
                  .filter((id): id is string => typeof id === "string")
              );
              return { urows, hostNames };
            })()
          : Promise.resolve(null),
        // A cluster's label is read off `data` — withhold session content the
        // viewer may not read (decision D1) before it is fingerprinted/labelled.
        redactUnreadableSessionTargets(rows, {
          userId,
          roster: rosterReadFor(ctx),
        }),
        // THE needs-you rule, per pending member (decision E6). Read on the
        // UNREDACTED rows: the waits read applies the session floor itself.
        input.classifyNeedsYou && input.status === "pending"
          ? classifyPendingProposals(
              rows,
              { userId, roster: rosterReadFor(ctx) },
              undefined,
              // The needs-you read's one open-PR read, when it calls here.
              ctx.openPrRead ? { openPrRead: ctx.openPrRead } : {}
            )
          : Promise.resolve(null),
      ]);
      // Labelled per (agent, key): one agent user serves every computer it is
      // connected from, and the filing key names which one (B7).
      const agentRowById = new Map<
        string,
        Parameters<typeof actorDisplayName>[0]
      >(agents ? agents.urows.map((u) => [u.id, u]) : []);
      const agentHostNames: Parameters<typeof actorDisplayName>[1] = agents
        ? agents.hostNames
        : new Map();
      const agentLabelOf = (r: {
        agentUserId: string | null;
        apiKeyId: string | null;
      }): string | null => {
        const u = r.agentUserId ? agentRowById.get(r.agentUserId) : undefined;
        if (!u) return null;
        return (
          actorDisplayName(
            u,
            agentHostNames,
            r.apiKeyId ? keyComputers.get(r.apiKeyId) : undefined
          ) ?? null
        );
      };

      // The target's name and kind, for the title (an update or a run stores
      // none in its payload). A failed read fails the read, never a bare title.
      const clusterTargets = await readClusterTargets(readableRows, userId);
      const clusterRows: ClusterInputRow[] = readableRows.map((r) => {
        const needsYouClass = needsYouClasses?.get(r.id) ?? null;
        return {
          id: r.id,
          proposalType: r.proposalType,
          targetType: r.targetType,
          targetId: r.targetId,
          data: r.data,
          createdAt: r.createdAt,
          workspaceId: r.workspaceId ?? null,
          agentLabel: agentLabelOf(r),
          // What the title reader reads beyond the payload (a capture's
          // records): the row's title, never its fingerprint.
          review: proposalTitleReview(r),
          resolvedTarget: clusterTargets.get(r.id) ?? null,
          agentUserId: r.agentUserId ?? null,
          sessionId: r.sessionId ?? null,
          automationId: r.stepRunId
            ? (automationByStepRun.get(r.stepRunId) ?? null)
            : null,
          governanceReason: r.governanceReason ?? null,
          // Classified ⇒ out of the headline is the rule's answer, not the
          // durable-work clock alone.
          reviewLater: needsYouClass
            ? !isNeedsYou({ needsYouClass })
            : r.reviewLater === true,
          needsYouClass,
        };
      });

      let clusters = collapseProposalsToClusters(clusterRows, {
        splitBySession: input.splitBySession === true,
      });

      // Rejection-patterns lens only: drop clusters the pod has actively MUTED
      // ("Mark expected"). The mute is keyed on the SAME canonical fingerprint
      // these clusters carry, so a muted shape stops surfacing here. Pod-wide
      // (no workspace) — mirrors the rejected-clusters read's own pod-wide lens.
      if (input.status === "rejected") {
        const activeMutes = await db
          .select({ fingerprint: proposalClusterMutes.fingerprint })
          .from(proposalClusterMutes)
          .where(isNull(proposalClusterMutes.revokedAt));
        if (activeMutes.length > 0) {
          const muted = new Set(activeMutes.map((m) => m.fingerprint));
          clusters = clusters.filter((c) => !muted.has(c.fingerprint));
        }
      }

      if (input.package) {
        clusters = clusters.filter((c) => c.package === input.package);
      }

      const groups = clusters.slice(0, limit);
      // `groups.length` is a page size (`limit`), and the flat list runs no
      // COUNT — so the distinct count and the row total are only knowable here.
      // `scanTruncated` is the load-bearing one: at the cap both become floors.
      return {
        groups,
        /** Distinct fingerprints BEFORE the `limit` slice. */
        distinct: clusters.length,
        /**
         * Of `distinct`, the clusters in Review later — out of the needs-you
         * headline (`countNeedsYou().decisions`). Before the slice too: they
         * are the oldest, so the slice drops them first.
         */
        reviewLater: clusters.filter((c) => c.reviewLater).length,
        /**
         * Of `reviewLater`, by the rule's fold (`classifyNeedsYou` only):
         * Working, Review later, Changes to review. Before the slice too.
         */
        folds: clusterFoldCounts(clusters),
        /** Pending rows actually scanned — the row total while not truncated. */
        scanned: rows.length,
        /** The scan hit `scanLimit`: `distinct`/`scanned` are FLOORS, not totals. */
        scanTruncated: rows.length >= scanLimit,
      };
    }),

  /**
   * Approval PATTERNS — "which event shape has repeatedly led to a proposal you
   * approved?". The read behind the Activity plane's patterns band, and the same
   * evidence a future promoter would cite before proposing a standing
   * automation.
   *
   * SIBLING OF, NOT A VARIANT OF, `groups`. Both aggregate proposals and both
   * reuse this file's user floor, but they answer different questions on
   * different keys and must not be merged: `groups` collapses the PENDING queue
   * by structural FINGERPRINT (object identity — "these are the same row, review
   * once"), while this keys on the ACTION MOTIF crossed with the triggering
   * EVENT ("this WHEN keeps leading to this WHAT"). `groups` has no event axis at
   * all; folding the two would force the fingerprint's object identity into a
   * question that is explicitly about shapes recurring ACROSS objects.
   *
   * Always returns its `funnel` alongside the patterns. An empty `patterns` list
   * is ambiguous on its own — `decidedTotal` vs `producedByAutomation` is what
   * tells a reader "nothing repeated often enough" from "almost nothing here was
   * produced by an automation at all", and today the honest answer is the second.
   * See the module doc-comment for why each floor is where it is.
   */
  approvalPatterns: protectedProcedure
    .input(
      z
        .object({
          /** Max decided proposals scanned before grouping. */
          scanLimit: z.number().min(1).max(2000).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      return scanApprovalPatterns({ userId, scanLimit: input?.scanLimit });
    }),

  /**
   * Durably MUTE a rejection SHAPE-cluster ("Mark expected") — the persistent
   * form of the calibration inbox's previously session-only mute. `fingerprint`
   * is the SAME canonical value `groups({ status: 'rejected' })` returns, so a
   * mute matches a cluster exactly and stops it surfacing there.
   *
   * POD-SCOPED (no workspace), so a pod admin's: it stops surfacing for
   * everybody. A rejection shape is pod-wide, like the
   * duplicate-cluster recommender. Idempotent: re-muting an already-active
   * fingerprint is a no-op (ON CONFLICT DO NOTHING against the partial unique
   * index). Mirrors the governance-rules door style.
   */
  muteRejectionCluster: podAdminProcedure
    .input(z.object({ fingerprint: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      await db
        .insert(proposalClusterMutes)
        .values({ fingerprint: input.fingerprint, createdBy: userId })
        // Already-active mute for this fingerprint → no-op (the partial unique
        // index `WHERE revoked_at IS NULL` is the conflict target).
        .onConflictDoNothing({
          target: proposalClusterMutes.fingerprint,
          where: isNull(proposalClusterMutes.revokedAt),
        });
      return { success: true };
    }),

  /**
   * Soft-UNMUTE a rejection cluster — revoke the active mute so the cluster
   * resurfaces in the rejected-clusters read. Stamps `revoked_at` (never
   * deletes), keeping the audit trail. No-op if nothing is actively muted.
   */
  unmuteRejectionCluster: podAdminProcedure
    .input(z.object({ fingerprint: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      requireUserId(ctx.userId);
      await db
        .update(proposalClusterMutes)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(proposalClusterMutes.fingerprint, input.fingerprint),
            isNull(proposalClusterMutes.revokedAt)
          )
        );
      return { success: true };
    }),

  /**
   * List the pod's ACTIVE rejection-cluster mutes (pod-wide). Complements the
   * `groups({ status: 'rejected' })` filter — lets a surface show which shapes
   * are currently muted and offer an unmute.
   */
  listRejectionMutes: protectedProcedure.query(async ({ ctx }) => {
    requireUserId(ctx.userId);
    const rows = await db
      .select({
        fingerprint: proposalClusterMutes.fingerprint,
        createdBy: proposalClusterMutes.createdBy,
        createdAt: proposalClusterMutes.createdAt,
      })
      .from(proposalClusterMutes)
      .where(isNull(proposalClusterMutes.revokedAt))
      .orderBy(desc(proposalClusterMutes.createdAt));
    return { mutes: rows };
  }),

  /**
   * "Later" on a request (founder decision G3): set one pending request aside
   * for the CALLER until `until` (at most 30 days ahead). Governance is
   * untouched and nobody else's count changes; for the caller the request is
   * Review later until then (`classifyPendingProposals`). A second call moves
   * the time. The choices a surface offers: `requestLaterUntil`
   * (`@synap-core/types/proposals`).
   */
  later: protectedProcedure
    .input(z.object({ proposalId: z.string().uuid(), until: z.coerce.date() }))
    .mutation(async ({ ctx, input }) =>
      setRequestLater({
        proposalId: input.proposalId,
        userId: requireUserId(ctx.userId),
        until: input.until,
      })
    ),

  /** Take back the caller's "Later" on a request (the receipt's Undo). */
  clearLater: protectedProcedure
    .input(z.object({ proposalId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) =>
      clearRequestLater({
        proposalId: input.proposalId,
        userId: requireUserId(ctx.userId),
      })
    ),

  /**
   * "Ask AI to resolve this" — the ONE server door behind the affordance both
   * Relay and the workbench offer on a failed (or merely confusing) proposal.
   *
   * Opens the proposal-bound thread, posts the user's ask, and starts the agent
   * turn through `triggerAutoRespond`. It does NOT revise, retry or repair the
   * proposal: a fix, if one exists, arrives as a NEW proposal the user reviews.
   * Returns the channel so the client can deep-link straight into the chat.
   *
   * Authorization, idempotency and the one-door rule all live in the leaf
   * (`proposals/ask-ai.ts`) so the REST/MCP doors can reuse it verbatim.
   */
  askAi: protectedProcedure
    .input(
      z.object({
        proposalId: z.string().uuid(),
        /** The caller's active workspace — used only if the proposal has none. */
        workspaceId: z.string().nullish(),
        /** An optional extra sentence from the user. */
        note: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const userId = requireUserId(ctx.userId);
      return await askAiAboutProposal({
        proposalId: input.proposalId,
        userId,
        fallbackWorkspaceId: input.workspaceId ?? null,
        note: input.note,
      });
    }),

  /**
   * Fetch a single proposal by ID.
   *
   * Used by the Studio's /proposals/:id detail page — the destination of the
   * `reviewUrl` returned on every `"status": "proposed"` response. Enforces
   * the same workspace-access check as `list` (editor or higher).
   */
  get: protectedProcedure
    .input(z.object({ proposalId: z.string() }))
    .query(async ({ input, ctx }) => {
      const userId = requireUserId(ctx.userId);

      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });

      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }

      // Visibility gate — the SSOT shared with `source`, the channel-bind
      // chokepoint, and the AI-hydration path (workspace member editor+ / the
      // proposer for a pod-wide proposal).
      await assertProposalVisibleTo(input.proposalId, userId, { db });

      // `revertable` — same SSOT `.list` uses (`revertableForRow`, the exact
      // planner `revert` calls at approval time), so the detail page (which
      // reads THIS door, not `.list`) can render "Can be restored" /
      // "Can't be undone" instead of a hand-written claim. See DeleteWarning.
      const revertable = revertableForRow({
        status: proposal.status,
        targetType: proposal.targetType,
        targetId: proposal.targetId,
        proposalType: proposal.proposalType,
        data: proposal.data,
      });

      // viewerCanReview / viewerCanReviewReason — the SAME helper `list`
      // stamps, so the detail page hides the verdict exactly when the mutation
      // would refuse it (including the session rung: nobody decides what they
      // cannot read).
      const verdict = (
        await resolveViewerReviewVerdicts({
          userId,
          roster: rosterReadFor(ctx),
          actingAgentUserId: ctx.agentUserId,
          rows: [proposal],
        })
      ).get(proposal.id);
      const viewerCanReview = verdict?.viewerCanReview ?? false;
      const viewerCanReviewReason =
        verdict?.viewerCanReviewReason ?? "not-authorized";
      const viewerCanRefuse = verdict?.viewerCanRefuse ?? false;

      return {
        ...(
          await enrichProposalsForDisplay([proposal], userId, {
            roster: rosterReadFor(ctx),
          })
        )[0],
        revertable,
        viewerCanReview,
        viewerCanReviewReason,
        // Refuse is on offer while Approve is not (a pod admin, a request
        // nobody is left to decide). Only when it is: absent means no.
        ...(viewerCanRefuse ? { viewerCanRefuse: true as const } : {}),
        // The same verdict `approveInApp` enforces: `true` when a tap in this
        // app may approve it. Absent means no (never set for anything but a
        // trusted app's person token), so a client that predates the field
        // still types against this read.
        ...((
          await ordinaryApprovalVerdict({
            proposal,
            userId,
            ctx,
            roster: rosterReadFor(ctx),
          }).catch(() => ({ ok: false as const }))
        ).ok
          ? { decidableHere: true as const }
          : {}),
        // The SAME derivation `list` stamps and the `package` filter reads.
        package: reviewPackageOfRow(proposal),
        // The "allow without review" tick the card may offer (an agent-made
        // verb's own pending proposal): the ONE derivation `approve` enforces.
        allowWithoutReview: verbAllowOffer(proposal),
      };
    }),

  /**
   * How far a LARGE approval has got — the background attempt's progress
   * (`services/proposals/approval-runs.ts`). The latest attempt, or null when
   * this proposal was never applied in the background. Same read floor as
   * `get`: anyone who may open the proposal sees its progress. A light read on
   * purpose — a reader polls it every second or two while it runs, and `get`
   * would re-render a 4,000-operation proposal each time.
   */
  approvalProgress: protectedProcedure
    .input(z.object({ proposalId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const userId = requireUserId(ctx.userId);
      await assertProposalVisibleTo(input.proposalId, userId, { db });
      return readLatestApprovalRun(input.proposalId);
    }),

  /**
   * The confirm sheet's one question (`/proposal/<id>?sheet=1&client_id=`):
   * may the result go back to the app that opened it, and where? Only a
   * trusted app's registered redirect URIs come back; anyone else gets
   * `{ trusted: false }` and nothing about the app's registration. A read for
   * the signed-in person; it never decides anything (`approve`/`reject` are
   * the only doors, and they run on the person's own session).
   */
  sheetTarget: protectedProcedure
    .input(z.object({ clientId: z.string().min(1).max(2048) }))
    .query(async ({ input }) => resolveSheetTarget(input.clientId)),

  /**
   * What work can start from what this request LANDED (plan 1fb5ec9a §3.3,
   * D6): the best-matching process for the thing it landed on, then a blank
   * job about it (`services/routing/start-work-offers.ts`). A sibling read of
   * `get`, as `source` is, so the request page never waits on the matcher.
   * Same read floor as `get`; a pending or rejected request has none
   * (`status: "none"`), a matcher that threw says so (`failed`).
   */
  offers: protectedProcedure
    .input(z.object({ proposalId: z.string().uuid() }))
    .query(async ({ input, ctx }): Promise<StartWorkOffers> => {
      const userId = requireUserId(ctx.userId);
      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });
      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }
      await assertProposalVisibleTo(input.proposalId, userId, { db });
      return loadProposalStartWorkOffers({
        ctx: ctx as unknown as Record<string, unknown>,
        viewer: { userId, roster: rosterReadFor(ctx) },
        proposal,
      });
    }),

  /**
   * Proposal → SOURCE lineage. Given a proposalId, return deeplink targets
   * branched by PROVENANCE — "where did this proposal come from?" — for the
   * redesign's source panel. All data is already stamped on the proposal row
   * (no columns added): session / channel / agent are direct refs; automation
   * provenance walks the stamped workflow chain
   * `stepRunId → automation_step_runs → automation_runs → automations` and reads
   * the producing flow node's skill / playbook from the run's live definition.
   *
   * Enforces the SAME access check as `get` (editor+ on the workspace, or the
   * proposer for a pod-wide proposal).
   */
  source: protectedProcedure
    .input(z.object({ proposalId: z.string() }))
    .query(async ({ input, ctx }) => {
      const userId = requireUserId(ctx.userId);

      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });
      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }

      // Identical access gate to `get` — the shared SSOT.
      await assertProposalVisibleTo(input.proposalId, userId, { db });

      type SourceTargetKind =
        "session" | "channel" | "automation" | "skill" | "playbook" | "agent";
      const targets: Array<{
        kind: SourceTargetKind;
        id: string;
        label: string;
        nodeId?: string;
      }> = [];

      // Provenance: automation (stamped step run) wins, else agent, else human.
      // `let` because a stamped automation whose chain has since been DELETED
      // resolves no automation target below — we downgrade provenance afterward
      // so it never claims "automation" with an empty/mismatched targets set.
      let provenance: "automation" | "agent" | "human" = proposal.stepRunId
        ? "automation"
        : proposal.agentUserId
          ? "agent"
          : "human";

      // ── Direct refs on the proposal row (present-when-stamped) ─────────────
      if (proposal.agentUserId) {
        const [u] = await db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            userType: users.userType,
            agentMetadata: users.agentMetadata,
            hostUserId: users.hostUserId,
          })
          .from(users)
          .where(eq(users.id, proposal.agentUserId))
          .limit(1);
        const hostNames = await loadMachineNames(
          u?.hostUserId ? [u.hostUserId] : []
        );
        // The filing key names the computer (B7): "Claude Code on MacBook".
        const keyComputer = proposal.apiKeyId
          ? (await loadKeyComputerNames([proposal.apiKeyId])).get(
              proposal.apiKeyId
            )
          : undefined;
        targets.push({
          kind: "agent",
          id: proposal.agentUserId,
          label: (u && actorDisplayName(u, hostNames, keyComputer)) || "Agent",
        });
      }

      if (proposal.sessionId) {
        // The ONE session read rule (decision D1): a session the viewer may
        // not read is OMITTED — seeing the proposal never names its session.
        const [s] = await db
          .select({ title: focusSessions.title, goal: focusSessions.goal })
          .from(focusSessions)
          .where(
            and(
              eq(focusSessions.id, proposal.sessionId),
              sessionReadableWhere({ userId, roster: rosterReadFor(ctx) })
            )
          )
          .limit(1);
        if (s) {
          targets.push({
            kind: "session",
            id: proposal.sessionId,
            label: resolveSessionTitle(s) || "Session",
          });
        }
      }

      // As for the session: the person may see the request (the owner of the
      // record it is about need not be in its space) without being told the
      // name of a thread, a rule, a skill or a playbook they may not read.
      const readable = scopedDb(AccessContext.operator({ userId }));

      if (proposal.threadId) {
        const [c] = await db
          .select({ title: channels.title })
          .from(channels)
          .where(
            and(
              eq(channels.id, proposal.threadId),
              readable.predicate(channels)
            )
          )
          .limit(1);
        if (c) {
          targets.push({
            kind: "channel",
            id: proposal.threadId,
            label: c.title || "Thread",
          });
        }
      }

      // ── Automation-made: walk the stamped workflow chain ──────────────────
      if (proposal.stepRunId) {
        const [chain] = await db
          .select({
            nodeId: automationStepRuns.nodeId,
            automationId: automationRuns.automationId,
            automationName: automations.name,
            flowDefinition: automations.flowDefinition,
          })
          .from(automationStepRuns)
          .innerJoin(
            automationRuns,
            eq(automationRuns.id, automationStepRuns.runId)
          )
          .innerJoin(
            automations,
            eq(automations.id, automationRuns.automationId)
          )
          .where(
            and(
              eq(automationStepRuns.id, proposal.stepRunId),
              readable.predicate(automations)
            )
          )
          .limit(1);

        if (chain) {
          targets.push({
            kind: "automation",
            id: chain.automationId,
            label: chain.automationName || "Automation",
          });

          // The producing flow node — prefer the proposal's stamped nodeId,
          // fall back to the step-run's. Read its skill / playbook ref from the
          // run's live flow definition (validate-flow.ts carries skillId/
          // skillName on a skill node, playbookId/playbookName on a playbook_run).
          const nodeId = proposal.nodeId ?? chain.nodeId ?? undefined;
          const node = findFlowNode(chain.flowDefinition, nodeId);
          if (node) {
            const data = (node.data ?? {}) as Record<string, unknown>;
            if (node.type === "skill") {
              const skillId =
                typeof data.skillId === "string" ? data.skillId : undefined;
              const skillName =
                typeof data.skillName === "string" ? data.skillName : undefined;
              let label =
                typeof data.skillTitle === "string"
                  ? data.skillTitle
                  : undefined;
              let shown = true;
              if (skillId) {
                const [row] = await db
                  .select({ name: skills.name })
                  .from(skills)
                  .where(
                    and(eq(skills.id, skillId), readable.predicate(skills))
                  )
                  .limit(1);
                shown = Boolean(row);
                label ??= row?.name ?? undefined;
              }
              const id = skillId ?? skillName;
              if (id && shown) {
                targets.push({
                  kind: "skill",
                  id,
                  label: label || skillName || "Skill",
                  nodeId,
                });
              }
            } else if (node.type === "playbook_run") {
              const playbookId =
                typeof data.playbookId === "string"
                  ? data.playbookId
                  : undefined;
              const playbookName =
                typeof data.playbookName === "string"
                  ? data.playbookName
                  : undefined;
              let label =
                typeof data.label === "string" ? data.label : undefined;
              let shown = true;
              if (playbookId) {
                const [row] = await db
                  .select({ name: playbooks.name })
                  .from(playbooks)
                  .where(
                    and(
                      eq(playbooks.id, playbookId),
                      readable.predicate(playbooks)
                    )
                  )
                  .limit(1);
                shown = Boolean(row);
                label ??= row?.name ?? undefined;
              }
              const id = playbookId ?? playbookName;
              if (id && shown) {
                targets.push({
                  kind: "playbook",
                  id,
                  label: label || playbookName || "Playbook",
                  nodeId,
                });
              }
            }
          }
        }
      }

      // Consistency floor: if the row was automation-stamped but the automation
      // chain has since been deleted (no automation target resolved), downgrade
      // provenance to match what `targets` actually contains — a "jump to
      // source" UI trusts provenance to have a corresponding target and would
      // otherwise render a broken/empty automation affordance.
      if (
        provenance === "automation" &&
        !targets.some((t) => t.kind === "automation")
      ) {
        provenance = proposal.agentUserId ? "agent" : "human";
      }

      return { provenance, targets };
    }),

  /**
   * Approve a proposal
   * For hub-created document proposals (AI edit): applies proposedContent to storage + DB.
   * For other proposals: emits the original request event as *.validated.
   */
  approve: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        comment: z.string().optional(),
        /**
         * Proof of presence (W3): the person's fresh signature over a
         * challenge naming THIS proposal (`presence.challenge`). Required for
         * a sensitive approval (FORBIDDEN `PRESENCE_REQUIRED` without it).
         */
        presence: presenceProofSchema.optional(),
        /**
         * Slice 5 — approval bound to the reviewed version. The
         * `revisionHistory.length` the reviewer's client last saw. When present
         * and it no longer matches the stored proposal (a concurrent revise
         * landed after they looked), approve throws CONFLICT before any
         * mutation. Omit ⇒ today's behavior (no version assertion).
         */
        expectedRevision: z.number().int().nonnegative().optional(),
        /**
         * Approve only a request still undecided (pending, or a failed
         * approval being retried). A decided one is refused CONFLICT, never
         * re-stamped: a proposal card's Approve (frame contract 36) sends it,
         * so a second press, or a card drawn before someone else decided,
         * approves nothing twice. Absent ⇒ today's behaviour (an approved
         * row may be re-stamped).
         */
        requireUndecided: z.boolean().optional(),
        /**
         * Refuse a request only its own page may approve
         * (`proposalPageOnlyReason`: code that runs, something that acts on
         * its own, a twin to choose): BAD_REQUEST, `reasonCode`
         * `REVIEW_ON_ITS_PAGE`. A proposal card's Approve sends it (frame
         * contract 36): the page shows such a request whole, a card does not.
         * Absent ⇒ today's behaviour.
         */
        refusePageOnly: z.boolean().optional(),
        /**
         * Phase 2 — per-item accept/edit/reject on a COMPOSITE (graph) proposal.
         * Keyed by item ref: an entity's `entities[].ref` ($opN / op `ref`) or a
         * relation's `$relN` ordinal. Optional — absent ⇒ apply-all (today's
         * whole-proposal approve, byte-identical). Honored ONLY by the composite
         * branch; single-op/document approvals ignore it.
         */
        dispositions: z
          .record(
            z.string(),
            z.object({
              status: z.enum(["accept", "reject", "edit"]),
              reasonCode: z.enum(PROPOSAL_REJECTION_REASONS).optional(),
              reason: z.string().optional(),
              edits: z.record(z.string(), z.unknown()).optional(),
            })
          )
          .optional(),
        /**
         * Per-field property reconciliation, keyed by the PROPOSED property key.
         * Lets the reviewer accept/remap/refuse each free-form property an AI
         * proposed that doesn't match the target kind's def slugs. Honored by the
         * single-entity `entity/create` and `entity/update` executors; absent ⇒
         * defaults apply (matched→keep, high-confidence fuzzy→remap onto the def
         * slug, otherwise→keep-as-new and create a def so the field is queryable).
         *   - keep   → take the key as its own field (create a def if genuinely new).
         *   - remap  → store the value under `toSlug` (an existing or novel def slug).
         *   - refuse → drop the key (reject ONE field without rejecting the proposal).
         */
        propertyDecisions: z
          .record(
            z.string(),
            z.discriminatedUnion("action", [
              z.object({ action: z.literal("keep") }),
              z.object({ action: z.literal("remap"), toSlug: z.string() }),
              z.object({ action: z.literal("refuse") }),
            ])
          )
          .optional(),
        /**
         * COMPOSITE per-entity property reconciliation — the nested twin of
         * `propertyDecisions`, keyed by the composite item's entity ref (the SAME
         * `entities[].ref` / `$opN` key `dispositions` uses, so the frontend keys
         * both maps identically). Each inner value is a single-entity decision
         * map. Honored only by the composite branch; an absent ref-slice ⇒
         * defaults apply for that entity, exactly like the single-entity path.
         */
        propertyDecisionsByRef: z
          .record(
            z.string(),
            z.record(
              z.string(),
              z.discriminatedUnion("action", [
                z.object({ action: z.literal("keep") }),
                z.object({ action: z.literal("remap"), toSlug: z.string() }),
                z.object({ action: z.literal("refuse") }),
              ])
            )
          )
          .optional(),
        /**
         * Approve-time FACET channel (domain-agnostic). Caller-NAMED facets to
         * attach, verbatim, to the entities this approval creates — no default
         * or eligibility logic. `facets` is the flat list for a single
         * `entity/create` approval; ignored by the composite branch (use
         * `facetsByRef`).
         */
        facets: z.array(facetSpecInput).optional(),
        /**
         * COMPOSITE per-entity facet list, keyed by the composite item's entity
         * ref (the SAME `entities[].ref` / `$opN` key `dispositions` and
         * `propertyDecisionsByRef` use). Attached to that entity on approval;
         * absent ref ⇒ no facets. Honored only by the composite branch.
         */
        facetsByRef: z.record(z.string(), z.array(facetSpecInput)).optional(),
        /**
         * Weak same-name choice for a single entity/create. Absent ⇒ today's
         * create (CONFLICT / ENTITY_WEAK_DEDUP). One object is never copied
         * onto every op of a composite — use `identityResolutionByRef`.
         */
        identityResolution: identityResolutionInput.optional(),
        /**
         * Composite per-create choice, keyed by the SAME entity ref
         * `dispositions` uses. A missing key keeps today's create for that op.
         */
        identityResolutionByRef: identityResolutionByRefInput.optional(),
        /**
         * Composite: ONE answer for every same-name twin no per-ref choice
         * covers — "Use existing records and continue" (`keep_existing`: link
         * the twin; several twins leave the record out) or "Keep both and
         * continue" (`separate`), after a large import stopped on a record
         * that already exists. A large approval replays it from its run.
         */
        identityResolutionForTwins: identityResolutionForTwinsInput.optional(),
        /**
         * F3 "Approve and allow today" — held-writes packs only
         * (`agent/held_writes`). With `true`, approving the pack ALSO lifts
         * its agent's daily write ceiling to 2x the current limit until the
         * next 00:00 UTC (one expiring `governance_ceilings` row), so its next
         * writes today do not open a new pack. The person's act: refused for
         * an agent caller, and it needs the authority of authoring that row
         * by hand (pod admin). Refused (BAD_REQUEST) on any other proposal or
         * a pack that is no longer pending. Absent/false ⇒ a plain approve.
         * No daily limit in force (no ceiling row, the default) ⇒ nothing to
         * lift: a plain approve, and the answer carries no `allowedToday`.
         */
        allowToday: z.boolean().optional(),
        /**
         * "Allow without review" (founder, 21 Nov 2026; report 64a2f36b) —
         * the pending proposal of a verb an AI made (`create_verb`) only.
         * With `true`, approving it ALSO sets that verb to run on its own for
         * every AI (`services/governance/verb-allow.ts`): the person's act,
         * refused for an agent or an app's sign-in, a pod admin's (the row is
         * pod-wide), never for a verb whose request writes outside the pod or
         * that publishes in public. Refused (BAD_REQUEST) before anything is
         * approved when it does not apply. Taken back on the tool's page.
         */
        allowWithoutReview: z.boolean().optional(),
        /**
         * A PATH status move (two successive moves of one AI merged into one
         * request at filing, founder 4 Dec 2026): approve only up to this
         * step ("Stop at Fixed"). Absent ⇒ every step ("Approve to
         * Verified"). Refused (BAD_REQUEST) when it is not a step of the
         * request; ignored by every other kind of request.
         */
        stopAt: z.string().min(1).max(200).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("approve");
      // Approval is the human step: an agent caller is refused before any read.
      refuseAgentProposalApprover(ctx);
      const userId = requireUserId(ctx.userId);

      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });
      // A personal request is its person's alone: anyone else gets NOT_FOUND.
      if (proposal)
        await assertMayDecidePersonalRequest(proposal, userId, "approve");

      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }

      // Slice 5: approval bound to the reviewed version. If the client passed
      // the revision count it last saw, reject (CONFLICT) when a concurrent
      // revise has since changed the proposal — BEFORE any mutation, so a stale
      // approval never materializes. Omitted ⇒ no-op (backward-compatible).
      assertReviewedRevision(input.expectedRevision, proposal.revisionHistory);
      // A proposal someone else revised is approved only against the revision
      // the approver saw (audit F1): a call naming none is refused.
      if (input.expectedRevision === undefined) {
        assertRevisedProposalBound({
          status: proposal.status,
          revisionHistory: proposal.revisionHistory,
          approverUserId: userId,
        });
      }
      // A proposal whose approval turns something on (a skill, an automation,
      // a rule) is approved only bound to the revision its page rendered:
      // without it, a revise between render and click would turn on what the
      // person never read. A call naming no revision did not render the page.
      // Only while pending: a revise is refused past it, so retrying a failed
      // approval (or resuming a background one) approves what was bound.
      const pageOnly = proposalPageOnlyReason(proposal);
      if (
        proposal.status === ProposalStatus.PENDING &&
        pageOnlyReasonActs(pageOnly) &&
        input.expectedRevision === undefined
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: PAGE_ONLY_SENTENCE[pageOnly],
          cause: { reasonCode: PAGE_ONLY_REVISION_REASON_CODE },
        });
      }

      // Ownership check: who can approve this proposal? (Shared computation;
      // this door's failure behavior — throw FORBIDDEN — is unchanged.)
      const { allowed: canApprove, reason: approveReason } =
        await computeCanReviewApproval({
          proposal,
          userId,
          roster: rosterReadFor(ctx),
          // This IS the approve door — the class floor applies, including to
          // an agent travelling as `ctx.agentUserId` behind a human `userId`.
          purpose: "approve",
          actingAgentUserId: ctx.agentUserId,
        });
      if (!canApprove) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: reviewRefusalMessage(approveReason, "approve"),
        });
      }
      // Only once the caller may decide it, so a status is never told to
      // one who may not: a decided request is not approved again.
      if (input.requireUndecided && !isProposalUndecided(proposal.status)) {
        throw alreadyDecidedApprovalError(proposal.status);
      }
      // An in-place approval (a proposal card) never decides what only the
      // request's own page shows whole.
      if (input.refusePageOnly && pageOnly !== null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: PAGE_ONLY_SENTENCE[pageOnly],
          cause: { reasonCode: PAGE_ONLY_REASON_CODE },
        });
      }
      // Two presses at once both read it undecided: only one approves, the
      // other is refused (CONFLICT) until the first has settled, after which
      // the status check above refuses it. Per API process (`inPlaceApprovals`).
      const releaseInPlace = input.requireUndecided
        ? claimInPlaceApproval(proposal.id)
        : null;
      try {
        // Read again once claimed: a press that read it undecided before an
        // approval that has since settled is refused, never applied twice.
        if (releaseInPlace) {
          const fresh = await db.query.proposals.findFirst({
            where: eq(proposals.id, proposal.id),
            columns: { status: true },
          });
          if (!fresh || !isProposalUndecided(fresh.status)) {
            throw alreadyDecidedApprovalError(fresh?.status ?? "");
          }
        }

        // Composite, document-content and registry dispatch all live in the ONE
        // shared door below — `batchApprove` calls the SAME function, so a batch
        // approve is exactly N single approves and the two can never drift.
        // `background`: this interactive door takes a QUEUED answer for a large
        // graph (applied by the `proposal-approve` job after the same gates).
        // F3: "allow today" rides ONLY a pending held-writes pack, and is
        // refused BEFORE anything is approved when it does not apply or the
        // caller may not raise this agent's ceiling — never half done.
        if (input.allowToday) {
          if (
            proposal.targetType !== HELD_WRITES_TARGET_TYPE ||
            proposal.proposalType !== HELD_WRITES_PROPOSAL_TYPE ||
            !proposal.agentUserId
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "allowToday applies only to an agent's held-writes pack (writes held past its daily limit).",
            });
          }
          if (proposal.status !== ProposalStatus.PENDING) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "allowToday rides the approval of a pending pack; this one was already decided.",
            });
          }
          await assertCanAllowAgentToday(userId, proposal.agentUserId);
        }
        // "Allow without review" rides ONLY the pending proposal of a verb an
        // AI made, and the person who may set it: checked BEFORE anything is
        // approved, so it is never half done. It writes a run-mode rule (a
        // credential): an app's device token needs a fresh sign-in, as
        // `governanceRules.setActionMode` (credentialProcedure) does.
        if (input.allowWithoutReview) assertFreshAuthentication(ctx);
        const allowVerb = input.allowWithoutReview
          ? await assertMayAllowVerbWithoutReview({ ...ctx, userId }, proposal)
          : null;

        const approved = await applyProposalApproval({
          proposal,
          userId,
          input,
          ctx,
          background: true,
          presence: input.presence ?? null,
          door: "trpc.proposals.approve",
          setsActionMode: allowVerb !== null,
        });
        // What work can start from what it landed (D6), read off the row the
        // approval just stamped: `none` while it is queued or did not apply.
        // Never throws: the approval stands whatever this read does.
        const approvedWithOffers = {
          ...approved,
          offers: await loadApprovedStartWorkOffers({
            ctx: ctx as unknown as Record<string, unknown>,
            viewer: { userId, roster: rosterReadFor(ctx) },
            proposalId: proposal.id,
          }),
        };
        if (allowVerb) {
          const allowed = await allowVerbWithoutReview({
            userId,
            verb: allowVerb,
            proposalId: proposal.id,
          });
          // A tick that did not land is said where every receipt reads what
          // did not land (`refusals`): the approval stands, the verb still asks.
          return "failed" in allowed
            ? {
                ...approvedWithOffers,
                allowedWithoutReview: allowed,
                refusals: [
                  ...(approvedWithOffers.refusals ?? []),
                  allowed.failed,
                ],
              }
            : { ...approvedWithOffers, allowedWithoutReview: allowed };
        }
        if (!input.allowToday || !proposal.agentUserId)
          return approvedWithOffers;
        const allowedToday = await allowAgentForRestOfUtcDay({
          userId,
          agentUserId: proposal.agentUserId,
          actingAgentUserId: ctx.agentUserId,
          sourceProposalId: proposal.id,
        });
        if (!allowedToday) return approvedWithOffers;
        return { ...approvedWithOffers, allowedToday };
      } finally {
        releaseInPlace?.();
      }
    }),

  /**
   * Approve an ORDINARY request with one tap inside a trusted pod app (founder,
   * 29 Dec 2026): creating or updating ordinary records or documents, undoable,
   * needing no proof; or starting a playbook that Synap AI works alone and that
   * reaches nothing outside. The rule is `ordinaryApprovalVerdict`; anything it
   * refuses answers FORBIDDEN with `reasonCode: OPEN_THE_SHEET` and the app
   * opens the pod's confirm sheet instead. `expectedRevision` is required.
   * `approve` itself is unchanged (an app's token never holds it).
   */
  approveInApp: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        expectedRevision: z.number().int().nonnegative(),
        comment: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("approve_ordinary", "approve in the app");
      return approveOrdinaryInApp({
        ctx,
        userId: requireUserId(ctx.userId),
        proposalId: input.proposalId,
        expectedRevision: input.expectedRevision,
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
        roster: rosterReadFor(ctx),
      });
    }),

  /**
   * What a person can do to make a failed entity proposal apply — the fields
   * it cannot carry as it stands, each with its allowed values, the one it
   * probably meant and whether the value may join the field (decision
   * fa6c8833). One read for relay, the browser and pod-admin
   * (`services/proposals/repair-options.ts`). The `get` floor first (a
   * reader below editor is FORBIDDEN, as on `get`), then the approve ladder:
   * one who sees it but cannot approve it gets NOT_FOUND.
   */
  repairOptions: protectedProcedure
    .input(z.object({ proposalId: z.string() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      await assertProposalVisibleTo(input.proposalId, userId, { db });
      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });
      if (proposal) assertNotPersonalRequestOfAnother(proposal, userId);
      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }
      const { allowed } = await computeCanReviewApproval({
        proposal,
        userId,
        roster: rosterReadFor(ctx),
        purpose: "approve",
        actingAgentUserId: ctx.agentUserId,
      });
      if (!allowed) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }
      return describeProposalRepair(proposal, userId);
    }),

  /**
   * Repair a failed entity proposal: set the fields the repair card names
   * (`set`), optionally adding a value to its field first (`addOption`,
   * option C: refused on a lifecycle field and when an allowed value is one
   * typo away). The revise reopens an `approval_failed` row as pending
   * (`mergeProposalRevision`), recorded on its history like any reviewer
   * edit. It does NOT approve: it answers the revision it made, and the card
   * approves through `approve` with exactly that `expectedRevision`, so every
   * approval gate runs and a revise landing in between is refused.
   * Requires the approve right: what it grows is the kind's schema.
   *
   * SETUP arm (`setup`, finding 91a3bfd3): hand over what a proposal needs
   * before it can apply, row by row as `repairOptions.setup` lists them (an
   * install's key, a requested secret): an existing vault secret of yours, a
   * NEW key (created in the vault first; only its `vault://` ref reaches the
   * proposal), or a plain value. A person's act only: an agent or a key is
   * refused, and typing a new key needs a recent sign-in.
   */
  repair: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        /** Field key → the value to write instead. */
        set: z.record(z.string(), z.unknown()).default({}),
        /** Add this value to this field's allowed values. */
        addOption: z
          .object({ key: z.string().min(1), value: z.string().min(1).max(200) })
          .optional(),
        /**
         * Setup row name → what the person hands over (`repair-setup.ts`):
         * `{kind:"existing", ref}` | `{kind:"new", value}` | `{kind:"value", value}`.
         */
        setup: setupRepairInputSchema.optional(),
        /**
         * MEMBER arm (founder, 3 Dec 2026): the fix for ONE member of a
         * capture that could not be filed, as `repairOptions.members` offers
         * it (`services/proposals/repair-member.ts`): make its kind usable in
         * the request's space, file it where the kind exists, or create the
         * kind. A person's act only; the card then approves the request with
         * the revision this answers, which files the rest.
         */
        member: z
          .object({
            key: z.string().min(1).max(300),
            fix: z.enum(["share_kind", "file_elsewhere", "create_kind"]),
            spaceId: z.string().uuid().optional(),
          })
          .optional(),
        /**
         * The `revisionHistory.length` the reader saw (as `approve` takes it).
         * Required: a revise that landed after the card drew refuses the
         * repair (CONFLICT), so nobody repairs, then approves, unseen content.
         */
        expectedRevision: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("approve", "repair");
      const userId = requireUserId(ctx.userId);
      await assertProposalVisibleTo(input.proposalId, userId, { db });
      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });
      if (proposal) assertNotPersonalRequestOfAnother(proposal, userId);
      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }
      const { allowed, reason } = await computeCanReviewApproval({
        proposal,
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
      if (input.member) {
        // The fix is the person's own write (a kind's grant, a revision):
        // an agent never presses it for them.
        refuseAgentProposalApprover(ctx);
        if (!isProposalUndecided(proposal.status)) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "This proposal was already decided, so there is nothing to repair.",
          });
        }
        assertReviewedRevision(
          input.expectedRevision,
          proposal.revisionHistory
        );
        return repairProposalMember({
          proposal,
          userId,
          input: input.member,
          expectedRevision: input.expectedRevision,
          roster: rosterReadFor(ctx),
        });
      }
      if (input.setup) {
        return repairProposalSetup({
          ctx,
          proposal,
          userId,
          setup: input.setup,
          fieldEdits:
            Object.keys(input.set).length > 0 || input.addOption !== undefined,
          expectedRevision: input.expectedRevision,
        });
      }
      if (!isRepairableKind(proposal)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: setupRepairKind(proposal)
            ? "This proposal needs an input, not a field fix: hand it over in its setup rows."
            : "Only a record's create or update can be repaired here. Ask the AI to redo this one, or dismiss it.",
        });
      }
      if (!isProposalUndecided(proposal.status)) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This proposal was already decided, so there is nothing to repair.",
        });
      }
      // The version the reader saw, checked BEFORE anything changes (a field
      // grown for a proposal that moved since is a schema change for nothing).
      assertReviewedRevision(input.expectedRevision, proposal.revisionHistory);
      if (Object.keys(input.set).length === 0 && !input.addOption) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Name at least one field to change, or a value to add.",
        });
      }

      // C: grow the field first, so the value set below is allowed when the
      // approval replays the write. Through the property-def EDIT door, which
      // re-runs the def's own owner gate.
      if (input.addOption) {
        const { key, value } = input.addOption;
        const field = await findEffectiveField(proposal, userId, key);
        const refusal = field
          ? addEnumOptionRefusal(
              {
                constraints: field.constraints as Record<
                  string,
                  unknown
                > | null,
                uiHints: field.uiHints as Record<string, unknown> | null,
                isLifecycle: field.isLifecycle,
              },
              value
            )
          : { refusal: "not_a_closed_set" as const };
        if (refusal) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: addOptionRefusalMessage(key, value, refusal),
          });
        }
        await updatePropertyDef({
          userId,
          workspaceId:
            (field!.workspaceId as string | null) ?? proposal.workspaceId ?? "",
          propertyDefId: field!.id,
          constraints: withAddedEnumOption(
            field!.constraints as Record<string, unknown> | null,
            value
          ),
        });
      }

      if (Object.keys(input.set).length > 0) {
        const inner = entityProposalInner(proposal.data);
        const properties = {
          ...((inner.properties as Record<string, unknown> | undefined) ?? {}),
          ...input.set,
        };
        await mergeProposalRevision({
          proposalId: input.proposalId,
          actorId: userId,
          patch: { kind: "inner", fields: { properties } },
          roster: rosterReadFor(ctx),
          // Under the row lock: a revise between the card and the press wins.
          expectedRevision: input.expectedRevision,
        });
      }

      // The revision to approve: the one this repair made, or the one the
      // reader saw when it only grew the field.
      return {
        revision:
          input.expectedRevision + (Object.keys(input.set).length > 0 ? 1 : 0),
      };
    }),

  /**
   * Revise a pending proposal's data before approving — the USER-facing twin of
   * the service-key hub door `hub-protocol/proposals.ts` `updateProposal`. Powers
   * the reviewer's "Save & Approve" (correct the draft, then approve). Same
   * reviewer-authority ladder as `approve` (`computeCanReviewApproval`). Direct DB
   * update — does NOT re-run the event pipeline. Merge mirrors the hub door: the
   * corrected payload overlays the existing envelope, but the identity fields
   * (`targetType`/`changeType`/`requestId`) are pinned from the stored data so a
   * reviewer edit can never clobber what the approve materializer keys on.
   */
  revise: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        /** The corrected proposal payload (the merged draft the reviewer edited). */
        data: z.record(z.string(), z.unknown()),
        /**
         * Re-target this pending proposal's destination workspace/project
         * WITHOUT rejecting it (e.g. the agent proposed to the wrong
         * workspace) — applies to the top-level `proposals.workspaceId`/
         * `projectId` columns (every gate + the materializer key off these,
         * never `data.workspaceId`). Gated by the SAME reviewer-authority
         * ladder as approve, computed against the proposal's CURRENT
         * workspace — this is a re-scoping action, not a widening of who may
         * act. `null` clears to pod-wide/no-project; omit to leave unchanged.
         */
        workspaceId: z.string().nullable().optional(),
        projectId: z.string().nullable().optional(),
        /**
         * The revision the reviewer's edit was made against (the length of
         * `revisionHistory` the page rendered). A change made on top of a
         * version someone else has since revised is refused (CONFLICT), so
         * "Approve with your changes" never overwrites an unseen edit.
         */
        expectedRevision: z.number().int().nonnegative().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // The key half (approve right, unless its agent authored the proposal)
      // runs in the revise core: `assertMayReviseProposal`.
      const userId = requireUserId(ctx.userId);

      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });
      // A personal request is its person's alone: anyone else gets NOT_FOUND.
      if (proposal) assertNotPersonalRequestOfAnother(proposal, userId);

      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }

      // The space it is in, sent back, moves nothing.
      const destination =
        input.workspaceId === proposal.workspaceId
          ? undefined
          : input.workspaceId;
      const moves = destination !== undefined;

      // Authority — SAME ladder `approve` enforces (a revise is a pre-approval
      // edit, so it requires review authority). Pod-wide proposals skip the check.
      const { allowed: canReview, reason: reviseReason } =
        await computeCanReviewApproval({
          proposal,
          userId,
          roster: rosterReadFor(ctx),
          // `revise` is an EDIT, not a decision — today's behaviour preserved.
          // An agent's own amendment is authorized by the separate author rung
          // in `mergeProposalRevision`, never by this reviewer ladder.
          // Moving it takes it from the people who decide it here, so it asks
          // for the right to approve it here.
          purpose: moves ? "approve" : "reject",
          ...(moves ? { actingAgentUserId: ctx.agentUserId } : {}),
        });
      if (!canReview) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: reviewRefusalMessage(
            reviseReason,
            moves ? "move" : "revise"
          ),
        });
      }

      // Destination authority — a re-target (`workspaceId` explicitly present
      // in the input, including `null` to clear it) requires the actor be
      // authorized on the DESTINATION too, not just the source workspace
      // checked above. Without this a source-workspace reviewer could widen a
      // proposal to pod-wide, or inject it into a workspace's review queue
      // they cannot otherwise access. See `assertCanRetargetProposalDestination`.
      if (destination !== undefined) {
        await assertCanRetargetProposalDestination({
          proposal: {
            data: proposal.data,
            agentUserId: proposal.agentUserId,
            targetType: proposal.targetType,
            targetId: proposal.targetId,
            sessionId: proposal.sessionId,
            proposalType: proposal.proposalType,
            subjectUserId: proposal.subjectUserId,
            createdBy: proposal.createdBy,
          },
          destWorkspaceId: destination,
          userId,
          roster: rosterReadFor(ctx),
        });
      }

      // Route through the ONE shared revise core. The Studio reviewer's
      // "Save & Approve" pre-wraps its edited inner as `{ data: inner }`, so the
      // deployed frontend already speaks envelope-language — pass it through as
      // an ENVELOPE patch (byte-identical to the historic top-level merge). The
      // core row-locks + asserts PENDING (CONFLICT if a concurrent approve/reject
      // flipped it — the reviewer's edits are never silently dropped) and now
      // appends a `revisionHistory` entry so "Save & Approve" is recorded.
      await mergeProposalRevision({
        proposalId: input.proposalId,
        actorId: userId,
        patch: { kind: "envelope", fields: input.data },
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        expectedRevision: input.expectedRevision,
        roster: rosterReadFor(ctx),
      });

      return { success: true };
    }),

  /**
   * Reject a proposal
   */
  reject: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        reason: z.string().optional(),
        /** Structured rejection taxonomy — Phase 1 reasoned-rejection loop. */
        reasonCode: z.enum(PROPOSAL_REJECTION_REASONS).optional(),
        /**
         * The `revisionHistory.length` the person saw, as on `approve`: a
         * request revised since is refused CONFLICT before anything changes.
         * A proposal card's Reject sends it. Omit ⇒ no version assertion.
         */
        expectedRevision: z.number().int().nonnegative().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("reject");
      const userId = requireUserId(ctx.userId);

      // Fetch first to get sourceMessageId + agentUserId for telemetry + workspaceId for realtime
      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
        columns: {
          id: true,
          subjectUserId: true,
          createdBy: true,
          // The refusal below names the decision a rejection would overwrite.
          status: true,
          sourceMessageId: true,
          agentUserId: true,
          targetType: true,
          // The session rung of the review ladder keys on the subject.
          targetId: true,
          workspaceId: true,
          proposalType: true,
          correlationId: true,
          data: true,
          // The session this write belonged to — the other half of the slot
          // return below. Without it a rejection cannot find the board it
          // should hand the deliverable back to.
          sessionId: true,
          projectId: true,
          // The revision a bound rejection is compared with.
          revisionHistory: true,
        },
      });
      // A personal request is its person's alone: anyone else gets NOT_FOUND.
      if (proposal)
        await assertMayDecidePersonalRequest(proposal, userId, "refuse");
      // An id that matches nothing is a refusal, never `{ success: true }`.
      if (!proposal) throw notFoundError();

      // Authority — SAME ladder `approve`/`revert` enforce. Without this a
      // rejection was gated only by `requireUserId` (any member could reject
      // any proposal by id). Pod-wide (no workspace) proposals are gated TOO,
      // by approve's own owner / agent-owner / pod-admin predicate — they used
      // to short-circuit to an unconditional allow.
      {
        await assertCanReviewProposal({
          proposal: {
            id: input.proposalId,
            workspaceId: proposal.workspaceId,
            projectId: proposal.projectId,
            data: proposal.data,
            agentUserId: proposal.agentUserId,
            targetType: proposal.targetType,
            targetId: proposal.targetId,
            sessionId: proposal.sessionId,
            proposalType: proposal.proposalType,
            subjectUserId: proposal.subjectUserId,
            createdBy: proposal.createdBy,
            // The agent reject rule reads it (another agent's PENDING one).
            status: proposal.status,
          },
          userId,
          action: "reject",
          act: "refuse",
          roster: rosterReadFor(ctx),
        });
      }

      // Bound to the revision the person saw (a card's Reject): a request
      // revised since is refused before anything changes. After the ladder,
      // so a revision count is never told to one who may not decide it.
      assertReviewedRevision(input.expectedRevision, proposal.revisionHistory);

      // An agent may not close a request that already removed records: what
      // becomes of them is a person's to say. A person's no stops it there,
      // and Undo stays (`revertableForRow`).
      if (
        (ctx.agentUserId ?? getActingAgentUserId()) &&
        hasAppliedItems(proposal.data)
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: PARTLY_DONE,
        });
      }

      return applyRejection({ ctx, userId, proposal, input });
    }),

  /**
   * Refuse a request with one tap inside a trusted pod app (founder, 29 Dec
   * 2026): the no that goes with `approveInApp`, under the same right and the
   * same person, app, trust and space checks (`inAppRefusalVerdict`). Pending
   * only, and only as the person saw it: `expectedRevision` is required.
   * `reject` itself is unchanged (an app's token never holds its right).
   */
  rejectInApp: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        expectedRevision: z.number().int().nonnegative(),
        reason: z.string().optional(),
        reasonCode: z.enum(PROPOSAL_REJECTION_REASONS).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("approve_ordinary", "refuse in the app");
      const userId = requireUserId(ctx.userId);
      const { proposal, caller } = await readRefusableInApp({
        ctx,
        userId,
        proposalId: input.proposalId,
        expectedRevision: input.expectedRevision,
        roster: rosterReadFor(ctx),
      });
      return applyRejection({
        ctx,
        userId,
        proposal,
        input,
        asSeen: input.expectedRevision,
        inApp: caller,
      });
    }),

  /**
   * Per-item deny that COMMITS IMMEDIATELY (not staged until Approve). Persists
   * the disposition into `data.dispositions[itemRef]` AND emits the item-scoped
   * flywheel correction the moment a reviewer denies a single graph item. This
   * makes a deny durable + verifiable even if the reviewer never clicks Approve;
   * `approve` reads this persisted map (merged with any client-sent map) as the
   * source of truth. Same authority ladder as `reject`.
   */
  rejectItem: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        /** The item's ref: `$opN`/op `ref` for an entity, `$relN` for a relation. */
        itemRef: z.string(),
        reason: z.string().optional(),
        /**
         * The whole-proposal codes plus `accepted` ("keep it as it is"): an
         * item pack never proposes an accepted item again.
         */
        reasonCode: z
          .enum([...PROPOSAL_ITEM_REJECTION_REASONS, PROPOSAL_ITEM_FILED_OFF])
          .optional(),
        /**
         * The `revisionHistory.length` the person saw, as on `reject`. An
         * item's ref is its place in the list, so after a revise the same ref
         * may name another item. Omit ⇒ no version assertion.
         */
        expectedRevision: z.number().int().nonnegative().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("reject");
      const userId = requireUserId(ctx.userId);
      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
        columns: {
          subjectUserId: true,
          createdBy: true,
          status: true,
          workspaceId: true,
          data: true,
          correlationId: true,
          agentUserId: true,
          targetType: true,
          targetId: true,
          sessionId: true,
          projectId: true,
          proposalType: true,
          revisionHistory: true,
        },
      });
      // A personal request is its person's alone: anyone else gets NOT_FOUND.
      if (proposal) assertNotPersonalRequestOfAnother(proposal, userId);
      if (!proposal)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      await assertCanReviewProposal({
        proposal: {
          id: input.proposalId,
          workspaceId: proposal.workspaceId,
          projectId: proposal.projectId,
          data: proposal.data,
          agentUserId: proposal.agentUserId,
          targetType: proposal.targetType,
          targetId: proposal.targetId,
          sessionId: proposal.sessionId,
          proposalType: proposal.proposalType,
          subjectUserId: proposal.subjectUserId,
          createdBy: proposal.createdBy,
        },
        userId,
        action: "reject",
        act: "refuse",
        roster: rosterReadFor(ctx),
      });
      assertReviewedRevision(input.expectedRevision, proposal.revisionHistory);
      assertItemDoorWritable(proposal, input.itemRef);
      // `accepted` ("keep it as it is") is a cleanup pack's don't-nag memory;
      // on any other pack it would be a code nothing reads.
      if (
        input.reasonCode === "accepted" &&
        !(
          proposal.targetType === "pod_hygiene" &&
          proposal.proposalType === "cleanup_pack"
        )
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            '"accepted" (keep it as it is) is for an item of a cleanup pack only.',
        });
      }

      // Leaving an import's passage out again is no denial (never counted), so
      // only a passage the import left out may be written with it.
      const leftOutAgain = input.reasonCode === PROPOSAL_ITEM_FILED_OFF;
      const passages = (
        proposal.data as {
          quality?: { foldedRecords?: Array<{ ref?: string }> };
        } | null
      )?.quality?.foldedRecords;
      if (leftOutAgain && !passages?.some((p) => p.ref === input.itemRef)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `"${PROPOSAL_ITEM_FILED_OFF}" is for a passage an import left out.`,
        });
      }

      const disp = {
        status: "reject" as const,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
      };
      // ONE statement: the disposition is merged into the row's CURRENT
      // `data.dispositions`, so two reviewers toggling different items at once
      // both land (a read-modify-write here lost one of them). Pending-only in
      // the WHERE too, so a decision that lands between the check and the write
      // is refused rather than overwritten.
      // Under the proposal's apply lock, the one an item-pack / board approval
      // holds from its read of the dispositions to its flip: this write waits
      // for an approval in flight, then finds the proposal decided.
      const written = await withProposalApplyLock(input.proposalId, (tx) =>
        tx
          .update(proposals)
          .set({
            data: drizzleSql`jsonb_set(coalesce(${proposals.data}, '{}'::jsonb), '{dispositions}', coalesce(${proposals.data} -> 'dispositions', '{}'::jsonb) || jsonb_build_object(${input.itemRef}::text, ${JSON.stringify(disp)}::jsonb), true)`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(proposals.id, input.proposalId),
              eq(proposals.status, ProposalStatus.PENDING)
            )
          )
          .returning({ id: proposals.id })
      );
      if (written.length === 0) throw itemDoorRaceConflict();

      // Flywheel — the reasoned per-item rejection, emitted immediately (not at
      // Approve). Best-effort: never fail the deny.
      if (!leftOutAgain && (input.reason || input.reasonCode)) {
        await emitAiCorrection({
          action: "reject_item",
          userId,
          subjectId: input.itemRef,
          workspaceId: proposal.workspaceId ?? undefined,
          data: {
            kind: AI_KIND.EXTRACT,
            correlationId: proposal.correlationId ?? input.proposalId,
            itemRef: input.itemRef,
            ...(input.reason ? { reason: input.reason } : {}),
            ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
          },
        });
      }
      return { success: true };
    }),

  /** Undo a per-item deny — remove the item's disposition (restore to accept). */
  restoreItem: protectedProcedure
    .input(z.object({ proposalId: z.string(), itemRef: z.string() }))
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("reject", "restore");
      const userId = requireUserId(ctx.userId);
      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
        columns: {
          subjectUserId: true,
          createdBy: true,
          status: true,
          workspaceId: true,
          data: true,
          agentUserId: true,
          targetType: true,
          targetId: true,
          sessionId: true,
          projectId: true,
          proposalType: true,
        },
      });
      // A personal request is its person's alone: anyone else gets NOT_FOUND.
      if (proposal) assertNotPersonalRequestOfAnother(proposal, userId);
      if (!proposal)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      await assertCanReviewProposal({
        proposal: {
          id: input.proposalId,
          workspaceId: proposal.workspaceId,
          projectId: proposal.projectId,
          data: proposal.data,
          agentUserId: proposal.agentUserId,
          targetType: proposal.targetType,
          targetId: proposal.targetId,
          sessionId: proposal.sessionId,
          proposalType: proposal.proposalType,
          subjectUserId: proposal.subjectUserId,
          createdBy: proposal.createdBy,
        },
        userId,
        action: "reject",
        roster: rosterReadFor(ctx),
      });
      assertItemDoorWritable(proposal, input.itemRef);

      // ONE statement, pending-only — the same reasons as `rejectItem`.
      const written = await withProposalApplyLock(input.proposalId, (tx) =>
        tx
          .update(proposals)
          .set({
            data: drizzleSql`coalesce(${proposals.data}, '{}'::jsonb) #- ARRAY['dispositions', ${input.itemRef}::text]`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(proposals.id, input.proposalId),
              eq(proposals.status, ProposalStatus.PENDING)
            )
          )
          .returning({ id: proposals.id })
      );
      if (written.length === 0) throw itemDoorRaceConflict();
      return { success: true };
    }),

  /**
   * Undo ONE applied item of an approved cleanup pack (cleanup pack v3): the
   * item's handler reverts it from what its apply recorded
   * (`data.materialized.byItem[ref]`); the pack stays approved and the item
   * reads `reverted`. Refused when the item was not applied, its action has
   * no undo, or it was already undone. Human only, with the same authority as
   * `revert` (an undo IS a decision): an agent credential never reaches it.
   */
  revertItem: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        /** The item's ref in the pack (`items[].ref`). */
        ref: z.string().min(1).max(1000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("approve", "undo");
      refuseAgentProposalApprover(ctx);
      const userId = requireUserId(ctx.userId);
      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });
      // A personal request is its person's alone: anyone else gets NOT_FOUND.
      if (proposal) assertNotPersonalRequestOfAnother(proposal, userId);
      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }
      assertMayDecideProposalAt(
        "approve",
        "undo",
        await withProposalTargetPlace(proposal)
      );
      const { allowed, reason } = await computeCanReviewApproval({
        proposal,
        userId,
        roster: rosterReadFor(ctx),
        purpose: "approve",
        actingAgentUserId: ctx.agentUserId,
      });
      if (!allowed) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: reviewRefusalMessage(reason, "revert"),
        });
      }
      const { revertCleanupPackItem } =
        await import("../services/pod-hygiene/revert-item.js");
      const undone = await revertCleanupPackItem({
        proposal: {
          id: proposal.id,
          status: proposal.status,
          targetType: proposal.targetType,
          proposalType: proposal.proposalType,
          subjectUserId: proposal.subjectUserId ?? null,
          data: proposal.data,
        },
        ref: input.ref,
        userId,
      });
      // The same audit record an item revert of a composite writes (`revert`
      // with `opKey`): who undid which item of which proposal.
      await auditLog({
        subjectType: "proposal",
        action: "delete",
        phase: "completed",
        subjectId: input.proposalId,
        userId,
        workspaceId: proposal.workspaceId ?? undefined,
        data: {
          reverted: true,
          itemRef: input.ref,
          sourceProposalId: input.proposalId,
        },
        source: "api",
      });
      return undone;
    }),

  /**
   * Reopen a REJECTED proposal, or one the Waits reconciler closed on its own
   * (`data.ended.waitId`; no other expiry) — the inverse of `reject`. Rejecting is
   * non-destructive (it only flips status + records the reason; the full change
   * payload is kept), so a denied proposal can be put back into the pending
   * queue and approved normally. Symmetric with `revert` (which undoes an
   * APPROVED one). The one-click "Accept instead" in the UI is `reopen` then
   * `approve`, so approve's full governance still runs on the re-apply.
   * A reconciler's close is undone by a PERSON only: the row is stamped
   * `keptByPerson`, which keeps the sweeps off it from then on.
   */
  reopen: protectedProcedure
    .input(z.object({ proposalId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("reject", "reopen");
      const userId = requireUserId(ctx.userId);

      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
        columns: {
          subjectUserId: true,
          createdBy: true,
          status: true,
          workspaceId: true,
          data: true,
          agentUserId: true,
          targetType: true,
          targetId: true,
          sessionId: true,
          projectId: true,
          proposalType: true,
        },
      });
      // A personal request is its person's alone: anyone else gets NOT_FOUND.
      if (proposal) assertNotPersonalRequestOfAnother(proposal, userId);
      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }
      const undoneWaitId = reconciledWaitId(proposal);
      if (proposal.status !== ProposalStatus.REJECTED && !undoneWaitId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Only a rejected proposal, or one Synap closed because nothing was left to decide, can be reopened.",
        });
      }
      if (undoneWaitId) refuseAgentKeepingProposal(ctx);
      // A rejected public-form submission had its answers deleted on
      // rejection; reopening would put an empty shell back in the queue, and
      // approving that would write nothing the visitor sent.
      if (isScrubbedGuestPayload(proposal.data)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This form submission's answers were deleted when it was rejected, so it cannot be reopened.",
        });
      }

      // Authority — SAME ladder `approve`/`revert` enforce. Reopening puts a
      // rejected proposal back into the pending queue, so it must require the
      // same review authority as approving/rejecting it. Pod-wide (no
      // workspace) proposals are gated TOO — reopen is the RESURRECTION
      // primitive, and it used to be an unconditional allow there, so any
      // authenticated pod user could resurrect a rejected pod-wide proposal.
      await assertCanReviewProposal({
        proposal: {
          id: input.proposalId,
          workspaceId: proposal.workspaceId,
          projectId: proposal.projectId,
          data: proposal.data,
          agentUserId: proposal.agentUserId,
          targetType: proposal.targetType,
          targetId: proposal.targetId,
          sessionId: proposal.sessionId,
          proposalType: proposal.proposalType,
          subjectUserId: proposal.subjectUserId,
          createdBy: proposal.createdBy,
        },
        userId,
        action: "reopen",
        roster: rosterReadFor(ctx),
      });

      // Reopened, then approved, a half-applied plan would apply twice (the
      // same rule revise holds).
      assertReopenable(proposal.data);

      const reopenedAt = new Date();
      const kept: ProposalKeptStamp | null = undoneWaitId
        ? { by: userId, at: reopenedAt.toISOString(), waitId: undoneWaitId }
        : null;
      const moved = await transitionProposal(db, {
        to: ProposalStatus.PENDING,
        // The status the checks above were made on, never another one.
        from: [proposal.status],
        set: {
          rejectionReason: null,
          reviewedBy: null,
          reviewedAt: null,
          updatedAt: reopenedAt,
          ...(kept
            ? {
                data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || ${JSON.stringify({ [PROPOSAL_KEPT_KEY]: kept })}::jsonb`,
              }
            : // A keep belongs to the undo that stamped it: a row rejected
              // since, and requeued here (an agent may), is not exempt.
              {
                data: drizzleSql`${proposals.data} - ${PROPOSAL_KEPT_KEY}::text`,
              }),
        },
        where: eq(proposals.id, input.proposalId),
      })
        .returning({ id: proposals.id })
        .catch((err: unknown) => {
          // `proposals_agent_dedup_uq`: one pending row per agent request.
          throw isUniqueViolation(err)
            ? new TRPCError({
                code: "CONFLICT",
                message:
                  "The same request is already waiting for review, so this one stays closed. Decide that one instead.",
              })
            : err;
        });
      if (moved.length === 0) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This proposal changed since it was read, so it was not reopened. Reload to see its current state.",
        });
      }

      // Realtime-only refresh (no approve/reject side effects — see helper): moves
      // the proposal from the rejected list back into the pending queue everywhere.
      emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "reopened",
        userId
      );

      return { success: true };
    }),

  /**
   * Withdraw a PENDING proposal — a PROPOSER action (NOT a reviewer action).
   * The person who filed a proposal can retract it before anyone reviews it.
   *
   * Authority is proposer-only, NOT the approval-policy ladder: it's your own
   * proposal, so no reviewer role is required. A caller may withdraw a pending
   * proposal when they are:
   *   - the recorded human proposer (`proposedByUserId === userId`), OR
   *   - the human owner of an agent proposal (`agentUserId` set AND
   *     `createdBy === userId` — createProposal stamps the triggering human as
   *     `createdBy`). This lets the human who dispatched an agent retract the
   *     agent's still-pending request.
   *   - the human creator of an agent-less proposal (`agentUserId` NULL AND
   *     `createdBy === userId`) — the intake doors stamp no proposedByUserId.
   *   - the AGENT that authored it (`agentUserId` = the acting agent): it
   *     takes back its own request, pending or failed, and nothing scores it
   *     (plan 8032a127 D2; it used to have only `reject`, which scores).
   * Anyone else — including a workspace owner/admin who is NOT the proposer —
   * must use `reject`, not `withdraw`. Undecided only (pending, or its approval
   * failed): an approved/rejected/withdrawn proposal cannot be withdrawn.
   */
  withdraw: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        /** Why it was withdrawn — stored on `data.withdrawReason`. */
        reason: z.string().max(2000).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      withdrawOwnProposal(ctx, input.proposalId, {
        reason: "author",
        ...(input.reason ? { withdrawReason: input.reason } : {}),
      })
    ),

  /**
   * Revert an APPROVED / AUTO-APPROVED proposal — the undo half of
   * "reviewable AND reversible". Reads the proposal's own stored data to compute
   * the inverse (no schema change). A create: the rows it made are retired. A
   * change to a record or to a role's fields: each field goes back to the value
   * recorded when it was written, only while it still holds what the change put
   * there; a field edited since stays and is named in the reply. An entity
   * delete is restored. What has no such record is refused, with the reason
   * (`planProposalRevert`). Authority mirrors `approve`.
   */
  revert: protectedProcedure
    .input(
      z.object({
        proposalId: z.string(),
        reason: z.string().optional(),
        /**
         * "Re-propose" — instead of flipping to the TERMINAL `reverted` status,
         * return the proposal to the PENDING queue after the inverse is applied,
         * so it can be re-accepted. `proposal.data` (the original payload) is
         * kept intact, so a re-accept re-materializes everything. The
         * `revertedBy`/`revertedAt` audit stamp is still recorded (it does not
         * block re-acceptance). Default false = the historical terminal revert.
         */
        reopen: z.boolean().optional().default(false),
        /**
         * Revert ONE item of a composite proposal — the `data.materialized.byOp`
         * key (an op's `ref`, `$op<index>`, or `<sourceRef>-><targetRef>:<type>`
         * for a link). Same undo engine, same untouched rules, same receipt; the
         * rest of the proposal stays applied. A second revert of the same item
         * is a no-op. Not combinable with `reopen`.
         */
        opKey: z.string().min(1).max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("approve", "undo");
      const userId = requireUserId(ctx.userId);
      // A session revert walks its proposals as ONE pass and hands it over on
      // the SERVER ctx (`revertSession`) — never on the input, so no client can
      // name entities to exempt from the edit check. Absent on a plain revert.
      const revertPass = ctx.revertPass ?? null;

      if (input.opKey && input.reopen) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "reopen returns the WHOLE proposal to review — it cannot be combined with opKey.",
        });
      }

      const proposal = await db.query.proposals.findFirst({
        where: eq(proposals.id, input.proposalId),
      });
      // A personal request is its person's alone: anyone else gets NOT_FOUND.
      if (proposal) assertNotPersonalRequestOfAnother(proposal, userId);

      if (!proposal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Proposal not found",
        });
      }
      // D3: undo executes with the reviewer's authority — where the key reaches.
      assertMayDecideProposalAt(
        "approve",
        "undo",
        await withProposalTargetPlace(proposal)
      );

      // Recovery: a proposal already in the TERMINAL `reverted` status can be
      // re-proposed back to PENDING — but ONLY via reopen (a plain `revert({})`
      // on a reverted proposal has nothing left to invert and stays rejected).
      // This rescues proposals that were reverted (un-materialized) under the
      // OLD backend and are now stranded in REVERTED. The inverse is NOT re-run
      // (entities are already un-materialized); we skip straight to PENDING.
      const isRevertedReopen =
        proposal.status === ProposalStatus.REVERTED && input.reopen === true;

      // A removal that stopped midway (or was rejected, withdrawn, expired with
      // records already gone): what it removed can be put back all the same.
      const isUnfinishedRemoval =
        proposal.status !== ProposalStatus.APPROVED &&
        proposal.status !== ProposalStatus.AUTO_APPROVED &&
        proposal.status !== ProposalStatus.REVERTED &&
        readDeletePack(proposal.data) !== null &&
        hasAppliedItems(proposal.data);

      // Only an applied proposal can be reverted (or a reverted one re-proposed).
      if (
        proposal.status !== ProposalStatus.APPROVED &&
        proposal.status !== ProposalStatus.AUTO_APPROVED &&
        !isRevertedReopen &&
        !isUnfinishedRemoval
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Only approved or auto-approved proposals can be reverted (status: ${proposal.status}).`,
        });
      }

      // Authority — the SHARED ladder, not a fourth inline copy.
      //
      // ⚠️ CORRECTED 2026-09-07. This block used to inline
      // `canReviewProposal({..., isOwner: proposalData?.sourceId === userId})`
      // and wrap the WHOLE check in `if (proposal.workspaceId)`. Its comment
      // claimed "SAME policy as approve", which had become false twice over:
      //
      //  1. NO AGENT-CLASS FLOOR. `data.sourceId` is the ACTING AGENT on the
      //     dev-approval and stage-gate doors, and a pod-wide agent key arrives
      //     with `ctx.userId` = its own user row (`access/key-identity.ts`:
      //     `effectiveUserId = linkedUserId ?? keyRecord.userId`). So `isOwner`
      //     was true for the agent, with no membership, and it could revert its
      //     own approved proposal. `revert({reopen:true})` returns it to
      //     PENDING — which, with the author-amend rung and `patch`, is a full
      //     un-approve → re-patch → await-reapproval loop.
      //  2. POD-WIDE PROPOSALS GOT NO CHECK AT ALL. The skip was described as
      //     "mirroring approve", but approve does NOT skip: its pod-wide branch
      //     narrows to owner-or-pod-admin inside `computeCanReviewApproval`.
      //
      // Door parity settles that this was a miss, not a decision: Hub REST has
      // blocked agent credentials on revert all along
      // (`hub-protocol/rest/_shared.ts` → `rejectAgentReviewer(c, "revert")`,
      // 403). tRPC did not. One rule, two doors, one of them open.
      //
      // `purpose: "approve"` because a revert IS a decision — it un-does an
      // approved write — not an edit.
      const { allowed: canRevert, reason: revertReason } =
        await computeCanReviewApproval({
          proposal,
          userId,
          roster: rosterReadFor(ctx),
          purpose: "approve",
          actingAgentUserId: ctx.agentUserId,
        });
      if (!canRevert) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: reviewRefusalMessage(revertReason, "revert"),
        });
      }
      // To decide here is not to change the role this would write.
      const roleRefusal = await roleUndoRefusal(proposal.data, userId);
      if (roleRefusal) {
        throw new TRPCError({ code: "FORBIDDEN", message: roleRefusal });
      }

      // Reverted → re-propose: the entities are ALREADY un-materialized (this
      // backend's earlier revert, or the OLD backend that stranded the proposal
      // in REVERTED). Do NOT run the inverse again — it would try to re-delete
      // already-deleted rows. Skip straight to returning it to PENDING, keeping
      // `data` (incl. `operations`) intact so a re-accept re-materializes, and
      // clear the review stamp so it re-surfaces as actionable. Re-emit the
      // pending notification exactly as the approved→reopen tail does. The CAS
      // guards the double-reopen race by only matching a still-REVERTED row.
      if (isRevertedReopen) {
        const reopenedAt = new Date();
        const flipped = await transitionProposal(db, {
          to: ProposalStatus.PENDING,
          from: [ProposalStatus.REVERTED],
          set: {
            reviewedBy: null,
            reviewedAt: null,
            // Same rule as the approved→reopen tail below: the entity-update
            // stamps left on the record (kept keys) are dropped, so a
            // re-approval stamps fresh. In SQL, so a concurrent write to
            // `data` is never overwritten by this row's stale copy.
            data: drizzleSql`case when jsonb_typeof(${proposals.data} #> '{materialized,propertyDiffs}') = 'array' then jsonb_set(${proposals.data}, '{materialized,propertyDiffs}', '[]'::jsonb) else ${proposals.data} end`,
            updatedAt: reopenedAt,
          },
          where: and(
            eq(proposals.id, input.proposalId),
            eq(proposals.status, ProposalStatus.REVERTED)
          ),
        }).returning({ id: proposals.id });

        if (flipped.length === 0) {
          // A concurrent reopen already moved it back to the queue — idempotent.
          return { success: true, reopened: true, alreadyReopened: true };
        }

        emitProposalReviewed(
          input.proposalId,
          proposal.workspaceId,
          "reopened",
          userId
        );

        return { success: true, reopened: true };
      }

      // ── ONE item ────────────────────────────────────────────────────────────
      // The narrowed plan runs through the SAME undo engine; the record keeps
      // naming what is still live, the op is marked so a second revert is a
      // no-op, and the proposal only flips to `reverted` once nothing is left.
      if (input.opKey) {
        const opPlan = planProposalOpRevert(
          {
            status: proposal.status,
            targetType: proposal.targetType,
            targetId: proposal.targetId,
            proposalType: proposal.proposalType,
            data: proposal.data,
          },
          input.opKey
        );
        if (opPlan.kind === "unknown_op") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `No item '${opPlan.opKey}' on this proposal. Items: ${opPlan.available.slice(0, 30).join(", ") || "(none recorded)"}`,
          });
        }
        if (opPlan.kind === "refused") {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: opPlan.reason,
          });
        }
        if (opPlan.kind === "unsupported") {
          throw new TRPCError({
            code: "NOT_IMPLEMENTED",
            message: opPlan.reason,
          });
        }
        const emptyReverted: CompleteMaterializedRecord = {
          entityIds: [],
          relationIds: [],
          documentIds: [],
        };
        if (opPlan.kind === "already_reverted") {
          return {
            success: true,
            opKey: opPlan.opKey,
            alreadyReverted: true,
            revertedAt: opPlan.revertedAt,
            reverted: emptyReverted,
          };
        }

        await assertMayPutRecordsBack(opPlan.plan, userId);

        const recordSize = (r: CompleteMaterializedRecord) =>
          (r.entityIds?.length ?? 0) +
          (r.relationIds?.length ?? 0) +
          (r.documentIds?.length ?? 0) +
          (r.facetIds?.length ?? 0) +
          (r.skillIds?.length ?? 0) +
          (r.automationIds?.length ?? 0) +
          (r.ruleIds?.length ?? 0) +
          (r.playbookIds?.length ?? 0) +
          (r.viewIds?.length ?? 0) +
          (r.rowPatches?.length ?? 0) +
          (r.propertyDiffs?.length ?? 0);
        const at = new Date();
        let liveLeft = -1;
        const opData =
          proposal.data && typeof proposal.data === "object"
            ? (proposal.data as StoredProposalData)
            : ({} as StoredProposalData);
        const creations = await revertProposalCreations({
          proposal: {
            id: proposal.id,
            workspaceId: proposal.workspaceId ?? null,
            sessionId: proposal.sessionId ?? null,
            data: proposal.data,
          },
          plan: opPlan.plan,
          userId,
          pass: revertPass,
          // The record, the item mark and the status flip land in the SAME
          // transaction as the undo, compare-and-set on `updatedAt`: two quick
          // item undos cannot write over each other's record — the loser rolls
          // its whole undo back and gets CONFLICT.
          writeInTransaction: async (tx, outcome) => {
            const live = outcome.skipped.filter(
              (s) => s.reason !== "already_reverted"
            );
            // Nothing undone because everything left was edited since: the
            // proposal stands, nothing to record.
            if (recordSize(outcome.undone) === 0 && live.length > 0) return;
            // Marked only when nothing of the item is still standing — an item
            // skipped because it was edited stays revertable later.
            const record =
              live.length === 0
                ? markOpsReverted(
                    outcome.remaining,
                    opPlan.opKeys,
                    userId,
                    at.toISOString()
                  )
                : outcome.remaining;
            liveLeft = recordSize(record);
            const nextData = {
              ...opData,
              materialized: record,
              revertedMaterialized: mergeMaterializedRecords(
                (
                  opData as {
                    revertedMaterialized?: CompleteMaterializedRecord;
                  }
                ).revertedMaterialized,
                outcome.undone
              ),
            } as unknown as StoredProposalData;
            const stillApplied = and(
              eq(proposals.id, input.proposalId),
              proposalUnchangedSince(proposal.updatedAt),
              inArray(proposals.status, [
                ProposalStatus.APPROVED,
                ProposalStatus.AUTO_APPROVED,
              ])
            );
            // The last live item undone reverts the proposal (status door);
            // otherwise only its record moves.
            const flipped =
              liveLeft === 0
                ? await transitionProposal(tx, {
                    to: ProposalStatus.REVERTED,
                    set: {
                      data: nextData,
                      reviewedBy: userId,
                      reviewedAt: at,
                      updatedAt: at,
                    },
                    where: stillApplied,
                  }).returning({ id: proposals.id })
                : await tx
                    .update(proposals)
                    .set({ data: nextData, updatedAt: at })
                    .where(stillApplied)
                    .returning({ id: proposals.id });
            if (flipped.length === 0) {
              throw new TRPCError({
                code: "CONFLICT",
                message:
                  "This proposal changed while the item was being reverted — nothing was undone. Try again.",
              });
            }
          },
        });
        const stillLive = creations.skipped.filter(
          (s) => s.reason !== "already_reverted"
        );
        const opSkips = stillLive.map(revertSkipView);
        // An item that rewrote an entity's body: the body goes back too, only
        // while it still holds what the item wrote.
        if (liveLeft !== -1) {
          for (const skip of await undoBodyEdits(
            opPlan.plan.documentEdits,
            userId
          )) {
            opSkips.push(revertSkipView(skip));
          }
        }
        if (liveLeft === -1) {
          return {
            success: false,
            nothingReverted: true,
            opKey: input.opKey,
            reverted: emptyReverted,
            skipped: opSkips,
            partialFailures: stillLive.map(
              (s) => `${describeRevertTarget(s.target)} (${s.detail})`
            ),
          };
        }
        await auditLog({
          subjectType: "proposal",
          action: "delete",
          phase: "completed",
          subjectId: input.proposalId,
          userId,
          workspaceId: proposal.workspaceId ?? undefined,
          data: {
            ...requestEventData(
              { ...proposal, userId: proposal.subjectUserId ?? userId },
              {
                reverted: true,
                opKey: input.opKey,
                opKeys: opPlan.opKeys,
                sourceProposalId: input.proposalId,
                revertReason: input.reason,
                deletedEntityIds: creations.undone.entityIds,
                deletedRelationIds: creations.undone.relationIds,
              }
            ),
            sourceProposalId: input.proposalId,
          },
          source: "api",
        });
        // The last item undone reverts the whole receipt: its earned grant
        // may pause (founder Q3). Non-fatal.
        if (liveLeft === 0) await pauseRuleOfUndoneReceipt(proposal.data);
        return {
          success: stillLive.length === 0,
          opKey: input.opKey,
          opKeys: opPlan.opKeys,
          reverted: { ...creations.undone, documentIds: [] },
          ...(liveLeft === 0 ? { proposalReverted: true } : {}),
          ...(opSkips.length > 0
            ? {
                skipped: opSkips,
                partialFailures: stillLive.map(
                  (s) => `${describeRevertTarget(s.target)} (${s.detail})`
                ),
              }
            : {}),
          ...(proposal.externalDispatchedAt
            ? {
                permanent: {
                  reason: "external_dispatched" as const,
                  at: proposal.externalDispatchedAt.toISOString(),
                },
              }
            : {}),
        };
      }

      // Compute the inverse from the proposal's own data. Fail loud on anything
      // we can't safely undo (update/delete, or a create with no recorded ids).
      const plan = planProposalRevert({
        status: proposal.status,
        targetType: proposal.targetType,
        targetId: proposal.targetId,
        proposalType: proposal.proposalType,
        data: proposal.data,
      });

      if (plan.kind === "unsupported") {
        throw new TRPCError({
          code: "NOT_IMPLEMENTED",
          message: plan.reason,
        });
      }
      await assertMayPutRecordsBack(plan, userId);
      if (isUnfinishedRemoval) {
        return undoUnfinishedRemoval({
          proposalId: input.proposalId,
          workspaceId: proposal.workspaceId,
          userId,
          reason: input.reason,
        });
      }

      if (
        proposal.workspaceId &&
        !(await getWorkspaceMembership(db, proposal.workspaceId, userId))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "No workspace access",
        });
      }

      // Apply the inverse. These shapes:
      //   - "delete-creations": the proposal CREATED rows — undo by deleting
      //     them through the SAME canonical routers approve uses, so the undo
      //     is governed and emits its own delete events. Idempotent (entities
      //     delete soft/hard-deletes by id; relations/documents delete by id)
      //     so a partial earlier revert can be retried safely.
      //   - "restore-delete": the proposal DELETED an entity (soft-delete) —
      //     undo by clearing `deletedAt` directly, guarded against the row
      //     having since been hard-purged. Also the legacy fallback for merge
      //     proposals that only stamped loserId (partial unmerge).
      //   - "restore-document": the proposal DELETED a document (soft-delete):
      //     `restoreDocument`, which finds it as it was.
      //   - "restore-records": the proposal removed MANY records in one act —
      //     they come back together, where still as it left them.
      //   - "unmerge": full entity-merge inverse via unmergeEntities.
      let deleted: CompleteMaterializedRecord = {
        entityIds: [],
        relationIds: [],
        documentIds: [],
      };
      const failures: string[] = [];
      // delete-creations only: what the undo engine left alone, and the record
      // of what is still live afterwards.
      let liveSkips: ReturnType<typeof revertSkipView>[] = [];
      let remainingRecord: CompleteMaterializedRecord | undefined;
      let undoneRecord: CompleteMaterializedRecord | undefined;
      let restoredEntityId: string | undefined;
      let restoredDocumentId: string | undefined;
      let restoredRecords:
        Awaited<ReturnType<typeof restoreDeletePack>> | undefined;
      let unmerged: { winnerId: string; loserId: string } | undefined;

      if (plan.kind === "unmerge") {
        const existingData =
          proposal.data && typeof proposal.data === "object"
            ? (proposal.data as StoredProposalData & {
                previousWinnerSnapshot?: {
                  title?: string | null;
                  preview?: string | null;
                  properties?: Record<string, unknown>;
                  documentId?: string | null;
                  systemData?: Record<string, unknown>;
                };
                previousLoserSnapshot?: {
                  title?: string | null;
                  preview?: string | null;
                  properties?: Record<string, unknown>;
                  documentId?: string | null;
                  systemData?: Record<string, unknown>;
                };
                sourceId?: string;
                materialized?: ProposalMaterializedRecord;
              })
            : undefined;
        const mergeStamp = existingData?.materialized?.merge;
        if (!mergeStamp || !existingData?.previousWinnerSnapshot) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Cannot unmerge — merge invertibility stamp or previousWinnerSnapshot missing.",
          });
        }

        // Run as the data owner (same as merge approve), not the reverter.
        const ownerUserId =
          (typeof existingData.sourceId === "string" &&
            existingData.sourceId) ||
          userId;

        try {
          const workspaceId = proposal.workspaceId ?? null;
          const loserId = plan.loserId;
          const winnerId = plan.winnerId;
          const result = await unmergeEntities(db, {
            winnerId,
            loserId,
            userId: ownerUserId,
            previousWinnerSnapshot: existingData.previousWinnerSnapshot,
            previousLoserSnapshot: existingData.previousLoserSnapshot,
            materialized: mergeStamp as MergeMaterializedStamp,
            // The winner's update and the loser's restore are owed in the
            // unmerge's own transaction (durable events W-d1).
            alsoOwe: async (tx): Promise<OwedEvent[]> => {
              const [winner] = await tx
                .select({ type: entities.type })
                .from(entities)
                .where(eq(entities.id, winnerId))
                .limit(1);
              return [
                await oweEvent(tx, {
                  subjectType: "entity",
                  action: "update",
                  subjectId: winnerId,
                  userId: ownerUserId,
                  workspaceId,
                  data: {
                    reason: "entity.unmerge",
                    loserId,
                    profileSlug: winner?.type ?? undefined,
                  },
                  delivery: "full",
                }),
                await oweEvent(tx, {
                  subjectType: "entity",
                  action: "restore",
                  subjectId: loserId,
                  userId,
                  workspaceId,
                  data: { reason: "entity.unmerge", winnerId },
                  delivery: "full",
                }),
              ];
            },
          });
          unmerged = { winnerId: result.winnerId, loserId: result.loserId };
          await dispatchOwed(
            (result.alsoOwed as OwedEvent[] | undefined) ?? []
          );
        } catch (err) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              err instanceof Error ? err.message : "Entity unmerge failed",
          });
        }

        restoredEntityId = plan.loserId;
      } else if (plan.kind === "restore-delete") {
        const [entityRow] = await db
          .select({ id: entities.id, deletedAt: entities.deletedAt })
          .from(entities)
          .where(eq(entities.id, plan.entityId))
          .limit(1);

        if (!entityRow) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message:
              "Cannot restore — the entity was permanently purged and no longer exists.",
          });
        }

        if (entityRow.deletedAt !== null) {
          // The restore and its fact commit together (durable events W-d1),
          // and only a row this call really restored owes one.
          const entityId = plan.entityId;
          const owed = await db.transaction(async (tx) => {
            const restored = await tx
              .update(entities)
              .set({ deletedAt: null, updatedAt: new Date() })
              .where(
                and(eq(entities.id, entityId), isNotNull(entities.deletedAt))
              )
              .returning({ id: entities.id });
            if (restored.length === 0) return null;
            return oweEvent(tx, {
              subjectType: "entity",
              action: "restore",
              subjectId: entityId,
              userId,
              workspaceId: proposal.workspaceId ?? null,
              data: {},
              delivery: "full",
            });
          });
          if (owed) await dispatchOwed(owed);
        }
        // else: already restored (e.g. a concurrent revert won) — idempotent no-op.

        restoredEntityId = plan.entityId;
      } else if (plan.kind === "restore-document") {
        // An approved document delete: back as it was, by whoever may decide
        // on it. Already back = an idempotent no-op.
        const { restoreDocument } =
          await import("../services/document-delete/restore-document.js");
        await restoreDocument({
          documentId: plan.documentId,
          userId,
          sessionId: ctx.sessionId ?? null,
        });
        restoredDocumentId = plan.documentId;
      } else if (plan.kind === "restore-records") {
        restoredRecords = await restoreDeletePack(plan.records);
        const lost = restoredRecords.notRestored.length;
        if (lost > 0) {
          failures.push(notRestoredSentence(lost, plan.records.length));
        }
      } else if (plan.kind === "move-status-back") {
        // FB1020 B3: a status move is undone by moving it BACK through the
        // one status door, as the person undoing it — its checks, its event
        // and its automations run like any move. Compare-and-set: only while
        // the thing still holds what the move set; a status someone changed
        // since is theirs, and nothing is undone.
        const { resolveStatusMoveTarget } = await import("@synap/database");
        const { moveStatus } =
          await import("../services/lifecycle/move-status.js");
        const target = await resolveStatusMoveTarget(db, {
          entityId: plan.entityId,
          role: plan.role,
          facetId: plan.facetId,
          workspaceId: proposal.workspaceId ?? null,
        });
        if (!target.ok) {
          throw new TRPCError({ code: "NOT_FOUND", message: target.reason });
        }
        const current = target.target.current;
        if (current !== plan.movedTo && current !== plan.restoreTo) {
          return {
            success: false,
            nothingReverted: true,
            reverted: deleted,
            partialFailures: [
              `the status was changed since (now "${current ?? "none"}"), so it was kept`,
            ],
          };
        }
        if (current === plan.movedTo) {
          const moved = await moveStatus({
            entityId: plan.entityId,
            role: plan.role,
            facetId: plan.facetId,
            expectedFrom: plan.movedTo,
            to: plan.restoreTo,
            actor: { kind: "human", userId },
            workspaceId: proposal.workspaceId ?? null,
            reason: "Undo",
          });
          if (moved.status !== "moved" && moved.status !== "unchanged") {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Undo could not move the status back (${moved.status}${
                "reason" in moved && moved.reason ? `: ${moved.reason}` : ""
              }).`,
            });
          }
        }
        // else: already back where it was — idempotent no-op.
      } else if (plan.kind === "restore-document-edit") {
        // Decision 6c5e9642: put back each recorded part of the document
        // (a section, the body, the name) ONLY while it still holds what the
        // edit wrote, as a new revision through the one content door. Parts
        // edited since are kept and named — never a version restore.
        const { undoDocumentEdit } =
          await import("../services/document-patch/undo-document-edit.js");
        const undone = await undoDocumentEdit({ edit: plan.edit, userId });
        liveSkips = undone.skipped.map(revertSkipView);
        for (const s of undone.skipped) {
          failures.push(`${describeRevertTarget(s.target)} (${s.detail})`);
        }
        if (undone.restored === 0) {
          // Every part was changed since: the edit still stands.
          return {
            success: false,
            nothingReverted: true,
            reverted: deleted,
            skipped: liveSkips,
            partialFailures: failures,
          };
        }
      } else if (plan.kind === "restore-board-pieces") {
        // Pieces kept or changed since are left as they are and named.
        const { undoBoardPieces } =
          await import("../services/whiteboards/undo-own-pending.js");
        const undone = await undoBoardPieces({ record: plan.record, userId });
        for (const id of undone.left) {
          failures.push(
            `board piece ${id} (it was kept or changed since, so it was left)`
          );
        }
        if (undone.restored.length === 0) {
          return {
            success: false,
            nothingReverted: true,
            reverted: deleted,
            partialFailures: failures,
          };
        }
      } else {
        // Everything the record names — entities, relations, facets, config
        // rows, and what a merge overwrote — through the ONE undo engine: one
        // transaction, untouched rows only, retire-not-destroy. This used to be
        // a per-row best-effort loop with no transaction and no untouched
        // check: a half-applied undo that deleted rows the user had edited.
        // Items changed since are SKIPPED and named on the receipt.
        const creations = await revertProposalCreations({
          proposal: {
            id: proposal.id,
            workspaceId: proposal.workspaceId ?? null,
            sessionId: proposal.sessionId ?? null,
            data: proposal.data,
          },
          plan,
          userId,
          pass: revertPass,
        });
        undoneRecord = creations.undone;
        remainingRecord = creations.remaining;
        deleted = { ...creations.undone, documentIds: [] };
        const stillLive = creations.skipped.filter(
          (s) => s.reason !== "already_reverted"
        );
        liveSkips = stillLive.map(revertSkipView);
        for (const s of stillLive) {
          failures.push(`${describeRevertTarget(s.target)} (${s.detail})`);
        }
        // Bodies the run rewrote (a re-import's `update_entity` with a body):
        // each put back only while it still holds what the run wrote.
        for (const skip of await undoBodyEdits(plan.documentEdits, userId)) {
          liveSkips.push(revertSkipView(skip));
          failures.push(
            `${describeRevertTarget(skip.target)} (${skip.detail})`
          );
        }

        // Documents a document-create proposal made: the governed soft delete,
        // so what the person wrote in one since can still be restored. One
        // already deleted has nothing left to undo.
        const documentFailures: string[] = [];
        for (const documentId of plan.documentIds) {
          try {
            const { deleteCreatedDocument } =
              await import("../services/document-delete/delete-document.js");
            if (await deleteCreatedDocument({ documentId, userId }))
              deleted.documentIds!.push(documentId);
          } catch (err) {
            logger.warn({ err, documentId }, "revert: document delete failed");
            documentFailures.push(`document ${documentId}`);
          }
        }
        failures.push(...documentFailures);

        const revertedCount =
          (creations.undone.entityIds?.length ?? 0) +
          (creations.undone.relationIds?.length ?? 0) +
          (creations.undone.facetIds?.length ?? 0) +
          (creations.undone.skillIds?.length ?? 0) +
          (creations.undone.automationIds?.length ?? 0) +
          (creations.undone.ruleIds?.length ?? 0) +
          (creations.undone.propertyDiffs?.length ?? 0) +
          (creations.undone.rowPatches?.length ?? 0) +
          (creations.undone.sessionIds?.length ?? 0) +
          (creations.undone.projectIds?.length ?? 0) +
          (creations.undone.linkIds?.length ?? 0) +
          deleted.documentIds!.length;
        if (revertedCount === 0) {
          // Nothing was undone because everything left was CHANGED since —
          // the proposal still stands. Report it without flipping the status:
          // "reverted" on a proposal whose rows are all still there is a lie.
          if (stillLive.length > 0) {
            return {
              success: false,
              nothingReverted: true,
              reverted: deleted,
              skipped: liveSkips,
              partialFailures: failures,
            };
          }
          // Every delete that was attempted FAILED — fail loud rather than
          // flip the proposal to reverted with no effect.
          if (documentFailures.length > 0) {
            throw new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: `Revert failed — could not undo: ${documentFailures.join(", ")}`,
            });
          }
          // Otherwise every row was already gone: nothing left to undo, and
          // flipping to reverted below is the truth.
        }
      }

      const revertedAt = new Date();
      const existingData =
        proposal.data && typeof proposal.data === "object"
          ? (proposal.data as StoredProposalData)
          : ({} as StoredProposalData);
      const revertedPayload: StoredProposalData = {
        ...existingData,
        revertedBy: userId,
        revertedAt: revertedAt.toISOString(),
        revertReason: input.reason,
        ...(restoredRecords
          ? {
              outcomes: outcomesAfterRestore(existingData, {
                restored: restoredRecords.restored,
                lost: restoredRecords.notRestored,
                userId,
                reopen: input.reopen,
              }),
            }
          : {}),
        // The record keeps naming only what is still live (the skipped items);
        // what was undone moves to `revertedMaterialized` for audit. A
        // re-accept after `reopen` then merges onto the leftovers, never onto
        // rows that are already gone.
        ...(remainingRecord && undoneRecord
          ? {
              materialized: remainingRecord,
              revertedMaterialized: mergeMaterializedRecords(
                (
                  existingData as {
                    revertedMaterialized?: CompleteMaterializedRecord;
                  }
                ).revertedMaterialized,
                undoneRecord
              ),
            }
          : {}),
      } as StoredProposalData;
      // `reopen` returns the proposal to review: its entity-update stamps
      // (kept keys included) describe a write that is no longer this
      // proposal's to undo. Drop them, so a re-approval stamps FRESH from the
      // entity as it then stands — merged onto a stale stamp, the older
      // "before" would win and a later undo would overwrite a value the
      // person deliberately kept.
      const reopenedRecord = revertedPayload.materialized as
        CompleteMaterializedRecord | undefined;
      if (input.reopen && reopenedRecord?.propertyDiffs) {
        revertedPayload.materialized = {
          ...reopenedRecord,
          propertyDiffs: [],
        } as CompleteMaterializedRecord;
      }

      // Flip status, but only from an applied state — guards the double-revert
      // race: two concurrent calls both pass the precheck, but the loser's
      // UPDATE matches 0 rows (status already moved off applied) and we treat
      // that as "already reverted" rather than reverting twice.
      //
      // `reopen` (Re-propose): return to PENDING instead of the terminal
      // REVERTED so the proposal can be re-accepted. The inverse was already
      // applied above (created rows soft-deleted); we KEEP the original payload
      // (`revertedPayload` retains `...existingData`, incl. `operations`) so a
      // re-accept re-materializes everything, and clear the review stamp so it
      // re-surfaces as actionable — while still recording revertedBy/revertedAt
      // in `data` for audit (which does NOT block re-acceptance).
      const flipped = await transitionProposal(db, {
        to: input.reopen ? ProposalStatus.PENDING : ProposalStatus.REVERTED,
        from: [ProposalStatus.APPROVED, ProposalStatus.AUTO_APPROVED],
        set: {
          data: revertedPayload,
          ...(input.reopen
            ? { reviewedBy: null, reviewedAt: null }
            : { reviewedBy: userId, reviewedAt: revertedAt }),
          updatedAt: revertedAt,
        },
        where: and(
          eq(proposals.id, input.proposalId),
          proposalUnchangedSince(proposal.updatedAt),
          inArray(proposals.status, [
            ProposalStatus.APPROVED,
            ProposalStatus.AUTO_APPROVED,
          ])
        ),
      }).returning({ id: proposals.id });

      if (flipped.length === 0) {
        // Two causes, told apart by the row as it stands. Still applied ⇒
        // another write landed on the proposal meanwhile: CONFLICT, never a
        // silent overwrite of its record. LIMIT, stated: this undo already
        // committed above; a retry is safe (retired rows read already_reverted).
        const [current] = await db
          .select({ status: proposals.status })
          .from(proposals)
          .where(eq(proposals.id, input.proposalId))
          .limit(1);
        if (
          current?.status === ProposalStatus.APPROVED ||
          current?.status === ProposalStatus.AUTO_APPROVED
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "This proposal changed while it was being reverted — its record was not overwritten. Try again: what was already undone stays undone.",
          });
        }
        // A concurrent revert won; the rows are already undone. Report success
        // without double-auditing.
        return {
          success: true,
          reverted: deleted,
          alreadyReverted: true,
          ...(restoredEntityId ? { restoredEntityId } : {}),
        };
      }

      // An undone RECEIPT may pause the earned grant that decided it: two
      // undos within 30 days (founder Q3). Non-fatal: the undo has happened.
      await pauseRuleOfUndoneReceipt(proposal.data);

      // Audit the undo: a record that this proposal was reverted, plus a
      // best-effort delete.completed / restore.completed for the target
      // subject for attribution.
      await auditLog({
        subjectType: "proposal",
        action:
          restoredEntityId || restoredDocumentId || restoredRecords
            ? "restore"
            : "delete",
        phase: "completed",
        subjectId: input.proposalId,
        userId,
        workspaceId: proposal.workspaceId ?? undefined,
        data: {
          ...requestEventData(
            { ...proposal, userId: proposal.subjectUserId ?? userId },
            {
              reverted: true,
              sourceProposalId: input.proposalId,
              revertReason: input.reason,
              deletedEntityIds: deleted.entityIds,
              deletedRelationIds: deleted.relationIds,
              deletedDocumentIds: deleted.documentIds,
              ...(restoredEntityId ? { restoredEntityId } : {}),
              ...(restoredDocumentId ? { restoredDocumentId } : {}),
              // One line for the act, never one per record.
              ...(restoredRecords
                ? { restoredCount: restoredRecords.restored.length }
                : {}),
              ...(unmerged
                ? {
                    unmergeWinnerId: unmerged.winnerId,
                    unmergeLoserId: unmerged.loserId,
                  }
                : {}),
            }
          ),
          sourceProposalId: input.proposalId,
        },
        source: "api",
      });

      // The restored entity's fact was owed with its restore, above.

      // Feedback signal — a human reverted an auto-approved capture, i.e.
      // rejected the whole AI decision behind it (not just one field). Only
      // capture-originated proposals carry a decision-scoped correlationId
      // worth scoring. Best-effort: never fail the revert over an audit hiccup.
      if (
        proposal.status === ProposalStatus.AUTO_APPROVED &&
        proposal.proposalType === "capture.graph" &&
        proposal.correlationId
      ) {
        await emitAiCorrection({
          action: "revert",
          userId,
          subjectId: input.proposalId,
          workspaceId: proposal.workspaceId ?? undefined,
          data: {
            kind: AI_KIND.CAPTURE,
            correlationId: proposal.correlationId,
          },
        });
      }

      // Re-propose: the proposal is back in the PENDING queue — re-surface it
      // the SAME way `reopen` (rejected → pending) does. `emitProposalReviewed`
      // for "reopened" is a realtime-only refresh (no approve/reject side
      // effects, no notification clear), moving the item back into the pending
      // queue on every client so it is actionable again.
      if (input.reopen) {
        emitProposalReviewed(
          input.proposalId,
          proposal.workspaceId,
          "reopened",
          userId
        );
      }

      return {
        success: true,
        reverted: deleted,
        ...(input.reopen ? { reopened: true } : {}),
        ...(restoredEntityId ? { restoredEntityId } : {}),
        ...(restoredRecords
          ? { restoredCount: restoredRecords.restored.length }
          : {}),
        ...(failures.length > 0 ? { partialFailures: failures } : {}),
        // Items left alone because they were changed since — structured, so a
        // surface can say WHY each one is still there.
        ...(liveSkips.length > 0 ? { skipped: liveSkips } : {}),
        // An external side effect (a message sent, a provider action) has no
        // inverse: the local rows were undone, the send was not.
        ...(proposal.externalDispatchedAt
          ? {
              permanent: {
                reason: "external_dispatched" as const,
                at: proposal.externalDispatchedAt.toISOString(),
              },
            }
          : {}),
      };
    }),

  /**
   * Batch approve multiple proposals in a single call.
   * The frontend handles selection; this processes the IDs.
   * Each proposal goes through the same ownership + materialization flow.
   */
  batchApprove: protectedProcedure
    .input(
      z.object({
        proposalIds: z.array(z.string()).min(1).max(PROPOSAL_BATCH_MAX),
        comment: z.string().optional(),
        /**
         * Diff-scoped approval, PER PROPOSAL — `proposalId → the
         * `revisionHistory.length` the client RENDERED for that row.
         *
         * Single `approve` has carried `expectedRevision` since Slice 5; this
         * door never got it, so the BULK control — where a human commits many
         * decisions at once, and is least likely to re-read each — was the one
         * approve path with no consent binding at all. A proposal revised after
         * the queue was rendered would be approved against content nobody saw.
         *
         * A map rather than an array: positional pairing with `proposalIds`
         * would silently mis-bind if a caller ever filtered one list and not the
         * other, and that is precisely the class of defect this guard exists to
         * catch. Omitted ids simply are not diff-scoped (the same backward
         * -compatible no-op `assertReviewedRevision` already implements), so a
         * caller may supply revisions for the rows it rendered and omit the rest
         * — never a fabricated 0, which would positively claim "I read revision
         * zero" and PASS for every never-revised proposal.
         */
        expectedRevisions: z
          .record(z.string(), z.number().int().nonnegative())
          .optional(),
        /**
         * Per-proposal weak same-name choice. A present key is that item's
         * `identityResolution`. An absent key is today's approve. A composite
         * item cannot name a verb per op from a batch.
         */
        resolutions: identityResolutionByRefInput.optional(),
        /**
         * Proof of presence (W3), PER PROPOSAL: `proposalId → proof`, one
         * challenge each. A sensitive item without one fails alone
         * (`PRESENCE_REQUIRED`); the others are still applied.
         */
        presenceByProposal: z
          .record(z.string(), presenceProofSchema)
          .optional(),
        /**
         * ONE proof of presence for the whole batch (founder, 15 Dec 2026,
         * decision d3bf0b7b): the person signed a challenge naming `set`
         * (`presence.challenge {approvalSet}`: proposal id → revision). It
         * is verified and consumed ONCE, before any item applies, and covers
         * an item only when that item is in `set` at the revision
         * `expectedRevisions` binds it to. A refused set refuses every item
         * it names; an item outside it needs its own proof.
         */
        presenceSet: z
          .object({
            proof: presenceProofSchema,
            set: z
              .record(z.string().uuid(), z.number().int().nonnegative())
              .refine(
                (m) =>
                  Object.keys(m).length > 0 &&
                  Object.keys(m).length <= PROPOSAL_BATCH_MAX,
                { message: `1 to ${PROPOSAL_BATCH_MAX} proposals` }
              ),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("approve");
      // An agent caller is refused PER ITEM (first statement of the loop), so
      // the batch reports each refusal in its results.
      const userId = requireUserId(ctx.userId);
      // The set's proof, once, before the loop: an agent caller is refused
      // per item before any proof matters.
      let presenceSet:
        | { proof: ApprovalSetProof }
        | { refusal: Error; signed: readonly string[] }
        | null = null;
      if (input.presenceSet) {
        try {
          presenceSet = {
            proof: await verifyPresenceForApprovalSet({
              userId,
              set: input.presenceSet.set,
              proof: input.presenceSet.proof,
              door: "trpc.proposals.batchApprove",
            }),
          };
        } catch (err) {
          if (!(err instanceof Error)) throw err;
          presenceSet = {
            refusal: err,
            signed: Object.keys(input.presenceSet.set),
          };
        }
      }
      const results: ApproveManyItem[] = [];
      for (const proposalId of input.proposalIds) {
        results.push(
          await approveOneOfMany({
            ctx,
            userId,
            proposalId,
            expectedRevision: input.expectedRevisions?.[proposalId],
            resolution: input.resolutions?.[proposalId],
            presence: input.presenceByProposal?.[proposalId],
            presenceSet,
            comment: input.comment,
            door: "trpc.proposals.batchApprove",
            // "Approve all" takes an acting item too, bound to the revision
            // the person saw (founder, 15 Dec 2026, decision d3bf0b7b).
            actingBound: true,
          })
        );
      }

      return { results };
    }),

  /**
   * Approve a whole session's proposals from its page, in the order what they
   * make depends on each other (`sessionApprovalOrder`: a space before its
   * kinds, a kind before its lifecycle, a playbook before the automation that
   * runs it). Only the proposals the page rendered are approved, each bound
   * to the revision it rendered (`expectedRevisions`). An item that acts on
   * its own may pass here — the session page shows it whole — never from a
   * list or an inbox. Each item goes through the same door and checks as
   * `batchApprove`; a large plan is handed to the background job, as single
   * approve does.
   *
   * It stops at the first step that does not apply: a later step may need
   * it, so every step after it is `not_attempted`. A plan handed to the
   * background job stops it the same way, until that plan has applied. An id
   * the session does not hold is refused and nothing is attempted.
   */
  approveSession: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        /** `proposalId → revisionHistory.length` the session page rendered. */
        expectedRevisions: z
          .record(z.string().uuid(), z.number().int().nonnegative())
          .refine(
            (m) =>
              Object.keys(m).length > 0 &&
              Object.keys(m).length <= PROPOSAL_BATCH_MAX,
            { message: `1 to ${PROPOSAL_BATCH_MAX} proposals` }
          ),
        comment: z.string().optional(),
        presenceByProposal: z
          .record(z.string(), presenceProofSchema)
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("approve");
      const userId = requireUserId(ctx.userId);
      refuseAgentProposalApprover(ctx);
      const ids = Object.keys(input.expectedRevisions);
      const read = await db.query.proposals.findMany({
        columns: {
          id: true,
          sessionId: true,
          proposalType: true,
          targetType: true,
          data: true,
          createdAt: true,
        },
        where: and(
          inArray(proposals.id, ids),
          // Another's personal request is not one of this session's, here.
          personalRequestVisibleWhere(userId)
        ),
      });
      const wanted = new Set(ids);
      const rows = read.filter(
        (r) => wanted.has(r.id) && r.sessionId === input.sessionId
      );
      const held = new Set(rows.map((r) => r.id));
      const results: ApproveManyItem[] = ids
        .filter((id) => !held.has(id))
        .map((proposalId) => ({
          proposalId,
          success: false,
          outcome: "failed" as const,
          error: "Not a proposal of this session",
          errorCode: "NOT_FOUND" as const,
        }));
      let stopped = results.length > 0;
      for (const row of sessionApprovalOrder(rows)) {
        if (stopped) {
          results.push({
            proposalId: row.id,
            success: false,
            outcome: "not_attempted",
            error: "An earlier step did not apply",
            errorCode: "PRECONDITION_FAILED",
          });
          continue;
        }
        const item = await approveOneOfMany({
          ctx,
          userId,
          proposalId: row.id,
          expectedRevision: input.expectedRevisions[row.id],
          resolution: undefined,
          presence: input.presenceByProposal?.[row.id],
          comment: input.comment,
          door: "trpc.proposals.approveSession",
          actingBound: true,
          background: true,
        });
        const outcome = !item.success
          ? "failed"
          : item.queued
            ? "queued"
            : "applied";
        results.push({ ...item, outcome });
        stopped = outcome !== "applied";
      }
      return { results };
    }),

  /**
   * Batch reject multiple proposals in a single call.
   */
  batchReject: protectedProcedure
    .input(
      z.object({
        proposalIds: z.array(z.string()).min(1).max(PROPOSAL_BATCH_MAX),
        reason: z.string().optional(),
        /** Structured rejection taxonomy — Phase 1 reasoned-rejection loop. */
        reasonCode: z.enum(PROPOSAL_REJECTION_REASONS).optional(),
        /**
         * `proposalId → the revision the person saw`, as on `batchApprove`: a
         * row revised since is refused alone. An id left out is not bound.
         */
        expectedRevisions: z
          .record(z.string(), z.number().int().nonnegative())
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertMayDecideProposal("reject");
      const userId = requireUserId(ctx.userId);
      const reviewer = rejectionReviewer(ctx, userId);
      /** Proposals this call actually moved to REJECTED — see the batched
       *  `markProposalNotificationsActioned` after the loop. */
      const actionedIds: string[] = [];
      const results: RejectManyItem[] = [];
      /** The refusals behind the `failed` results, in the same order. */
      const refusals: unknown[] = [];

      for (const proposalId of input.proposalIds) {
        // Authority — SAME ladder `approve`/`revert`/`reject` enforce, per
        // proposal. Without this a batch rejection was gated only by
        // `requireUserId` (any member could reject any proposal by id).
        const target = await db.query.proposals.findFirst({
          where: eq(proposals.id, proposalId),
          columns: {
            id: true,
            subjectUserId: true,
            createdBy: true,
            workspaceId: true,
            data: true,
            // `agentUserId` is a GATE INPUT, not telemetry: an agent-authored
            // proposal carries `data.sourceId` = the AGENT, so the human who
            // owns that agent is admitted only via the agent-owner rung, which
            // resolves `users.createdByUserId` FROM this column. The single
            // `reject`/`reopen` doors already select it; omitting it here made
            // batchReject silently strictly-stricter than reject — and once the
            // pod-wide branch became a real gate (it used to be an
            // unconditional allow), that gap would 403 an owner batch-rejecting
            // their OWN agent's pod-wide proposals.
            agentUserId: true,
            proposalType: true,
            correlationId: true,
            // Outcome-telemetry inputs, to match what single `reject` reports.
            // Selected here rather than re-fetched per item: the batch already
            // has the row in hand, and a second read per proposal would turn one
            // query into N.
            targetType: true,
            // The session rung of the review ladder keys on the subject.
            targetId: true,
            sourceMessageId: true,
            // Slot-return input — parity with the single `reject` door.
            sessionId: true,
            projectId: true,
            // The agent reject rule reads it, as the single `reject` door.
            status: true,
            // The revision a bound rejection is compared with.
            revisionHistory: true,
          },
        });
        // Each item settles alone: a refusal (missing, foreign Library,
        // authority) is that item's result, never the whole call's, so the
        // rows after it are still rejected.
        if (!target) {
          const gone = notFoundError();
          refusals.push(gone);
          results.push(rejectItemFailure(proposalId, gone));
          continue;
        }
        try {
          // A personal request is its person's alone: anyone else gets NOT_FOUND.
          await assertMayDecidePersonalRequest(target, userId, "refuse");
          await assertCanReviewProposal({
            proposal: {
              id: proposalId,
              workspaceId: target.workspaceId,
              projectId: target.projectId,
              data: target.data,
              agentUserId: target.agentUserId,
              targetType: target.targetType,
              targetId: target.targetId,
              sessionId: target.sessionId,
              proposalType: target.proposalType,
              subjectUserId: target.subjectUserId,
              createdBy: target.createdBy,
              status: target.status,
            },
            userId,
            action: "reject",
            act: "refuse",
            roster: rosterReadFor(ctx),
          });
          // After the ladder, as the single `reject` door.
          assertReviewedRevision(
            input.expectedRevisions?.[proposalId],
            target.revisionHistory
          );
        } catch (error) {
          refusals.push(error);
          results.push(rejectItemFailure(proposalId, error));
          continue;
        }

        const [updated] = await transitionProposal(db, {
          to: ProposalStatus.REJECTED,
          set: {
            rejectionReason: input.reason,
            // Structured cause (0232) — MUST mirror the single `reject` door.
            // This input already accepted `reasonCode` and already emitted it on
            // the flywheel event, but never wrote the COLUMN: a reviewer who
            // rejects 12 proposals in one batch produced correct telemetry and 12
            // NULL `reason_code` rows, so every reader of the durable column (the
            // scorecard histogram, any reason-keyed tightening) silently
            // under-counted — invisibly, because the event path looked right.
            reasonCode: input.reasonCode ?? null,
            reviewedBy: reviewer.reviewedBy,
            reviewedAt: new Date(),
            updatedAt: new Date(),
            // As the single `reject` door.
            ...declinedStateSet(target),
          },
          actor: reviewer.actor,
          where: and(
            eq(proposals.id, proposalId),
            eq(proposals.status, ProposalStatus.PENDING)
          ),
        }).returning({ workspaceId: proposals.workspaceId });

        if (updated) {
          // Collected, not fired here: one UPDATE per item turned a 50-item
          // batch into 50 round-trips, and firing before the `updated` guard
          // cleared the bell for rows this call did NOT reject (already
          // decided, so someone else's decision was silently un-badged).
          actionedIds.push(proposalId);
          results.push({ proposalId, success: true, outcome: "rejected" });
          if (
            !ctx.agentUserId &&
            (await decidesAsRecordOwner(
              { id: proposalId, workspaceId: target.workspaceId },
              userId
            ))
          ) {
            await stampDecidedAsRecordOwner(proposalId);
          }

          // Parity with the single `reject` door — a staged source blob a
          // refused proposal was holding is discarded here too. Guarded by the
          // same `updated` check, so a row this call did NOT reject keeps its
          // blob for whoever actually decides it.
          await discardProposalSourceBlob({
            database: db,
            userId,
            proposalData: target.data,
          });
          // Parity with the single `reject` door: a rejected held-writes
          // pack records its kept writes as `rejected`.
          if (
            target.targetType === "agent" &&
            target.proposalType === "held_writes"
          ) {
            const { recordRejectedDeferredWrites } =
              await import("../services/governance/deferred-writes.js");
            await recordRejectedDeferredWrites(proposalId);
          }

          emitProposalReviewed(
            proposalId,
            updated.workspaceId,
            "rejected",
            userId
          );

          // Outcome telemetry — parity with single `reject`. Approve reports from
          // the executor layer (`reportApproved`), so the batch door gets it for
          // free; reject reports at the router, so the batch door must do it
          // explicitly. Fire-and-forget, like the single path.
          reportProposalOutcome({
            proposalId,
            outcome: "rejected",
            sourceMessageId: target.sourceMessageId,
            agentUserId: target.agentUserId,
            targetType: target.targetType,
            proposalType: target.proposalType,
            source: (target.data as Record<string, unknown> | null)?.source as
              string | undefined,
            rejectionReason: input.reason,
          });

          // Feedback signal — same shape as `reject` (see the note there). Emit on
          // any reasoned rejection; correlationId falls back to the proposal id.
          if (input.reason || input.reasonCode) {
            await emitAiCorrection({
              action: "reject",
              userId,
              subjectId: proposalId,
              workspaceId: updated.workspaceId ?? undefined,
              data: {
                kind: AI_KIND.EXTRACT,
                correlationId: target.correlationId ?? proposalId,
                ...(input.reason ? { reason: input.reason } : {}),
                ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
              },
            });
          }

          // Slot return — the SAME helper the single door calls, inside the
          // `updated` guard so a row this batch did not actually reject never
          // hands anything back.
          await returnRejectedSlot(target, input.reason);
          await wakeAgentOnDevDecision({
            proposal: target,
            proposalId,
            decision: "rejected",
            note: input.reason,
          });
        } else {
          // Decided meanwhile (or no longer pending): not rejected by this call.
          results.push({
            proposalId,
            success: false,
            outcome: "skipped",
            errorCode: "PRECONDITION_FAILED",
            error: "Not pending, so it was not rejected.",
          });
        }
      }

      // Every item refused: nothing was rejected and nothing was merely
      // skipped, so the call fails loudly with the first refusal, as it did
      // before items settled alone (a person without authority sees the error,
      // never a quiet "rejected 0"). A mixed batch answers per item.
      if (results.length > 0 && results.every((r) => r.outcome === "failed")) {
        throw refusals[0];
      }

      // ONE batched notification write for the whole reject batch. The helper
      // already no-ops on an empty list, so a batch that rejected nothing
      // issues no query at all.
      markProposalNotificationsActioned(actionedIds);
      // Parity with the single `reject` door: rejected public-form answers go.
      await scrubRejectedGuestPayloads(actionedIds);

      // What this call actually rejected: a proposal decided meanwhile (or
      // gone) is skipped, so a receipt counts these, never the ids sent.
      return {
        success: true,
        rejected: actionedIds.length,
        rejectedIds: actionedIds,
        /** Per item, in the order sent: why each row not rejected was not. */
        results,
      };
    }),

  /**
   * Submit a proposal (Universal Request)
   * Emits *.requested event.
   * If user has permission + auto-approve enabled -> Validated.
   * If not -> Pending Proposal.
   */
  submit: protectedProcedure
    .input(
      z.object({
        targetType: z.enum([
          "document",
          "entity",
          "relation",
          "workspace",
          "view",
          "profile",
        ]),
        targetId: z.string().optional(),
        changeType: z.enum(["create", "update", "delete"]),
        data: z.record(z.string(), z.any()),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      const workspaceId = (input.data.workspaceId as string) || null;
      const targetId = input.targetId || randomUUID();
      // Filing is a write ask: the filer writes in the space it names, and a
      // change to a document needs their edit floor on that document.
      if (workspaceId) {
        await assertWorkspaceWrite(db, userId, { workspaceId });
      }
      if (input.targetType === "document" && input.changeType !== "create") {
        await loadEditableDocument(userId, targetId);
      }
      const { proposal } = await createEventBackedProposal({
        userId,
        workspaceId,
        targetType: input.targetType,
        targetId,
        proposalType: input.changeType,
        action: input.changeType,
        summary: buildFallbackTitle({
          changeType: input.changeType,
          targetType: input.targetType,
        }),
        data: {
          requestId: randomUUID(),
          source: "user",
          sourceId: userId,
          workspaceId,
          targetType: input.targetType,
          targetId,
          changeType: input.changeType,
          data: input.data,
          reasoning: input.reasoning,
          submittedBy: userId,
        },
      });

      return {
        success: true,
        requestId: proposal.id,
        status: "proposed",
        message: "Proposal submitted",
      };
    }),

  /**
   * A person SUGGESTS an edit ("Suggest edit" on a selection): filed as a
   * `document/user_edit` proposal through the document patch door
   * (`suggestDocumentPatch`) — one `replace_text` op pinned to the revision
   * read now, so accepting it can never overwrite a later save, and it is
   * applied by the same approval half as every document patch.
   *
   * The selection arrives as a range into the STORED markdown and is turned
   * into the exact text it covers; `replace_text` then refuses an ambiguous
   * selection (text that occurs more than once) instead of guessing.
   */
  createDocumentEdit: workspaceProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        from: z.number().int().nonnegative(),
        to: z.number().int().nonnegative(),
        replacementText: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // The edit floor first: a document the caller may not edit is NOT_FOUND
      // before its content is read.
      await loadEditableDocument(ctx.userId, input.documentId);
      const doc = await loadPatchDocument(input.documentId);
      const content = await readPatchDocumentContent(doc);
      const from = Math.min(input.from, input.to, content.length);
      const to = Math.min(Math.max(input.from, input.to), content.length);
      if (from === to) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Select the text you want to change before suggesting an edit.",
        });
      }
      const { proposalId } = await suggestDocumentPatch({
        userId: ctx.userId,
        documentId: input.documentId,
        baseRevision: doc.contentRevision,
        ops: [
          {
            op: "replace_text",
            old: content.slice(from, to),
            new: input.replacementText,
          },
        ],
      });
      return { proposalId };
    }),
});

/** The person-facing sentence for a value that may not join a field. */
function addOptionRefusalMessage(
  key: string,
  value: string,
  refusal: { refusal: string; closest?: string }
): string {
  switch (refusal.refusal) {
    case "already_allowed":
      return `'${value}' is already allowed for ${key}. Choose it instead.`;
    case "lifecycle":
      return `${key} is this kind's status, so a new value is designed on the kind, not added from one record. Choose an existing status.`;
    case "close_match":
      return `'${refusal.closest}' is already allowed for ${key} and is one letter away. Choose it instead of adding a near twin.`;
    default:
      return `${key} has no list of allowed values to add '${value}' to.`;
  }
}

/**
 * `proposals.repair`'s SETUP arm (`repair-setup.ts`): the person hands over
 * what the proposal needs (finding 91a3bfd3). Called after the door's own
 * visibility and approve-ladder checks.
 *
 * PERSON-ONLY: an acting agent or a key's grant is refused (a key handed over
 * is the person's act; an agent never plants the credential it then uses).
 * A NEW key needs a recent sign-in, the step-up of credential doors
 * (`assertFreshAuthentication`). VAULT FIRST: each new key is created through
 * the vault's own create door, and the revision carries refs only, never a
 * value. A revision reopens an `approval_failed` row as pending
 * (`mergeProposalRevision`); it does not approve: the card approves exactly
 * the revision returned, as for a field repair.
 */
async function repairProposalSetup(args: {
  ctx: Context;
  proposal: {
    id: string;
    status: string;
    targetType: string;
    proposalType: string;
    data: unknown;
    revisionHistory: ProposalRevision[] | null;
  };
  userId: string;
  setup: z.infer<typeof setupRepairInputSchema>;
  fieldEdits: boolean;
  expectedRevision: number;
}): Promise<{ revision: number; secretsCreated: number }> {
  const { ctx, proposal, userId, setup, expectedRevision } = args;
  if (getActingAgentUserId() || ctx.agentUserId || getRequestGrant()) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Handing over a key or a value on a proposal is a person's act, on the proposal's page. An agent or a key cannot do it.",
    });
  }
  if (args.fieldEdits) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Hand over the setup, or fix fields: one at a time.",
    });
  }
  if (!setupRepairKind(proposal)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This proposal takes no key or value to hand over. Ask the AI to redo it, or dismiss it.",
    });
  }
  if (!isProposalUndecided(proposal.status)) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This proposal was already decided, so there is nothing to hand over.",
    });
  }
  // The version the reader saw, before anything is created in the vault.
  assertReviewedRevision(expectedRevision, proposal.revisionHistory);
  if (setupRepairCreatesSecret(setup)) assertFreshAuthentication(ctx);

  const { secretsVaultRouter } = await import("./secrets-vault.js");
  // Mounted under its key in the app router (`root.ts`), so the call runs at
  // its full path, `secretsVault.create`, as it does from the app: the audit
  // line reads that path (`redactPayloadForLog`).
  const vault = router({ secretsVault: secretsVaultRouter }).createCaller(ctx);
  const { fields, secretsCreated } = await buildSetupRepair({
    source: proposal,
    userId,
    entries: setup,
    createSecret: (input) => vault.secretsVault.create(input),
  });
  await mergeProposalRevision({
    proposalId: proposal.id,
    actorId: userId,
    patch: { kind: "inner", fields },
    roster: rosterReadFor(ctx),
    // Under the row lock: a revise between the card and the press wins.
    expectedRevision,
  });
  return { revision: expectedRevision + 1, secretsCreated };
}
