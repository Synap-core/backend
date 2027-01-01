/**
 * Proposal review-authority ladder — "may this user approve/reject/reopen/
 * revert this proposal?" — extracted verbatim from proposals.ts (Wave 5
 * router-decomposition). Every export here is used by `proposalsRouter`
 * (approve/batchApprove/reject/reopen/batchReject/revert/list/revise) and by
 * nothing else — a pure, DB-touching authority layer with no router coupling.
 */

import { withProposalTargetPlace } from "../../access/proposal-target-place.js";
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  getActingAgentUserId,
  getRequestGrant,
  getWorkspaceMembership,
  inArray,
  isFullAccessGrant,
  OWN_RECORD_TARGET_TYPES,
  personOfOwner,
  personalRequestOwner,
  runWithoutGrant,
  users,
  type KeyGrant,
} from "@synap/database";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { patternMatches, permits } from "@synap/governance-policy/grants";
import { workspaceMembers, workspaces } from "@synap/database/schema";
import type { WorkspaceSettings } from "@synap/database/schema";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { isAgentCaller } from "../../services/library/agent-door.js";
import { makesCellLive } from "../../services/cells/cell-live-rule.js";
import {
  approvalPolicyOf,
  approverSeatRoles,
  DEFAULT_APPROVAL_POLICY,
  mayApprove,
  type ProposalApprovalPolicy,
} from "../../services/proposals/who-may-approve.js";
import {
  proposalSessionIds,
  proposalSessionGate,
} from "../../services/proposals/session-content-redaction.js";
import {
  recordGate,
  recordOwnerDecides,
} from "../../services/proposals/record-gate.js";
import {
  installProposalScope,
  proposalInstallsPackage,
} from "../../services/capabilities/install-scope.js";

export { proposalInstallsPackage };

export type { ProposalApprovalPolicy };

/**
 * The ROLE/POLICY rung of the ladder as a boolean — "does this member's seat,
 * or being the proposal's own person, satisfy the workspace's approval
 * policy?" — answered by THE rule (`services/proposals/who-may-approve.ts`,
 * `mayApprove` on its `policy` rung), with no pod-admin seat. The ladder
 * itself asks `mayApprove` directly (it also needs the pod-admin answer); the
 * floors and the other rungs live in `computeCanReviewApprovalFromFacts`.
 *
 * Workspace `owner` is the TOP role and satisfies every policy. `isOwner`
 * means "the approver IS the proposal's own person" (sourceId === userId, or
 * the owner of the proposing agent), NOT "workspace owner".
 */
export function canReviewProposal(args: {
  policy: ProposalApprovalPolicy;
  memberRole: string | undefined;
  isOwner: boolean;
}): boolean {
  return (
    mayApprove({
      rung: "policy",
      policy: args.policy,
      inSpace: true,
      seat: { role: args.memberRole },
      ownsIt: args.isOwner,
      viewerIsPodAdmin: false,
    }) !== null
  );
}

/**
 * A short, DISPLAY-ONLY code (+ the enum it's drawn from) explaining WHY
 * `canReviewProposal`'s verdict came out the way it did. Never a decision
 * input — purely narrates the SAME boolean the ladder already computed, so
 * the UI can render "You can approve because…" instead of a bare checkmark.
 */
export type ReviewAuthorityReason =
  | "pod-wide"
  | "owner"
  | "agent-owner"
  | "admin"
  | "editor"
  | "not-authorized"
  /** The subject is a session the viewer may not read — see the session rung. */
  | "session-only"
  /** The proposal names a record the viewer may not read: the record rung. */
  | "record-only"
  /**
   * A part of the proposal could not be shown to the viewer, and nothing more
   * is known about it: it says nothing of a record or of an owner.
   */
  | "not-shown"
  /** The viewer owns the record, which this space does not hold: the owner rung. */
  | "record-owner";

/**
 * Format the reviewer-authority reason from the EXACT inputs `canReviewProposal`
 * gates on, plus its own verdict — so the explanation can never disagree with
 * the decision. `isAgentOwner` distinguishes "you proposed this yourself"
 * (owner) from "you own the agent that proposed this" (agent-owner); callers
 * that don't resolve agent ownership (e.g. the batched `list` computation)
 * simply omit it and get "owner" for both.
 */
export function formatReviewAuthorityReason(args: {
  hasWorkspace: boolean;
  policy: ProposalApprovalPolicy;
  memberRole: string | undefined;
  isOwner: boolean;
  isAgentOwner?: boolean;
  allowed: boolean;
}): ReviewAuthorityReason {
  if (!args.hasWorkspace) return "pod-wide";
  if (!args.allowed) return "not-authorized";
  if (args.isAgentOwner) return "agent-owner";
  if (args.isOwner) return "owner";
  // Narration only: the seat that admitted them, read from the rule's list.
  const managing = approverSeatRoles({
    rung: "space-manage",
    policy: args.policy,
  });
  if (managing.includes(args.memberRole ?? "")) return "admin";
  return "editor";
}

/**
 * Human-readable suffix for a "not-authorized" verdict (which authority WOULD
 * satisfy this workspace's policy) — the "requires admin" half of the spec'd
 * `"not-authorized: requires admin"` display string.
 */
export function reviewAuthorityRequirement(
  policy: ProposalApprovalPolicy,
  proposal?: {
    targetType?: string | null;
    proposalType?: string | null;
    targetId?: string | null;
    data?: unknown;
  }
): string {
  if (proposal && proposalSendsAsOwner(proposal)) return "owner";
  if (
    proposal &&
    (proposalMakesCellLive(proposal) ||
      proposalInstallsPackage(proposal) ||
      proposalPurgesRecord(proposal))
  ) {
    return "admin";
  }
  // The lowest seat the rule admits under this policy.
  return approverSeatRoles({ rung: "policy", policy }).includes("editor")
    ? "editor"
    : "admin";
}

/**
 * Does approving this proposal delete a record for good (the purge rung)?
 * An AI's request (`requestEntityPurge`) is stored as an `entity` proposal of
 * type `purge`; its executor (`entity/purge`) refuses anyone but a pod admin.
 */
export function proposalPurgesRecord(proposal: {
  targetType?: string | null;
  proposalType?: string | null;
}): boolean {
  return proposal.targetType === "entity" && proposal.proposalType === "purge";
}

/**
 * Does approving this proposal send outside the pod as an automation's owner
 * (the send rung)? An asks-first automation's planned request or post
 * (`automation.send`); its executor (`executors/automation-send.ts`) refuses
 * anyone but the automation's owner, because the send uses their saved secrets.
 */
export function proposalSendsAsOwner(proposal: {
  proposalType?: string | null;
}): boolean {
  return proposal.proposalType === "automation.send";
}

/**
 * Does approving this proposal make a cell version live (the cell rung of
 * the ladder)? A `cell/define` (or legacy `widget/register`) proposal, or a
 * proposal about a cell whose type is not given (stricter, never wider).
 */
export function proposalMakesCellLive(proposal: {
  targetType?: string | null;
  proposalType?: string | null;
}): boolean {
  if (proposal.targetType === "cell" && proposal.proposalType == null) {
    return true;
  }
  return makesCellLive(proposal.targetType, proposal.proposalType);
}

/**
 * AGENT-CLASS FLOOR (B). Is this principal an AGENT user row rather than a human?
 *
 * The two owner rungs below admit a caller as "the proposer" — and under the
 * default `owner_and_admins` policy the proposer alone satisfies the policy.
 * Neither rung ever checked that the caller is a HUMAN, so an agent whose own
 * user id sits in `data.sourceId` (which is exactly what
 * `services/proposals/dev-approval.ts:222` and `services/playbooks/stage-gate.ts:232`
 * write: `sourceId: input.agentUserId ?? input.userId`) would be admitted as
 * reviewer of ITS OWN proposal. That is self-approval, and it defeats the whole
 * point of a proposal.
 *
 * Floor it on the CLASS, not on a specific id: a per-id denylist is defeated by
 * minting a second agent. This mirrors the industry precedent — OpenSSF's
 * "Workflows Should Not Be Allowed To Approve Pull Requests", which GitHub
 * resolved by changing the DEFAULT rather than trusting convention.
 *
 * `users.userType === 'agent'` is the canonical is-agent signal in this codebase
 * (see `access/key-identity.ts:7`); reused here rather than re-derived.
 */
export async function isAgentPrincipal(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ userType: users.userType })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.userType === "agent";
}

/**
 * Every DB-resolved fact the ladder gates on, resolved ONCE per (viewer,
 * proposal) and handed to the pure ladder below. Splitting resolution from
 * decision is what lets `proposals.list` reach the SAME ladder as the
 * mutations without an N+1: the list resolves these facts in a fixed number
 * of batched queries for a whole page (`resolveBatchedReviewAuthorityFacts`)
 * and then decides each row with zero further I/O.
 */
export type ReviewAuthorityFacts = {
  /** The proposal workspace's approval policy (default `owner_and_admins`). */
  policy: ProposalApprovalPolicy;
  /** The VIEWER's role in that workspace; `undefined` = not a member. */
  memberRole: string | undefined;
  /** `users.user_type === 'agent'` for the VIEWER — the agent-class floor. */
  viewerIsAgent: boolean;
  /**
   * `isPodAdmin(viewer)` — resolved for EVERY proposal: a pod admin decides a
   * pod-wide one and, wherever a space manager is admitted, a space one too.
   */
  viewerIsPodAdmin: boolean;
  /**
   * `users.created_by_user_id` of the proposal's `agentUserId` — the human who
   * owns the acting agent, admitted by the agent-owner rung.
   *
   * THE THREE STATES ARE NOT INTERCHANGEABLE, and both resolvers below now
   * guarantee the same reading:
   *   · a user id — resolved, and this is the agent's creator;
   *   · `null`    — resolved, and the agent row has no creator (or is gone);
   *   · `undefined` — THE ROW HAS NO ACTING AGENT (`agentUserId` is null), so
   *     there was nothing to look up. It does NOT mean "we did not look".
   *
   * That distinction matters because the rung cannot fire on `undefined`: if
   * `undefined` were also allowed to mean "unresolved", a page that skipped the
   * lookup would silently hide the Approve button from the very human the
   * mutation admits — a false NEGATIVE, which is the more user-hostile failure
   * (no button, no error, nothing to retry).
   */
  agentCreatedByUserId: string | null | undefined;
  /**
   * A session this proposal belongs to — its subject (a session target) or the
   * run it was filed in (`session_id`) — exists and the viewer may not read it
   * (`proposalSessionGate`). Covers every row the read-side redaction
   * withholds, so a row is never redacted-but-decidable. Resolved with the
   * door's roster semantics: human doors honour the room roster, agent doors
   * are owner-only.
   */
  subjectSessionUnreadable: boolean;
  /**
   * It names a record that exists and that the viewer may not read
   * (`services/proposals/record-gate.ts`), judged for the person or the key
   * exactly as the session rung is.
   */
  recordUnreadable: boolean;
  /** An approval would apply a part the viewer was not shown, or was not judged. */
  partNotShown: boolean;
  /**
   * The viewer owns the record it is about, the record is neither kept in nor
   * filed for the proposal's space, and they could make this change themselves
   * today (`recordOwnerDecidesWhere`).
   */
  recordOwnerDecides: boolean;
  /**
   * The person a personal request is theirs (`personalRequestOwner`,
   * @synap/database): `undefined` when it is no personal request (or the row
   * was read without what tells it, which only narrows); `null` when nobody
   * is recorded.
   */
  personalOwner?: string | null;
  /**
   * Another person's personal request with NO PERSON to decide it (nobody
   * recorded, gone, an agent with no person, several people's own), read for
   * a pod admin only: they may refuse it, never approve it.
   */
  personalHasNoPerson?: boolean;
};

/** What the personal rung reads of a proposal ({@link personalOwnerOf}). */
type MaybePersonalRequest = {
  targetType: string;
  /**
   * Its own person and who filed it. Required, never optional: without them
   * a personal request is nobody's, and its own person is refused. A select
   * that forgets one must not compile.
   */
  subjectUserId: string | null;
  createdBy: string | null;
};

/** The proposal fields the ladder and its resolvers read. */
type ReviewedProposal = MaybePersonalRequest & {
  /**
   * Its id: the owner rung reads the stored row by it. Absent (a caller that
   * does not pass it) means the owner is not admitted: stricter, never wider.
   */
  id?: string;
  workspaceId: string | null;
  data: unknown;
  agentUserId?: string | null;
  /**
   * Required, never optional: the session rung keys on them, and an optional
   * field would let a new call site skip that rung by omission.
   */
  targetType: string;
  targetId: string | null;
  /** The run the proposal was filed in — also keyed by the session rung. */
  sessionId: string | null;
  /**
   * Its type: a held-writes pack belongs to no one session
   * (`proposalSessionIds`). Optional on purpose: a caller that does not pass
   * it gets the STRICTER verdict (the stamped session gates), never a wider one.
   */
  proposalType?: string | null;
  /** Its project, for a key's project fence (D3); absent reads as none. */
  projectId?: string | null;
};

/** Of these personal requests, those nobody is left to decide (`proposal-visibility.ts`). */
async function hasNoPerson(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { personalRequestsWithNoPerson } =
    await import("../../utils/proposal-visibility.js");
  return personalRequestsWithNoPerson(ids);
}

/** The person a request is theirs, read from the row the ladder was given. */
function personalOwnerOf(
  row: MaybePersonalRequest &
    Pick<ReviewedProposal, "proposalType" | "data" | "workspaceId">
): string | null | undefined {
  return personalRequestOwner({
    targetType: row.targetType,
    proposalType: row.proposalType ?? null,
    subjectUserId: row.subjectUserId,
    data: row.data,
    workspaceId: row.workspaceId,
    createdBy: row.createdBy,
  });
}

/** Does `reader` fail to read a session this proposal belongs to? */
async function subjectSessionUnreadableFor(
  proposal: Pick<
    ReviewedProposal,
    "targetType" | "targetId" | "sessionId" | "proposalType"
  >,
  reader: { userId: string; roster: boolean },
  asPerson: boolean
): Promise<boolean> {
  const read = async () =>
    (await proposalSessionGate([proposal], reader))(proposal);
  return asPerson ? runWithoutGrant(read) : read();
}

/**
 * Does the session rung judge the PERSON rather than the calling key? True
 * only for a person: a key grant is in force, and neither the request nor
 * the viewer is an agent (`actingAgentUserId` from the door, the ambient
 * acting agent every key door enters, and the viewer's own user class).
 *
 * Why (founder, 9 Nov 2026, live 404 "Proposal not found" on the CRM's
 * send): "nobody decides what they cannot read" is about the person. A
 * space-limited app token of the person could not read a run of theirs filed
 * in another space, so the person was refused their own draft. The key's
 * reach is not lost: its decide fence (`assertMayDecideProposalAt`, the
 * proposal's own space) and every read door stay grant-bounded, and only this
 * verdict is computed outside the grant (no session row is returned). Agent
 * principals keep the key-bounded rung exactly as before.
 */
async function sessionRungAsPerson(
  sessionIds: readonly string[],
  userId: string,
  actingAgentUserId: string | null | undefined,
  viewerIsAgentPrincipal?: boolean
): Promise<boolean> {
  if (sessionIds.length === 0 || !getRequestGrant()) return false;
  if (actingAgentUserId || getActingAgentUserId()) return false;
  return !(viewerIsAgentPrincipal ?? (await isAgentPrincipal(userId)));
}

/**
 * Does this request, filed in a space, write one of its person's own things
 * there? A request about one person's own project, view or other thing is
 * filed where that thing is kept (in no space), so one filed IN a space puts
 * it there. Records, documents and sessions in a space are the space's gates'
 * and are never one person's request there.
 */
function writesOwnThingInSpace(proposal: {
  workspaceId: string | null;
  targetType?: string | null;
}): boolean {
  return (
    Boolean(proposal.workspaceId) &&
    (OWN_RECORD_TARGET_TYPES as readonly string[]).includes(
      proposal.targetType ?? ""
    )
  );
}

/**
 * THE LADDER — the one and only copy, and the only place a review verdict is
 * decided. Pure: every DB fact arrives in `facts`, so the identical rungs run
 * for a single mutation (`computeCanReviewApproval`, which resolves the facts
 * and delegates here) and for every row of `proposals.list` (which resolves
 * them in batch and delegates here). Before this merge the list carried its own
 * inlined copy of the rungs and therefore did NOT apply the agent-class floor,
 * so the Approve button could promise an approval the mutation refuses.
 *
 * Rungs, in order:
 *   1. agent-class floor (`purpose: "approve"` only) — an agent principal is
 *      refused before anything else.
 *   1b. session rung — the proposal's session (subject or `session_id`) is
 *       one the viewer may not read.
 *   1c. record rung — the proposal names a record the viewer may not read.
 *   1d. record-owner rung, the one that ADMITS: the owner of a record this
 *       space does not hold, for a change they could make themselves.
 *   1e. personal rung, which ADMITS too: the person of a request on their own
 *       account.
 *   2. ownership — `data.sourceId === viewer`, or the viewer owns the acting
 *      agent (`agentCreatedByUserId`), itself floored by the agent class.
 *   3a. pod-wide (no workspace) — owner, else pod-admin, else refuse.
 *   3b. workspace — the role/policy rung, `canReviewProposal`, or a pod
 *       admin (who manages every space of the pod; the floors above hold).
 *
 * `allowed` and `reason` are derived from ONE evaluation of these rungs, so the
 * displayed explanation can never disagree with the verdict.
 */
export function computeCanReviewApprovalFromFacts(args: {
  proposal: {
    workspaceId: string | null;
    data: unknown;
    agentUserId?: string | null;
    /**
     * What the proposal does: the cell rung reads them. A proposal about a
     * cell (`targetType` "cell") whose type is not given is judged by the
     * cell rung (the stricter verdict, never a wider one).
     */
    targetType?: string | null;
    proposalType?: string | null;
    /** The install rung reads a marketplace target (`market:…`) by it. */
    targetId?: string | null;
  };
  userId: string;
  purpose: "approve" | "reject";
  /**
   * The act itself, when it is a refusal. `purpose: "reject"` is shared by
   * refusing, reopening and revising; only a refusal admits a request's own
   * person past the rungs that ask who may read it. Absent: never.
   */
  act?: "refuse";
  facts: ReviewAuthorityFacts;
}): { allowed: boolean; reason: ReviewAuthorityReason } {
  const { proposal, userId, purpose, facts } = args;
  // THE RULE (`services/proposals/who-may-approve.ts`) decides every
  // admission below; the ladder only picks the rung and applies the floors.
  const inSpace = Boolean(proposal.workspaceId);
  const rule = (
    rung: "policy" | "space-manage" | "pod-admin-only",
    ownsIt: boolean,
    place: boolean = inSpace
  ) =>
    mayApprove({
      rung,
      policy: facts.policy,
      inSpace: place,
      seat: { role: facts.memberRole },
      ownsIt,
      viewerIsPodAdmin: facts.viewerIsPodAdmin,
    });
  const decidedBy = (
    basis: ReturnType<typeof mayApprove>
  ): { allowed: boolean; reason: ReviewAuthorityReason } =>
    basis
      ? { allowed: true, reason: "admin" }
      : { allowed: false, reason: "not-authorized" };

  // CLASS FLOOR — before any ladder, and only for `approve`. This is the rung
  // the owner-only floor below could not reach: it denies an agent principal
  // even when it holds an admin/editor membership of its own.
  if (purpose === "approve" && facts.viewerIsAgent) {
    return { allowed: false, reason: "not-authorized" };
  }

  // PERSONAL RUNG (`personal-proposal-targets.ts`): a personal request is its
  // person's alone; anybody else never decides it, whatever the space's
  // policy. Its person is admitted below, once the rungs that ask who may read
  // it agree. An agent never decides one as its person: only a person does.
  if (
    facts.personalOwner !== undefined &&
    (facts.personalOwner === null ||
      facts.personalOwner !== userId ||
      facts.viewerIsAgent)
  ) {
    // Never a dead end: one nobody is left to decide, a pod admin refuses.
    return purpose === "reject" &&
      facts.personalHasNoPerson === true &&
      facts.viewerIsPodAdmin &&
      !facts.viewerIsAgent
      ? { allowed: true, reason: "admin" }
      : { allowed: false, reason: "not-authorized" };
  }

  // Its person may always refuse it, even one filed in a session they cannot
  // read: a refusal runs nothing, and nobody else may decide it. Only the
  // refusal: reopening and revising still ask the rungs below.
  if (
    purpose === "reject" &&
    args.act === "refuse" &&
    facts.personalOwner !== undefined &&
    facts.personalOwner === userId &&
    !facts.viewerIsAgent
  ) {
    return { allowed: true, reason: "owner" };
  }

  // SESSION RUNG (founder decision 2026-09-27): nobody decides what they cannot
  // read. A proposal about (or filed in) a session the viewer may not read is refused for
  // every purpose, whatever their workspace role — the review right is
  // necessary, never sufficient. It only ever NARROWS.
  if (facts.subjectSessionUnreadable) {
    return { allowed: false, reason: "session-only" };
  }

  // RECORD RUNG: the same sentence for the records a proposal names. A role in
  // the proposal's space says nothing about a record kept outside it.
  if (facts.recordUnreadable) {
    return { allowed: false, reason: "record-only" };
  }
  // What an approval applies was shown, or it is not theirs to decide.
  if (facts.partNotShown) {
    return { allowed: false, reason: "not-shown" };
  }

  // PERSONAL RUNG (`personal-proposal-targets.ts`): the person of a request on
  // their own account decides it, whatever the space's policy, once they may
  // read it (the rungs above). An agent never decides one as its person.
  // Deleting for good stays a pod admin's act on one's own record too: its
  // executor refuses anybody else, so only Refuse is theirs.
  if (facts.personalOwner === userId && !facts.viewerIsAgent) {
    // A thing of theirs that a request filed in a space writes there (a
    // project or a view filed or moved into it): approving it
    // brings it into that space, a writer's act there. Without a writer's
    // seat in it they may only refuse, as a record's owner (`record-gate.ts`).
    if (
      purpose === "approve" &&
      writesOwnThingInSpace(proposal) &&
      !isSpaceWriteRole(facts.memberRole)
    ) {
      return { allowed: false, reason: "not-authorized" };
    }
    return purpose === "approve" &&
      proposalPurgesRecord(proposal) &&
      !facts.viewerIsPodAdmin
      ? { allowed: false, reason: "not-authorized" }
      : { allowed: true, reason: "owner" };
  }

  // CELL RUNG (founder, 7 Dec 2026, `services/cells/cell-live-rule.ts`):
  // deciding a proposal that makes a cell version live is an OWNER's or
  // ADMIN's act in its space (a pod admin's for a pod-wide cell), whatever the
  // space's approval policy (`any_editor` included) and whoever proposed it
  // (the proposer and the owner of the proposing agent are not admitted as
  // such). Both purposes, so the reject bar stays the approve bar for a
  // person (`reject-bar-equals-approve-bar-for-humans.test.ts`: one
  // `viewerCanReview` gates both buttons). It only ever NARROWS.
  if (proposalMakesCellLive(proposal)) {
    return decidedBy(rule("space-manage", false));
  }

  // INSTALL RUNG (decision 8ec6b558: a pod member's install is a request):
  // installing a package is decided by a pod admin (pod-wide) or an owner or
  // admin of its space, the same people `mayInstallAt` lets install directly,
  // whoever proposed it. The scope here is read from the proposal (its kind
  // and the reach stamped when it was filed); the direct path and the
  // executor read it from the package itself. Without the rung the owner
  // rung below admitted the member who asked (or who owns the asking agent),
  // so the request approved itself. Both purposes, like the cell rung (one
  // `viewerCanReview` gates both buttons). It only ever NARROWS.
  //
  // Decided on where the install LANDS (`installProposalScope`, finding
  // 15f4851e), never on the space the proposal names: a renderer bundle, an
  // agent template, a template, a capability or skill with a pod-scoped
  // skill and an `installation/request` that adds a catalog capability are
  // pod-wide whatever space they name, so only a pod admin decides them.
  if (proposalInstallsPackage(proposal)) {
    const scope = installProposalScope(proposal);
    return scope.scope === "pod"
      ? decidedBy(rule("pod-admin-only", false))
      : decidedBy(rule("space-manage", false, true));
  }

  // PURGE RUNG: deleting a record for good is a pod admin's act (the executor
  // and `entities.adminDelete` require it), so a request from a member, or from
  // their AI, is decided by a pod admin only, never by the member who asked:
  // without the rung the owner rung below handed them an Approve that failed.
  // Both purposes (one `viewerCanReview` gates both buttons). It only ever
  // NARROWS.
  if (proposalPurgesRecord(proposal)) {
    return decidedBy(rule("pod-admin-only", false));
  }

  // SEND RUNG: an asks-first automation's planned send goes out with its
  // owner's saved secrets, so only that owner (`data.sourceId`, who it was
  // filed for) decides it, never a pod admin: without the rung the pod-wide
  // rung below showed a pod admin an Approve that the executor refused, and
  // the refusal marked the request failed. Both purposes (one
  // `viewerCanReview` gates both buttons). It only ever NARROWS.
  if (proposalSendsAsOwner(proposal)) {
    const owner = (proposal.data as { sourceId?: unknown } | null)?.sourceId;
    return owner === userId
      ? { allowed: true, reason: "owner" }
      : { allowed: false, reason: "not-authorized" };
  }

  const proposalData = proposal.data as Record<string, unknown> | null;
  let isOwner = proposalData?.sourceId === userId;
  let isAgentOwner = false;

  // `data.sourceId` holds a DIFFERENT principal depending on which door wrote
  // the proposal (see the `data.sourceId` contract on `RequestShapedProposalData`
  // in `@synap/database` schema/proposals.ts): the canonical `createProposal`
  // in `utils/permission-check.ts` writes the HUMAN, while the dev-approval and
  // playbook stage-gate doors write `agentUserId ?? userId` = the AGENT. So the
  // direct match admits the human on the canonical path and would admit the
  // AGENT ITSELF on the other two — which is why the agent-class floor below
  // exists. On the dev-approval paths the human is in NEITHER field, so the
  // agent's creator is resolved into `facts.agentCreatedByUserId` and only that
  // one human is admitted as owner too.
  // Gated on `proposal.agentUserId`, which is also the ONLY condition under
  // which `agentCreatedByUserId` is resolved — so an `undefined` fact can never
  // be mistaken for a match here (`undefined === userId` is false regardless).
  if (!isOwner && proposal.agentUserId) {
    isOwner = facts.agentCreatedByUserId === userId;
    isAgentOwner = isOwner;
  } else if (isOwner && proposal.agentUserId) {
    // An agent KEY writes with its human's user id (`ctx.userId` = the human),
    // so on the canonical path `data.sourceId` matches the human while an agent
    // proposed the write. That human owns the agent; they did not propose this
    // themselves — "You proposed this." was a false sentence. Display only: the
    // verdict is the same owner rung either way.
    isAgentOwner = true;
  }

  // AGENT-CLASS FLOOR (B): only ever NARROWS. `isOwner` is true here because
  // the caller matched `data.sourceId` or owns the acting agent — but neither
  // rung asserted the caller is a human.
  if (isOwner && facts.viewerIsAgent) {
    isOwner = false;
    isAgentOwner = false;
  }

  if (!proposal.workspaceId) {
    // Pod-wide proposals have no workspace membership ladder to fall back on,
    // so "any pod member" used to be treated as authorized — a stranger could
    // rubber-stamp another user's pod-wide proposal. Narrowed to the proposal's
    // own owner (creator, or the human who owns the acting agent) OR a
    // pod-admin — the SAME two authorities `revise`'s pod-wide downgrade path
    // already trusts. Solo-capture UX (approving your own pod-wide proposals)
    // is preserved.
    const podWide = rule("policy", isOwner);
    if (podWide === "own") {
      return { allowed: true, reason: isAgentOwner ? "agent-owner" : "owner" };
    }
    return decidedBy(podWide);
  }

  // The role/policy rung. A pod admin decides a space proposal like the
  // space's managers do: they can see it (`proposal-visibility.ts`), and a
  // managed pod's operator is a pod admin who may hold no seat, or only
  // `admin`, in the space. The rule answers seat, then own, then pod admin.
  const basis = mayApprove({
    rung: "policy",
    policy: facts.policy,
    inSpace: true,
    seat: { role: facts.memberRole },
    ownsIt: isOwner,
    viewerIsPodAdmin: facts.viewerIsPodAdmin,
  });
  if (basis === "pod-admin-role") {
    return { allowed: true, reason: "admin" };
  }
  const allowed = basis !== null;
  // RECORD-OWNER RUNG: the person whose record it is decides what is asked of
  // it from a space that does not hold it. Last, so a verdict anybody had
  // before keeps its reason; never an agent, for either purpose.
  if (!allowed && facts.recordOwnerDecides && !facts.viewerIsAgent) {
    return { allowed: true, reason: "record-owner" };
  }
  const reason = formatReviewAuthorityReason({
    hasWorkspace: true,
    policy: facts.policy,
    memberRole: facts.memberRole,
    isOwner,
    isAgentOwner,
    allowed,
  });
  return { allowed, reason };
}

/**
 * Resolve `ReviewAuthorityFacts` for ONE proposal — the mutation path. Keeps
 * the inline ladder's laziness: a lookup only runs when it can still change the
 * verdict, so the common reviewer path costs what it cost before (a workspace
 * settings select + `getWorkspaceMembership`, plus the one agent-class select
 * that the `approve` floor requires).
 */
async function resolveReviewAuthorityFacts(args: {
  proposal: ReviewedProposal;
  userId: string;
  purpose: "approve" | "reject";
  roster: boolean;
  actingAgentUserId?: string | null;
}): Promise<ReviewAuthorityFacts> {
  const { proposal, userId, purpose, roster, actingAgentUserId } = args;
  const subjectSessionUnreadable = await subjectSessionUnreadableFor(
    proposal,
    { userId, roster },
    await sessionRungAsPerson(
      proposalSessionIds(proposal),
      userId,
      actingAgentUserId
    )
  );
  const { recordUnreadable, partNotShown, ownerDecides } = await recordFactsFor(
    [proposal],
    userId,
    actingAgentUserId
  );
  const recordOwnerDecidesIt = ownerDecides(proposal);
  const proposalData = proposal.data as Record<string, unknown> | null;
  const sourceIdMatches = proposalData?.sourceId === userId;

  // The agent-class lookup is needed when it can flip the verdict: always for
  // `approve` (it is the floor), and for `reject` only when an ownership rung
  // could fire at all.
  const personalOwner = personalOwnerOf(proposal);
  const ownerRungReachable =
    sourceIdMatches ||
    Boolean(proposal.agentUserId) ||
    recordOwnerDecidesIt ||
    personalOwner === userId;
  const viewerIsAgent =
    (purpose === "approve" && Boolean(actingAgentUserId)) ||
    (purpose === "approve" || ownerRungReachable
      ? await isAgentPrincipal(userId)
      : false);

  // One extra query, only when the direct `sourceId` match already failed —
  // i.e. only when the agent-owner rung can still fire. When `sourceIdMatches`
  // the ladder short-circuits on `!isOwner` and never reads this field, so
  // leaving it unset there costs nothing and saves a round-trip.
  let agentCreatedByUserId: string | null | undefined;
  if (!sourceIdMatches && proposal.agentUserId) {
    const [agent] = await db
      .select({ createdByUserId: users.createdByUserId })
      .from(users)
      .where(eq(users.id, proposal.agentUserId))
      .limit(1);
    agentCreatedByUserId = agent?.createdByUserId ?? null;
  }

  const viewerIsPodAdmin = await isPodAdmin(userId);
  const personalHasNoPerson =
    personalOwner !== undefined &&
    personalOwner !== userId &&
    viewerIsPodAdmin &&
    typeof proposal.id === "string"
      ? await hasNoPerson([proposal.id]).then((s) => s.has(proposal.id!))
      : false;

  if (!proposal.workspaceId) {
    return {
      policy: DEFAULT_APPROVAL_POLICY,
      memberRole: undefined,
      viewerIsAgent,
      viewerIsPodAdmin,
      agentCreatedByUserId,
      subjectSessionUnreadable,
      recordUnreadable: recordUnreadable(proposal),
      partNotShown: partNotShown(proposal),
      recordOwnerDecides: recordOwnerDecidesIt,
      personalOwner,
      personalHasNoPerson,
    };
  }

  const [ws] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, proposal.workspaceId))
    .limit(1);

  const policy = approvalPolicyOf(
    ws?.settings as WorkspaceSettings | undefined
  );

  const membership = await getWorkspaceMembership(
    db,
    proposal.workspaceId,
    userId
  );

  return {
    policy,
    memberRole: membership?.role,
    viewerIsAgent,
    // Every proposal reads it: a pod admin decides a space proposal too.
    viewerIsPodAdmin,
    agentCreatedByUserId,
    subjectSessionUnreadable,
    recordUnreadable: recordUnreadable(proposal),
    partNotShown: partNotShown(proposal),
    recordOwnerDecides: recordOwnerDecidesIt,
    personalOwner,
    personalHasNoPerson,
  };
}

/**
 * The two record facts for a page of proposals, in a fixed number of reads.
 * Like the session rung ({@link sessionRungAsPerson}), a person deciding
 * through a limited key is judged as the person; an agent stays bounded by
 * its key, and never holds the owner's right.
 */
async function recordFactsFor<R extends ReviewedProposal>(
  rows: readonly R[],
  userId: string,
  actingAgentUserId?: string | null
): Promise<{
  recordUnreadable: (row: R) => boolean;
  partNotShown: (row: R) => boolean;
  ownerDecides: (row: R) => boolean;
}> {
  const viaAgent = Boolean(actingAgentUserId || getActingAgentUserId());
  const read = () => recordGate(rows, userId);
  const asPerson =
    !viaAgent &&
    Boolean(getRequestGrant()) &&
    !(await isAgentPrincipal(userId));
  const gate = await (asPerson ? runWithoutGrant(read) : read());
  const owned = viaAgent
    ? new Set<string>()
    : await recordOwnerDecides(
        rows.flatMap((r) => (r.id && r.workspaceId ? [r.id] : [])),
        userId
      );
  // A row this page never judged is refused, never passed.
  const judged = new Set(rows);
  return {
    recordUnreadable: (row) => gate.undecidable.has(row),
    partNotShown: (row) => !judged.has(row) || gate.notShown.has(row),
    ownerDecides: (row) => Boolean(row.id && owned.has(row.id)),
  };
}

/**
 * Resolve `ReviewAuthorityFacts` for a whole PAGE of proposals — the
 * `proposals.list` path. Returns a per-row lookup that costs NO further I/O,
 * so routing the list through the shared ladder does not turn a 2-query page
 * into an N+1 across four queries.
 *
 * Query budget, independent of the number of rows:
 *   · 1 workspace-settings select + 1 membership select, both `inArray` over
 *     the page's DISTINCT workspace ids — only when the page has any
 *     workspace-scoped row (this is exactly what the list batched before).
 *   · 1 `users` select for the viewer's agent class (the floor the list was
 *     missing). The viewer is constant across the page, so it is one query.
 *   · 1 `users` select, `inArray` over the page's DISTINCT `agentUserId`s, for
 *     the agent-owner rung — only when the page has any agent-authored row.
 *   · `isPodAdmin(viewer)` (2 selects) once per non-empty page: the viewer is
 *     constant, and every row's ladder may admit a pod admin.
 *
 * The agent-owner lookup is what makes the flag match the mutation in the
 * OTHER direction. `computeCanReviewApproval` admits the human who owns the
 * acting agent, so a list that skipped this rung hid the Approve button from
 * someone whose approval already succeeds — a false negative with no button
 * and no error to explain it. Batched, it is one query per page, not per row.
 */
export async function resolveBatchedReviewAuthorityFacts(args: {
  userId: string;
  /** The door's roster semantics — `rosterReadFor(ctx)`. */
  roster: boolean;
  /** `ctx.agentUserId` — see `computeCanReviewApproval`. */
  actingAgentUserId?: string | null;
  rows: ReadonlyArray<
    Pick<
      ReviewedProposal,
      | "id"
      | "workspaceId"
      | "agentUserId"
      | "targetType"
      | "targetId"
      | "sessionId"
      | "proposalType"
      | "data"
      | "subjectUserId"
      | "createdBy"
    >
  >;
}): Promise<
  (
    row: MaybePersonalRequest &
      Pick<
        ReviewedProposal,
        | "id"
        | "workspaceId"
        | "agentUserId"
        | "targetId"
        | "sessionId"
        | "proposalType"
        | "data"
      >
  ) => ReviewAuthorityFacts
> {
  const { userId, rows, roster, actingAgentUserId } = args;

  const wsIds = [
    ...new Set(
      rows.map((r) => r.workspaceId).filter((w): w is string => Boolean(w))
    ),
  ];

  const policyByWs = new Map<string, ProposalApprovalPolicy>();
  const roleByWs = new Map<string, string>();
  if (wsIds.length > 0) {
    const wsRows = await db
      .select({ id: workspaces.id, settings: workspaces.settings })
      .from(workspaces)
      .where(inArray(workspaces.id, wsIds));
    for (const w of wsRows) {
      policyByWs.set(
        w.id,
        approvalPolicyOf(w.settings as WorkspaceSettings | undefined)
      );
    }
    const memberRows = await db.query.workspaceMembers.findMany({
      where: and(
        eq(workspaceMembers.userId, userId),
        inArray(workspaceMembers.workspaceId, wsIds)
      ),
    });
    for (const m of memberRows) roleByWs.set(m.workspaceId, m.role);
  }

  // The viewer's agent class, read once: the approve floor below and whether
  // the session rung judges the person (`sessionRungAsPerson`, the same rule
  // as the single-proposal resolver).
  const viewerIsAgentPrincipal = await isAgentPrincipal(userId);
  const asPerson = await sessionRungAsPerson(
    rows.flatMap(proposalSessionIds),
    userId,
    actingAgentUserId,
    viewerIsAgentPrincipal
  );
  // One batched pair of selects for the whole page (see the redaction module).
  const readSessions = () => proposalSessionGate(rows, { userId, roster });
  const sessionBlocks = await (asPerson
    ? runWithoutGrant(readSessions)
    : readSessions());

  const recordFacts = await recordFactsFor(
    rows as readonly ReviewedProposal[],
    userId,
    actingAgentUserId
  );

  // These facts serve the APPROVE verdict (`resolveViewerReviewVerdicts`), so
  // an acting agent floors the class exactly as in the mutation resolver.
  const viewerIsAgent = Boolean(actingAgentUserId) || viewerIsAgentPrincipal;
  const viewerIsPodAdmin = rows.length > 0 ? await isPodAdmin(userId) : false;
  // Another's personal request with nobody to decide it: a pod admin may
  // refuse it (one read for the page).
  const noPerson = viewerIsPodAdmin
    ? await hasNoPerson(
        rows
          .filter((r) => {
            const owner = personalOwnerOf(r);
            return owner !== undefined && owner !== userId && Boolean(r.id);
          })
          .map((r) => r.id!)
      )
    : new Set<string>();

  // One `inArray` over the page's DISTINCT acting agents — never per row. An
  // agent id that resolves to no row maps to `null` (resolved, no creator),
  // which is why the map is only ever consulted for rows that HAVE an
  // `agentUserId`: `undefined` must keep meaning "no acting agent".
  const agentIds = [
    ...new Set(
      rows.map((r) => r.agentUserId).filter((a): a is string => Boolean(a))
    ),
  ];
  const creatorByAgentId = new Map<string, string | null>();
  if (agentIds.length > 0) {
    const agentRows = await db
      .select({ id: users.id, createdByUserId: users.createdByUserId })
      .from(users)
      .where(inArray(users.id, agentIds));
    for (const a of agentRows) creatorByAgentId.set(a.id, a.createdByUserId);
  }

  return (row) => ({
    policy: policyByWs.get(row.workspaceId ?? "") ?? DEFAULT_APPROVAL_POLICY,
    memberRole: roleByWs.get(row.workspaceId ?? ""),
    viewerIsAgent,
    viewerIsPodAdmin,
    agentCreatedByUserId: row.agentUserId
      ? (creatorByAgentId.get(row.agentUserId) ?? null)
      : undefined,
    subjectSessionUnreadable: sessionBlocks(row),
    recordUnreadable: recordFacts.recordUnreadable(row as ReviewedProposal),
    partNotShown: recordFacts.partNotShown(row as ReviewedProposal),
    recordOwnerDecides: recordFacts.ownerDecides(row as ReviewedProposal),
    personalOwner: personalOwnerOf(row as ReviewedProposal),
    personalHasNoPerson: Boolean(row.id && noPerson.has(row.id)),
  });
}

/**
 * The per-row `viewerCanReview` / `viewerCanReviewReason` pair that
 * `proposals.list` AND `proposals.get` stamp — ONE derivation for both doors,
 * so the detail page and the feed can never disagree about whether Approve is
 * on offer. The APPROVE bar (the narrower purpose), batched facts (fixed query
 * budget per page), and the reason formatted from the SAME evaluation:
 * `not-authorized: requires <role>` or a bare code such as `session-only`.
 */
export async function resolveViewerReviewVerdicts(args: {
  userId: string;
  roster: boolean;
  /** `ctx.agentUserId` — see `computeCanReviewApproval`. */
  actingAgentUserId?: string | null;
  rows: ReadonlyArray<ReviewedProposal & { id: string }>;
}): Promise<
  Map<
    string,
    {
      viewerCanReview: boolean;
      viewerCanReviewReason: string;
      viewerCanRefuse: boolean;
    }
  >
> {
  const { userId, roster, rows, actingAgentUserId } = args;
  const factsFor = await resolveBatchedReviewAuthorityFacts({
    userId,
    roster,
    actingAgentUserId,
    rows,
  });
  const out = new Map<
    string,
    {
      viewerCanReview: boolean;
      viewerCanReviewReason: string;
      viewerCanRefuse: boolean;
    }
  >();
  for (const r of rows) {
    const facts = factsFor(r);
    const { allowed, reason } = computeCanReviewApprovalFromFacts({
      proposal: {
        workspaceId: r.workspaceId,
        data: r.data,
        agentUserId: r.agentUserId,
        targetType: r.targetType,
        targetId: r.targetId,
        proposalType: r.proposalType,
      },
      userId,
      purpose: "approve",
      facts,
    });
    // Refuse stays on offer while Approve is not, and the reason says why: to
    // a pod admin for one nobody is left to decide, and to its own person for
    // one only a pod admin may carry out.
    const refuseOnly =
      !allowed &&
      facts.personalOwner !== undefined &&
      computeCanReviewApprovalFromFacts({
        proposal: r,
        userId,
        purpose: "reject",
        act: "refuse",
        facts,
      }).allowed;
    out.set(r.id, {
      viewerCanReview: allowed,
      // "not-authorized: requires admin" — the code plus which authority would
      // satisfy this workspace's policy, so a display string needs no lookup.
      viewerCanReviewReason: refuseOnly
        ? "refuse-only"
        : reason === "not-authorized"
          ? `not-authorized: requires ${reviewAuthorityRequirement(facts.policy, r)}`
          : reason,
      viewerCanRefuse: allowed || refuseOnly,
    });
  }
  return out;
}

/**
 * "May this user APPROVE this proposal?" — the shared, byte-identical
 * authorization COMPUTATION that `approve` and `batchApprove` used to inline
 * verbatim (settings → policy → membership → `canReviewProposal`). Returns
 * `{ allowed, reason }`: `allowed` is the SAME boolean as before (each caller
 * keeps its OWN failure behavior — `approve` throws FORBIDDEN, `batchApprove`
 * records `{success:false}` and continues the batch — so this changes NO
 * observable denial behavior); `reason` is purely additive, narrating WHY, for
 * a caller that wants to surface it (e.g. an error message or the AuthorityRow
 * once threaded through `proposals.list`). Pod-wide proposals (no workspaceId)
 * are decided by the caller, so this returns `{allowed:true, reason:"pod-wide"}`
 * (mirrors the inline `if (proposal.workspaceId)` guard skipping the check
 * entirely). NOT the same as `assertCanReviewProposal` below, which serves the
 * reject/reopen path and throws with a different verb.
 */
export async function computeCanReviewApproval(args: {
  proposal: ReviewedProposal;
  userId: string;
  /**
   * The door's session-roster semantics (`rosterReadFor(ctx)` on tRPC; `false`
   * on an agent door). **Required — no default**, for the same reason as
   * `purpose`: the session rung reads the subject session with it, and a
   * default would decide the door's semantics for a caller that never said.
   */
  roster: boolean;
  /**
   * WHICH authority is being asked for. **Required — deliberately no default.**
   *
   * The owner-rung floor below only ever sets `isOwner = false`, but
   * `canReviewProposal` grants on the ROLE ladder independently: measured
   * against the real ladder with `isOwner` forced false, 4 of 5 policy
   * configurations still grant (`owner_and_admins`+admin, +owner;
   * `any_editor`+editor; `admins_only`+admin). Agent users DO hold workspace
   * memberships — `routers/agent-users.ts:244-247,281-287` copies the role from
   * their creator, so an agent created by an admin IS a workspace admin. The
   * owner floor alone therefore did NOT floor the class, despite saying so.
   *
   *  · `"approve"` — an agent principal is refused BEFORE the policy ladder.
   *    "Approval is the human step, by design" (CLAUDE.md); the agent key can
   *    reject but never approve.
   *  · `"reject"` — EXACTLY today's behaviour (owner rungs floored, role ladder
   *    untouched). Strictly monotone: approve's grants ⊆ reject's grants.
   *
   * Required rather than defaulted so a NEW call site is a compile error rather
   * than a silent grant. A default would make this a convention; the absence of
   * one makes it a floor.
   */
  purpose: "approve" | "reject";
  /**
   * The AGENT acting on this request — `ctx.agentUserId`. On an agent-key door
   * (`/mcp`, Hub REST) `userId` is the LINKED HUMAN (the key's `linkedUserId`
   * remap) and the agent travels only here, so `isAgentPrincipal(userId)` reads
   * a human and the class floor never fires: a latent self-approval. A present
   * value makes the caller an agent principal for `"approve"` — the same rule
   * `rejectAgentReviewer` (`hub-protocol/rest/_shared.ts`) applies on Hub REST.
   * `"reject"` ignores it (an agent key may reject, never approve).
   */
  actingAgentUserId?: string | null;
  /** The act, when it is a refusal ({@link computeCanReviewApprovalFromFacts}). */
  act?: "refuse";
}): Promise<{ allowed: boolean; reason: ReviewAuthorityReason }> {
  // Resolve the DB facts, then decide with the ONE ladder body. The rungs live
  // in `computeCanReviewApprovalFromFacts` and nowhere else, so this mutation
  // path and every row of `proposals.list` are literally the same decision.
  const facts = await resolveReviewAuthorityFacts(args);
  return computeCanReviewApprovalFromFacts({ ...args, facts });
}

/**
 * Authorize a `revise` re-target of `proposals.workspaceId` onto a NEW
 * destination — closes the gap where `revise` only checked authority against
 * the proposal's CURRENT workspace, so a workspace-W reviewer could move a
 * proposal into a workspace they cannot access (queue injection), or clear
 * `workspaceId` to `null` to widen it to pod-wide (a data-scope escalation).
 *
 * - destination = a real workspace → require the SAME reviewer-authority
 *   ladder `computeCanReviewApproval` already enforces on the source side,
 *   evaluated against the DESTINATION workspace's own policy/membership (a
 *   plain member of the destination is not enough if its policy requires
 *   admin, exactly as if the proposal had originated there).
 *   Whoever moves it and whoever it is for must also both be able to file
 *   there, a pod admin included.
 * - destination = `null` (pod-wide downgrade) → require pod-admin
 *   (`isPodAdmin`) — a workspace reviewer must never be able to widen a
 *   proposal's visibility to the whole pod.
 */
export async function assertCanRetargetProposalDestination(args: {
  proposal: Pick<
    ReviewedProposal,
    | "data"
    | "agentUserId"
    | "targetType"
    | "targetId"
    | "sessionId"
    | "proposalType"
    | "subjectUserId"
    | "createdBy"
  >;
  destWorkspaceId: string | null;
  userId: string;
  roster: boolean;
}): Promise<void> {
  const { proposal, destWorkspaceId, userId, roster } = args;

  if (destWorkspaceId === null) {
    if (!(await isPodAdmin(userId))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only pod administrators can widen a proposal to pod-wide (clear its workspace).",
      });
    }
    return;
  }

  const { allowed: canReviewDest } = await computeCanReviewApproval({
    // Re-target is reached from `revise`, so it keeps revise's bar (today's
    // behaviour). ⚠️ FOLLOW-UP, deliberately NOT bundled: a re-target is a
    // scope-escalation primitive, so an agent principal arguably should be
    // refused here too. That is a NARROWING with its own evidence to gather;
    // this wave does not change it in either direction.
    purpose: "reject" as const,
    proposal: {
      workspaceId: destWorkspaceId,
      data: proposal.data,
      agentUserId: proposal.agentUserId,
      targetType: proposal.targetType,
      targetId: proposal.targetId,
      sessionId: proposal.sessionId,
      // The install rung reads it: without it a re-target of an install
      // into a space the author owns was judged by the owner rung, which
      // admits the author (finding 15f4851e).
      proposalType: proposal.proposalType,
      subjectUserId: proposal.subjectUserId,
      createdBy: proposal.createdBy,
    },
    userId,
    roster,
  });
  // Deciding a request, as its own person or as a pod admin, says nothing of
  // the destination: whoever moves it and whoever it is for must both be able
  // to file one there. One refusal for all of it, a space that is not there
  // included.
  const named =
    personalOwnerOf({ ...proposal, workspaceId: destWorkspaceId }) ??
    proposal.subjectUserId ??
    proposal.createdBy;
  const person = named ? await personOfOwner(db, named) : null;
  if (
    !canReviewDest ||
    !person ||
    !(await mayFileIn(destWorkspaceId, userId)) ||
    !(await mayFileIn(destWorkspaceId, person))
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Not authorized to move this proposal into the destination workspace",
    });
  }
}

/** May `userId` file in this space: the write floor's own answer. */
async function mayFileIn(
  workspaceId: string,
  userId: string
): Promise<boolean> {
  try {
    await assertWorkspaceWrite(db, userId, { workspaceId });
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/**
 * Authority gate shared by `reject` / `reopen` / `batchReject` — now literally
 * `computeCanReviewApproval`'s verdict, thrown instead of returned. Throws
 * FORBIDDEN when the caller may not review this proposal. `action` only shapes
 * the error-message verb; the ladder, the DB reads, and the pod-wide predicate
 * are the approve path's, byte-for-byte, because they ARE the approve path's.
 *
 * SECURITY (1): without this gate at all, reject/reopen/batchReject only
 * enforced `requireUserId` — any authenticated member could reject/reopen ANY
 * proposal by id.
 *
 * SECURITY (2): this function USED to short-circuit `if (!proposal.workspaceId)
 * return;` — an unconditional ALLOW for every pod-wide proposal — while
 * claiming in this very comment to "mirror approve". Approve had since been
 * hardened (`computeCanReviewApproval`: owner / agent-owner / pod-admin), so
 * the mirror was a lie and ANY authenticated pod user could reject or REOPEN
 * any pod-wide proposal (`cell/define`, `capability.install`, …). Delegating to
 * the one predicate makes the drift structurally impossible to re-open.
 *
 * WHY reject AND reopen share ONE bar (they are not obviously symmetric):
 * `reopen` is the RESURRECTION primitive — it puts a REJECTED proposal back
 * into the pending queue, where a single further approval materializes the
 * write. So reopen's power is bounded above by approve's: anyone who may
 * approve a pod-wide proposal may already cause exactly the effect that
 * reopening enables, and nobody else gains anything by reopening. Requiring
 * *more* than approve authority for reopen would therefore lock the proposal's
 * own owner out of retrying their own agent's rejected write while leaving them
 * able to approve it — incoherent. Requiring LESS is the bug this fixes. Reject
 * is the strictly-safer direction (it only ever declines a write), but it is
 * still a queue mutation on someone else's proposal, and giving it the same
 * owner/pod-admin bar costs a legitimate reviewer nothing: rejecting YOUR OWN
 * agent's proposal — the common case — is admitted by the agent-owner rung.
 */
export async function assertCanReviewProposal(args: {
  /**
   * `projectId` REQUIRED here: this core fences the key by the proposal's
   * project (D3), and an omitted project read as "none" — refusing every
   * project-bounded key on every proposal that has one (PR #29 re-review).
   */
  proposal: ReviewedProposal & {
    projectId: string | null;
    /**
     * Its status, read by the agent reject rule ({@link
     * readAnothersRequestStanding}: only a PENDING request of another agent
     * may be rejected by an agent). Absent reads as not pending: a door that
     * does not pass it gets the stricter verdict.
     */
    status?: string | null;
  };
  userId: string;
  action: "reject" | "reopen";
  /**
   * Set by a door that refuses (a request, an item, a batch): its person may
   * refuse their own request wherever it was filed. Restoring and reopening
   * pass nothing.
   */
  act?: "refuse";
  /** `rosterReadFor(ctx)` — see `computeCanReviewApproval`. */
  roster: boolean;
}): Promise<void> {
  const { proposal, userId, action, roster } = args;
  assertAgentKeyMayReject(
    proposal,
    action,
    undefined,
    undefined,
    await readAnothersRequestStanding(proposal, action)
  );
  // D3: the key decides only where its grant reaches — the proposal's own
  // space, project and object. Its own author (an agent discarding its own
  // work) is the one exception, as for revise.
  if (
    !proposal.agentUserId ||
    proposal.agentUserId !== getActingAgentUserId()
  ) {
    assertMayDecideProposalAt(
      "reject",
      action,
      await withProposalTargetPlace(proposal)
    );
  }

  // reject / reopen — the documented agent capability ("can reject but never
  // approve"). EXACTLY today's behaviour; the class floor applies to approve only.
  const { allowed, reason } = await computeCanReviewApproval({
    proposal,
    userId,
    purpose: "reject",
    ...(args.act ? { act: args.act } : {}),
    roster,
  });

  if (!allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: reviewRefusalMessage(reason, action),
    });
  }
}

/**
 * The FORBIDDEN message for a refused review. The session rung gets its own
 * words so a caller learns WHY a role that usually suffices did not.
 */
export function reviewRefusalMessage(
  reason: ReviewAuthorityReason,
  action: string
): string {
  if (reason === "not-shown") {
    return `This request holds something that cannot be shown to you here, so you cannot ${action} it`;
  }
  if (reason === "record-only") {
    const who = "the record's owner, or somebody who may open it";
    return action === "approve" || action === "reject"
      ? `This request is about a record you cannot open. It stays open for somebody who may decide it: ${who}`
      : `This request is about a record you cannot open. Only ${who} can ${action} it`;
  }
  return reason === "session-only"
    ? `Only people in this session can ${action} this proposal`
    : `Not authorized to ${action} this proposal`;
}

/**
 * The KEY half of deciding a proposal: may the calling credential's grant
 * decide at all? A decision executes with the human's authority, so a key
 * granted only "read documents" must not approve anything.
 *
 *   - no grant in the request — a signed-in human session, never a key —
 *     passes; the review ladder above still decides who may;
 *   - a key passes only when ONE of its live scopes names the verb: `*` or
 *     `proposal.<verb>`. A key with no live grant row — never granted (P5,
 *     deny by default), revoked or expired — carries a deny-all scope and is
 *     refused.
 *
 * Resource fences (workspaceIds/projectIds/entityIds) apply only when the
 * door names the proposal it decides (`target`, D3 — founder 2026-10-20): ONE
 * scope must then allow the verb on the proposal's own workspace, project and
 * target object, so a key pinned to a space decides only that space's
 * proposals. Without `target`, only the verb is checked. `verb` is the right
 * the key needs; `act` is the word the refusal uses when the door's action
 * differs (revert needs approve). Every decision door calls this — tripwire
 * `proposal-decision-grant.tripwire`.
 */
export function assertMayDecideProposal(
  // `approve_ordinary`: the narrower in-app right (`proposal.approve_ordinary`,
  // services/proposals/ordinary-approval.ts); `proposal.approve` never covers
  // it and it never covers `approve`: a gate verb is matched by name only.
  verb: "approve" | "reject" | "approve_ordinary",
  act: string = verb,
  grant: KeyGrant | undefined = getRequestGrant(),
  target?: ProposalGrantTarget
): void {
  if (!grant) return;
  const req = { subject: "proposal", action: verb };
  if (target) {
    const scoped = {
      ...req,
      qualifier: null,
      workspaceId: target.workspaceId ?? null,
      entityId: target.targetId ?? null,
      // Where its TARGET is filed, read by the door
      // (`withProposalTargetPlace`). Never the proposal's own `projectId`, a
      // provenance tag (`access/proposal-target-place.ts`): unread, a key
      // pinned to projects decides nothing here (fail closed).
      projectIds: target.targetProjectIds?.length
        ? [...target.targetProjectIds]
        : null,
    };
    if (grant.scopes.some((s) => permits(s, scoped))) return;
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `This key may not ${act} changes here. Give it the '${verb}' right on this proposal's space or project.`,
    });
  }
  if (
    grant.scopes.some((s) => s.permissions.some((p) => patternMatches(p, req)))
  )
    return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: `This key may not ${act} changes. Give it the '${verb}' right in its access.`,
  });
}

/**
 * The CALLER half of approving a proposal: approval is the HUMAN step, so an
 * agent caller never approves — by the one existing definition
 * `isAgentCaller` (`services/library/agent-door.ts`): an agent key OR the
 * Intelligence Service's internal key. The agent is read from the ctx OR the
 * server-side acting-agent ALS every key door enters (`runWithActingAgent`;
 * a caller cannot drop it — the Hub REST approve door builds a ctx without
 * `agentUserId`). The IS key carries no agent and a full-access `*` grant, so
 * neither `assertMayDecideProposal` nor the review ladder (which floors on an
 * agent principal) saw it.
 *
 * Called at the `approve` / `batchApprove` entry (before any read) and inside
 * `applyProposalApproval` — the ONE door behind both and the import apply —
 * so any future door is floored too. The words match the Hub REST refusal
 * (`rejectAgentReviewer`), which the CLI recognises.
 */
export function refuseAgentProposalApprover(ctx: {
  agentUserId?: string | null;
  keyType?: string | null;
}): void {
  const caller = {
    agentUserId: ctx.agentUserId ?? getActingAgentUserId(),
    keyType: ctx.keyType,
  };
  if (!isAgentCaller(caller)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "An agent credential cannot approve proposals — approve is human review. Approve from a human session.",
  });
}

/**
 * Undoing a reconciler's close is a person's act: it marks the request
 * `keptByPerson`, which keeps every sweep off it. An agent that could do it
 * would exempt its own requests; it files again instead.
 */
export function refuseAgentKeepingProposal(ctx: {
  agentUserId?: string | null;
  keyType?: string | null;
}): void {
  const caller = {
    agentUserId: ctx.agentUserId ?? getActingAgentUserId(),
    keyType: ctx.keyType,
  };
  if (!isAgentCaller(caller)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "Only a person can reopen a request Synap closed. File it again if it is still needed.",
  });
}

/**
 * How long another agent's filer must have been silent (no call on any of its
 * keys, `loadAgentPresence`) before an agent may reject its pending request
 * (report e09a9c, plan W5 default, 7 Dec 2026).
 */
export const FILER_INACTIVE_AFTER_DAYS = 14;

/**
 * THE agent reject rule, as one sentence: the refusal says it, and
 * `synap_reject_proposal`'s description says it word for word (a test reads
 * both, `agent-reject-rule.pglite.test.ts`). Report e09a9c: the tool text
 * said "Another's is REJECTED" while this floor refused every one.
 */
export const AGENT_REJECT_RULE = `An agent may reject its own proposals, and another agent's pending one only when its agent has been inactive for ${FILER_INACTIVE_AFTER_DAYS} days; a person decides every other one.`;

/** What the reject rule reads of another agent's request ({@link readAnothersRequestStanding}). */
export interface AnothersRequestStanding {
  /** It is still pending (a failed or decided one is a person's). */
  pending: boolean;
  /** The filer's latest call on any of its keys; null = never seen (not measured). */
  filerLastSeenAt: string | null;
  now: Date;
}

/**
 * May an agent reject ANOTHER agent's request with this standing? Only a
 * pending one, and only when nobody is left to answer for it: its filer has
 * been inactive {@link FILER_INACTIVE_AFTER_DAYS} days. A filer never seen is
 * not measured, never "inactive". Its session having ended is NOT enough
 * (decision 15d8816a): agents file a
 * request and then close their session, and the person decides it later, so
 * "session ended" would hand nearly every request to any agent. Pure.
 */
export function anothersRequestIsOrphaned(s: AnothersRequestStanding): boolean {
  if (!s.pending) return false;
  if (!s.filerLastSeenAt) return false;
  const seen = Date.parse(s.filerLastSeenAt);
  return (
    Number.isFinite(seen) &&
    s.now.getTime() - seen > FILER_INACTIVE_AFTER_DAYS * 24 * 3_600_000
  );
}

/**
 * Read the standing of another agent's request, ONLY when the reject rule
 * needs it: an agent key that is not full access, rejecting (never reopening)
 * a request another agent filed. Null otherwise, so a person's reject and an
 * agent's own withdraw read nothing more. One read (its filer's key use); a
 * failed read throws: "orphaned" and "could not tell" are different facts,
 * and the floor then refuses.
 */
export async function readAnothersRequestStanding(
  proposal: {
    agentUserId?: string | null;
    sessionId?: string | null;
    status?: string | null;
  },
  act: string,
  actingAgentUserId: string | undefined = getActingAgentUserId(),
  grant: KeyGrant | undefined = getRequestGrant(),
  now: Date = new Date()
): Promise<AnothersRequestStanding | null> {
  if (act !== "reject") return null;
  if (!grant || !actingAgentUserId || isFullAccessGrant(grant)) return null;
  const filer = proposal.agentUserId;
  if (!filer || filer === actingAgentUserId) return null;
  const pending = proposal.status === "pending";
  if (!pending) {
    return { pending, filerLastSeenAt: null, now };
  }
  // Lazy: suites that mock `@synap/database` load this module without the
  // presence read's exports.
  const { loadAgentPresence } =
    await import("../../services/agent-presence.js");
  const presence = await loadAgentPresence([filer], now);
  return {
    pending,
    filerLastSeenAt: presence.get(filer)?.lastSeenAt ?? null,
    now,
  };
}

/**
 * An AGENT key granted `proposal.reject` may decline the proposals IT
 * authored (`proposals.agentUserId` = the request's acting agent) —
 * withdrawing or discarding its own work — and, by {@link AGENT_REJECT_RULE},
 * another agent's PENDING request that nobody is left to answer for (its
 * filer has been inactive {@link FILER_INACTIVE_AFTER_DAYS} days: `standing`,
 * read by {@link
 * readAnothersRequestStanding}). Declining a person's proposal, or another
 * agent's live one, is a review decision, and the AI's limits never include
 * review. A person's key, a signed-in session and an UNBOUNDED full-access
 * (`*`) key are unchanged. A `*` pinned to spaces, projects or objects is not
 * full access (S1, `isFullAccessGrant`): an app's own agent holds exactly
 * that when its person ticks "Full access" in a space (apps = agents,
 * 2026-10-26), and it is held to the same rule. Every reject-verb door
 * (reject, batchReject, rejectItem, restoreItem, reopen; MCP and Hub reject
 * delegate to `reject`) reaches it through `assertCanReviewProposal`; only
 * `reject` and `batchReject` pass the status the rule reads, so the item
 * doors and reopen stay own-only.
 */
export function assertAgentKeyMayReject(
  proposal: { agentUserId?: string | null },
  act: string,
  actingAgentUserId: string | undefined = getActingAgentUserId(),
  grant: KeyGrant | undefined = getRequestGrant(),
  standing: AnothersRequestStanding | null = null
): void {
  if (!grant || !actingAgentUserId || isFullAccessGrant(grant)) return;
  if (proposal.agentUserId === actingAgentUserId) return;
  if (
    act === "reject" &&
    proposal.agentUserId &&
    standing &&
    anothersRequestIsOrphaned(standing)
  )
    return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      act === "reject"
        ? `This agent may not reject this proposal. ${AGENT_REJECT_RULE}`
        : `This agent may only ${act} its own proposals. A person decides the others.`,
  });
}

/**
 * The KEY half of REVISING a pending proposal. A revise rewrites what a
 * reviewer then approves, so the key needs the approve right — except the
 * agent that AUTHORED the proposal: amending its own request is still asking,
 * not deciding. The author is the request's acting agent, entered from the key
 * at every key-auth door, never a caller-supplied id. Called by the one revise
 * core (`mergeProposalRevision`) that every revise door reaches — tRPC
 * `proposals.revise`, MCP `synap_revise_proposal`, Hub `updateProposal`.
 */
export function assertMayReviseProposal(
  proposal: { agentUserId: string | null } & ProposalGrantTarget,
  actingAgentUserId: string | undefined = getActingAgentUserId(),
  grant: KeyGrant | undefined = getRequestGrant()
): void {
  if (actingAgentUserId && proposal.agentUserId === actingAgentUserId) return;
  // D3: the revised proposal's own space / project / object bound the key.
  assertMayDecideProposal("approve", "revise", grant, {
    workspaceId: proposal.workspaceId ?? null,
    targetProjectIds: proposal.targetProjectIds ?? null,
    targetId: proposal.targetId ?? null,
  });
}

/**
 * The key half of deciding ONE loaded proposal (D3): `assertMayDecideProposal`
 * with the proposal's own space, project and object as the target, so a key
 * bounded to some spaces decides only there. Every door that has loaded the
 * proposal calls this (tripwire `proposal-decision-grant`), after the
 * target-less verb check its first statement makes.
 */
export function assertMayDecideProposalAt(
  verb: "approve" | "reject",
  act: string,
  proposal: ProposalGrantTarget
): void {
  assertMayDecideProposal(verb, act, getRequestGrant(), {
    workspaceId: proposal.workspaceId ?? null,
    targetProjectIds: proposal.targetProjectIds ?? null,
    targetId: proposal.targetId ?? null,
  });
}

/** Where a decided proposal lives, for the key's resource fences (D3). */
export interface ProposalGrantTarget {
  workspaceId?: string | null;
  /**
   * Provenance only (the lens it was filed under): never read by the fence.
   * Kept so a loaded row still fits this shape.
   */
  projectId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  /**
   * The projects its TARGET row is filed in, read by the door
   * (`withProposalTargetPlace`, access/proposal-target-place.ts). Unset or
   * null: a key pinned to projects may not decide it.
   */
  targetProjectIds?: readonly string[] | null;
}
