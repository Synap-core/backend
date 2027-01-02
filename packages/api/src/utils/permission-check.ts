/**
 * Permission Check + Proposal Helper
 *
 * Synchronous replacement for the old globalValidator Inngest function.
 * Checks permissions and optionally creates proposals for AI-sourced actions.
 *
 * Supports AI agent users: when agentUserId is provided, the agent's own
 * workspace role determines permissions (not the triggering human's role).
 *
 * Returns immediately — no async event pipeline.
 */

import { TRIAL_RUN_WRITE_REFUSED_REASON } from "@synap/capability-gate";
import {
  describeBoxDeclaration,
  parseBoxDeclaration,
} from "../services/box-runs/box-spec.js";
import { decodeHtmlEntities } from "@synap-core/types/text";
import {
  skillObjectKind,
  type SkillObjectKind,
  skillTitleName,
  type RuleSkillLike,
} from "@synap-core/types/skill-rule";
import { spacesCoveredWhole } from "@synap-core/types/grants";
import { isAiWriteRequest } from "./ai-write.js";
import {
  isRunOwnBookkeeping,
  readSessionGovernanceContext,
  readStrictestSessionRule,
  requestRuleSessionIds,
  type SessionGovernanceContext,
} from "./session-governance.js";
import { classifySpaceOperation } from "@synap-core/types/workspaces";
import {
  db,
  proposals,
  eq,
  and,
  desc,
  drizzleSql,
  entities,
  ProfileResolutionService,
  insertPendingProposal,
  registerProposalSessionBinder,
  findExistingPendingDuplicate,
  resolveOrCreateAgentProposalSession,
  deriveAgentProposalSessionGoal,
  resolveAgentProposalSessionOnce,
  deriveProposalProjectId,
  getActingAgentUserId,
  getRequestGrant,
  isApprovedAct,
  recordWriteSessionFiling,
  derivedReceiptProjectFor,
  getNamedSessionId,
  runWithoutBoundingKey,
  callingKeyAttribution,
  computeProposalDedupHash,
  podGovernanceModeOf,
  type InsertPendingProposalResult,
  type ResolveOrCreateAgentProposalSessionInput,
} from "@synap/database";
import { LAB_POD_REASON } from "@synap/shared-utils";
import {
  buildDerivedSessionTitle,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import {
  resolveAgentGovernanceDecision,
  resolveEffectiveAgentVerdicts,
  resolveGovernanceLane,
  resolveGovernanceRule,
  resolveOriginTrust,
  resolvePendingProposalCap,
  isOwnSessionBookkeeping,
  type OrchestratorProof,
  type RuleSubject,
} from "@synap/database/agent-governance";
import {
  GOVERNANCE_DECISION_KEY,
  storedGovernanceDecisionOf,
  type StoredGovernanceDecision,
} from "./proposal-governance-decision.js";
import {
  isSessionUpdateReceipt,
  recordSessionBookkeepingReceipt,
} from "./session-bookkeeping-receipt.js";
import {
  users,
  workspaces,
  channelMembers,
  messages,
  focusSessions,
  playbooks,
  skills,
  automations,
  ChannelMemberKind,
  ProposalStatus,
} from "@synap/database/schema";
import { randomUUID } from "crypto";
import { resolveProposalTargetId } from "./proposal-target-id.js";
import type { ToolCredentialNames } from "../services/tools/credential-request-words.js";
import { createLogger } from "@synap-core/core";
import { shadowD4Verdict, verdictOf } from "./d4-shadow-verdict.js";
import {
  readDeferredWrites,
  replayableDeferredPair,
  type DeferredWrite,
} from "@synap-core/types/proposals/deferred-writes";
import { PROPOSAL_KEPT_KEY } from "@synap-core/types/proposals/ended";
import type { RequestShapedProposalData } from "@synap-core/types";
import type {
  DuplicateCheck,
  RequiredLinkCheck,
} from "@synap-core/types/proposals";
import { packKinds } from "@synap-core/types/proposals/item-pack";
import type { ExpectedOutput } from "@synap/playbooks";
import type { FailureErrorClass } from "@synap-core/types/failures";
import {
  buildObjectActionTitle,
  resolveActionLabel,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveRecordKind,
  resolvePackageNoun,
  resolveToolKindLabel,
  humanizeToken,
} from "@synap-core/types/vocabulary";
import { buildProjectFilingSummary } from "../services/projects/project-filing-summary.js";
import { buildTrackStartSummary } from "../services/tracks/track-start-summary.js";
import { buildTrackParticipantSummary } from "../services/tracks/track-participant-summary.js";
import { buildDescriptiveProfileUpdateSummary } from "../services/profiles/profile-descriptive-update.js";
import { packageObjectCount } from "../services/package-contents-summary.js";
import { installationTitleOf } from "../services/installations/installation-title.js";
import {
  defaultApprovalSentence,
  isLikelyUUID,
  isCompositeProposalData,
  roleExceedSentence,
  resolveProposalAction,
} from "@synap-core/types/proposals";
import { broadcastNotification } from "@synap/jobs";
import { queueReceiptReactions } from "@synap/jobs/workers/reactions.js";
import type { WorkspaceSettings } from "@synap/database/schema";
import { NotificationService } from "../notifications/NotificationService.js";
import { observationValidatedOnThisPod } from "../services/pod-purpose/pod-purpose.js";
import { notifyProposalCreatedOrdered } from "../notifications/notify-proposal-created-ordered.js";
import { settleSupersededProposals } from "../services/proposals/settle-superseded.js";
import {
  listAgentGovernanceOverrides,
  type AgentGovernanceOverride,
} from "./governance-rule-reads.js";
import {
  AccessContext,
  makeRequestProvenance,
  makeWriteEnvelope,
  type WriteEnvelope,
} from "../access/context.js";
import {
  deriveAuthorshipMode,
  getAgentFocusProjectId,
} from "../services/agent-identity-service.js";
import {
  satisfyExpectedOutputs,
  slotMatchesChangeKind,
} from "../services/focus-sessions/satisfy-expected-output.js";
import {
  findClaimedSlotIndex,
  findSlotIndex,
  isRetiredSlot,
  slotKeyAt,
} from "../services/focus-sessions/slot-keys.js";
import { reviveSessionForWrite } from "../services/focus-sessions/revive-stale-session.js";
import { isDoNotContactSetWrite } from "../services/channels/do-not-contact-fields.js";
import { stampWritingRunner } from "../services/focus-sessions/session-runners.js";
import { assertRunNotFenced } from "../services/focus-sessions/run-fence.js";
import { normalizeExpectedLabel } from "../services/focus-sessions/expected-label.js";
import { logRequested } from "../lib/event-helpers.js";
import { AGENT_WRITE_EVENT_KIND } from "../lib/run-event-kinds.js";
import { openLink, openPath } from "./deep-links.js";
// TYPE-ONLY: the value import is deferred inside the cap refusal (that module
// imports this one, so a runtime import here would be a cycle).
import type { RaiseProposalCapRequest } from "../services/proposals/recommend-raise-proposal-cap.js";
import { isPersonalTarget } from "@synap/database";
import { propertyLinkLevel } from "./profile-schema-write-access.js";
import { profileOwnershipRequirement } from "./profile-pod-wide-fields.js";
import { isPodAdmin } from "./workspace-role.js";
import { markedForAPodAdmin } from "../services/proposals/request-door.js";
import {
  cellLiveRuleMessage,
  makesCellLive,
} from "../services/cells/cell-live-rule.js";
import {
  approvalPolicyOf,
  approverSeatRoles,
  type ProposalApprovalPolicy,
} from "../services/proposals/who-may-approve.js";
import {
  grantWriteDenial,
  type GrantWriteInput,
  type NamedGrantPermission,
} from "./grant-write-check.js";
import {
  decideAgentPolicy,
  findMatchingPattern,
  matchesActionPattern,
  GATE_WRITE_DOORS,
  requiredPermissionFor,
  isBlockedFilesystemPath,
  DEFAULT_AUTO_APPROVE,
  DESTRUCTIVE_ACTIONS,
  POD_CLASS_PATTERNS,
  classifySettingSensitivity,
  writesHtmlPage,
  type AgentPolicyInput,
  type ChannelCapabilityGrant,
  type GovernedWritePair,
  type GovConfigStore,
  PROPOSE_REASON,
} from "@synap/governance-policy";

// Back-compat: these governance-policy symbols historically lived in this
// module. Their canonical home is now @synap/governance-policy; re-export so
// existing importers (tests, routers) keep resolving them from here.
import {
  labelFromOperations,
  withRemainder,
} from "../services/proposals/composite-summary.js";
export { DEFAULT_AUTO_APPROVE, DESTRUCTIVE_ACTIONS };
export {
  ADMIN_ACTIONS,
  resolveChannelCapabilityDecision,
} from "@synap/governance-policy";
import {
  HELD_WRITES_TARGET_TYPE,
  HELD_WRITES_PROPOSAL_TYPE,
} from "./held-writes-pack.js";
import { outsideAgentWriteModeAsks } from "../services/chat-turns/outside-agent-write-mode.js";
import { bindProposalToStandingSession } from "../services/proposals/proposal-session-binder.js";
import { refuseInCheck } from "../services/capabilities/check-scope.js";
export type { ChannelCapabilityGrant };
export type { ChannelCapabilityDecision } from "@synap/governance-policy";

const logger = createLogger({ module: "permission-check" });

// Registered at api load as well as at boot: a pending proposal filed with no
// session is bound to one (`insertPendingProposal`). The catch is for a test
// that mocks `@synap/database` whole, where reading the export throws.
try {
  registerProposalSessionBinder(bindProposalToStandingSession);
} catch (err) {
  logger.warn({ err }, "the proposal session binder was not registered");
}

/** 4d's refusal for a human who is not a pod admin — says what to do instead. */
const POD_ADMIN_SCHEMA_DENY_REASON =
  "Only a pod admin can add a required field or default to a system kind. Link it as optional, or ask your pod admin.";

/**
 * Lifecycle close for a focus session: `completeFocusSession` gates with
 * `subjectType: "focus_session"`, `action: "update"`, and
 * `data: { id, status: "closed" }` (optionally other close-only fields).
 * Used by the `ignoreSessionForcePropose` escape so agent all-writes can finish
 * a session without a non-executable proposal.
 */
function isFocusSessionLifecycleClose(
  subjectType: string,
  action: string,
  data: Record<string, unknown> | undefined
): boolean {
  if (subjectType !== "focus_session" || action !== "update") return false;
  return data?.status === "closed";
}

/**
 * DE-ESCALATION escape: an entity update that ONLY SETS a person's
 * do-not-contact flag (`isDoNotContactSetWrite`, proven from `data`, never
 * from a caller's word) executes where the agent ladder would propose it.
 * Setting the flag only reduces what the pod does: the send door then refuses
 * every message to that person (`services/channels/do-not-contact.ts`), and an
 * opt-out an app records must hold at once (CNIL), like pausing an automation
 * (ticket 68aeb326). NOT a bypass of anything else: a deny (RBAC, the key's
 * grant, a person's "Never" rule) has already returned, an untrusted issuer
 * has already proposed, and an explicit `opts.forcePropose` still proposes.
 * Clearing the flag is never this (the update door proposes it for an app or
 * an agent, `routers/entities/mutate.ts`). The execute path stamps its
 * receipt with Undo, so the person sees it and can lift it.
 */
function isDoNotContactSetEscape(opts: {
  subjectType: string;
  action: string;
  data?: Record<string, unknown>;
  forcePropose?: boolean;
}): boolean {
  return (
    opts.forcePropose !== true &&
    opts.subjectType === "entity" &&
    opts.action === "update" &&
    isDoNotContactSetWrite(opts.data)
  );
}

/**
 * CRITERIA on a focus-session update — the session's acceptance contract, not
 * its orchestration. Same shape as `isFocusSessionLifecycleClose` above: a
 * `focus_session.update` special-cased by inspecting `data`.
 *
 * WHY it is singled out. `focus_session.update` sits in `DEFAULT_AUTO_APPROVE`
 * (rung 8) and its rationale there is explicitly about orchestration — open a
 * session, advance its stage, update progress. Criteria are none of those: they
 * are the standard the work is GRADED against, and an agent that writes both
 * the standard and the grade is the self-assessment this replaces. The founder's
 * rule is *proposed by the agent, validated by the person*, so a criteria-bearing
 * AI update is floored to a PROPOSAL at rung 2.1 (`criteriaChange`, reason
 * `CRITERIA_CHANGE` — never filed under scope/identity) and the
 * already-built `focus_session/update` executor applies `data.criteria` on
 * approval — with `synap_revise_proposal` letting the person rewrite them first.
 *
 * Deliberately NARROW, three ways:
 *  - only `action: "update"`. A plan's `create_session` carries criteria too
 *    (`materialize-composite.ts` → `plan-callers.ts` → `createFocusSession`),
 *    but a plan is approved as ONE proposal, so those criteria are ALREADY
 *    validated by that approval and must not be gated a second time. An
 *    agent's own start says itself when one needs the person
 *    (`criteriaNeedReview`).
 *  - only when the payload CARRIES `criteria`. Every gating door composes `data`
 *    field-by-field from what the caller actually patched, so a progress/stage/
 *    outputs tick does not carry the key and keeps auto-approving exactly as
 *    before. The gate cannot diff against the stored list — its one session
 *    read is keyed on the AMBIENT session (`ctx.sessionId`), not on `data.id` —
 *    so the DOOR does: `updateFocusSession` (the one door every session-update
 *    caller passes through, MCP outcomes included) carries `criteria` only when
 *    they DIFFER from the stored list (`criteriaDiffer`), because an outcome
 *    attach re-sends the whole merged list unchanged. "Carries criteria" stays
 *    the gate's predicate, and a door that forwards an unchanged list still
 *    fails CLOSED (proposes) — the safe side.
 *  - only for AI writes (applied at the call site). A person writing their own
 *    criteria needs no proposal to themselves; the human tRPC door
 *    (`focusSessionsRouter.update`) writes `set.criteria` directly and never
 *    reaches this gate at all.
 *
 * WHAT THE GUARD DOES NOT COVER, measured. Deleting the `isAiWrite &&` at the
 * call site leaves the whole suite GREEN — verified by mutation. That is not a
 * hole in the rule, it is where the rule is redundant: a plain human write
 * returns `{ granted: true }` from the unconditional step below WITHOUT ever
 * reading `isAgentCriteriaChange`, so no reachable caller can discriminate the
 * guard. It is kept because the AI/human split is the founder's rule and a
 * future rung that DOES read the flag on the human path would otherwise start
 * proposing a person's own criteria to themselves. No fixture can pin it until
 * such a rung exists; do not claim one does.
 */
function isFocusSessionCriteriaUpdate(
  subjectType: string,
  action: string,
  data: Record<string, unknown> | undefined
): boolean {
  const carriesCriteria =
    data !== undefined && "criteria" in data && data.criteria !== undefined;
  // A GOAL's criteria (work model W2, 0345) are the same contract one level
  // up: the standard the goal is judged done against. An agent writing them
  // — when it starts the goal or later — proposes, and the person validates.
  // The track doors carry `criteria` only when the caller sent them.
  if (subjectType === "track") {
    return (action === "create" || action === "update") && carriesCriteria;
  }
  if (subjectType !== "focus_session" || action !== "update") return false;
  return carriesCriteria;
}

/**
 * Session-scoped force-propose governance. A focus session opened for an
 * unattended, propose-only playbook (e.g. the CRM hygiene maintenance agent) is
 * stamped with `metadata.governance.forceProposeWrites: true` by
 * `executePlaybookRun`. Every Hub write the agent makes during that session
 * carries the session id (X-Session-Id → ctx.sessionId → this gate), so re-read
 * the stamp here and force the write to a PROPOSAL (decideAgentPolicy rung 2.1)
 * even when the action would otherwise auto-approve.
 *
 * Mirrors the F2 depth-floor's `sessionChainCause` (@synap/jobs
 * run-session-chain.ts): a session-keyed governance property the write-side
 * gate re-derives from the session because the agent's Hub call cannot carry
 * it explicitly.
 *
 * A lookup failure asks first (the write proposes): an unread session is never
 * read as "no rule". It does not block the write. The rule the gate applies
 * is the strictest of every session the write belongs to
 * (`readStrictestSessionRule`); this read keeps the slots.
 */
async function loadSessionGovernanceContext(
  sessionId: string
): Promise<SessionGovernanceContext> {
  try {
    return await readSessionGovernanceContext(sessionId);
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "Failed to load session governance context — it asks first"
    );
    // Unread is never "no rule" (fail closed, as the capture graph): the
    // write proposes. The rule itself is read by `readStrictestSessionRule`.
    return { forceProposeWrites: true, trial: false, expectedOutputs: [] };
  }
}

/**
 * The SLOT CLAIM — which declared deliverable of the ambient session this change
 * is for, resolved by GOVERNANCE reading the session rather than trusted from the
 * caller (founder decision, 2026-09-07); the session row is the only place the
 * declared labels actually live. Since then the create doors carry an
 * `expectedLabel`: it is resolved AGAINST that row (rung 0, `opts.expectedLabel`,
 * never read from `data`), so it can only name a slot the session declared.
 *
 * The rule is deliberately narrow: the change's OWN name (`goal` / `title` /
 * `name` / `displayName` / `label` — the same inline fields
 * `resolveProposalTargetName` reads, no DB lookup) must equal a declared slot
 * label EXACTLY, trimmed and case-insensitive. Anything looser would be a guess
 * dressed as evidence.
 *
 * OWNERSHIP IS A FLOOR ON BOTH RUNGS. A slot the agent itself declared the
 * HUMAN owns (`owner: 'human'`) can never be claimed by an agent write. Without
 * it, rung 1 matched on NAME ALONE: an agent that created a document titled
 * exactly like the slot it had just handed over claimed it back, and the
 * approval then stamped that slot `done` — the agent closing work it had
 * declared it could not do. Rung 2 was already safe, but only BY ACCIDENT (it
 * keys on `delegatedTo`, which a human-owned slot happens not to carry); stated
 * here it is intent, so a future widening of the delegation key cannot silently
 * reopen it.
 *
 * KIND IS A FLOOR ON BOTH RUNGS. A slot may only be claimed by a change of the
 * slot's own kind (`normalizeObjectKind`, the vocabulary's ONE normalization —
 * the same one `selectOutputToSatisfy` applies when the approval later reads
 * this claim back). Writing a claim the selector would then refuse is worse than
 * writing none: the claim would ride the receipt as a durable assertion that the
 * change was that deliverable, while the stamp silently fell to the first slot
 * of the produced kind. An entity titled like a declared DOCUMENT slot claims
 * nothing.
 *
 * It is a CLAIM, never a stamp — the same semantics `artifacts.props.expectedLabel`
 * already has in `services/focus-sessions/session-outputs.ts`. `done` still hangs
 * off approval, and `selectOutputToSatisfy` stamps NOTHING when there is no claim
 * or it matches no open slot (the kind guess is gone, 2026-10-22). Returns the
 * DECLARED label (the slot's own casing),
 * not the change's, so the stored claim joins the ledger verbatim — together
 * with the slot's KEY (`slot-keys.ts`, stored or derived), which is what the
 * approval resolves first; the label stays the alias older readers use.
 */
function resolveSessionSlotClaim(
  expectedOutputs: ExpectedOutput[],
  data: Record<string, unknown> | undefined,
  targetType: string | null | undefined,
  actingAgentType?: string,
  declaredLabel?: string
): SessionSlotClaim | undefined {
  const index = resolveSessionSlotClaimIndex(
    expectedOutputs,
    data,
    targetType,
    actingAgentType,
    declaredLabel
  );
  if (index === -1) return undefined;
  const label = expectedOutputs[index]?.label;
  if (!label) return undefined;
  const key = slotKeyAt(expectedOutputs, index);
  return { label, ...(key ? { key } : {}) };
}

/** A resolved slot claim: the slot's own label, and its key. */
interface SessionSlotClaim {
  label: string;
  key?: string;
}

export function resolveSessionSlotClaimIndex(
  expectedOutputs: ExpectedOutput[],
  data: Record<string, unknown> | undefined,
  targetType: string | null | undefined,
  actingAgentType?: string,
  declaredLabel?: string
): number {
  if (expectedOutputs.length === 0) return -1;

  // The kind floor, applied to EVERY rung below — THE matcher the stamp uses
  // (`slotMatchesChangeKind`), with the entity's profile from the gate payload,
  // so a knowledge entity can claim a `kind: "knowledge"` slot.
  const profileSlug =
    typeof data?.profileSlug === "string" ? data.profileSlug : undefined;
  const ofKind = (o: ExpectedOutput) =>
    slotMatchesChangeKind(o.kind, targetType, profileSlug);
  /**
   * The ownership floor, applied to EVERY rung below, and the withdrawn floor:
   * a slot the agent or the pod withdrew is a record, never claimed (approval
   * would mark the record done and leave the live namesake pending).
   */
  const notTheHumans = (o: ExpectedOutput) =>
    o.owner !== "human" && !isRetiredSlot(o);

  // RUNG 0 — the caller DECLARED the slot (`expectedLabel`, exact, trim +
  // casefold). The create doors carry it and record it on the artifact
  // (`artifacts.props.expectedLabel`); without it here the approval had only
  // the title rung, so a document titled differently from its slot fell to the
  // FIRST-of-kind guess — documents created in order 2,1,3,4 stamped slot 1
  // with document 2 and vice versa, and the lineage then outranked the
  // artifact's own claim in the outputs join. Same trust as rung 1 (the agent
  // chooses its title too) and the same floors. A declared label that is a
  // slot's KEY names that slot too (`findClaimedSlotIndex`, ticket 228ebe4b):
  // agents hold keys, and a key matched as a label named nothing.
  if (normalizeExpectedLabel(declaredLabel)) {
    const named = findClaimedSlotIndex(
      expectedOutputs,
      { label: declaredLabel },
      (o) => ofKind(o) && notTheHumans(o)
    );
    if (named !== -1) return named;
  }

  // RUNG 1 — the change NAMES the slot (and is of its kind).
  const candidate = data
    ? (
        stringField(data, "goal") ??
        stringField(data, "title") ??
        stringField(data, "name") ??
        stringField(data, "displayName") ??
        stringField(data, "label") ??
        ""
      )
        .trim()
        .toLowerCase()
    : "";
  if (candidate) {
    const named = findSlotIndex(
      expectedOutputs,
      { label: candidate },
      (o) => ofKind(o) && notTheHumans(o)
    );
    if (named !== -1) return named;
  }

  // RUNG 2 — the DELEGATION already named it. A slot handed to an agent type
  // (`focusSessions.delegateOutput`) is claimed by that agent's session writes
  // even when the artefact's own name does not match the label, because the
  // naming happened AHEAD OF TIME, by a human, and is on the row.
  //
  // This is the whole reason rung 1 can stay as narrow as it is. Requiring an
  // agent to title its draft exactly "Q3 board memo" to claim the slot called
  // "Q3 board memo" is a spelling test, and losing it means the approval falls
  // back to the first-of-kind guess — which on a session owing two documents is
  // a coin flip that stamps the wrong deliverable. A non-delegated write gets no
  // such help and still needs the exact name: for it, nothing on the row says
  // which slot it was for, and a guess dressed as evidence is what this whole
  // mechanism exists to avoid.
  //
  // Narrow on purpose: FIRST not-yet-done slot delegated to THIS agent type, in
  // THIS session (the outputs array is the ambient session's), AND of the kind
  // being written. One delegation is evidence for one deliverable, exactly as
  // one approval is — and an agent delegated a document slot does not claim it
  // by creating an entity.
  const delegateType = actingAgentType?.trim().toLowerCase();
  if (delegateType) {
    return expectedOutputs.findIndex(
      (o) =>
        o.status !== "done" &&
        typeof o.delegatedTo === "string" &&
        o.delegatedTo.trim().toLowerCase() === delegateType &&
        ofKind(o) &&
        notTheHumans(o)
    );
  }

  return -1;
}

/**
 * The acting agent's `agentType`, read from its user row. Best-effort and
 * lazily called — only when a name match already failed AND the session
 * actually has a delegated slot, so the common write pays no extra query.
 */
async function loadActingAgentType(
  agentUserId: string
): Promise<string | undefined> {
  try {
    const row = await db.query.users.findFirst({
      where: eq(users.id, agentUserId),
      columns: { agentType: true },
    });
    return row?.agentType ?? undefined;
  } catch (err) {
    logger.warn(
      { err, agentUserId },
      "Failed to read acting agent type — slot claim falls back to the name match"
    );
    return undefined;
  }
}

/**
 * Resolve the acting CHANNEL for an agent turn from the triggering message id —
 * the plumbing that ACTIVATES the #4 instruction-provenance origin-trust signal
 * (rung 2.55). An agent's writes DURING a turn carry the inbound
 * `sourceMessageId` that triggered them (the same provenance the proposal row
 * already links); that message lives in the ACTING channel, so
 * `messages.channelId` IS the channel `resolveOriginTrust` classifies (EXTERNAL /
 * bridge / `source` → untrusted → force-propose). Without an acting channel,
 * rung 2.55 no-ops — which is why #4 shipped dormant: no caller passed a channel.
 *
 * SEAM CHOICE: the acting channel is NOT available as a bare local at any gate
 * call site today (the dedicated per-turn routing seam that would carry it — the
 * sibling of `resolveChannelCapabilities` — is documented-but-unbuilt). The ONE
 * channel-derivable signal already threaded to every agent write door is
 * `ctx.sourceMessageId`, so we resolve the channel from it here, in the ONE gate
 * every agent write funnels through — activating all agent-turn writes uniformly
 * rather than threading (and silently missing) N per-door call sites. An explicit
 * `opts.channelId` still WINS, so the future routing seam can pass it directly.
 *
 * SERVER-DERIVED, never request body: `sourceMessageId` is the verified triggering
 * message (auth boundary), mirroring `resolveChannelCapabilities`' server-side
 * contract. Best-effort + tighten-only-safe: a null/absent id, a missing row, or a
 * lookup error all return `null` → rung 2.55 no-ops (a lookup miss must never
 * fabricate a tightening).
 */
export async function resolveActingChannelId(
  sourceMessageId: string | null | undefined
): Promise<string | null> {
  if (!sourceMessageId) return null;
  try {
    const [row] = await db
      .select({ channelId: messages.channelId })
      .from(messages)
      .where(eq(messages.id, sourceMessageId))
      .limit(1);
    return row?.channelId ?? null;
  } catch (err) {
    logger.warn(
      { err, sourceMessageId },
      "Failed to resolve acting channel from source message — origin-trust rung 2.55 no-ops for this write"
    );
    return null;
  }
}

/**
 * Map a proposal's (targetType, proposalType) to the canonical
 * `{subject}.{action}.requested` event type on the spine.
 *
 * This reuses the EXISTING event-sourcing naming — it never invents a new
 * event TYPE. `proposalType` is the action verb the gate received
 * (create / update / delete / archive / …). `edit` is normalized to `update`
 * to stay consistent with the `{subject}.update.requested` spine convention.
 */
export function requestedEventTypeFor(
  targetType: string,
  proposalType: string
): `${string}.requested` {
  const subject = targetType.endsWith("s")
    ? targetType.slice(0, -1)
    : targetType;
  const action = proposalType === "edit" ? "update" : proposalType;
  return `${subject}.${action}.requested`;
}

// BLOCKED_FILESYSTEM_PATHS + isBlockedFilesystemPath() moved to
// @synap/governance-policy (single source of truth).

export type PermissionResult =
  | {
      granted: true;
      /**
       * The AUTO_APPROVED `proposals` row minted for this agent write when the
       * governance ladder auto-approved it (a durable receipt). Present ONLY on
       * the agent auto-approve path; absent for a human/owner write, a legacy
       * AI-source auto-approve, or when the receipt insert failed.
       *
       * DELIBERATELY NOT named `proposalId`: callers discriminate the "proposed"
       * (not-granted) result via `"proposalId" in perm`, so a `proposalId` key on
       * the granted variant would misroute an auto-approved write as proposed.
       * Callers thread THIS into their `.completed` event emit (`proposalId`) so
       * the write is NOT miscounted as an "ungoverned AI write" (0231).
       */
      autoApprovedProposalId?: string;
      /**
       * The `governance_rules` row that decided NAMES this write's subject at
       * its version (`opts.ruleSubject`, 0420): a person allowed this one
       * object. Present only then, never for a broad rule or the default, so a
       * door may lift a hold only a named approval lifts (an agent's playbook
       * run, `runPlaybook`).
       */
      preApprovedByRuleId?: string;
    }
  | {
      granted: false;
      proposalId: string;
      /**
       * The proposal's type: "held_writes" for a write held past the agent's
       * daily ceiling, else "<subject>.<action>" (e.g. "entity.create").
       */
      proposalType: string;
      /** Short human-readable summary: e.g., `Delete task "Q2 plan review"`. */
      summary: string;
      /** The AI's reasoning, echoed back so callers can surface it to the user. */
      reasoning: string;
      /** Pod-relative path into the app: `/open/{id}`. */
      reviewPath: string;
      /** Absolute clickable link into the app: `${PUBLIC_URL}/open/{id}`. */
      reviewUrl: string;
      /**
       * True when this proposal already existed as an identical PENDING
       * agent/automation proposal and was returned instead of creating a
       * duplicate. Surfaces to agents as a "duplicate" outcome so they stop
       * re-proposing. Absent (undefined) on a freshly created proposal.
       */
      deduped?: boolean;
      /**
       * HELD WRITES ONLY — the write was KEPT on today's held-writes pack
       * (`data.deferredWrites`) and is replayed as the agent once that is
       * approved. The agent must not resend it. Absent for a pair that cannot
       * be deferred: that write was not kept.
       */
      deferred?: true;
      /** The kept write's `ref` (`data.deferredOutcomes[ref]`). */
      deferredRef?: string;
    }
  | {
      denied: true;
      reason: string;
      /**
       * A typed refusal: `DENIED_BY_RULE` = a person's stored "Never" for this
       * agent and this kind of act (0381). The reason text opens with it too,
       * for doors that forward only the text. Or the code of a proposal
       * that cannot apply, refused when filed (`can-apply.ts`).
       */
      reasonCode?: string;
      /**
       * A proposal that cannot apply only: its failure class
       * (`@synap-core/types/failures`), the class its approval would record.
       */
      errorClass?: FailureErrorClass;
      /**
       * F2 CAP REFUSAL ONLY — the open `settings.update` cap-raise request the
       * refusal filed (or found already open) for this agent. The link is
       * ALSO inlined in `reason`, deliberately: every door surfaces the reason
       * string, so the remedy travels even to a caller that reads nothing else.
       * These fields are the structured form for doors that can render a link.
       */
      capRaiseProposalId?: string;
      /** Absolute clickable review link for `capRaiseProposalId`. */
      capRaiseReviewUrl?: string;
    };

/**
 * What `checkPermissionOrPropose` WOULD do, resolved without doing it.
 * See `previewPermissionDecision`.
 */
export type PermissionDecisionPreview =
  | { decision: "deny"; reason: string }
  | { decision: "propose" }
  | { decision: "execute" };

/**
 * Internal sentinel returned by the shared evaluator when it reaches a
 * propose-verdict in dry-run mode — i.e. the exact point at which commit mode
 * would have created a proposal. Never leaves this module.
 */
const DRY_RUN_PROPOSE = { __dryRunPropose: true } as const;
type DryRunPropose = typeof DRY_RUN_PROPOSE;

/**
 * Before-snapshot of an entity captured at proposal-creation time for UPDATE
 * proposals. Persisted on the proposal's stored `data` as `previousData` so the
 * review layer renders a durable before→after diff. Mirrors the `previousData`
 * field declared on RequestShapedProposalData in @synap-core/types — kept as a
 * local shape so this compiles against the published types dist before it
 * rebuilds with the new field.
 */
type EntityPreviousData = {
  title?: string | null;
  description?: string | null;
  profileSlug?: string | null;
  documentId?: string | null;
  homeWorkspaceId?: string | null;
  properties?: Record<string, unknown>;
};

// DEFAULT_AUTO_APPROVE, DESTRUCTIVE_ACTIONS, and ADMIN_ACTIONS moved to
// @synap/governance-policy (imported + re-exported above for back-compat).

/**
 * Resolve the effective governance policy for a workspace: what
 * `synap_governance` and GET /api/hub/workspaces/:id/governance show.
 *
 * `effective.autoApproveFor` is the list of keys the engine executes in a lens
 * (`resolveEffectiveAgentVerdicts`), judged over every gate door, the default
 * list's exact keys and every exact key a rule of the lens names; a
 * `<subject>.*` glob that covers none of those keys is judged through one
 * action no rule names. The lens: with `agentUserId`, that agent's (its rules,
 * flags, space and computer); without, every AI agent with nothing of its own,
 * whose per-agent rules stay apart in `effective.agentOverrides`. Neither lens
 * sees the facts in `lens.excludes`; the dry run (`verdict`) does, for one
 * write. `effective.settingsAutoApproveFor` is always null (the JSONB sub-key
 * is retired). A read only.
 */
export async function getEffectiveGovernance(
  workspaceId: string,
  opts: {
    agentUserId?: string | null;
    /**
     * The person reading: when `agentUserId` is their current orchestrator,
     * their "my orchestrator may hand work without asking" row for this
     * space counts for its hand-off, as at the gate (`orchestratorProof`).
     */
    userId?: string | null;
  } = {}
): Promise<{
  workspaceId: string;
  effective: {
    /** The event keys the engine executes in this lens (see the docblock). */
    autoApproveFor: readonly string[];
    /** RETIRED back-compat field — always null (the JSONB sub-key is no longer read or written). */
    settingsAutoApproveFor: readonly string[] | null;
    /** Actions a `verdict:"propose"` rule for every agent pins back to review. */
    alwaysProposeFor: readonly string[];
    /** True: `autoApproveFor` is derived from the engine and the rules store. */
    rulesDerived: boolean;
    /**
     * ACTIVE `principal_kind = "agent"` rules in this lens — per-agent grants
     * that resolve at rung 2.8. Never merge these into `autoApproveFor`: each
     * applies to exactly ONE agent. `provenance` distinguishes an earned
     * widening (`sourceProposalId` lineage) from a machine-minted backfill.
     */
    agentOverrides: readonly AgentGovernanceOverride[];
    /** Whose verdicts `autoApproveFor` lists, and what it cannot see. */
    lens: {
      /** The agent asked about, or null: every AI agent with nothing of its own. */
      agentUserId: string | null;
      excludes: readonly string[];
    };
    /**
     * The POD's mode, read from its class rows (`readPodGovernanceMode`):
     * `optimistic` (every write that stays inside applies with Undo; outward
     * sends, purges, hard deletes, members and keys ask), `careful` (only
     * reversible writes apply), or `custom` (the switches under Advanced say
     * otherwise).
     */
    podMode: "optimistic" | "careful" | "custom";
    proposalApprovalPolicy: ProposalApprovalPolicy;
    /**
     * Whether rung 2.5 proposes EVERY destructive action: true unless the
     * pod's `@internal` row is on, which applies a soft delete or an archive
     * (a purge, a merge and a hard delete still ask).
     */
    destructiveAlwaysPropose: boolean;
    destructiveActions: readonly string[];
    navigationPermissions: {
      autoApprove: boolean;
      allowedResourceTypes?: Array<
        "entity" | "view" | "doc" | "cell" | "channel" | "automation"
      >;
    };
  };
  source: "rules" | "workspace" | "default";
  defaults: {
    autoApproveFor: readonly string[];
  };
}> {
  // The probe a covering-nothing glob is judged through: an action of its
  // subject that no rule names exactly, so only globs and the default list
  // can match it, as for any real write under that subject.
  const probeOf = (glob: string) => `${glob.slice(0, -2)}.__any_action__`;
  const globProbes = new Map<string, string>();

  const orchestratorOf =
    opts.userId && opts.agentUserId
      ? await (
          await import("../services/agent-dispatch/orchestrator.js")
        ).orchestratorProof(opts.userId, opts.agentUserId)
      : null;
  const [effective, agentOverrides] = await Promise.all([
    resolveEffectiveAgentVerdicts({
      db,
      workspaceId,
      agentUserId: opts.agentUserId ?? null,
      orchestratorOf,
      eventKeys: (rules) => {
        const ruleTargets = rules
          .filter((r) => r.targetKind === "action" && !r.targetSubjectId)
          .map((r) => r.targetPattern);
        const isExactKey = (p: string) =>
          p.includes(".") && !p.includes("*") && !p.startsWith("@");
        const keys = new Set<string>([
          ...Object.keys(GATE_WRITE_DOORS).map((door) =>
            door.replace("/", ".")
          ),
          ...DEFAULT_AUTO_APPROVE.filter(isExactKey),
          ...ruleTargets.filter(isExactKey),
        ]);
        const covered = [...keys];
        for (const glob of [...DEFAULT_AUTO_APPROVE, ...ruleTargets]) {
          // Only `<subject>.*` is a glob the gate's matcher honours (`*.*`
          // and `*` name no subject: `*.*` matches nothing, `*` is ranked as
          // a catch-all on the keys above).
          if (
            /^[^*.]+\.\*$/.test(glob) &&
            !covered.some((key) => matchesActionPattern(key, [glob]))
          ) {
            globProbes.set(probeOf(glob), glob);
          }
        }
        return [...keys, ...globProbes.keys()];
      },
    }),
    // Agent-principal rules — the SEPARATE field, read through the shared
    // `governance-rule-reads` module (the Rules editor's predicate and lens).
    listAgentGovernanceOverrides(workspaceId),
  ]);
  // The pod's mode from the rows the lens already read (its class rows are
  // `any` / pod / action, so every lens holds them): the same derivation as
  // `readPodGovernanceMode`, with no second read.
  const podMode = podGovernanceModeOf((pattern) =>
    effective.rules.some(
      (r) =>
        r.principalKind === "any" &&
        r.scopeKind === "pod" &&
        r.targetKind === "action" &&
        r.targetPattern === pattern &&
        !r.targetSubjectId &&
        r.verdict === "auto"
    )
  );

  const settings = effective.settings;
  const proposalApprovalPolicy = approvalPolicyOf(settings);

  // The rules every agent gets: never an agent- or class-scoped row, never a
  // rule naming one object (0420).
  const everyAgentRows = effective.rules.filter(
    (r) =>
      r.principalKind === "any" &&
      r.targetKind === "action" &&
      !r.targetSubjectId
  );
  // A pod class row is a switch position, never a rule: an off switch
  // (`propose`) is not an "always asks" pattern.
  const proposeRulePatterns = new Set(
    everyAgentRows
      .filter(
        (r) =>
          r.verdict === "propose" &&
          !(POD_CLASS_PATTERNS as readonly string[]).includes(r.targetPattern)
      )
      .map((r) => r.targetPattern)
  );

  const effectiveAutoApproveFor = [...effective.verdicts]
    .filter(([, verdict]) => verdict === "auto")
    .map(([key]) => globProbes.get(key) ?? key)
    .sort();

  return {
    workspaceId,
    effective: {
      autoApproveFor: effectiveAutoApproveFor,
      settingsAutoApproveFor: null,
      alwaysProposeFor: Array.from(proposeRulePatterns),
      rulesDerived: true,
      agentOverrides,
      lens: {
        agentUserId: effective.agentUserId,
        excludes: [
          "the daily write ceiling",
          "a rule narrowed to one kind or one object",
          "an untrusted channel",
          "a write the door forces to review (scope, criteria, a possible duplicate, a lifecycle move)",
        ],
      },
      podMode: podMode.mode,
      proposalApprovalPolicy,
      // Rung 2.5 proposes every destructive action unless the pod's
      // `@internal` row yields it for a soft delete or an archive.
      destructiveAlwaysPropose: !podMode.switches["@internal"],
      destructiveActions: DESTRUCTIVE_ACTIONS,
      navigationPermissions: settings?.aiGovernance?.navigationPermissions ?? {
        autoApprove: false,
        allowedResourceTypes: ["entity", "view", "doc", "cell", "channel"],
      },
    },
    source: everyAgentRows.length > 0 ? "rules" : "default",
    defaults: {
      autoApproveFor: DEFAULT_AUTO_APPROVE,
    },
  };
}

/** The kind of authenticated principal that issued a request. */
export type IssuerKind =
  "operator" | "agent" | "connector" | "view" | "unknown";

/**
 * The authenticated principal that issued this request, established at the AUTH
 * BOUNDARY (the credential the request arrived with, plus server-side trust
 * records for views/connectors) — NEVER from the request body.
 *
 * Authorization rule: an issuer with `trusted: false` always routes to a
 * proposal (after RBAC), regardless of `source`, even if it rides a permitted
 * user's role. This is how a sandboxed/untrusted view or connector is governed
 * without weakening RBAC. An absent `issuer` preserves legacy behavior, so
 * existing call sites that do not yet declare an issuer are unchanged.
 *
 * `source` stays audit-only provenance and must not gate authorization.
 */
export interface IssuerTrust {
  kind: IssuerKind;
  /**
   * True only when the issuer is provably trusted: a genuine operator session,
   * or a server-verified trusted view/connector. Untrusted → propose.
   */
  trusted: boolean;
}

/**
 * Nominally-typed context carrying a routing-resolved teammate id.
 *
 * The brand (`_routedTeammateCtx`) makes this structurally distinct from a
 * plain `{ teammateId: string }` so callers cannot accidentally pass a
 * request-body field. Instances MUST only be produced by server-side routing
 * logic (mention resolution or IS router response) — never from user input.
 *
 * Analogous to `IssuerTrust`: established at the routing boundary, not from
 * the wire. `resolveChannelCapabilities` / the `channelCapabilities` path
 * consume the teammate id ONLY from here.
 */
export interface RoutedTeammateContext {
  readonly teammateId: string;
  /** How this teammate was selected — used for attribution stamping. */
  readonly source: "mention" | "orchestrator" | "direct";
  /** @internal nominal brand — do not read or copy */
  readonly _routedTeammateCtx: true;
}

/**
 * Construct a `RoutedTeammateContext` from server-resolved routing data.
 * The only factory; all call-sites must use this rather than casting.
 */
export function makeRoutedTeammateContext(
  teammateId: string,
  source: "mention" | "orchestrator" | "direct"
): RoutedTeammateContext {
  return {
    teammateId,
    source,
    _routedTeammateCtx: true,
  };
}

// ChannelCapabilityGrant, ChannelCapabilityDecision, and
// resolveChannelCapabilityDecision moved to @synap/governance-policy
// (imported + re-exported above). The DB lookup resolveChannelCapabilities
// (which reads channel_members) stays here — it needs the database.

/**
 * Resolve the effective per-channel capability grant for an AI teammate from
 * its `channel_members` row.
 *
 * SEAM FOR THE ROUTING PASS: the later per-message routing / multi-responder
 * dispatch resolves which teammate is acting via `RoutedTeammateContext`, then
 * calls this with `ctx.teammateId` to obtain the grant it passes as
 * `channelCapabilities` to `checkPermissionOrPropose`. It is deliberately a
 * pure lookup with a CONSERVATIVE default — if the teammate has no membership
 * row in the channel (unknown), it returns `null`, which the gate treats as
 * "propose, never act".
 *
 * Trust note: pass `ctx.teammateId` from a `RoutedTeammateContext` produced by
 * the routing boundary (`makeRoutedTeammateContext`), never from request-body
 * fields. The `memberId` parameter accepts a plain string so internal callers
 * (addTeammate, tests) can still use it directly.
 */
export async function resolveChannelCapabilities(
  channelId: string,
  memberId: string
): Promise<ChannelCapabilityGrant | null> {
  const [row] = await db
    .select({
      canDraft: channelMembers.canDraft,
      canPropose: channelMembers.canPropose,
      canAct: channelMembers.canAct,
    })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.memberId, memberId),
        eq(channelMembers.memberKind, ChannelMemberKind.AI_AGENT)
      )
    )
    .limit(1);

  // Unknown teammate (no membership) → null → gate resolves to "propose".
  if (!row) return null;

  return {
    canDraft: row.canDraft,
    canPropose: row.canPropose,
    canAct: row.canAct,
  };
}

/**
 * A waiting session's blocker RELEASE (`releasesSessionBlocker` below): the
 * session whose blocker stops holding, and the space the key's grant is
 * checked in for it (`grantWorkspaceId`): the session update door's own,
 * `sessionGrantWorkspaceId` (a project-only session counts in its project's
 * spaces; one it does not count in leaves its own space, null, which a key
 * pinned to spaces never covers).
 */
export interface SessionBlockerRelease {
  sessionId: string;
  grantWorkspaceId: string | null;
}

/**
 * The write every rung judges for a gate call: the door's own pair, or, for a
 * blocker release, the waiting session's update (see `releasesSessionBlocker`).
 * ONE derivation, read by rung 0, the role check and the agent ladder.
 */
function judgedWriteOf(opts: {
  subjectType: string;
  action: string;
  releasesSessionBlocker?: SessionBlockerRelease;
  changesOwnPendingPieces?: boolean;
}): {
  subjectType: string;
  action: string;
  /** Rung 0's write for a release: the session update door's, exactly. */
  grantWrite?: GrantWriteInput;
  subjectEntityId?: string;
  /** The door's own act, whose stricter rule still wins (`alsoRuledAs`). */
  alsoRuledAs?: { subjectType: string; action: string };
} {
  if (opts.changesOwnPendingPieces && opts.subjectType === "whiteboard") {
    return {
      subjectType: "whiteboard",
      action: "place",
      alsoRuledAs: { subjectType: opts.subjectType, action: opts.action },
    };
  }
  const release = opts.releasesSessionBlocker;
  if (!release) return { subjectType: opts.subjectType, action: opts.action };
  return {
    subjectType: "focus_session",
    action: "update",
    grantWrite: {
      subjectType: "focus_session",
      action: "update",
      workspaceId: release.grantWorkspaceId,
      data: { id: release.sessionId },
    },
    subjectEntityId: release.sessionId,
  };
}

/**
 * Everything the gate needs EXCEPT the governed-write door itself. The door —
 * the `(subjectType, action)` PAIR — is intersected in below as
 * {@link GovernedWritePair}, derived from `GATE_WRITE_DOORS` in
 * `@synap/governance-policy`.
 *
 * WHY A PAIR and not two independent unions: two unions accept their cartesian
 * product, so `subjectType: "channel", action: "merge"` would typecheck even
 * though the only real door is `channel/merge_branch`. That silent miss — a
 * proposal filed under a key no executor claims, which the star-slash-star
 * catch-all then "approves" with no effect — is precisely the defect this
 * codebase has already been bitten by three times.
 */
export interface PermissionCheckBaseOpts {
  userId: string;
  agentUserId?: string;
  /** Pass null for workspace-less (hydration / pod-wide personal) operations. */
  workspaceId?: string | null;
  /**
   * The workspace the calling key's GRANT is checked against (rung 0), when it
   * is not the governance home: the row's REAL placement — the stored row's
   * workspace, or where a create lands — with null for a pod-scope row. A door
   * that governs a pod-wide row under the caller's lens (`workspaceId` = the
   * header) passes it so a key pinned to that lens cannot write pod-wide
   * (S7, plan 13 §3.4). Omitted → `workspaceId`.
   */
  grantWorkspaceId?: string | null;
  /**
   * This write files the row into or out of a project (a session's filing):
   * rung 0 checks it where the row lives now with NO project, so a key pinned
   * to projects never covers it (`grant-write-check.ts`, the filing rule).
   * Rung 0 only.
   */
  grantFilesIntoProject?: boolean;
  /**
   * `projectId` is the row's STORED project, read by the door from the row
   * itself (a goal's project, a session's): rung 0 checks a key's project
   * pin against it. Without this flag a non-create write's `projectId` is a
   * lens or a provenance tag, which never places a row for a key's grant
   * (`grant-write-check.ts`, the filing rule). Rung 0 only.
   */
  grantProjectIdIsStored?: boolean;
  /**
   * A NAMED permission that also permits this write at rung 0 (the key's
   * grant), when the door's act is narrower than its gate subject/action:
   * `package.install` for a template apply (`workspace.create` /
   * `workspace.update`), set by `proposeTemplateApply`. Rung 0 only: every
   * rung after it runs unchanged, so a person's key applies and an agent's
   * proposes (`grant-write-check.ts` `namedPermissionPermits`).
   */
  grantNamedPermission?: NamedGrantPermission;
  /**
   * This `link/delete` RELEASES a waiting session's blocker (a released link
   * type, L5: the row stays, with who, when and why). Set ONLY from the one
   * predicate `sessionBlockerRelease` (services/links/dependency-links.ts).
   * A release is a write of the waiting SESSION, never a delete (founder,
   * round 2, 18 Dec 2026: an agent re-plans its own blockers), so EVERY rung
   * that judges the write reads it as that session's update:
   *   - rung 0, the key's grant: the session update door's own check
   *     (`focus_session.update` of that session, in `grantWorkspaceId`);
   *   - the workspace role: `write`, not `delete`;
   *   - the agent ladder (its capability limit, floors, rules, auto-approve
   *     list, ceiling): `focus_session.update` of that session, so the
   *     destructive and irreversible floors of a hard delete do not apply.
   * What is FILED stays `link/delete` with the release's reason: a proposal
   * is approved through the link executor, which releases (never deletes).
   * Any other link type has no cover and is judged as the delete it is.
   */
  releasesSessionBlocker?: SessionBlockerRelease;
  /**
   * This `whiteboard/update_shapes` or `delete_shapes` touches ONLY pieces the
   * acting agent placed for this person and the person has not kept (founder,
   * 28 Dec 2026). Set ONLY by `placeOnBoard`, from the board itself
   * (`ownPendingBlockers`), and judged again under the board's lock. Revising a
   * piece nobody kept is still PLACING it, so every rung (the key's grant, its
   * spaces, the role, the agent's limit, floors, rules, the ceiling) judges it
   * as `whiteboard/place`; a person's stricter rule on the act itself wins
   * (`alsoRuledAs`). What is FILED keeps the door's own act.
   */
  changesOwnPendingPieces?: boolean;
  /**
   * The workspace a proposal or auto-approve receipt is FILED in, when it is
   * not the governance home: a shared role's row names no space, so its write
   * is filed in the space the key's grant was checked in. RECORD ONLY: no rung
   * reads it, so whether the write applies or proposes is decided on
   * `workspaceId` exactly as without it. Omitted → `workspaceId`.
   */
  proposalWorkspaceId?: string | null;
  source?: string;
  /**
   * Effective per-channel capability grant for the acting AI teammate, when the
   * write is evaluated in the context of a multiplayer channel. This is the
   * per-channel layer of governance — it can only TIGHTEN the workspace policy
   * (force a proposal, or block a commit), never bypass it. Absent → no
   * per-channel tightening (legacy / non-room write paths unchanged).
   *
   * Resolve it from `channel_members` via `resolveChannelCapabilities` at the
   * routing seam, never from request-body fields.
   */
  channelCapabilities?: ChannelCapabilityGrant | null;
  /**
   * The acting channel id, when the write is evaluated in a channel context (an
   * agent turn responding to an inbound message). Threaded to the agent
   * governance ladder's rung 2.55 (#4 instruction-provenance origin trust):
   * `resolveOriginTrust` classifies the channel server-side (EXTERNAL / bridge /
   * `source` → untrusted → force-propose). Set it from the routing/turn seam
   * that already knows the channel (the same seam that resolves
   * `channelCapabilities`), NEVER from request-body fields. Absent → no channel
   * context → rung 2.55 no-ops (legacy / non-channel write paths unchanged).
   */
  channelId?: string | null;
  /**
   * Authenticated issuer + its server-resolved trust. When `trusted: false`,
   * the action is routed to a proposal after RBAC. Absent → legacy behavior.
   * Set this from the auth boundary, never from request-body fields.
   */
  issuer?: IssuerTrust;
  data: Record<string, unknown>;
  /** Correlation ID linking this check to the .requested event */
  correlationId?: string;
  /** Concrete .requested event ID when the caller already appended one. */
  requestedEventId?: string;
  /** AI reasoning for why this action is proposed */
  reasoning?: string;
  /** Provenance: which chat thread triggered this proposal */
  threadId?: string;
  /** Provenance: which command run generated this proposal */
  commandRunId?: string;
  /** Provenance: which specific message triggered this proposal */
  sourceMessageId?: string;
  /**
   * Session ID to link proposals to the active focus session. Absent ⇒ the
   * session the caller NAMED at the MCP or Hub door, if any
   * (`withNamedSession`); a door that files elsewhere on purpose passes it.
   */
  sessionId?: string;
  /**
   * The declared output slot this write fulfils, as the CALLER named it
   * (`synap_create_document`'s `expectedLabel`, "exactly as declared on the
   * session"). Never trusted as-is: it only becomes the proposal's slot claim
   * when it names a slot of the ambient session's row under the same kind and
   * ownership floors as every other rung — see `resolveSessionSlotClaimIndex`.
   * Kept OUT of `data`, so the receipt's strip of a `data.expectedLabel` stands.
   */
  expectedLabel?: string;
  /** How `sessionId` was arrived at — see `SessionSource` (@synap/database). */
  sessionSource?: "explicit" | "derived";
  /** Active project lens → proposals.project_id → belongs_to_project at materialize */
  projectId?: string | null;
  /**
   * WORKFLOW ATTRIBUTION — the automation step run + flow node that produced
   * this write. Persisted to `proposals.step_run_id` / `proposals.node_id` on
   * BOTH branches (proposal and auto-approve receipt), which is what makes
   * "which automation node did this" answerable for an auto-approved write.
   * Omitted by non-automation callers; the columns stay NULL exactly as before.
   */
  stepRunId?: string | null;
  nodeId?: string | null;
  /**
   * Structured GOVERNANCE reason (a `PROPOSE_REASON` key) supplied by a CALLER
   * that already knows why this write needs review. The propose branch prefers
   * the pure engine's own `gov.reasonCode` — this is the fallback, and it is the
   * ONLY source on the auto-approve receipt branch (where no propose rung fired).
   */
  governanceReason?: string | null;
  /**
   * Force a PROPOSAL even when the action would otherwise auto-approve. Set by
   * callers for scope/identity-bearing writes that must always be reviewed
   * (e.g. promoting an entity workspace→pod-wide, or changing its profile TYPE).
   * Honored only on the AI/agent governance paths — a trusted operator is the
   * authority and is never forced to self-propose. (One exception lives
   * OUTSIDE this gate: a run of an automation stamped
   * `metadata.governance.forceProposeWrites` asks first even for its owner,
   * judged by `decideAutomationWrite` and the capability gate; founder, 27 Dec
   * 2026, session dacc0961. A person's direct writes stay never forced.) RBAC/CBAC denials still take
   * precedence over the forced proposal.
   */
  forcePropose?: boolean;
  /**
   * The reason the ONE resolver gave a MEMBER of this batch, when the caller
   * forces the batch because that member proposes (`capture.execute`, from
   * `captureGraphMemberVerdict`). With `forcePropose`, rung 2.1 names it
   * instead of SCOPE_IDENTITY_CHANGE, so the text capture door files a graph
   * with the same why the graph door (`submitCaptureGraph`) stores. Words only.
   * Also a single door's own reason for its force (`updateFocusSession`:
   * `WITHDRAWS_PERSONS_ASK`).
   */
  forcedForMemberReason?: string | null;
  /**
   * The POD files this proposal on its own, not the person it is filed for
   * (code-core F3, 2026-10-24): a `system:<producer>` author stamped as the
   * row's `createdBy` — the machine marker the codebase already reads
   * (`MACHINE_CREATED_BY_PREFIX`, @synap/database). `userId` stays the person
   * it is for (the owner floor), so they still see and decide it; it is no
   * longer counted as their own act. Today: the goal loop's next run.
   */
  machineAuthor?: `system:${string}`;
  /**
   * FB1020 B3 — the door PROVED this write organises the acting agent's own
   * fresh work (`isOwnFreshWork`, @synap/database): same key, last 24 h,
   * untouched by a person, into a project the person named. Set ONLY by the
   * three organise doors (project filing, session filing, closing a task),
   * always with `forcePropose: !ownWorkOrganise`. Lets the pod's own-organise
   * class row (rung 2.8) apply it; without that row it proposes as before.
   */
  ownWorkOrganise?: boolean;
  /**
   * FB1020 B6 — the write lands as the PERSON's held draft and does nothing
   * until they accept it (an agent's direct playbook run, held by
   * `runPlaybook`). The engine's plain default then executes instead of
   * filing a second ask; every floor and rule above it still decides. Set
   * ONLY by `playbooks.run` for an agent's own (non-replay) run.
   */
  heldAsDraft?: boolean;
  /**
   * With `heldAsDraft`: `runPlaybook` holds the whole run (not a one-shot
   * `generate` run, which makes its model call at once), so the agent's
   * "writes need approval" switch yields to the draft too. Set ONLY by
   * `playbooks.run`.
   */
  heldBeforeAnyEffect?: boolean;
  /**
   * The ONE object this write acts on and its version (0420), for a rule that
   * names it: `playbooks.run` passes the playbook and `playbooks.version`.
   * Only a rule naming this subject at this version matches it, and then the
   * grant carries `preApprovedByRuleId`.
   */
  ruleSubject?: RuleSubject;
  /**
   * The hand-off gate (`gateAgentHandOff`) PROVED the acting agent is the
   * person's current orchestrator: only then may their "my orchestrator may
   * hand work without asking" row for the space match (rung 2.8). Set ONLY
   * by that gate, for `focus_session/assign_agent`.
   */
  orchestratorOf?: OrchestratorProof | null;
  /**
   * The duplicate door (`findDuplicateCandidates`) found a possible twin of
   * this create (same kind, same name or strong identity, as a record or a
   * pending proposal). An AI write is then proposed with the
   * `POSSIBLE_DUPLICATE` reason (rung 2.1) and the reviewer decides; a
   * person's write is never forced. Pair it with `data.duplicateCheck`.
   */
  possibleDuplicate?: boolean;
  /**
   * The session update's door PROVED this criteria change is the acting
   * agent's OWN to make (`isOwnSessionCriteriaChange`, update-session.ts): an
   * undoable change on a session the agent started that adds no capability
   * check and edits or drops no criterion its playbook gave or a person may
   * own. It then applies directly — with a revertible line in the room —
   * instead of being floored to a `CRITERIA_CHANGE` proposal. Set ONLY by the
   * two session update doors (`updateFocusSession`, Hub
   * `PATCH /focus-sessions/:id`), from that one predicate; every other floor
   * and rule still decides.
   */
  ownSessionCriteria?: boolean;
  /**
   * The session START's door found a criterion of the agent's own whose check
   * runs a verb (`ownVerbChecks`, create-session.ts): the start is floored to a
   * `CRITERIA_CHANGE` proposal, as the same criterion is on an update. Set ONLY
   * by `createFocusSession`. Tighten-only.
   */
  criteriaNeedReview?: boolean;
  /**
   * The duplicate door's answer for this create, stored at the TOP LEVEL of the
   * proposal's `data` (pending row AND auto-approve receipt) so the review card
   * can show "looks like X". Read back with `readDuplicateCheck`.
   */
  duplicateCheck?: DuplicateCheck;
  /**
   * The required-link check for this create (`checkRequiredLinksForCreate`):
   * the links its kind's template marks required that the write leaves out.
   * Advisory (D3.2: warn, never refuse); stored at the TOP LEVEL of a pending
   * proposal's `data` so the card can show it. Read back with
   * `readRequiredLinkCheck`.
   */
  requiredLinks?: RequiredLinkCheck;
  /**
   * The write MOVES a lifecycle status (work model W14) — set ONLY by the
   * `moveStatus` door and the create/attach doors for an initial status. Feeds
   * rungs 2.075 (human-only option) / 2.85 (into done/lost: propose by default)
   * / 2.86 (other moves: execute once attributed). `atSessionBirth` +
   * `outOfTerminal`: a session BIRTH move reopening a done/lost thing, which
   * always proposes (2.076) (governance-policy `lifecycleMove`).
   */
  lifecycleMove?: {
    intoTerminal: boolean;
    humanOnly: boolean;
    outOfTerminal?: boolean;
    atSessionBirth?: boolean;
    /** Born in this status (`initialStatusFloor`): `BORN_FINAL`, not `LIFECYCLE_TERMINAL`. */
    born?: boolean;
  };
  /**
   * An AGENT's write its key's grant does not permit is filed as a PENDING
   * proposal the person approves, instead of being denied at rung 0 (founder
   * decision, 2026-11-02: "the CLI files it for my approval"). The key is
   * never widened: the write still cannot apply on its own, it lands only
   * when a person approves it, and an agent credential can never approve
   * (`refuseAgentProposalApprover`, proposals/review-authority.ts). Every
   * other rung still runs first (RBAC on the agent), and nothing after it
   * can auto-approve the write.
   *
   * Set by `proposeTemplateApply` (services/template-apply/propose.ts) for a
   * template UPDATE of a space (`workspace/update`), so a computer's key
   * running `synap market update --yes` asks instead of failing; and by the
   * history import door (`messaging/import_history`, rest/messaging.ts;
   * founder 2026-11-03: an agent's import "creates a proposal"). A
   * caller with no agent attribution is still denied: the floor that keeps
   * the key from approving its own request holds for agent credentials only.
   */
  proposeBeyondGrant?: boolean;
  /**
   * The PERSON asks for a review of their own write: it is filed as a
   * pending proposal even when their role could apply it, after the grant and
   * RBAC rungs (a person who may not write at all is still refused). Not a
   * force: the person chose it. Ignored for an agent (it proposes anyway).
   * Set ONLY by `cells.versions.sendForReview` (a draft cell version sent for
   * review by its author, founder 7 Dec 2026), and by the rule door for an
   * edit of a pod-wide rule that a pod admin decides
   * (`services/rules/update.ts`).
   */
  personRequestsReview?: boolean;
  /**
   * Set by the doors that file a request for a pod admin
   * (`FILED_FOR_A_POD_ADMIN`), not read from a payload. It is still judged with the session
   * it is made in (a session's "never" holds), but what is filed names no
   * session, thread or source message and mints no receipt room: it carries its
   * whole content itself, so the pod admin who decides it reads nothing that is
   * somebody else's.
   */
  filedInNoSession?: boolean;
  /**
   * Lifecycle complete escape for focus sessions (pack mode).
   *
   * Two effects when true:
   *   1. Skip session-metadata `forceProposeWrites` (deriveSessionForceProposeGovernance).
   *   2. After the agent governance ladder returns `propose`, re-treat a
   *      focus_session update that closes the session (`data.status === "closed"`)
   *      as **execute** (receipt + grant). Without this, agent
   *      `writesRequireProposal: true` proposes at decideAgentPolicy rung 5
   *      *before* DEFAULT_AUTO_APPROVE (`focus_session.update`). Approving a
   *      close proposal does run `focus_session/update` → completeFocusSession,
   *      but the escape still prefers auto-execute so complete is not blocked
   *      under agent all-writes / pack mode.
   *
   * NOT a general bypass: still honors **deny** (RBAC/CBAC), ADMIN_ACTIONS,
   * destructive floors, and explicit `opts.forcePropose`. Only the lifecycle
   * close write for completeFocusSession should set this flag.
   */
  ignoreSessionForcePropose?: boolean;
  /**
   * `"activity"`: when this session update is AUTO-APPROVED, its receipt is an
   * event on the session's spine, not an AUTO_APPROVED `proposals` row
   * (`session-bookkeeping-receipt.ts`, plan 527996fa 0.7). Honoured only for
   * `focus_session` `update` (`isSessionUpdateReceipt`), and on the agent path
   * only when the write is the agent's own session bookkeeping
   * (`isOwnSessionBookkeeping`, proven from the session row). A door asks for
   * it when nothing reads the row: no Undo is stamped on it. A PROPOSED update
   * is a decision and is filed as a pending row whatever this says.
   */
  sessionReceipt?: "activity";
}

/**
 * The gate's full options: everything in {@link PermissionCheckBaseOpts} PLUS
 * exactly one governed-write door pair from `GATE_WRITE_DOORS`.
 *
 * Adding a call site with a NEW `(subjectType, action)` pair is now a compile
 * error until the pair is declared in `@synap/governance-policy` — which is
 * what makes the tripwire's LEFT side enumerable from the type system instead
 * of from a source regex that rots.
 */
export type PermissionCheckOpts = PermissionCheckBaseOpts & GovernedWritePair;

/**
 * Check permissions and optionally create a proposal.
 *
 * Logic:
 * 1. No workspaceId → auto-granted (personal resource)
 * 2. Map action → required permission
 * 3. Determine effective user: agentUserId (if provided) or userId
 * 4. Call verifyPermission() with effective user
 * 5. If denied → return { denied: true }
 * 5b. Untrusted issuer (issuer.trusted === false) → proposal, after RBAC,
 *     regardless of source. Absent issuer → legacy behavior.
 * 6. AI policy:
 *    a. Agent user → check autoApproveFor whitelist; DEFAULT is proposal unless event matches
 *       Default whitelist (when field absent): search.*, memory.recall, entity.read, document.read
 *    b. Non-agent AI source → use legacy aiAutoApprove toggle
 * 7. Otherwise → return { granted: true }
 */
export async function checkPermissionOrPropose(
  callerOpts: PermissionCheckOpts
): Promise<PermissionResult> {
  refuseInCheck(`${callerOpts.subjectType}.${callerOpts.action}`);
  // THE run fence (0510): a worker's run that was replaced (a newer run, a
  // hand-off, the session closed) writes nothing, executed or proposed. Only
  // a request naming its run is read; it throws `RUN_SUPERSEDED` (409).
  await assertRunNotFenced();
  const opts = withNamedSession(callerOpts);
  const result = await evaluatePermission(opts, false);
  if ("__dryRunPropose" in result) {
    // Unreachable: the sentinel is only ever returned in dry-run mode. Treated
    // as an internal error rather than silently granting.
    logger.error(
      { subjectType: opts.subjectType, action: opts.action },
      "Dry-run sentinel escaped commit-mode permission check"
    );
    return { denied: true, reason: "Permission check error" };
  }
  // D4 shadow (finding 960ff25a): inside an AI-service turn with no agent on
  // this write, log what the gate would decide with the turn's `act.sub` as
  // the agent. Measures only: not awaited, never changes `result`.
  shadowD4Verdict(opts, verdictOf(result), previewPermissionDecision);
  // D6: a write (executed OR proposed) attributed to a STALE session is the
  // agent coming back — revive the session and its stale run. Here because
  // this is the one door every governed write passes; never on a denial,
  // never in dry-run (`previewPermissionDecision` does not come through here).
  if (!("denied" in result && result.denied)) {
    await reviveSessionForWrite(opts);
  }
  return result;
}

/**
 * DECISION-ONLY (dry-run) mode on the SAME governance door.
 *
 * Resolves the identical verdict through the identical rungs as
 * `checkPermissionOrPropose` — same `resolveAgentGovernanceDecision` engine,
 * same RBAC, same floors, same ordering — but performs **no side effects**:
 *   - no `proposals` row (pending OR auto-approved receipt)
 *   - no `.requested` event append
 *   - no notification / broadcast / side-effect emission
 *   - no daily agent-proposal-cap consumption (the cap is not even read)
 *
 * Reads (RBAC lookup, profile resolution, governance rules, workspace settings,
 * session metadata, acting-channel resolution) still run — they are what
 * produces the verdict.
 *
 * WHY: create doors need to know "would this be DENIED?" *before* they do an
 * existence lookup (so a forbidden caller never learns whether a row exists),
 * and "would this be PROPOSED?" so an already-existing target can return the
 * idempotent success instead of filing yet another duplicate proposal. It is a
 * PREVIEW, never an authorization: the door still calls
 * `checkPermissionOrPropose` for the write it actually performs.
 */
export async function previewPermissionDecision(
  opts: PermissionCheckOpts
): Promise<PermissionDecisionPreview> {
  // A dry run records no refusal on a delegated turn's bounding key.
  const result = await runWithoutBoundingKey(() =>
    evaluatePermission(withNamedSession(opts), true)
  );
  if ("__dryRunPropose" in result) return { decision: "propose" };
  if ("denied" in result) return { decision: "deny", reason: result.reason };
  if (result.granted === true) return { decision: "execute" };
  // Defensive: no propose path reaches createProposal in dry-run mode, so a
  // granted:false result should be impossible here.
  return { decision: "propose" };
}

/**
 * Plan a640c5bb (ticket 4bc6b9f4): the session the caller NAMED at the MCP
 * or Hub door (`runWithNamedSession`) fills the gate's `sessionId` when the
 * door passed none. Most write doors never forward `ctx.sessionId`, so the gate
 * used to run the client ladder and file the write into the client's newest
 * session. One read here, not one per call site.
 *
 * A door's own `sessionId` always wins. A door that passes `null` named none
 * (`ctx.sessionId ?? null`), so the request's session fills it too: the
 * session's rule (`forceProposeWrites`) must reach every write of it. A
 * `focus_session` subject is never filled: those doors name the session they
 * write about (`data.id`), and a session's update belongs to that session,
 * not to the one the caller is in.
 */
function withNamedSession(opts: PermissionCheckOpts): PermissionCheckOpts {
  if (opts.sessionId) return opts;
  if (opts.subjectType.startsWith("focus_session")) return opts;
  const named = getNamedSessionId();
  if (!named) return opts;
  return { ...opts, sessionId: named, sessionSource: "explicit" as const };
}

/**
 * The document a `document/*` gate call targets (`data.id`, as the patch door
 * sends it) — the input the body-lane classification needs. Undefined for any
 * other subject.
 */
function subjectDocumentIdOf(
  subjectType: string,
  data: Record<string, unknown> | undefined
): string | undefined {
  return subjectType === "document" && typeof data?.id === "string"
    ? data.id
    : undefined;
}

/**
 * The facts an ANONYMOUS PRINCIPAL write actually carries. Everything the
 * engine can consult that is NOT one of these is agent-only and has no honest
 * value here — see {@link anonymousPolicyInput}.
 */
interface AnonymousPolicyFacts {
  subjectType: string;
  action: string;
  /** rung 2.6 — the write subject's profile slug, when the write targets an entity. */
  subjectProfileSlug: string | undefined;
  /** rung 2.6 — `uo_validated` on a `user_observation` subject. */
  subjectUoValidated: boolean | undefined;
  /** rung 2.1 — the caller's / session's force-propose signal. */
  forcePropose: boolean;
  /** rung 2.1 (criteria) — an AI write that changes a session's criteria. */
  criteriaChange: boolean;
  /** rung 2.1 (duplicate) — an AI create the duplicate door found a possible twin of. */
  possibleDuplicate: boolean;
  /** rungs 2.075/2.85/2.86 — a lifecycle move, classified by the moveStatus door. */
  lifecycleMove:
    | {
        intoTerminal: boolean;
        humanOnly: boolean;
        outOfTerminal?: boolean;
        atSessionBirth?: boolean;
        born?: boolean;
      }
    | undefined;
  /** rung 2.07 — 4d's pod-admin schema-change floor, resolved on the human principal. */
  podAdminSchemaChange: boolean;
  /** rung 2.09 (page) — the AI write makes an executable HTML page (`writesHtmlPage`). */
  agentHtmlPage: boolean;
  /** rung 2.8 — the resolved `governance_rules` verdict ("any"-principal rules only). */
  governanceRuleVerdict: "auto" | "propose" | "deny" | undefined;
  /** rung 2.8 attribution — the rule behind the verdict (echoed on execute, never decides). */
  governanceRuleId: string | undefined;
  /** rung 2.8/2.85 — the rule names this exact write (may widen a terminal lifecycle move). */
  governanceRuleNamesWrite: boolean | undefined;
  /** rung 2.55 — server-resolved trust of the acting channel's ORIGIN. */
  originTrust: "trusted" | "untrusted" | undefined;
  /** lanes 4/8 — the subject is a human-owned entity's body (text tiers b). */
  bodyOfHumanOwnedEntity: boolean | undefined;
}

/**
 * Every field of {@link AgentPolicyInput}, but REQUIRED — while still permitting
 * an explicit `undefined` value. Adding a new rung input to the engine is
 * therefore a COMPILE ERROR inside {@link anonymousPolicyInput} until someone
 * decides, in writing, what the anonymous principal's value for it is.
 */
type ExhaustiveAgentPolicyInput = AgentPolicyInput &
  Record<keyof AgentPolicyInput, unknown>;

/**
 * THE ONE CONSTRUCTOR for the anonymous principal's `decideAgentPolicy` input.
 *
 * WHY A NAMED HELPER AND NOT AN INLINE OBJECT. The legacy AI-source path has no
 * agent user row, so most of the engine's inputs have no honest value. The
 * named failure mode is a future rung taking an agent-only input and somebody
 * inlining a *plausible* default at the call site — which would silently give an
 * unattributed third-party key an agent semantic. This function is the guard:
 * it is the only place that decides, and `ExhaustiveAgentPolicyInput` makes a
 * new field impossible to forget.
 *
 * PER-RUNG DISPOSITION (verified against @synap/governance-policy's ladder):
 *   1    CBAC              — NO-OP. `agentCapabilities: undefined` → the rung's
 *                            `caps && caps.length > 0` guard is false.
 *   2    ADMIN             — FIRES on the event key. Unreachable in practice
 *                            (no live admin gate door passes a `source`), and
 *                            behaviour-identical anyway: no ADMIN key is in
 *                            DEFAULT_AUTO_APPROVE, so both old and new propose.
 *   2.05 HUMAN GATE        — FIRES (previously hand-mirrored here).
 *   2.06 ARBITRARY EXEC    — FIRES (previously hand-mirrored here).
 *   2.07 POD-ADMIN SCHEMA  — FIRES. Resolved by 4d on `userId`, the human the
 *                            write acts for — not on an agent row.
 *   2.09 HTML PAGE         — FIRES. An unattributed AI write of an executable
 *                            HTML page is reviewed like an agent's (D1).
 *   2.1  forcePropose      — FIRES (previously hand-mirrored here).
 *   2.1  criteriaChange    — FIRES (an AI write changing a session's criteria).
 *   2.1  possibleDuplicate — FIRES (an AI create with a possible twin).
 *   2.5  DESTRUCTIVE       — FIRES (previously hand-mirrored here).
 *   2.55 UNTRUSTED ORIGIN  — FIRES. **THIS IS THE FIX.** This path never
 *                            resolved an acting channel at all, so a write from
 *                            an EXTERNAL / bridge channel auto-executed.
 *   2.56 DAILY CEILING     — **DELIBERATELY DEFERRED**: `ceilingVerdict:
 *                            undefined`, which is the rung's own no-op input
 *                            (it only ever receives `"propose"`). TWO reasons,
 *                            both load-bearing. (a) The ceiling is keyed on an
 *                            AGENT ID — `countAgentWritesTodayUtc` /
 *                            `governance_ceilings` resolve per acting agent —
 *                            and there is no agent here, so there is no
 *                            meaningful key to count against; a pod-wide count
 *                            would be a different axis wearing this rung's name.
 *                            (b) a stored ceiling is a finite per-day limit
 *                            and one bulk capture auto-approves ~1,600
 *                            `entity.create` rows, so adopting it would
 *                            silently start queueing proposals mid-capture. Giving the anonymous
 *                            principal its OWN ceiling axis is a follow-up.
 *   2.6  BY-KIND           — FIRES (previously hand-mirrored here).
 *   2.7  PER-CAPABILITY    — NO-OP. `capabilityGovernance: undefined` → the
 *                            rung's `if (input.capabilityGovernance)` is false.
 *   2.8  GOVERNANCE_RULES  — FIRES (previously hand-mirrored here).
 *   3    OWNED WORKSPACE   — NO-OP. Ownership means `workspace.linkedAgentId ===
 *                            agentUserId`; with no agent that can never be true.
 *   5    writesRequireProposal — NO-OP, **and it has no reachable source**. The
 *                            flag lives ONLY on `users.agentMetadata`
 *                            (schema/users.ts:25); there is no workspace-level
 *                            equivalent (`settings.aiGovernance` has no such
 *                            field). With no agent user row there is no key to
 *                            read it from. The operator-facing way to say "every
 *                            unattributed AI write must be reviewed" is a
 *                            `governance_rules` row with verdict `propose` —
 *                            rung 2.8, which DOES now fire correctly (before
 *                            this change the deprecated `aiAutoApprove` toggle
 *                            could silently override it).
 *   7    PER-CHANNEL GRANT — NO-OP. `channelCapabilities: undefined`. A grant is
 *                            a per-teammate row keyed on a channel MEMBER; an
 *                            unattributed key is not a member of anything.
 *   8    DEFAULT_AUTO_APPROVE — FIRES (previously hand-mirrored here).
 *   9    default            — propose.
 */
function anonymousPolicyInput(facts: AnonymousPolicyFacts): AgentPolicyInput {
  const input: ExhaustiveAgentPolicyInput = {
    subjectType: facts.subjectType,
    action: facts.action,
    subjectProfileSlug: facts.subjectProfileSlug,
    subjectUoValidated: facts.subjectUoValidated,
    forcePropose: facts.forcePropose,
    criteriaChange: facts.criteriaChange,
    possibleDuplicate: facts.possibleDuplicate,
    lifecycleMove: facts.lifecycleMove,
    podAdminSchemaChange: facts.podAdminSchemaChange,
    agentHtmlPage: facts.agentHtmlPage,
    governanceRuleVerdict: facts.governanceRuleVerdict,
    governanceRuleId: facts.governanceRuleId,
    governanceRuleNamesWrite: facts.governanceRuleNamesWrite,
    originTrust: facts.originTrust,
    bodyOfHumanOwnedEntity: facts.bodyOfHumanOwnedEntity,

    // ── AGENT-ONLY INPUTS — omitted on purpose, never given a plausible
    // default. Each line is a decision, not an oversight; see the per-rung
    // table above for why the corresponding rung no-ops.
    agentCapabilities: undefined, // rung 1
    subjectKind: undefined, // rung 1 — read only alongside agentCapabilities
    subjectKinds: undefined, // rung 1 — the same, for a write over many records
    isAgentOwnedWorkspace: undefined, // rung 3
    writesRequireProposal: undefined, // rung 5 — no reachable source
    channelCapabilities: undefined, // rungs 2.7-tighten + 7
    capabilityGovernance: undefined, // rung 2.7
    capabilityExecMode: undefined, // rung 2.7
    ceilingVerdict: undefined, // rung 2.56 — DEFERRED (see table above)
    // B3: the own-organise class needs an ATTRIBUTED agent and its key's own
    // records — an unattributed write is never "its own".
    ownWorkOrganise: undefined,
    governanceRuleIsOwnOrganise: undefined,
    // B6: only an attributed agent's run is held as the person's draft
    // (`runPlaybook` holds on `agentUserId`); an unattributed write never is.
    heldAsDraft: undefined,
    heldBeforeAnyEffect: undefined,
    // The pod's floor switches yield 2.08 / 2.09 for an ATTRIBUTED agent
    // only: an unattributed write keeps both floors.
    floorsYield: undefined,
    // The host step's second pass judges an agent AS its computer; an
    // unattributed key has no agent and runs on no computer.
    hostPass: undefined,
    // A batch member's reason comes from the AGENT's member verdict
    // (`capture.execute` asks it only for an attributed agent).
    forcedForMemberReason: undefined,
    // The confused-deputy guard is the automation door's (`@synap/jobs`).
    setOffAutomation: undefined,
  };
  return input;
}

async function evaluatePermission(
  opts: PermissionCheckOpts,
  dryRun: boolean
): Promise<PermissionResult | DryRunPropose> {
  const {
    userId,
    agentUserId: suppliedAgentUserId,
    workspaceId,
    subjectType,
    action,
    source,
    data: callerData,
    correlationId,
    requestedEventId,
    threadId,
    commandRunId,
    sourceMessageId,
    sessionId,
    sessionSource,
    projectId,
    stepRunId,
    nodeId,
    channelCapabilities,
  } = opts;
  // The write every rung below JUDGES: the door's own pair, or a blocker
  // release's session update (`releasesSessionBlocker`). What is filed
  // (proposal, receipt) keeps the door's own pair.
  const judged = judgedWriteOf(opts);
  // Where a proposal or receipt is filed. Record only: every rung below
  // decides on `workspaceId`.
  const filedWorkspaceId =
    opts.proposalWorkspaceId !== undefined
      ? opts.proposalWorkspaceId
      : workspaceId;
  // A cell definition is proposed with the fingerprint of the content its
  // approval writes (decision Q9, `services/cells/cell-content-fingerprint.ts`):
  // stamped HERE, the one gate every door that files a `cell/define` proposal
  // goes through, so no door can file one without it. Resolved against the row
  // the approval writes at the scope it is filed at (the executor writes at
  // `proposal.workspaceId`), so a kept mechanism or egress grant is in it. The
  // approve executor refuses a payload that no longer matches its stamp.
  const data =
    subjectType === "cell" && action === "define"
      ? await (
          await import("../services/cells/define-cell.js")
        ).stampCellDefinePayload(callerData, filedWorkspaceId ?? null, db)
      : callerData;

  // ATTRIBUTION FLOOR. `agentUserId` arrives as a CALLER-SUPPLIED option, so a door
  // that simply omits it skips the whole AI-policy block below (`if (agentUserId)`)
  // — governance-by-kind, instruction provenance, the entire ladder — and the write
  // runs the HUMAN path. For a DEFAULT_AUTO_APPROVE verb that means execute, no
  // proposal. Unattributed is not "less governed", it is UNGOVERNED, and four verbs
  // (`cell.update`, `view.update`, `automation.update`, `profile.propose_retire`)
  // shipped exactly that way while every guard stayed green, because the tripwire
  // asserts this gate is CALLED, not that attribution REACHES it.
  //
  // The ambient value is the one channel a door cannot drop by omission:
  // `runWithActingAgent` is entered server-side at the three key-auth entry points
  // (api-key-auth, hub-protocol auth, mcp http-handler), so it is present for every
  // agent-authenticated request whatever the handler remembers to forward. It also
  // cannot be forged by a caller, which `opts.agentUserId` can.
  //
  // Ambient WINS over the supplied value on purpose: a caller must not be able to
  // downgrade or re-point attribution. The supplied value remains the fallback for
  // in-process callers that legitimately have no request scope — proposal approval
  // replaying an agent's write, and job workers.
  const agentUserId = getActingAgentUserId() ?? suppliedAgentUserId;

  // ATTRIBUTION + PROVENANCE stamped ONCE into a frozen, boundary-minted
  // envelope, then threaded read-only into createProposal. This replaces the
  // field-by-field re-threading across the stacked proposal doors that let
  // `agentUserId` (and its provenance siblings) silently drop at a call-site
  // spread. `AccessContext.agent` is chosen iff a confirmed agentUserId is
  // present (matching the AI-governance ladder's own "is this an agent action?"
  // bit); otherwise the write is operator-attributed. Building it here — the ONE
  // door every gate caller funnels through — gives every caller the immutable
  // envelope, not just the MCP path.
  const writeEnvelope: WriteEnvelope = makeWriteEnvelope(
    agentUserId
      ? AccessContext.agent({ userId, agentUserId })
      : AccessContext.operator({ userId }),
    makeRequestProvenance({
      source,
      correlationId,
      requestedEventId,
      threadId: opts.filedInNoSession ? undefined : threadId,
      commandRunId,
      sourceMessageId: opts.filedInNoSession ? undefined : sourceMessageId,
      sessionId: opts.filedInNoSession ? undefined : sessionId,
      projectId,
    })
  );

  // 0. W1 — the calling key's GRANT. A write the grant does not permit is
  // DENIED (never proposed: approving it would widen the grant). No grant on
  // the request = a legacy key, unchanged. Before every other rung so no
  // policy, rule or role can let an out-of-grant write through.
  // The one exception is a door that asks for it (`proposeBeyondGrant`, a
  // template update) on an AGENT's write: it goes on to RBAC, then is filed
  // as a pending proposal below (`beyondGrant`) — never executed.
  // A blocker release is checked as the session update door checks it
  // (`judged.grantWrite`); every other write as its own door.
  const grantDenied = await grantWriteDenial({
    ...(judged.grantWrite ?? {
      subjectType: judged.subjectType,
      action: judged.action,
      workspaceId:
        opts.grantWorkspaceId !== undefined
          ? opts.grantWorkspaceId
          : workspaceId,
      projectId,
      data: data as Record<string, unknown> | undefined,
      namedPermission: opts.grantNamedPermission,
      ...(opts.grantFilesIntoProject ? { filesIntoProject: true } : {}),
      ...(opts.grantProjectIdIsStored
        ? { storedProjectIds: projectId ? [projectId] : null }
        : {}),
    }),
    // Filed as a proposal below (`beyondGrant`): the proposal is the ask, so
    // no request to widen the key (a purge request would ask for the purge).
    ...(opts.proposeBeyondGrant && agentUserId
      ? { proposedBeyondGrant: true }
      : {}),
  });
  const beyondGrant =
    !!grantDenied && !!opts.proposeBeyondGrant && !!agentUserId;
  if (grantDenied && !beyondGrant) {
    logger.warn(
      { subjectType, action, userId, agentUserId, workspaceId },
      "Write refused by the key's grant"
    );
    return { denied: true, reason: grantDenied };
  }

  // 1. Pod/owner scope (no workspace lens).
  //
  // A write with NO workspace is pod-scoped: the authenticated bearer owns the
  // pod (matches resolveActingContext role:"owner"). We do NOT auto-grant blindly
  // anymore — the governance ladder below STILL runs so that agent actions are
  // governed pod-wide (DEFAULT_AUTO_APPROVE whitelist + agent-metadata policy),
  // instead of silently bypassing review just because no workspace was supplied.
  // Only the workspace-membership RBAC step is skipped when there is no workspace
  // (there is no membership to verify at pod scope).

  // 1a. Filesystem path blocklist — enforced before any role check.
  // These paths are hard-blocked regardless of user approval or workspace settings.
  // This is a defence-in-depth layer: the synap-os skill also enforces these rules.
  // NOTE (door-vocabulary narrowing, 2026-08-19): `subjectType` is now the union
  // derived from GATE_WRITE_DOORS, and "filesystem" is NOT in it. The narrowing
  // PROVED that NO production call site passes `subjectType: "filesystem"` —
  // only `permission-check.test.ts` does. The branch is kept (not deleted)
  // because it is a security floor a future `filesystem/*` door must inherit;
  // the widening cast is what lets the otherwise-dead comparison compile.
  // Declare the door in GATE_WRITE_DOORS when one ships and this cast goes away.
  if ((subjectType as string) === "filesystem" && data?.path) {
    const path = String(data.path);
    const isBlocked = isBlockedFilesystemPath(path);
    if (isBlocked) {
      logger.warn(
        { path, userId, workspaceId },
        "Filesystem path blocked by security policy"
      );
      return {
        denied: true,
        reason: "Path is blocked by Synap security policy.",
      };
    }
  }

  // 2. Determine required permission (canonical map in @synap/governance-policy).
  // One exception: a PERSON makes a cell version live only as an owner or
  // admin of its space (founder, 7 Dec 2026, `services/cells/cell-live-rule.ts`),
  // so `cell/define` asks `manage` of a person. An editor then lands on the
  // "member with an insufficient role" branch below and PROPOSES. An agent
  // keeps `write`: it proposes a cell (rung 2.09) unless the pod's settings
  // yield that rung, and then only for a person who could make the cell live
  // themselves (`personMakesCellLive` below). Its approval is owner/admin only
  // (`review-authority.ts`).
  const cellLiveWrite = makesCellLive(subjectType, action);
  const requiredPermission =
    cellLiveWrite && !agentUserId
      ? "manage"
      : requiredPermissionFor(judged.action);

  // 3-4. Check workspace permission with the person's role: an agent is
  // never a member, it acts through its person's membership.
  try {
    const { eq } = await import("@synap/database");

    // Workspace-membership RBAC — ONLY when a workspace lens is present.
    // At pod scope (no workspace) the authenticated bearer is the owner, so there
    // is no membership to verify; agent governance still runs below.
    if (workspaceId) {
      const result = await verifyWorkspaceAccess({
        userId,
        workspaceId,
        requiredPermission,
        asAgent: !!agentUserId,
      });

      // A member whose role is not enough, replaying exactly what somebody who
      // may decide it approved: that yes is the consent, so it is not asked
      // for again. Every other rung still runs.
      const approved =
        !result.allowed &&
        !agentUserId &&
        !!result.role &&
        isApprovedAct({
          subjectType,
          action,
          targetId: data?.id,
          workspaceId,
        });

      if (!result.allowed && !approved) {
        const isMembershipMiss = result.reason === WORKSPACE_MEMBERSHIP_MISS;
        if (isMembershipMiss && agentUserId) {
          return { denied: true, reason: AGENT_PERSON_NOT_MEMBER };
        }
        // AGENT + insufficient ROLE (its person is a member, but that role
        // lacks this permission — e.g. an editor attempting a destructive
        // `delete`, which needs owner): route to a PROPOSAL rather than
        // hard-denying. The role gates AUTO execution, not the ability to
        // PROPOSE. The human owner (who DOES hold
        // the permission) authorizes it at approval time. Direct users are NOT
        // affected: a user is the authority, so an under-privileged user is
        // still correctly denied. Guarded to genuine agent user rows.
        if (agentUserId && !isMembershipMiss) {
          const [actorRow] = await db
            .select({ userType: users.userType })
            .from(users)
            .where(eq(users.id, agentUserId))
            .limit(1);
          if (actorRow?.userType === "agent") {
            if (dryRun) return DRY_RUN_PROPOSE;
            return createProposal({
              createdBy: opts.machineAuthor,
              envelope: writeEnvelope,
              workspaceId: filedWorkspaceId,
              subjectType,
              action,
              data,
              duplicateCheck: opts.duplicateCheck,
              requiredLinks: opts.requiredLinks,
              // The caller's reasoning only — the role line is the POD's
              // sentence, so it answers the caller and the notification
              // (`policyReason`), never the row's WHY.
              reasoning: opts.reasoning,
              policyReason: roleExceedSentence({
                action,
                subjectType,
                role: result.role ?? "member",
                proposer: "agent",
              }),
            });
          }
        }

        // HUMAN member with an insufficient ROLE — the "team member proposes →
        // owner approves" loop. A workspace member whose role can't execute this
        // write directly does NOT hard-deny; it files a PROPOSAL a reviewer
        // (owner/admin, or any editor under the `any_editor` policy) can approve.
        // Mirrors the agent branch above, but stamps the human's userId as the
        // proposer (proposedByUserId) instead of an agentUserId.
        //
        // FIREWALLS: (1) genuine human only (no agentUserId — the agent path
        // already returned); (2) confirmed MEMBER only — `result.role` is set
        // only for a member, so a non-member (membership miss → no role) still
        // hard-denies below; (3) never a sandboxed untrusted issuer — those must
        // deny on RBAC failure, not gain propose rights. Reuses the SAME
        // createProposal machinery as every other propose path (NOT the
        // agent-specific governance ladder).
        //
        // POLICY (default, owner-adjustable): propose ONLY when a reviewer OTHER
        // than the proposer exists for this workspace under its approval policy;
        // otherwise nobody could approve it, so hard-deny as before.
        if (
          !agentUserId &&
          result.role &&
          !isMembershipMiss &&
          (!opts.issuer || opts.issuer.trusted !== false)
        ) {
          const { inArray } = await import("@synap/database");
          const { workspaceMembers } = await import("@synap/database/schema");
          const [ws] = await db
            .select({ settings: workspaces.settings })
            .from(workspaces)
            .where(eq(workspaces.id, workspaceId))
            .limit(1);
          // THE RULE's seats (`services/proposals/who-may-approve.ts`): a
          // cell version on the space-manage rung whatever the space's
          // policy, any other write on the policy rung. Only a SEATED
          // reviewer other than the proposer counts here.
          const reviewerRoles = [
            ...approverSeatRoles({
              rung: cellLiveWrite ? "space-manage" : "policy",
              policy: approvalPolicyOf(
                ws?.settings as WorkspaceSettings | undefined
              ),
            }),
          ];
          const reviewerRows = await db
            .select({ userId: workspaceMembers.userId })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                inArray(workspaceMembers.role, reviewerRoles)
              )
            )
            .limit(5);
          const reviewerExists = reviewerRows.some((r) => r.userId !== userId);

          if (reviewerExists) {
            if (dryRun) return DRY_RUN_PROPOSE;
            return createProposal({
              createdBy: opts.machineAuthor,
              envelope: writeEnvelope,
              proposedByUserId: userId,
              workspaceId: filedWorkspaceId,
              subjectType,
              action,
              data,
              duplicateCheck: opts.duplicateCheck,
              requiredLinks: opts.requiredLinks,
              // As the agent branch above: the role line is policy, not the
              // proposer's WHY.
              reasoning: opts.reasoning,
              policyReason: roleExceedSentence({
                action,
                subjectType,
                role: result.role,
                proposer: "person",
              }),
            });
          }
        }
        logger.warn(
          {
            userId,
            workspaceId,
            requiredPermission,
            reason: result.reason,
          },
          "Permission denied"
        );
        // A member refused a cell write reads who can and the route open to
        // them; a non-member keeps the membership reason.
        if (cellLiveWrite && result.role && !isMembershipMiss) {
          return { denied: true, reason: cellLiveRuleMessage("space") };
        }
        return { denied: true, reason: result.reason || "Permission denied" };
      }
    }

    // 3b. A PERSON asked for a review of their own write
    // (`personRequestsReview`): filed as a pending proposal, after the grant
    // and RBAC rungs above, whatever their role could apply.
    if (opts.personRequestsReview === true && !agentUserId) {
      if (dryRun) return DRY_RUN_PROPOSE;
      return createProposal({
        createdBy: opts.machineAuthor,
        envelope: writeEnvelope,
        proposedByUserId: userId,
        workspaceId: filedWorkspaceId,
        subjectType,
        action,
        data,
        duplicateCheck: opts.duplicateCheck,
        requiredLinks: opts.requiredLinks,
        reasoning: opts.reasoning,
        policyReason:
          "Sent for review by its author: it applies once a reviewer approves it.",
      });
    }

    // 3c. A TEMPLATE install by someone who is not a pod admin (founder,
    // 8 Dec 2026: "It is a request: a pod admin approves it"; finding
    // e5d12f7d): a template reaches the whole pod whatever space it names, so
    // it is filed as a pending proposal, after the grant and RBAC rungs above
    // and before any rung that could auto-approve it. The person is the one
    // asked about, also behind an agent: an agent's template install is
    // otherwise held only by a floor a pod switch can lift (rung 2.09), and a
    // rule could then apply it. The install rung of the review ladder lets
    // only a pod admin decide it (`proposalInstallsPackage`). The rule is
    // `services/capabilities/install-scope.ts`'s. A pod admin, and their
    // agents, go on through the ladder as before.
    const templateRule =
      subjectType === "workspace"
        ? await import("../services/capabilities/install-scope.js")
        : null;
    if (
      templateRule &&
      templateRule.workspaceWriteAppliesTemplate(action, data) &&
      !(await templateRule.mayInstallTemplate(userId))
    ) {
      if (dryRun) return DRY_RUN_PROPOSE;
      return createProposal({
        createdBy: opts.machineAuthor,
        envelope: writeEnvelope,
        ...(agentUserId ? {} : { proposedByUserId: userId }),
        workspaceId: filedWorkspaceId,
        subjectType,
        action,
        data,
        duplicateCheck: opts.duplicateCheck,
        requiredLinks: opts.requiredLinks,
        reasoning: opts.reasoning,
        policyReason: templateRule.TEMPLATE_INSTALL_REQUEST_REASON,
      });
    }

    // 4a. Beyond the key's grant, on a door that asks for it (rung 0,
    // `proposeBeyondGrant`): always a PENDING proposal — after RBAC, before
    // any rung that could auto-approve it (a governance rule, an agent's
    // autoApproveFor, the default whitelist). The person's approval is the
    // only way it applies.
    if (beyondGrant) {
      logger.info(
        { subjectType, action, userId, agentUserId, workspaceId },
        "Write beyond the key's grant filed for the person's approval"
      );
      if (dryRun) return DRY_RUN_PROPOSE;
      return createProposal({
        createdBy: opts.machineAuthor,
        envelope: writeEnvelope,
        workspaceId: filedWorkspaceId,
        subjectType,
        action,
        data,
        duplicateCheck: opts.duplicateCheck,
        requiredLinks: opts.requiredLinks,
        reasoning: opts.reasoning,
        policyReason: `${grantDenied} It waits for the person's approval and applies only once they approve it.`,
      });
    }

    // 4b. Untrusted issuer → always propose (after RBAC, before any other policy).
    //
    // Trust is established at the auth boundary (the authenticated principal +
    // server-side records), NOT from the request body. An untrusted issuer —
    // e.g. a sandboxed marketplace or AI-generated view — can never write
    // directly even when it rides a permitted user's RBAC; it routes to a
    // reviewable proposal. Absent `issuer` preserves legacy behavior.
    if (opts.issuer && opts.issuer.trusted === false) {
      if (dryRun) return DRY_RUN_PROPOSE;
      return createProposal({
        createdBy: opts.machineAuthor,
        envelope: writeEnvelope,
        workspaceId: filedWorkspaceId,
        subjectType,
        action,
        data,
        duplicateCheck: opts.duplicateCheck,
        requiredLinks: opts.requiredLinks,
        reasoning: opts.reasoning,
      });
    }

    // 4c. GUARDRAIL (fail-fast): an entity CREATE that names a profile which
    // does not exist is rejected HERE — before any proposal is created — so the
    // agent gets immediate, actionable feedback instead of a user accepting a
    // proposal that later throws ProfileNotFoundError at APPLY time (the bug
    // this fixes: an agent proposed profileSlug "partner", which isn't seeded;
    // the accepted apply threw "Profile not found: partner").
    //
    // Scoped precisely: ONLY entity + create + a set profileSlug. It never fires
    // for entity UPDATE (the entity already exists), for other subject types, or
    // when profileSlug is absent (read defensively, mirroring the existing gate).
    //
    // Resolution MIRRORS EntityRepository.create's apply-time
    // `resolveProfile(slug, userId, workspaceId ?? "")` (and the entities router's
    // own direct-create resolution) so the guardrail and the apply agree — a
    // valid pod-global (SYSTEM/SHARED) profile resolves in both paths and is
    // never falsely rejected. Placed BEFORE the agent branch so it also catches a
    // direct owner create with a bad profile, and before both the auto-run
    // (execute) and propose verdicts.
    if (subjectType === "entity" && action === "create") {
      const createProfileSlug =
        typeof data?.profileSlug === "string" ? data.profileSlug : undefined;
      if (createProfileSlug) {
        const profileResolution = new ProfileResolutionService(db);
        const resolvedProfile = await profileResolution.resolveProfile(
          createProfileSlug,
          userId,
          workspaceId ?? ""
        );
        if (!resolvedProfile) {
          return {
            denied: true,
            reason: `Profile '${createProfileSlug}' does not exist in this workspace. Create it first, or use an existing profile (call list_profiles to see available types).`,
          };
        }
      }
    }

    // 4d. POD-ADMIN SCHEMA CHANGE: a property-def CREATE that links a REQUIRED
    // field or a DEFAULT onto a pod-admin-owned kind (system, or shared with no
    // home workspace). That link applies to every workspace at once, and its
    // apply door (`createAndLinkPropertyDef` → `assertProfileSchemaWrite`)
    // accepts only a pod admin — so without this, governance could GRANT a write
    // that then throws at apply, or approve one into APPROVAL_FAILED. Decided
    // HERE with the apply door's own rule (`propertyLinkLevel`, and
    // `alreadyLinked: false` because this is a create):
    //   • pod admin            → nothing changes;
    //   • human, not an admin  → DENY, saying what to do instead;
    //   • AI write, not admin  → rung 2.07 (`podAdminSchemaChange`) in the ONE
    //     engine, so it lands as a proposal a pod admin can approve.
    // The principal is `userId`, the human the write acts for — the same id the
    // apply door checks. A missing/unresolvable profile is left to apply
    // (NOT_FOUND there), mirroring 4c. A FAILED membership read throws into the
    // catch below (deny); it never reads as "not an admin".
    // ONE predicate, shared with the doors that decide before the gate
    // (utils/ai-write.ts), so a door and the gate never disagree on "AI".
    const isAiWrite = isAiWriteRequest({ agentUserId, source });
    let podAdminSchemaChange = false;
    // A batch (`kindFields`, hub `createPropertyDefs`) is read whole: one
    // required/default link in it is enough.
    const batch: unknown = data?.kindFields;
    const linksToCheck: Array<{ required?: unknown; defaultValue?: unknown }> =
      Array.isArray(batch)
        ? batch.filter(
            (f): f is Record<string, unknown> => !!f && typeof f === "object"
          )
        : data
          ? [data]
          : [];
    if (
      subjectType === "property_def" &&
      action === "create" &&
      typeof data?.profileId === "string" &&
      linksToCheck.some(
        (link) =>
          propertyLinkLevel({
            required: link.required === true,
            defaultValue: link.defaultValue,
            alreadyLinked: false,
          }) !== "additive"
      )
    ) {
      const schemaProfile = await new ProfileResolutionService(
        db
      ).resolveProfile(data.profileId, userId, workspaceId ?? "");
      if (
        schemaProfile &&
        profileOwnershipRequirement(schemaProfile).kind === "pod-admin" &&
        !(await isPodAdmin(userId))
      ) {
        if (!isAiWrite) {
          return { denied: true, reason: POD_ADMIN_SCHEMA_DENY_REASON };
        }
        podAdminSchemaChange = true;
      }
    }
    // An AI write that makes an executable HTML page is always reviewed
    // (rung 2.09, decision D1 default): one classification of the write's
    // data, whatever door it came through. A person's own page never is.
    const agentHtmlPage =
      isAiWrite &&
      writesHtmlPage(
        subjectType,
        action,
        data as Record<string, unknown> | undefined
      );

    // Session-scoped force-propose: an unattended propose-only playbook's session
    // (e.g. CRM hygiene) stamps `metadata.governance.forceProposeWrites` so every
    // AI write it makes surfaces as a reviewable proposal, even when
    // DEFAULT_AUTO_APPROVE would otherwise auto-execute it. Derived ONCE here and
    // honored by BOTH the agent-user path and the legacy AI-source path below (a
    // maintenance write may be attributed via agentUserId OR only source:
    // "intelligence"). Only queried for AI writes with a session that hasn't
    // already forced a proposal (the short-circuit avoids the lookup otherwise).
    // ONE read of the session row, reused for TWO things: the force-propose
    // stamp above, and the SLOT CLAIM below. The read now happens whenever an AI
    // write carries a session — including the two flag cases that used to
    // short-circuit it (`opts.forcePropose`, `ignoreSessionForcePropose`) — so
    // the claim is resolvable on every governed session write, not only the ones
    // that needed the governance flag.
    const sessionGovernance =
      isAiWrite && sessionId
        ? await loadSessionGovernanceContext(sessionId)
        : null;
    // THE RULE the write follows: the strictest of every session it belongs
    // to (the one it names, the one the caller named at the door, the run it
    // comes from; `readStrictestSessionRule`). A session that cannot be read
    // asks first. So naming another session, or a body handle beating the
    // header, never takes a run's write out of its own session's rule.
    const ruleSessionIds = [sessionId, ...requestRuleSessionIds()];
    const sessionRule = isAiWrite
      ? await readStrictestSessionRule([sessionId], {
          ...(sessionId && sessionGovernance
            ? { known: new Map([[sessionId, sessionGovernance]]) }
            : {}),
        })
      : null;
    // A TRIAL run (the rule lab): nothing it writes may land, whatever a rule
    // or a floor would say. Its session's OWN row (stage, progress, close) is
    // its bookkeeping, not an output, and goes on. The capability gate and the
    // send door refuse its runs and sends on their own read, which fails
    // closed.
    const ownBookkeeping = isRunOwnBookkeeping(
      { subjectType, data },
      ruleSessionIds
    );
    if (sessionRule?.trial && !ownBookkeeping) {
      return { denied: true, reason: TRIAL_RUN_WRITE_REFUSED_REASON };
    }
    // A LOOSENING settings change (raise a ceiling, widen a rule to auto,
    // guideline posture:auto, or revoke any guard) is a hard floor — it must
    // always be a human decision, so it can never auto-apply via DEFAULT_
    // AUTO_APPROVE, a governance rule, or the legacy aiAutoApprove toggle.
    // `classifySettingSensitivity` is conservative (unknown → loosening), so a
    // malformed settings payload also lands in the human's lap, never auto.
    // `(subjectType as string)` mirrors the `filesystem` special-case below:
    // `subjectType` is a compile-time union ("door-vocabulary narrowing") that
    // does not yet name "settings", and the cast stops `data` narrowing to
    // `never` with it.
    const rawSettings = data as Record<string, unknown> | undefined;
    const isLooseningSettingsChange =
      (subjectType as string) === "settings" &&
      action === "update" &&
      classifySettingSensitivity({
        store: (rawSettings?.store as GovConfigStore) ?? "governance_ceilings",
        op: rawSettings?.op === "revoke" ? "revoke" : "set",
        spec: {
          verdict:
            typeof rawSettings?.verdict === "string"
              ? rawSettings.verdict
              : undefined,
          posture:
            typeof rawSettings?.posture === "string"
              ? rawSettings.posture
              : undefined,
        },
      }) === "loosening";

    // An AI write that sets the session's CRITERIA is the agent proposing the
    // standard its own work will be graded against — a contract change, not the
    // orchestration `focus_session.update` is whitelisted for. Floored to a
    // proposal (rung 2.1, its own `CRITERIA_CHANGE` reason) so the person
    // validates or rewrites it; every other `focus_session.update` is
    // untouched. See `isFocusSessionCriteriaUpdate` for why this is narrow on
    // all three axes.
    // Its OWN session's criteria apply directly (C6): the door proved it.
    const isAgentCriteriaChange =
      isAiWrite &&
      (opts.criteriaNeedReview === true ||
        (isFocusSessionCriteriaUpdate(subjectType, action, data) &&
          !(
            subjectType === "focus_session" && opts.ownSessionCriteria === true
          )));
    // A create the duplicate door found a possible twin of (B2c): an AI write
    // is filed anyway, as a proposal, and the reviewer decides. A person's own
    // create is never forced (B2e) — `isAiWrite` keeps the human path out.
    // (The one exception to "never forced" is not here: a run of an automation
    // stamped `forceProposeWrites` asks first even for its owner, decided in
    // `decideAutomationWrite` and the capability gate; founder, 27 Dec 2026,
    // session dacc0961. A person's direct writes stay never forced.)
    const isAgentPossibleDuplicate =
      isAiWrite && opts.possibleDuplicate === true;

    const effectiveForcePropose =
      opts.forcePropose === true || isLooseningSettingsChange
        ? true
        : sessionRule && !opts.ignoreSessionForcePropose && !ownBookkeeping
          ? sessionRule.forceProposeWrites
          : false;
    // The force is the SESSION's alone (no door forced it): the card says the
    // session asks for approval (rung 2.1's own words), never the generic
    // "Changes its kind".
    const forcedBySession =
      effectiveForcePropose &&
      opts.forcePropose !== true &&
      !isLooseningSettingsChange;

    // The slot this change claims, if its own name names a declared deliverable
    // exactly. Written onto the proposal (pending row AND auto-approve receipt)
    // as `data.expectedLabel`, so the approval that later stamps `done` knows
    // WHICH slot it satisfied instead of guessing the first of the kind.
    let slotClaim = sessionGovernance
      ? resolveSessionSlotClaim(
          sessionGovernance.expectedOutputs,
          data,
          subjectType,
          undefined,
          opts.expectedLabel
        )
      : undefined;
    // DELEGATED claim (rung 2). Second read, and only on the narrow path that
    // needs it: an attributed agent write, no name match, and a slot on this
    // session that was actually handed to someone.
    if (
      !slotClaim &&
      sessionGovernance &&
      agentUserId &&
      sessionGovernance.expectedOutputs.some(
        (o) => o.status !== "done" && o.delegatedTo
      )
    ) {
      slotClaim = resolveSessionSlotClaim(
        sessionGovernance.expectedOutputs,
        data,
        subjectType,
        await loadActingAgentType(agentUserId)
      );
    }
    // The label (the alias every pending proposal already carries) and the
    // slot's KEY (`slot-keys.ts`), written side by side on the proposal.
    const sessionSlotClaim = slotClaim?.label;
    const sessionSlotClaimKey = slotClaim?.key;

    // 5. AI policy check
    //
    // Agent user path: agentUserId is the canonical signal that this is an AI action.
    // Source field is just metadata — not used to gate behaviour here.
    if (agentUserId) {
      // GOVERNANCE BY KIND (user_observation): surface the write subject's
      // profile slug + its `uo_validated` flag to the policy so a user_observation
      // is governed by the nature of the observation (inference vs explicit),
      // not the routing workspace. Both signals ride in the gate `data` payload
      // (entity create/update carries `profileSlug` + `properties`); we read
      // them defensively (absent → rule no-ops in the policy).
      const subjectProfileSlug =
        typeof data?.profileSlug === "string" ? data.profileSlug : undefined;
      const dataProperties = (data?.properties ?? null) as Record<
        string,
        unknown
      > | null;
      // A team pod files every observation about a member for review
      // (R4: `observationValidatedOnThisPod`, services/pod-purpose).
      const subjectUoValidated = await observationValidatedOnThisPod(
        typeof dataProperties?.uo_validated === "boolean"
          ? dataProperties.uo_validated
          : undefined
      );

      // #4 instruction-provenance ACTIVATION: resolve the acting channel for
      // this agent turn. An explicit `opts.channelId` (a future per-turn routing
      // seam) wins; otherwise derive it from the triggering message
      // (`sourceMessageId` → `messages.channelId`). Passed to the ladder's rung
      // 2.55 below, which classifies an EXTERNAL/bridge/`source` channel as
      // untrusted and force-proposes a would-be-auto write. Tighten-only: a null
      // acting channel (non-turn / owner write) no-ops.
      const actingChannelId =
        opts.channelId ?? (await resolveActingChannelId(sourceMessageId));

      // Agent governance ladder — steps (b) confirm-agent, (c) load workspace
      // settings, (d) decideAgentPolicy, (e) verdict — are the SHARED SSOT
      // `resolveAgentGovernanceDecision` (@synap/database), the SAME ladder the
      // automation door runs. The chat door prefers the agent's own metadata
      // autoApproveFor list over the workspace override
      // (`preferAgentMetadataAutoApproveFor: true`). The propose/execute SIDE
      // EFFECTS below are this door's own concern and stay here.
      const ladder = await resolveAgentGovernanceDecision({
        db,
        agentUserId,
        workspaceId,
        // A blocker release is judged as its session's update (`judged`).
        subjectType: judged.subjectType,
        action: judged.action,
        ...(judged.alsoRuledAs ? { alsoRuledAs: judged.alsoRuledAs } : {}),
        channelCapabilities,
        subjectProfileSlug,
        subjectKinds: packKinds(judged.action, data),
        subjectEntityId:
          judged.subjectEntityId ??
          (typeof data?.id === "string"
            ? data.id
            : typeof data?.entityId === "string"
              ? data.entityId
              : null),
        subjectUoValidated,
        forcePropose: effectiveForcePropose,
        ...(opts.forcedForMemberReason
          ? { forcedForMemberReason: opts.forcedForMemberReason }
          : forcedBySession
            ? { forcedForMemberReason: "SESSION_ASKS_FIRST" }
            : {}),
        criteriaChange: isAgentCriteriaChange,
        possibleDuplicate: isAgentPossibleDuplicate,
        lifecycleMove: opts.lifecycleMove,
        // B3: a session that forces every write keeps forcing (effective
        // forcePropose above wins at 2.1); the proof only reaches the store.
        ownWorkOrganise: opts.ownWorkOrganise,
        heldAsDraft: opts.heldAsDraft,
        heldBeforeAnyEffect: opts.heldBeforeAnyEffect,
        ...(opts.ruleSubject ? { ruleSubject: opts.ruleSubject } : {}),
        ...(opts.orchestratorOf ? { orchestratorOf: opts.orchestratorOf } : {}),
        podAdminSchemaChange,
        agentHtmlPage,
        // #4 instruction-provenance (rung 2.55): the acting channel + the human
        // owner let the ladder classify origin trust server-side and force-propose
        // a would-be-auto write from an untrusted (external / bridge) channel.
        channelId: actingChannelId,
        userId,
        preferAgentMetadataAutoApproveFor: true,
        // Text tiers (b): a human-owned entity's body rides the entity lane.
        subjectDocumentId: subjectDocumentIdOf(subjectType, data),
      });
      // An OUTSIDE AI's Synap AI turn (decision 4): the ladder above judged
      // Synap AI; the outside AI's own write mode applies too, the stricter
      // of the two. Tighten only: a write that would apply proposes instead.
      const judgedGov: typeof ladder =
        ladder.decision === "execute" &&
        !ladder.labPod &&
        (await outsideAgentWriteModeAsks({
          subjectType: judged.subjectType,
          action: judged.action,
          workspaceId,
        }))
          ? {
              decision: "propose",
              reason: PROPOSE_REASON.GOVERNANCE_RULE,
              reasonCode: "GOVERNANCE_RULE",
            }
          : ladder;
      // The settings let the agent define the cell, but never past its person:
      // an editor's agent proposes, as the editor does (`cell-live-rule.ts`).
      // Tighten only. A pod-wide cell already asked for a pod admin at the door
      // (`cellDefineScopeRefusal`).
      const personMakesCellLive =
        judgedGov.decision === "execute" && cellLiveWrite && workspaceId
          ? await verifyWorkspaceAccess({
              userId,
              workspaceId,
              requiredPermission: "manage",
            })
          : null;
      const gov: typeof ladder =
        personMakesCellLive && !personMakesCellLive.allowed
          ? {
              decision: "propose",
              reason: roleExceedSentence({
                action,
                subjectType,
                role: personMakesCellLive.role ?? "member",
                proposer: "agent",
              }),
            }
          : judgedGov;

      if (gov.decision === "deny") {
        // Refused by the agent's own LIMIT (rung 1): recorded like a key's
        // grant refusal, so it files the key's ONE request and its owner sees
        // it, and its Allow widens the limit too (ticket 3b7d2b, runs that
        // could not run 21c5b6 / 2d35c3). Awaited (it never rejects): a run's
        // turn end reads this record to fail the run, so it must land before
        // the refused call answers. A dry run records nothing.
        if (gov.missingPermission && !dryRun) {
          const missingPermission = gov.missingPermission;
          // An app's key: recorded, no request (an app's access is changed
          // on its page), as at the grant rung.
          const app = !!getRequestGrant()?.clientId;
          await import("../services/access-requests/refusals.js")
            .then(({ noteAccessRefusal }) =>
              noteAccessRefusal({
                // The calling key, read inside (`getRequestApiKeyId`).
                keyId: undefined,
                permissions: [missingPermission],
                door: "write",
                app,
              })
            )
            .catch(() => null);
        }
        return {
          denied: true,
          reason: gov.reason,
          ...(gov.reasonCode ? { reasonCode: gov.reasonCode } : {}),
        };
      }

      // ── PROVENANCE HOIST (P1) ────────────────────────────────────────────
      // The agent-session mint used to live ONLY inside the PENDING path
      // (`createPendingProposalRow`), so an AUTO-APPROVED agent write carried no
      // session at all — measured 2026-09-03 at 2.6% `sessionId` coverage over
      // 2961 proposals. Since auto-approve is the MAJORITY of agent write
      // traffic, packaging only the proposed half meant the session lens saw
      // almost nothing an agent actually did.
      //
      // Resolved HERE: the one point BOTH the propose branch and the execute
      // branch below pass through, so an auto-approved write carries the SAME
      // session a proposed one would. Placed AFTER the `deny` return, so a
      // refused write never mints a session; and skipped in `dryRun`, which by
      // contract performs no side effects.
      //
      // COST: `checkPermissionOrPropose` is called PER ROW, and one capture can
      // auto-approve ~1600 `entity.create` rows. `resolveAgentProposalSessionOnce`
      // memoizes on (operator, agent, workspace, project, goal) — the same tuple
      // the resolver's own reuse ladder keys on — so a burst resolves ONCE and
      // every later row reads the memo instead of re-querying.
      //
      // GUARD on `subjectType`, not `proposalType`: the pre-existing guard in
      // `createPendingProposalRow` reads `input.proposalType.startsWith(
      // "focus_session")`, but that door is passed the bare ACTION ("create" /
      // "update") — the SUBJECT is `targetType`. So the recursion guard it
      // documents has never actually fired on the chat path. Here the subject is
      // in hand and the guard is real.
      // The write's PROJECT for the receipt key — a receipt is per (client,
      // project) since B4 (2026-10-21). The same ladder the pending door uses
      // (`createPendingProposalRow`): the caller's project, else the
      // conversation's declared focus (rung 3.5). Read only when a receipt is
      // about to be chosen, so a named session costs no lookup.
      //
      // A session the MCP door DERIVED that is the client's auto-opened RECEIPT
      // is re-keyed the same way: a write of another project goes to that
      // project's receipt. A session the caller named, or one the client
      // started, is never split (`derivedReceiptProjectFor` is undefined then).
      const derivedReceiptProject =
        sessionSource === "explicit"
          ? undefined
          : derivedReceiptProjectFor(sessionId);
      const choosesReceipt =
        !dryRun &&
        !subjectType.startsWith("focus_session") &&
        (!sessionId || derivedReceiptProject !== undefined);
      const receiptProjectKey = choosesReceipt
        ? (projectId ??
          (agentUserId ? await getAgentFocusProjectId(agentUserId) : null))
        : (projectId ?? null);
      const rekeyedReceipt =
        sessionId &&
        derivedReceiptProject !== undefined &&
        derivedReceiptProject !== receiptProjectKey;
      const governedSessionId = opts.filedInNoSession
        ? null
        : ((rekeyedReceipt ? null : sessionId) ??
          (dryRun
            ? null
            : subjectType.startsWith("focus_session")
              ? // A session's UPDATE is about that session: file it there, so a
                // criteria change or a filing waits in the session's own "needs
                // you" (live 2026-10-11: a CRITERIA_CHANGE proposal landed with
                // no session and no session listed it). Never a receipt session.
                action === "update" && typeof data?.id === "string"
                ? data.id
                : null
              : await resolveAgentProposalSessionOnce(
                  await receiptSessionInput({
                    userId,
                    agentUserId,
                    workspaceId,
                    projectId: receiptProjectKey,
                    // Grouped by the calling client; an IS turn (no key-auth client)
                    // groups by the channel it acts in.
                    channelId: actingChannelId,
                    goal: deriveAgentProposalSessionGoal({
                      data,
                      proposalType: action,
                      targetType: subjectType,
                      notificationDescription: opts.reasoning ?? null,
                      // The SAME sentence the proposal itself stores as its summary
                      // (`createProposal` builds it from the same three inputs), so
                      // the receipt session and the proposal detail cannot name one
                      // write two different things. Ranked below every author-supplied
                      // arm inside the deriver, so it only ever displaces the
                      // `Agent <type> · <target>` machine-token fallback.
                      summary: buildProposalSummary(
                        singularSubjectType(subjectType),
                        action,
                        data
                      ),
                    }),
                  })
                )));

      // Where this write was FILED, for the MCP reply (B4): the door names the
      // session and hints when the write's project is not the session's. A
      // no-op outside an MCP call; never for a dry run or a session's own update.
      if (!dryRun && !subjectType.startsWith("focus_session")) {
        recordWriteSessionFiling(governedSessionId, receiptProjectKey);
      }

      // WHO WORKS IT NOW (sessions cockpit C3): the OS process that wrote holds
      // this session as a runner, so a lane that writes to its own session
      // reads as worked even while its lead holds the wait. THE write-
      // attribution point every AI write door shares (reads never come here).
      // Off the request path, never thrown; stamps only when the request named
      // its process and conversation, at most once a minute per row.
      if (!dryRun) {
        void stampWritingRunner({
          sessionId: governedSessionId,
          ownerId: userId,
          agentUserId,
        });
      }

      // Re-stamp the frozen envelope ONLY when the hoist actually resolved a
      // session the caller did not supply. Same object otherwise, so every
      // caller that already carried a session is byte-identical to before.
      const governedEnvelope =
        opts.filedInNoSession || governedSessionId === (sessionId ?? null)
          ? writeEnvelope
          : makeWriteEnvelope(
              writeEnvelope.access,
              makeRequestProvenance({
                source,
                correlationId,
                requestedEventId,
                threadId,
                commandRunId,
                sourceMessageId,
                sessionId: governedSessionId ?? undefined,
                projectId,
              })
            );

      // Lifecycle complete escape: `ignoreSessionForcePropose` means "allow the
      // focus_session close write to execute under agent all-writes / pack mode"
      // — NOT a general bypass of deny, destructive, admin, or explicit
      // opts.forcePropose. writesRequireProposal (rung 5) proposes
      // focus_session.update before DEFAULT_AUTO_APPROVE (rung 8). Approve can
      // now run focus_session/update → complete, but the escape still prefers
      // auto-execute so complete is not blocked under agent all-writes.
      const lifecycleCloseEscape =
        (opts.ignoreSessionForcePropose === true &&
          opts.forcePropose !== true &&
          isFocusSessionLifecycleClose(subjectType, action, data)) ||
        isDoNotContactSetEscape(opts);

      if (gov.decision === "propose" && !lifecycleCloseEscape) {
        if (dryRun) return DRY_RUN_PROPOSE;
        return createProposal({
          createdBy: opts.machineAuthor,
          envelope: governedEnvelope,
          workspaceId: filedWorkspaceId,
          subjectType,
          action,
          data,
          duplicateCheck: opts.duplicateCheck,
          requiredLinks: opts.requiredLinks,
          // The caller's reasoning only. gov.reason is the POLICY's sentence (why
          // a person must approve) — never the proposer's why; it rides beside
          // it as `policyReason` (undefined for the plain default-propose case).
          reasoning: opts.reasoning,
          policyReason: gov.reason,
          // The slot this draft claims — carried so the human's approval stamps
          // the deliverable the agent was actually working on.
          expectedLabel: sessionSlotClaim,
          expectedKey: sessionSlotClaimKey,
          // A1 + Q1: a session the hoist above MINTED/REUSED was never named by
          // the caller — the pending row it lands on must not take its project.
          sessionSource:
            governedSessionId === (sessionId ?? null)
              ? sessionSource
              : "derived",
          // gov.reasonCode is the STRUCTURED companion (the PROPOSE_REASON key,
          // e.g. "UNTRUSTED_ORIGIN") — persisted so the review UI can render a
          // distinct "why this needs you" treatment for a force-propose rung.
          // The caller-supplied `governanceReason` is the fallback: the engine's
          // own verdict always wins when it fired a named rung.
          governanceReason:
            gov.reasonCode ?? opts.governanceReason ?? undefined,
          // WHICH rule, and which side of the host step, made it ask — so the
          // card can name the computer instead of "one of your rules".
          governanceDecision: storedGovernanceDecisionOf(gov),
          stepRunId,
          nodeId,
        });
      }

      if (gov.decision === "execute" || lifecycleCloseEscape) {
        // DRY RUN: the verdict is "execute"; skip the AUTO_APPROVED receipt
        // INSERT (the only side effect on this branch) and report it.
        if (dryRun) return { granted: true };
        // A session's OWN bookkeeping, auto-approved: the receipt is an event
        // on its spine, not a proposals row (0.7). Asked for by the door; proven
        // here from the session row, never from the caller.
        const bookkeepingSessionId =
          typeof data?.id === "string" ? data.id : undefined;
        if (
          opts.sessionReceipt === "activity" &&
          !lifecycleCloseEscape &&
          isSessionUpdateReceipt(subjectType, action) &&
          bookkeepingSessionId &&
          (await isOwnSessionBookkeeping(db, {
            userId,
            agentUserId,
            subjectType,
            action,
            subjectId: bookkeepingSessionId,
          }))
        ) {
          await recordSessionBookkeepingReceipt({
            sessionId: bookkeepingSessionId,
            userId,
            agentUserId: agentUserId ?? null,
            workspaceId: filedWorkspaceId,
            data: data ?? {},
            autoApproved: {
              matchedPattern: findMatchingPattern(
                `${judged.subjectType}.${judged.action}`,
                (gov.decision === "execute"
                  ? gov.explicitAutoApproveFor
                  : undefined) ?? DEFAULT_AUTO_APPROVE
              ),
              ...(gov.decision === "execute" && gov.governanceRuleId
                ? { governanceRuleId: gov.governanceRuleId }
                : {}),
              approvedBy: "system:auto_approve",
            },
          });
          return { granted: true };
        }
        // Auto-approved (or lifecycle close escape). Record the RECEIPT row, then grant.
        //
        // AWAITED, not fire-and-forget: a receipt that races the response is not
        // a receipt — the caller could observe (and report) a completed write
        // whose audit row does not exist yet. The await costs one INSERT of
        // latency and does NOT change error semantics for the caller: the insert
        // is wrapped so an audit-write failure NEVER fails the user's write. It
        // is logged loudly instead of swallowed (the Wave-B gap) and the write is
        // still granted, because the PRIMARY durable audit of an auto-approved
        // action is the event spine (the caller still emits
        // `{subject}.{action}` .requested/.completed).
        //
        // Provenance is written as COLUMNS (correlationId / sessionId /
        // sourceMessageId / projectId — all present + indexed on `proposals`),
        // not only inside `data`. Buried in JSONB the receipt was unjoinable:
        // "what did this agent do in this session / this correlation chain" had
        // no indexed reader. `data` keeps its copies for backwards compatibility
        // with existing readers of the JSONB.
        const eventKey = `${subjectType}.${action}`;
        const authorshipMode = deriveAuthorshipMode(userId, agentUserId);
        let autoApprovedProposalId: string | undefined;
        // PROJECT LENS parity with the PENDING door: a receipt that belongs to a
        // session belongs to that session's project. Reuses the pending door's
        // own derivation rather than re-implementing it — re-implementation at
        // each door is what produced the measured 0-of-670 `projectId` coverage.
        const receiptProjectId = await deriveProposalProjectId(
          {
            projectId,
            sessionId: governedSessionId,
            // A session the hoist MINTED or REUSED (agent+goal) was never named by
            // the caller, so it is derived: it groups the receipt, places nothing.
            sessionSource:
              governedSessionId === (sessionId ?? null)
                ? sessionSource
                : "derived",
            threadId,
            // Rung 3.5 parity with the PENDING door — an auto-approved write must
            // land in the same project a proposed one would have.
            focusProjectId:
              !projectId && agentUserId
                ? await getAgentFocusProjectId(agentUserId)
                : null,
          },
          db
        );
        // The receipt spreads the caller's gate `data` FLAT (unlike the pending
        // door, which nests it inside the request-shaped envelope), so a
        // caller-supplied `expectedLabel` would land at exactly the top-level
        // key `readProposalExpectedLabel` reads — an agent naming its own
        // deliverable slot, which is the one thing this claim is designed not
        // to be. Strip it: ONLY the claim governance resolved from the session
        // row may occupy that key.
        const {
          expectedLabel: _callerSlotClaim,
          expectedKey: _callerSlotKey,
          // Only `proposals.reopen` stamps a keep.
          [PROPOSAL_KEPT_KEY]: _callerKeep,
          ...receiptData
        } = data ?? {};
        try {
          const [receipt] = await db
            .insert(proposals)
            .values({
              workspaceId: filedWorkspaceId ?? null,
              targetType: subjectType,
              targetId: String(data?.id ?? randomUUID()),
              proposalType: `${subjectType}.${action}`,
              data: {
                ...receiptData,
                // The receipt's VERB, read by every request builder: a flat
                // receipt with no `changeType` defaulted to "update", so a
                // created entity or a started session read "Updated".
                changeType: resolveProposalAction({
                  proposalType: `${subjectType}.${action}`,
                }),
                agentUserId,
                ...(authorshipMode ? { authorshipMode } : {}),
                // Slot claim, same top-level key the pending door writes.
                ...(sessionSlotClaim
                  ? { expectedLabel: sessionSlotClaim }
                  : {}),
                ...(sessionSlotClaimKey
                  ? { expectedKey: sessionSlotClaimKey }
                  : {}),
                // The duplicate door's answer (B2): a clear check on a landed
                // write still says it was checked.
                ...(opts.duplicateCheck
                  ? { duplicateCheck: opts.duplicateCheck }
                  : {}),
                ...(correlationId ? { correlationId } : {}),
                ...(requestedEventId ? { requestedEventId } : {}),
                // The model sometimes VOLUNTEERS a rationale for a write that
                // auto-approves; this path used to drop it on the floor while the
                // propose path stored it. Threaded through when present — never
                // synthesised, and never required (a deliberate decision).
                ...(opts.reasoning ? { reasoning: opts.reasoning } : {}),
                _autoApprove: {
                  matchedPattern: findMatchingPattern(
                    // The key the ladder judged (a release: its session's
                    // update), so the pattern named is the one that matched.
                    `${judged.subjectType}.${judged.action}`,
                    // This block is entered on `execute` OR `lifecycleCloseEscape`,
                    // so `gov` is NOT narrowed to the execute variant — read
                    // `explicitAutoApproveFor` only when it actually is one.
                    (gov.decision === "execute"
                      ? gov.explicitAutoApproveFor
                      : undefined) ?? DEFAULT_AUTO_APPROVE
                  ),
                  // The `governance_rules` row that decided (rung 2.8), set by
                  // the engine only when that rung is the one that executed.
                  ...(gov.decision === "execute" && gov.governanceRuleId
                    ? { governanceRuleId: gov.governanceRuleId }
                    : {}),
                  // A lab pod applied a write that would have been a proposal:
                  // the receipt says so (UI loop D1).
                  ...(gov.decision === "execute" && gov.labPod
                    ? { reason: LAB_POD_REASON }
                    : {}),
                  approvedAt: new Date().toISOString(),
                  approvedBy: "system:auto_approve",
                },
              },
              status: ProposalStatus.AUTO_APPROVED,
              createdBy: agentUserId,
              // OWNER FLOOR (0248): the human the agent acted for, never the
              // agent. `userId` here is the envelope's AccessContext user.
              subjectUserId: userId,
              ...(agentUserId ? { agentUserId } : {}),
              threadId: threadId ?? undefined,
              commandRunId: commandRunId ?? undefined,
              correlationId: correlationId ?? undefined,
              requestedEventId: requestedEventId ?? undefined,
              // Hoisted above — the SAME session a proposed write would carry.
              sessionId: governedSessionId ?? undefined,
              sourceMessageId: sourceMessageId ?? undefined,
              // Derived through the SHARED `deriveProposalProjectId` the PENDING
              // door uses, so the two doors cannot disagree about which project a
              // session's write belongs to.
              projectId: receiptProjectId ?? undefined,
              stepRunId: stepRunId ?? undefined,
              nodeId: nodeId ?? undefined,
              governanceReason: opts.governanceReason ?? undefined,
              // APP ATTRIBUTION (App Connect v1): the app whose key drove this
              // auto-approved write, read from the request's grant, so the
              // receipt reads "via <app>" beside the connecting human.
              ...(getRequestGrant()?.clientId
                ? { appId: getRequestGrant()?.clientId }
                : {}),
              // KEY ATTRIBUTION (0346): the key this request authenticated with.
              ...callingKeyAttribution(),
            })
            .returning({ id: proposals.id });
          // Thread the receipt id back so the caller can stamp it onto the
          // `.completed` event (events.proposal_id, 0231) — proving this agent
          // write WAS governed (auto-approved), not an ungoverned direct write.
          autoApprovedProposalId = receipt?.id;
          // Born decided, so its insert owes no transition: the rules that
          // listen to an approval (pod default 3) are queued here instead.
          if (receipt?.id) await queueReceiptReactions(receipt.id);
        } catch (err) {
          logger.error(
            { err, workspaceId, agentUserId, eventKey },
            "Auto-approve audit-trail row insert failed (write still granted; event spine remains the primary audit)"
          );
        }

        // HONEST DELIVERABLE SIGNAL — the AUTO-APPROVED half.
        //
        // `apply-approval.ts` stamps `expectedOutputs[].status = "done"` when a
        // PENDING session proposal is approved. Auto-approve is the OTHER
        // approval path — an explicit governance rule (or the default lane)
        // standing in for the human's click — and it minted/resolved a session
        // above (the P1 hoist) yet never stamped. So every deliverable produced
        // by an auto-approved agent write stayed `pending` forever, and since
        // auto-approve is the MAJORITY of agent write traffic, a session's
        // expected outputs were effectively never satisfiable.
        //
        // Same guard, same arguments as the pending door: session id present,
        // the proposal's OWN targetType (`subjectType` is the subject here),
        // and the receipt id as lineage — so the stamp names a real, auditable
        // row. No receipt id (the insert above failed) ⇒ no stamp: a `done`
        // whose `satisfiedByProposalId` points at nothing is exactly the
        // unfalsifiable claim this door replaced.
        //
        // Best-effort by the door's contract: a provenance stamp must never
        // fail a write that was already granted.
        if (governedSessionId && autoApprovedProposalId) {
          try {
            await satisfyExpectedOutputs({
              sessionId: governedSessionId,
              targetType: subjectType,
              proposalId: autoApprovedProposalId,
              // The claim resolved above, so a session owing TWO documents
              // stamps the one this write was for — not the first of the kind.
              expectedLabel: sessionSlotClaim,
              expectedKey: sessionSlotClaimKey,
              // The PROFILE of the entity this write produced. `subjectType` can
              // only say `entity`, while a slot is declared as `knowledge` /
              // `task` — without this a `kind: "knowledge"` slot could never be
              // satisfied by the captures that produce exactly that. Read off
              // the same gate payload rung 2.6 reads (absent → unchanged).
              //
              // DELIBERATELY NOT `readProposalEntityProfileSlug` (the approval
              // path's reader, satisfy-expected-output.ts): that one is
              // nested-first over the STORED `proposals.data` envelope, while
              // `data` here is already the INNER gate payload — so a payload
              // carrying its own `data` key would be read one level too deep.
              entityProfileSlug: subjectProfileSlug,
            });
          } catch (err) {
            logger.warn(
              { err, proposalId: autoApprovedProposalId },
              "expected-output stamp failed after an auto-approved write"
            );
          }
        }

        return {
          granted: true,
          autoApprovedProposalId,
          ...(gov.decision === "execute" &&
          gov.namesSubject &&
          gov.governanceRuleId
            ? { preApprovedByRuleId: gov.governanceRuleId }
            : {}),
        };
      }

      // gov.decision === "not-agent": the user row is not an agent (defence-in-
      // depth) — fall through to the legacy AI-source path below, then grant.
    }

    // ─────────────────────────────────────────────────────────────────────
    // LEGACY AI-SOURCE PATH — the ANONYMOUS PRINCIPAL.
    //
    // Reached when the caller signalled an AI-sourced write (`source: "ai" |
    // "intelligence"`) but NO agent user row was resolved — an unattributed
    // `service` / `user_pat` / `hub_inbound` key. `service` keys are
    // DELIBERATELY handed to third parties (`services/external-registration.ts`
    // forces `linkedUserId: null`; see the schema comment on
    // `schema/api-keys.ts`), so this is real traffic, not a vestige. And it is a
    // TIGHTENING, not a weakening: strip `source` and the same caller falls
    // through to step 6's unconditional `{ granted: true }`.
    //
    // It used to hand-mirror PART of the ladder inline (2.05 / 2.06 / 2.1 / 2.5
    // / 2.6 / 2.8 / 8) — a second, partial, hand-maintained copy of a 13-rung
    // engine, which is a fork the moment it exists. It now calls the SAME
    // engine, `decideAgentPolicy`, through `anonymousPolicyInput()` — the ONE
    // constructor, whose docblock carries the per-rung disposition (including
    // why 2.56 is deliberately deferred and why 5 has no reachable source).
    // ─────────────────────────────────────────────────────────────────────
    if (source === "ai" || source === "intelligence") {
      const eventKey = `${subjectType}.${action}`;

      // rung 2.6 inputs — both ride in the gate `data` payload (entity
      // create/update carries `profileSlug` + `properties`). Read defensively:
      // absent → the rung no-ops.
      const subjectProfileSlug =
        typeof data?.profileSlug === "string" ? data.profileSlug : undefined;
      const dataProperties = (data?.properties ?? null) as Record<
        string,
        unknown
      > | null;
      // A team pod files every observation about a member for review
      // (R4: `observationValidatedOnThisPod`, services/pod-purpose).
      const subjectUoValidated = await observationValidatedOnThisPod(
        typeof dataProperties?.uo_validated === "boolean"
          ? dataProperties.uo_validated
          : undefined
      );

      // rung 2.8 — the ONE user-editable governance store.
      // `includeAgentPrincipal: false`: there is no agent user here to attribute
      // an agent-scoped rule to, so only "any"-principal (workspace-authored)
      // rules are eligible.
      // Text tiers (b): the rule store is read on the lane the engine decides on.
      // A blocker release is judged as its session's update (`judged`).
      const lane = await resolveGovernanceLane({
        db,
        subjectType: judged.subjectType,
        action: judged.action,
        subjectDocumentId: subjectDocumentIdOf(subjectType, data),
      });
      const ruleMatch = await resolveGovernanceRule({
        db,
        workspaceId,
        subjectType: lane.subjectType,
        action: lane.action,
        includeAgentPrincipal: false,
      });

      // rung 2.55 — THE FIX. This path never resolved an acting channel at all,
      // so a write arriving from an EXTERNAL / bridge channel auto-executed.
      // Resolved server-side from the triggering message (never the request
      // body), exactly as the agent branch above does it.
      const actingChannelId =
        opts.channelId ?? (await resolveActingChannelId(sourceMessageId));
      const originTrust = await resolveOriginTrust({
        db,
        channelId: actingChannelId,
        userId,
        workspaceId,
      });

      const gov = decideAgentPolicy(
        anonymousPolicyInput({
          subjectType: judged.subjectType,
          action: judged.action,
          subjectProfileSlug,
          subjectUoValidated,
          forcePropose: effectiveForcePropose,
          criteriaChange: isAgentCriteriaChange,
          possibleDuplicate: isAgentPossibleDuplicate,
          lifecycleMove: opts.lifecycleMove,
          podAdminSchemaChange,
          agentHtmlPage,
          governanceRuleVerdict: ruleMatch?.verdict,
          governanceRuleId: ruleMatch?.ruleId,
          governanceRuleNamesWrite: ruleMatch?.namesWrite,
          originTrust,
          bodyOfHumanOwnedEntity: lane.bodyOfHumanOwnedEntity,
        })
      );

      // `deny` reaches the anonymous principal through ONE rung: a person's
      // "Never" (1.5) on an `any`-principal rule, which the store resolves for
      // it like any other `any` row. The other denying rungs (1 CBAC, 2.7
      // per-capability, 7 per-channel) need an input `anonymousPolicyInput`
      // pins to `undefined`.
      if (gov.verdict === "deny") {
        return {
          denied: true,
          reason: gov.reason,
          ...(gov.reasonCode ? { reasonCode: gov.reasonCode } : {}),
        };
      }

      // The propose-only fields, read ONCE through the discriminant so the rest
      // of this block can branch on them without re-narrowing. Both are
      // `undefined` for an `execute` verdict AND for the engine's plain
      // default-propose (rung 9) — the latter is exactly what the legacy
      // `aiAutoApprove` toggle below keys on.
      const proposeReason = gov.verdict === "propose" ? gov.reason : undefined;
      const proposeReasonCode =
        gov.verdict === "propose" ? gov.reasonCode : undefined;

      // LEGACY `aiAutoApprove` WORKSPACE TOGGLE — preserved, and now strictly
      // NARROWER. This deprecated boolean used to grant any action the
      // hand-mirrored whitelist did not cover, overriding even a
      // `governance_rules` row that said "propose". It is now honoured ONLY for
      // the engine's PLAIN DEFAULT propose (rung 9 — the one propose verdict
      // that carries no `reasonCode`), so every NAMED rung beats it. Deleting it
      // outright would be a silent tightening on pods that set it; narrowing it
      // is the honest middle.
      let autoExecute = gov.verdict === "execute";
      if (!autoExecute && proposeReasonCode === undefined) {
        const [ws] = workspaceId
          ? await db
              .select({ settings: workspaces.settings })
              .from(workspaces)
              .where(eq(workspaces.id, workspaceId))
              .limit(1)
          : [undefined];
        const settings = ws?.settings as WorkspaceSettings | undefined;
        autoExecute = Boolean(
          settings?.aiGovernance?.autoApprove ??
          (settings as Record<string, unknown> | undefined)?.aiAutoApprove ??
          false
        );
      }

      // Setting a person's do-not-contact flag only restricts: it executes.
      if (!autoExecute && isDoNotContactSetEscape(opts)) autoExecute = true;

      if (autoExecute) {
        // DRY RUN: the verdict is "execute"; skip the receipt INSERT (the only
        // side effect on this branch) and report it.
        if (dryRun) return { granted: true };

        // A session update the door marked as bookkeeping: its receipt is an
        // event on the session's spine, not a proposals row (0.7). There is
        // no agent row to prove ownership from; the key's own session floor
        // already ran at the door, and the event is marked AI-sourced.
        if (
          opts.sessionReceipt === "activity" &&
          isSessionUpdateReceipt(subjectType, action) &&
          typeof data?.id === "string"
        ) {
          await recordSessionBookkeepingReceipt({
            sessionId: data.id,
            userId,
            agentUserId: null,
            workspaceId: filedWorkspaceId,
            data,
            autoApproved: {
              principal: "anonymous",
              matchedPattern: findMatchingPattern(
                // The key the ladder judged (a release: its session's update).
                `${judged.subjectType}.${judged.action}`,
                DEFAULT_AUTO_APPROVE
              ),
              ...(gov.verdict === "execute" && gov.governanceRuleId
                ? { governanceRuleId: gov.governanceRuleId }
                : {}),
              approvedBy: "system:auto_approve",
            },
          });
          return { granted: true };
        }

        // COUNTABILITY — the anonymous auto-execute used to be a bare
        // `return { granted: true }`: no proposal row, no session, no
        // attribution of any kind. Across every documented system (GCP Workload
        // Identity, AWS Roles Anywhere, Kubernetes, even Wikipedia's IP edits) a
        // mutation never gets ZERO attribution: it is either refused, or an
        // attribution SUBSTITUTE is mandatorily captured. This receipt is that
        // substitute — the same AUTO_APPROVED row the agent path mints, marked
        // so the two can never be confused.
        //
        // Best-effort by the door's contract, exactly like the agent path's: an
        // audit-write failure NEVER fails a write that was already granted, and
        // is logged loudly rather than swallowed. The PRIMARY durable audit
        // remains the event spine.
        let autoApprovedProposalId: string | undefined;
        // Only `proposals.reopen` stamps a keep.
        const { [PROPOSAL_KEPT_KEY]: _callerKeep, ...filedData } = data ?? {};
        const receiptProjectId = await deriveProposalProjectId(
          {
            projectId,
            sessionId: sessionId ?? null,
            sessionSource,
            threadId,
          },
          db
        );
        try {
          const [receipt] = await db
            .insert(proposals)
            .values({
              workspaceId: filedWorkspaceId ?? null,
              targetType: subjectType,
              targetId: String(data?.id ?? randomUUID()),
              proposalType: eventKey,
              data: {
                ...filedData,
                ...(correlationId ? { correlationId } : {}),
                ...(requestedEventId ? { requestedEventId } : {}),
                ...(opts.reasoning ? { reasoning: opts.reasoning } : {}),
                _autoApprove: {
                  // THE ANONYMOUS MARKER. The agent path never sets
                  // `principal`, so `principal === "anonymous"` is a POSITIVE,
                  // greppable discriminator — stronger than inferring it from a
                  // null `agentUserId`, which is null on plenty of other rows.
                  principal: "anonymous",
                  // Present only when rung 8 matched; absent when the legacy
                  // `aiAutoApprove` toggle is what granted the write.
                  matchedPattern: findMatchingPattern(
                    // The key the ladder judged (a release: its session's
                    // update), as the agent path's receipt names it.
                    `${judged.subjectType}.${judged.action}`,
                    DEFAULT_AUTO_APPROVE
                  ),
                  // Rung 2.8's rule, when it (not rung 8 / the toggle) decided.
                  ...(gov.verdict === "execute" && gov.governanceRuleId
                    ? { governanceRuleId: gov.governanceRuleId }
                    : {}),
                  approvedAt: new Date().toISOString(),
                  approvedBy: "system:auto_approve",
                },
              },
              status: ProposalStatus.AUTO_APPROVED,
              // No agent user row exists; the authenticated bearer is the only
              // principal there is. `agentUserId` stays NULL on purpose — this
              // receipt must never be counted as AGENT conduct by the trust
              // scorecard, which floors on `createdBy`/`agentUserId`.
              createdBy: userId,
              // OWNER FLOOR (0248): the authenticated bearer IS the subject on
              // this path — there is no agent to distinguish from.
              subjectUserId: userId,
              threadId: threadId ?? undefined,
              commandRunId: commandRunId ?? undefined,
              correlationId: correlationId ?? undefined,
              requestedEventId: requestedEventId ?? undefined,
              // The caller's session if it carried one. NOT minted here: the
              // session resolver keys on an agent id, which does not exist.
              sessionId: sessionId ?? undefined,
              sourceMessageId: sourceMessageId ?? undefined,
              projectId: receiptProjectId ?? undefined,
              stepRunId: stepRunId ?? undefined,
              nodeId: nodeId ?? undefined,
              governanceReason: opts.governanceReason ?? undefined,
              // APP ATTRIBUTION (App Connect v1): the app whose key drove this
              // auto-approved write, read from the request's grant, so the
              // receipt reads "via <app>" beside the connecting human.
              ...(getRequestGrant()?.clientId
                ? { appId: getRequestGrant()?.clientId }
                : {}),
              // KEY ATTRIBUTION (0346): the key this request authenticated with.
              ...callingKeyAttribution(),
            })
            .returning({ id: proposals.id });
          autoApprovedProposalId = receipt?.id;
          // Born decided: the rules that listen to an approval are queued here.
          if (receipt?.id) await queueReceiptReactions(receipt.id);
        } catch (err) {
          logger.error(
            { err, workspaceId, userId, eventKey },
            "Anonymous-principal auto-approve audit-trail row insert failed (write still granted; event spine remains the primary audit)"
          );
        }

        return { granted: true, autoApprovedProposalId };
      }

      // Mirror the agent-path lifecycle complete escape for an AI/intelligence
      // source without an agent user row (e.g. session-recap). Same flag + close
      // pattern; still honors deny (already returned) and explicit
      // opts.forcePropose.
      if (
        opts.ignoreSessionForcePropose === true &&
        opts.forcePropose !== true &&
        isFocusSessionLifecycleClose(subjectType, action, data)
      ) {
        return { granted: true };
      }
      if (dryRun) return DRY_RUN_PROPOSE;
      return createProposal({
        createdBy: opts.machineAuthor,
        envelope: writeEnvelope,
        workspaceId: filedWorkspaceId,
        subjectType,
        action,
        data,
        duplicateCheck: opts.duplicateCheck,
        requiredLinks: opts.requiredLinks,
        // The caller's reasoning; the engine's per-rung sentence + its
        // structured reasonCode ride beside it — parity with the agent path.
        // Both are undefined for the plain default-propose case.
        reasoning: opts.reasoning,
        policyReason: proposeReason,
        // Parity with the agent path: the anonymous principal's proposal claims
        // the same slot when its own name names one.
        expectedLabel: sessionSlotClaim,
        expectedKey: sessionSlotClaimKey,
        governanceReason:
          proposeReasonCode ?? opts.governanceReason ?? undefined,
      });
    }

    // 4d's floor when neither AI branch above decided it (an `agentUserId` that
    // is not an agent row, with no AI `source`): nothing here can land it.
    if (podAdminSchemaChange) {
      return { denied: true, reason: POD_ADMIN_SCHEMA_DENY_REASON };
    }
  } catch (error) {
    logger.error({ err: error }, "Permission check error");
    return { denied: true, reason: "Permission check error" };
  }

  // 6. Permission granted
  return { granted: true };
}

/**
 * The singular form of a subject type, as `buildProposalSummary` expects it.
 *
 * THREE producers derive the same sentence — the provenance hoist, the
 * pending-row session mint, and `createProposal`'s own `summary` — and a
 * hand-repeated `endsWith("s")` in each is how the receipt title and the stored
 * summary would drift apart on a plural subject (`workspaces`, `apiKeys`).
 *
 * The two session mints call this. `createProposal` deliberately keeps the strip
 * INLINE: `severed-approval-doors.test.ts` (5) source-scans for that exact
 * literal to prove the gate's plural subject still lands on the executor's
 * singular key, and routing it through here would blind that guard. The two
 * spellings are held identical by `permission-check.renderer-summary.test.ts`,
 * which drives a plural subject through both paths and asserts one answer.
 */
function singularSubjectType(subjectType: string): string {
  return subjectType.endsWith("s") ? subjectType.slice(0, -1) : subjectType;
}

/**
 * The cell a `renderer.set` payload actually binds, as a human word.
 *
 * `ref.cellKey` is NOT always the cell: `buildCellRendererRef`
 * (`services/renderers/renderer-target-checks.ts`) wraps an iframe/native cell by rewriting
 * `cellKey` to the shared host `"iframe-widget"` and moving the real typeKey
 * into `props.typeKey`. Reading `cellKey` alone would print the same word
 * ("Iframe widget") for every iframe cell ever proposed.
 *
 * The `generated:` namespace `defineCell` mints is stripped before humanizing —
 * `humanizeToken` splits on `.`, not `:`, so it would otherwise leak the raw
 * prefix ("Generated:task detail card").
 */
function resolveRendererCellName(data: Record<string, unknown>): string | null {
  const ref = data.ref as
    { cellKey?: unknown; props?: Record<string, unknown> } | undefined;
  let key = typeof ref?.cellKey === "string" ? ref.cellKey : undefined;
  if (key === "iframe-widget" && typeof ref?.props?.typeKey === "string") {
    key = ref.props.typeKey;
  }
  if (!key && typeof data.cellKey === "string") key = data.cellKey;
  if (!key) return null;
  const bare = key.includes(":") ? key.slice(key.lastIndexOf(":") + 1) : key;
  return humanizeToken(bare) || key;
}

/**
 * The one sentence for a `renderer.set` proposal, or `null` when the payload is
 * not one this can read (the `capability/renderer.set` variant carries
 * `{capabilityId, scope, pages}` — no cell, no slot — and must keep the generic
 * composition rather than be described in words that do not apply to it).
 */
function buildRendererSetSummary(data: Record<string, unknown>): string | null {
  const cellName = resolveRendererCellName(data);
  if (!cellName) return null;
  const verb = resolveActionLabel("renderer.set", "imperative");
  const scope = typeof data.scope === "string" ? data.scope : null;
  const scopeSuffix = scope ? ` (${humanizeToken(scope).toLowerCase()})` : "";

  // Kind-level (the `profile` subject): slot + profileSlug are both present.
  if (typeof data.slot === "string" && typeof data.profileSlug === "string") {
    const noun = resolveRecordKind(data.profileSlug);
    const slotWord = humanizeToken(data.slot).toLowerCase();
    // The per-object exception binds the renderer for ONE entity, not for the
    // kind. Saying "the Task detail renderer" there would tell the reviewer
    // every Task changes, which is the opposite of what approving it does.
    return typeof data.subjectId === "string" && data.subjectId
      ? `${verb} the ${slotWord} renderer for one ${noun} to "${cellName}"${scopeSuffix}`
      : `${verb} the ${noun} ${slotWord} renderer to "${cellName}"${scopeSuffix}`;
  }

  // Per-ENTITY (the `entity` subject, `routers/entities/mutate.ts`): no slot and
  // no scope — an entity binding is always that entity's detail renderer.
  if (typeof data.entityId === "string") {
    const subject =
      typeof data.entityTitle === "string" && data.entityTitle.trim()
        ? `"${data.entityTitle.trim()}"`
        : typeof data.profileSlug === "string"
          ? `one ${resolveRecordKind(data.profileSlug)}`
          : "one object";
    return `${verb} the detail renderer for ${subject} to "${cellName}"`;
  }

  return null;
}

/** A display name off the payload, decoded, or null. */
function payloadName(value: unknown): string | null {
  return typeof value === "string" && value.trim()
    ? decodeHtmlEntities(value.trim())
    : null;
}

/**
 * "Space "Operations"" — or "another space" when the destination's name was
 * not resolved (not visible to the proposer, or the lookup failed). Never the
 * raw id: an id tells a reviewer nothing, and a name the proposer cannot see
 * must not leak through a title it can read back.
 */
function spacePhrase(name: unknown): string {
  const noun = resolveObjectNoun("workspace");
  const resolved = payloadName(name);
  return resolved ? `${noun} "${resolved}"` : `another ${noun.toLowerCase()}`;
}

/**
 * The sentence for a governed space operation, or `null` when this is not one.
 * Every WORD goes through the vocabulary door (`buildObjectActionTitle`,
 * `resolveActionLabel`, `resolveObjectNoun`); the space names come from
 * `resolveSpaceOpNames` (floored to the proposer's visibility).
 */
function buildSpaceOpSummary(
  subjectType: string,
  action: string,
  data: Record<string, unknown>
): string | null {
  // ONE rule for "is this a space op" — shared with the review-card presenter
  // (`@synap-core/types/workspaces`, FX-F3).
  const op = classifySpaceOperation(subjectType, action, data);
  if (op === null) return null;
  // profiles.grantAccess → "Share Kind "Client" with Space "Operations"".
  if (op === "share") {
    const head = buildObjectActionTitle({
      action,
      objectKind: "kind",
      objectName:
        payloadName(data.displayName) ?? payloadName(data.slug) ?? undefined,
    });
    return `${head} with ${spacePhrase(data.targetWorkspaceName)}`;
  }
  // entities.moveToWorkspace files `entity/update {id, toWorkspaceId}` →
  // "Move "Foo" to Space "CRM"".
  if (op === "move") {
    const head = buildObjectActionTitle({
      action: "move",
      objectKind:
        typeof data.profileSlug === "string" && data.profileSlug
          ? data.profileSlug
          : "entity",
      objectName:
        payloadName(data.targetName) ?? payloadName(data.title) ?? undefined,
    });
    return `${head} to ${spacePhrase(data.toWorkspaceName)}`;
  }
  // workspaces.archive → "Archive Space "Radar": pauses 1 rule". The reviewer
  // must learn the consequence the direct path's confirm states (UX1 MUST 7.1):
  // archiving pauses the space's active rules. `rulesAffected` is counted
  // server-side at proposal time (`resolveSpaceOpNames`, the SAME predicate the
  // write uses); when that count is missing the sentence still says rules
  // pause, never a guessed number. Zero ⇒ nothing pauses ⇒ nothing to say.
  if (op === "archive" || op === "restore") {
    const head = buildObjectActionTitle({
      action,
      objectKind: "workspace",
      objectName:
        payloadName(data.targetName) ?? payloadName(data.name) ?? undefined,
    });
    const n =
      typeof data.rulesAffected === "number" &&
      Number.isInteger(data.rulesAffected) &&
      data.rulesAffected >= 0
        ? data.rulesAffected
        : null;
    if (n === 0) return head;
    const rules = (count: number) =>
      (count === 1
        ? resolveObjectNoun("automation")
        : resolveObjectNounPlural("automation")
      ).toLowerCase();
    if (action === "archive") {
      return n === null
        ? `${head}: its active ${rules(2)} pause`
        : `${head}: pauses ${n} ${rules(n)}`;
    }
    return n === null
      ? `${head}: ${rules(2)} it paused stay paused`
      : `${head}: ${n} paused ${rules(n)} stay${n === 1 ? "s" : ""} paused`;
  }
  // workspaces.update with only a name → "Rename Space "Old" to "New"".
  if (op === "rename") {
    const head = buildObjectActionTitle({
      action: "rename",
      objectKind: "workspace",
      objectName: payloadName(data.previousName) ?? undefined,
    });
    return `${head} to "${payloadName(data.name)}"`;
  }
  return null;
}

/**
 * The space NAMES a governed space-op title needs, resolved server-side and
 * FLOORED to what the proposer can already see (`userVisibleWhere`) — the same
 * floor the display oracle applies, so a title the proposer reads back can
 * never name a space it could not otherwise read (the `/links` name-oracle
 * defect, `display.name-floor.pglite.test.ts`). Feeds the SUMMARY only, beside
 * `targetName`; the stored `data` the executor replays is untouched.
 *
 * `{}` for every other proposal, without a query. A failed lookup leaves the
 * name out — the title then says "another space", which is true — and is
 * logged, never swallowed silently.
 */
export async function resolveSpaceOpNames(
  subjectType: string,
  action: string,
  targetId: string,
  data: Record<string, unknown>,
  userId: string
): Promise<{
  targetWorkspaceName?: string;
  toWorkspaceName?: string;
  previousName?: string;
  /** workspace archive/restore: rules the op pauses / leaves paused. */
  rulesAffected?: number;
}> {
  // workspace archive/restore → count the rules it touches, for the summary
  // ONLY (never written into the replayed `data`). Floored like the names: a
  // space the proposer cannot see yields no count (the title then says rules
  // pause, which is true). A failed count is logged, never guessed.
  const op = classifySpaceOperation(subjectType, action, data);
  if ((op === "archive" || op === "restore") && isLikelyUUID(targetId)) {
    try {
      // DYNAMIC for the same reason as below (total `vi.mock` suites).
      const { userVisibleWhere } = await import("@synap/database");
      const { countArchiveRules } = await import("./workspace-archive.js");
      const [visible] = await db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(
          and(
            eq(workspaces.id, targetId),
            userVisibleWhere(workspaces.id, userId)
          )
        )
        .limit(1);
      if (!visible) return {};
      return {
        rulesAffected: await countArchiveRules(db, {
          workspaceId: targetId,
          archive: action === "archive",
        }),
      };
    } catch (err) {
      logger.warn(
        { err, subjectType, action },
        "Space-op title: could not count the rules an archive touches (title says rules pause)"
      );
      return {};
    }
  }

  const wanted: Array<
    [
      key: "targetWorkspaceName" | "toWorkspaceName" | "previousName",
      id: unknown,
    ]
  > = [];
  if (op === "share") {
    wanted.push(["targetWorkspaceName", data.targetWorkspaceId]);
  } else if (op === "move") {
    wanted.push(["toWorkspaceName", data.toWorkspaceId]);
  } else if (op === "rename") {
    wanted.push(["previousName", targetId]);
  }
  const lookups = wanted.filter(
    (w): w is [(typeof w)[0], string] =>
      typeof w[1] === "string" && isLikelyUUID(w[1])
  );
  if (lookups.length === 0) return {};
  try {
    // DYNAMIC, like `ai-feedback-events` below: this module's suites replace
    // `@synap/database` with a TOTAL `vi.mock`, and a static import of a new
    // export would kill every one of them at load time.
    const { userVisibleWhere } = await import("@synap/database");
    const out: Record<string, string> = {};
    for (const [key, id] of lookups) {
      const [row] = await db
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(
          and(eq(workspaces.id, id), userVisibleWhere(workspaces.id, userId))
        )
        .limit(1);
      if (row?.name) out[key] = row.name;
    }
    return out;
  } catch (err) {
    logger.warn(
      { err, subjectType, action },
      "Space-op title: could not resolve space names (title says 'another space')"
    );
    return {};
  }
}

/**
 * The name a focus-session proposal title gives the session it acts on: the
 * display-only `sessionName` the proposing door resolved with
 * `resolveSessionTitle` (`session-update-goal.ts`), else `targetName` (the
 * title door at filing, `resolveProposalTargetName`), else the payload's goal
 * through the same resolver — rows filed before `sessionName` existed.
 */
function sessionLabelOf(data: Record<string, unknown>): string | null {
  return (
    payloadName(data.sessionName) ??
    payloadName(data.targetName) ??
    (resolveSessionTitle({
      goal: typeof data.goal === "string" ? data.goal : null,
    }) ||
      null)
  );
}

/**
 * The title of a session FILING: one lead sentence for the first place it
 * changes, then a clause for each other one, in a fixed order — track step
 * (checked first: a filing that also sets the project names the project as a
 * consequence of the track), project, space. Names are the display-only fields
 * the filing door carries; a stage with no name humanizes through the
 * vocabulary, never leaks as a key.
 */
function sessionFilingSummary(data: Record<string, unknown>): string {
  const name = sessionLabelOf(data);
  const sessionNoun = resolveObjectNoun("session").toLowerCase();
  const parts: Array<{ lead: string; tail: string }> = [];
  const trackProject = payloadName(data.trackProjectName);
  if ("trackId" in data) {
    const what = name ? `"${name}"` : sessionNoun;
    if (data.trackId === null) {
      parts.push({
        lead: `Unfile ${what} from its track`,
        tail: "unfile it from its track",
      });
    } else {
      const track =
        payloadName(data.trackName) ??
        `a ${resolveObjectNoun("track").toLowerCase()}`;
      const step =
        payloadName(data.stageName) ??
        (typeof data.trackStage === "string" && data.trackStage
          ? humanizeToken(data.trackStage)
          : null);
      const where = `${track}${step ? ` · ${step}` : ""}${
        trackProject ? ` (and into project "${trackProject}")` : ""
      }`;
      parts.push({
        lead: `File ${what} into ${where}`,
        tail: `file it into ${where}`,
      });
    }
  }
  if ("projectId" in data && !trackProject) {
    const what = name ? `${sessionNoun} "${name}"` : sessionNoun;
    const project = payloadName(data.projectName);
    if (data.projectId === null) {
      parts.push({
        lead: `Unfile ${what}`,
        tail: "take it out of its project",
      });
    } else {
      const where = project ? ` into "${project}"` : " into a project";
      parts.push({ lead: `File ${what}${where}`, tail: `file it${where}` });
    }
  }
  if ("workspaceId" in data) {
    if (data.workspaceId === null) {
      const what = name ? `${sessionNoun} "${name}"` : sessionNoun;
      parts.push({ lead: `Make ${what} personal`, tail: "make it personal" });
    } else {
      const head = buildObjectActionTitle({
        action: "move",
        objectKind: "focus_session",
        objectName: name ?? undefined,
      });
      const space = spacePhrase(data.workspaceName);
      parts.push({ lead: `${head} to ${space}`, tail: `move it to ${space}` });
    }
  }
  const [first, ...rest] = parts;
  if (!first) {
    return buildObjectActionTitle({
      action: "update",
      objectKind: "focus_session",
      objectName: name ?? undefined,
    });
  }
  return [first.lead, ...rest.map((p) => p.tail)].join(" and ");
}

/** ` (also deletes 3 integrations and 2 skills)` for an uninstall; "" when none go with it. */
function goesWithClause(data: Record<string, unknown>): string {
  const count = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  const parts = [
    [count(data.toolsRemoved), resolveToolKindLabel("tool").toLowerCase()],
    [count(data.skillsRemoved), resolveToolKindLabel("skill").toLowerCase()],
  ]
    .filter(([n]) => n)
    .map(([n, noun]) => `${n} ${noun}${n === 1 ? "" : "s"}`);
  return parts.length ? ` (also deletes ${parts.join(" and ")})` : "";
}

/**
 * " as <label>" for a proposal whose hand names a role (`handedRole`, the
 * hand-role door's `{slug, label}`); "" when it names none.
 */
function handedRoleClause(data: Record<string, unknown>): string {
  const role = data.handedRole;
  if (!role || typeof role !== "object") return "";
  const { label, slug } = role as Record<string, unknown>;
  const name =
    typeof label === "string" && label.trim()
      ? label.trim()
      : typeof slug === "string" && slug.trim()
        ? slug.trim()
        : null;
  return name ? ` as ${name}` : "";
}

const isToolCredentialAction = (action: string): boolean =>
  action === "bindCredential" || action === "unbindCredential";

/**
 * `Attach secret "Stripe key" to tool "Stripe" for "Acme"`, and the detach
 * from every tool it is on. A name that was not looked up reads "a secret" or
 * "a tool", never an id.
 */
function toolCredentialSummary(
  action: string,
  data: Record<string, unknown>
): string {
  const attaches = action === "bindCredential";
  const secretNoun = resolveObjectNoun("secret").toLowerCase();
  const toolNoun = resolveObjectNoun("tool").toLowerCase();
  const credential = payloadName(data.credentialName);
  const tools = (Array.isArray(data.toolNames) ? data.toolNames : [])
    .map(payloadName)
    .filter((name): name is string => !!name);
  const principal = payloadName(data.principalName);
  const what = credential ? `${secretNoun} "${credential}"` : `a ${secretNoun}`;
  const where =
    tools.length === 0
      ? `a ${toolNoun}`
      : `${toolNoun}${tools.length > 1 ? "s" : ""} ${tools
          .map((name) => `"${name}"`)
          .join(", ")}`;
  const forWhom = principal ? ` for "${principal}"` : "";
  return `${resolveActionLabel(attaches ? "attach" : "detach")} ${what} ${
    attaches ? "to" : "from"
  } ${where}${forWhom}`;
}

/**
 * Build a short human-readable summary of what's being proposed.
 * Example: `Create task "Design new onboarding flow"`
 *          `Delete entity ent_abc`
 *          `Update view "Active Tasks"`
 */
export function buildProposalSummary(
  subjectType: string,
  action: string,
  data: Record<string, unknown>
): string {
  if (subjectType === "tool" && isToolCredentialAction(action)) {
    return toolCredentialSummary(action, data);
  }
  // An AI's request to delete for good (`entity/purge`, founder decision 3):
  // the words say it is final, never the door's bare "Purge".
  if (subjectType === "entity" && action === "purge") {
    const name = payloadName(data.title);
    return name ? `Delete "${name}" for good` : "Delete a record for good";
  }
  // An AI's uninstall of a capability names what goes with it: "Delete Tool
  // "Foo" (also deletes 3 integrations and 2 skills)".
  if (subjectType === "capability" && action === "delete") {
    const head = buildObjectActionTitle({
      action: "delete",
      objectKind: "capability",
      objectName: payloadName(data.name) ?? undefined,
    });
    return head + goesWithClause(data);
  }
  // A capability asked for one of the person's computers: "Add ffmpeg and
  // install it on Mac", never the door's "Request Installation". Stored, so
  // activity, session titles and notifications read the same words as the
  // card (`installation-title.ts`).
  if (subjectType === "installation" && action === "request") {
    const title = installationTitleOf(data);
    if (title) return title;
  }
  // A slug-idempotent define that CHANGES an existing kind/role's name,
  // description, icon or default values — "Update Role "X": description",
  // never the generic "Create Kind" of the define door it rides.
  if (subjectType === "profile" && data.updateExistingProfile === true) {
    return buildDescriptiveProfileUpdateSummary(data);
  }
  // An extension's switch (`workspaces.setExtension`): it names the extension
  // AND the space, never `Update Space "grants"` (the slug read as the space).
  if (
    subjectType === "workspace" &&
    action === "update" &&
    data.operation === "set_extension"
  ) {
    const name = payloadName(data.extensionName) ?? payloadName(data.slug);
    const space = payloadName(data.spaceName);
    return `Switch ${name ? `"${name}"` : "an extension"} ${data.on === true ? "on" : "off"}${space ? ` in ${space}` : ""}`;
  }
  // A template apply onto the space that already holds the template (Hub
  // `/packages/apply`, `operation: "template_update"`) — "Update Space
  // "Builder" to the latest template", naming the REAL space, never the
  // "Create Space "<template name>"" its create-shaped payload used to read as.
  if (
    subjectType === "workspace" &&
    action === "update" &&
    data.operation === "template_update"
  ) {
    const head = buildObjectActionTitle({
      action,
      objectKind: "workspace",
      objectName:
        payloadName(data.targetName) ?? payloadName(data.name) ?? undefined,
    });
    return `${head} to the latest ${resolvePackageNoun(
      packageObjectCount(data.contents)
    ).toLowerCase()}`;
  }
  // A fresh template install (Hub `/packages/apply`): "Add pack "Content OS""
  // or "Add template "…"", the noun derived from what it holds, never the
  // "Create Space" its gate subject reads as (founder, 2026-11-05).
  if (
    subjectType === "workspace" &&
    action === "create" &&
    data.source === "packages.apply" &&
    data.contents
  ) {
    const noun = resolvePackageNoun(
      packageObjectCount(data.contents)
    ).toLowerCase();
    const name = payloadName(data.name);
    return name ? `Add ${noun} "${name}"` : `Add a ${noun}`;
  }
  // A surface create or attach: the door wrote its own sentence in `title`
  // (`Create Document "X"`, naming what the reviewer gets: a document, a
  // view), never wrapped in the plumbing word "Surface" (founder, 29 Nov 2026).
  if (subjectType === "surface") {
    const sentence = payloadName(data.title);
    if (sentence) return sentence;
  }
  // An agent's Library organisation (`library/organize`): the door wrote the
  // one-line summary from the ops and the names it resolved.
  if (
    subjectType === "library" &&
    action === "organize" &&
    typeof data.summary === "string" &&
    data.summary.trim()
  ) {
    return `${buildObjectActionTitle({ action, objectKind: "library" })}: ${data.summary.trim()}`;
  }
  // N fields added to an EXISTING kind in one proposal (hub
  // `createPropertyDefs`, ticket a375443d): the sentence names the kind and
  // the fields, never "Create Field" for one of them.
  if (
    subjectType === "property_def" &&
    action === "create" &&
    Array.isArray(data.kindFields)
  ) {
    const kindName = payloadName(data.targetName);
    const n = data.kindFields.length;
    return `Add ${n} field${n === 1 ? "" : "s"} to ${kindName ? `"${kindName}"` : "a kind"}:${fieldSlugList(data.kindFields)}`;
  }
  // focus_session lifecycle close — human-readable "Complete session …"
  if (
    subjectType === "focus_session" &&
    action === "update" &&
    data.status === "closed"
  ) {
    const name = sessionLabelOf(data);
    const noun = resolveObjectNoun("session").toLowerCase();
    return name ? `Complete ${noun} "${name}"` : `Complete ${noun}`;
  }
  // focus_session HAND-OFF — an agent putting another agent on the roster
  // (`services/focus-sessions/agent-hand-off.ts`). Names who gets the work.
  // Its other half, `remove_agent` (`gateAgentRemoval`), names who is taken
  // off; an `assign_agent` filed before that door existed carries
  // `removeAgentId` and reads the same.
  if (
    subjectType === "focus_session" &&
    (action === "assign_agent" || action === "remove_agent")
  ) {
    const name = sessionLabelOf(data);
    const agent =
      typeof data.agentName === "string" && data.agentName.trim()
        ? data.agentName
        : "another agent";
    const noun = resolveObjectNoun("session").toLowerCase();
    // A REASSIGN (plan 50e1ee8e W2): one hand-off carrying both halves.
    const reassign =
      action === "assign_agent" &&
      typeof data.removeAgentId === "string" &&
      typeof data.addAgentId === "string";
    if (
      !reassign &&
      (action === "remove_agent" || typeof data.removeAgentId === "string")
    ) {
      return name
        ? `Take ${agent} off ${noun} "${name}"`
        : `Take ${agent} off a ${noun}`;
    }
    if (reassign) {
      const replaced =
        typeof data.removedAgentName === "string" &&
        data.removedAgentName.trim()
          ? data.removedAgentName
          : "another agent";
      const asRole = handedRoleClause(data);
      return name
        ? `Hand ${noun} "${name}" to ${agent}${asRole} in place of ${replaced}`
        : `Hand a ${noun} to ${agent}${asRole} in place of ${replaced}`;
    }
    // The role it wears for this work travels with the hand (`handedRole`).
    const as = handedRoleClause(data);
    return name
      ? `Hand ${noun} "${name}" to ${agent}${as}`
      : `Hand a ${noun} to ${agent}${as}`;
  }
  // WHO IS ON A GOAL (W3) — the goal hand-off (`track/assign_agent`) and an
  // agent's participant change under `track/update`: names the goal, who, and
  // what changes for them.
  const participantSentence = buildTrackParticipantSummary(
    subjectType,
    action,
    data
  );
  if (participantSentence) return participantSentence;
  // focus_session FILING — where a session belongs (its track step, its
  // project, its space) is the person's call, so the title says it is a move
  // and names EVERY place it changes, never the generic "Update session"
  // (review-theatre: approving what you cannot read). An agent's filing is its
  // own proposal carrying only these fields (`session-filing-gate.ts`).
  if (
    subjectType === "focus_session" &&
    action === "update" &&
    ("trackId" in data || "projectId" in data || "workspaceId" in data)
  ) {
    return sessionFilingSummary(data);
  }
  // focus_session create — "Start session …" when a goal is present
  if (subjectType === "focus_session" && action === "create") {
    const goal =
      (typeof data.goal === "string" && data.goal.trim()
        ? data.goal
        : undefined) ??
      (typeof data.targetName === "string" && data.targetName.trim()
        ? data.targetName
        : undefined);
    if (goal) {
      // A start that hands its agents a role says it (`handedRole`).
      const as = handedRoleClause(data);
      return `Start ${resolveObjectNoun("session").toLowerCase()} "${goal}"${
        as ? `, its agents handed${as}` : ""
      }`;
    }
  }

  // `settings.update` — a gov-config settings change. The store + op + a
  // one-line spec make the title readable ("Update governance ceiling",
  // "Revoke governance rule", "Update guideline") instead of the bare
  // "Update setting" the generic fallback would render — review-theatre
  // (approving what you cannot read) is the failure this avoids. Keyed on the
  // payload's `store` (the settings door's discriminator), not the singularised
  // subjectType, so it survives the "settings"→"setting" singularisation.
  if (
    typeof data.store === "string" &&
    (data.store === "governance_ceilings" ||
      data.store === "governance_rules" ||
      data.store === "config_settings")
  ) {
    const op = data.op === "revoke" ? "Revoke" : "Update";
    const storeNoun =
      data.store === "governance_ceilings"
        ? "governance ceiling"
        : data.store === "governance_rules"
          ? "governance rule"
          : "guideline";
    const axis =
      data.store === "governance_ceilings" && typeof data.axis === "string"
        ? ` (${data.axis})`
        : "";
    return `${op} ${storeNoun}${axis}`;
  }

  // A RULE is identified by the sentence the user actually said — its `intent`.
  // Without this it falls through to the generic branch, which finds no
  // targetName/title/name/goal/slug on a rule payload and renders a bare
  // "Create rule": a reviewer would see that a rule is proposed but not WHICH
  // rule, which is the review-theatre failure this repo has already logged
  // (approving what you cannot read). Truncated because a rule is prose, not a
  // label, and this string sits in a queue row.
  if (subjectType === "rule" && typeof data.intent === "string") {
    const intent = data.intent.trim();
    if (intent) {
      const shown = intent.length > 80 ? `${intent.slice(0, 79)}…` : intent;
      const verb = action === "create" ? "Add" : "Update";
      return `${verb} rule "${shown}"`;
    }
  }

  // ── `renderer.set` — the action whose meaning is not (verb, noun) ────────
  //
  // Every OTHER action's meaning fits "<verb> <noun>": what happens, to what
  // kind. `renderer.set`'s does not — it lives entirely in `slot`, `scope` and
  // `ref`, none of which the generic composition can reach. So it composed
  // "Set Task": three correct resolver outputs, and a sentence that tells a
  // reviewer nothing about what approving it changes. That sentence was the
  // whole of the reported proposal's detail title, pack row and receipt.
  //
  // Every user-facing WORD here still resolves through the ONE vocabulary door
  // (`resolveActionLabel` for the verb, `resolveObjectNoun` for the kind,
  // `humanizeToken` for the slot and the cell key), so this is a COMPOSITION,
  // not a second label table — see `.claude/rules/vocabulary.md`.
  //
  // Deliberately NOT `buildObjectActionTitle`: its shape is
  // `<verb> <noun> "<name>"` where the quoted name is the OBJECT's own name.
  // Here the quoted thing is the CELL being bound and the object is the
  // profile, so feeding the cell name in as `objectName` would assert the cell
  // is what the profile is called.
  if (action === "renderer.set") {
    const rendererSentence = buildRendererSetSummary(data);
    if (rendererSentence) return rendererSentence;
  }

  // ── Governed SPACE operations (R8a doors, P1 titles) ─────────────────────
  // A share or a move names TWO things — the object and the space it goes to —
  // which "<verb> <noun> "<name>"" cannot carry; the generic composition read
  // "Grant access Profile "Task"" and "Update "Foo"" (the destination was only a
  // raw id in the body). Archive/restore add the rules they pause.
  const spaceSentence = buildSpaceOpSummary(subjectType, action, data);
  if (spaceSentence) return spaceSentence;

  // TRACK START carrying a space grant (decision 2a) — the consent, stated.
  const trackStartSentence = buildTrackStartSummary(subjectType, action, data);
  if (trackStartSentence) return trackStartSentence;

  // PROJECT FILING (file / un-file existing records) names a count, a kind
  // and a project — see `services/projects/project-filing-summary.ts`.
  const filingSentence = buildProjectFilingSummary(subjectType, action, data);
  if (filingSentence) return filingSentence;

  // Vocabulary SSOT — NOT a call-site capitalisation (`.claude/rules/vocabulary.md`
  // forbids `charAt(0).toUpperCase()` on a domain token by name), and NOT the
  // raw `subjectType` interpolated into prose either (a reviewer would see
  // `Update focus_session "…"` — a DB token, not a word). `buildObjectActionTitle`
  // is the ONE door that composes "<verb> <noun> "<name>"". A proposal is
  // PENDING here — the title says what approving it WILL do — so the mood is
  // imperative, matching the special cases above ("Start session", "Add rule").
  //
  // `entity` is the generic base kind (see `buildObjectActionTitle`'s own
  // suppression of it): when the payload carries a concrete `profileSlug`
  // ("task", "person", …) that is the true kind of the thing being acted on,
  // so it wins over the generic `subjectType`. Without a profileSlug, passing
  // `subjectType` straight through lets `entity` fall into that same
  // suppression rather than rendering "Create Entity".
  //
  // A COMPOSITE payload has neither `profileSlug` nor `targetName` at the top
  // level — `capture-propose.ts:312` records that hoisting `profileSlug` there
  // would hard-deny the proposal via the create-profile guardrail — so before
  // this fallback every capture and import proposal rendered as the bare verb
  // ("Create"), and three sat unreadable on the founder's pod for up to five
  // days. The label is taken from `operations[]`, the plan the executor
  // applies, so the preview and the apply read the SAME artifact and cannot
  // diverge. See `services/proposals/composite-summary.ts`.
  const composite = labelFromOperations(
    (data as { operations?: unknown }).operations
  );
  // `targetObjectKind` is what the gate read the target as when its kind is
  // not its table (a skill that is a rule: `resolveSkillObjectKind`).
  const objectKind =
    typeof data.profileSlug === "string" && data.profileSlug
      ? data.profileSlug
      : (composite?.objectKind ??
        payloadName(data.targetObjectKind) ??
        subjectType);
  // A FOCUS SESSION is named by `resolveSessionTitle` — the ONE display-name
  // door — not by picking `goal` out of the chain below.
  //
  // The chain prefers `title`, so a session that HAS one would look fine. But
  // an `update` payload carries only the fields being changed: a criteria
  // update sends `criteria` and no `title`, so the chain fell through to
  // `goal` and quoted the whole outcome paragraph, hard-truncated mid-word.
  // Observed live 2026-09-20 on a session titled "Dogfood 09-21: sessions
  // wave end to end", which rendered as: Update Session "Verify on the
  // deployed pod that the sessions wave works end to end: the start door
  // offers playbook candidates without applying one, criteria can be proposed
  // and stored, a live session can follow a playbook and become a run, and
  // evaluation produces a verdict that keeps" — beside a sibling row reading
  // Run Playbook "Client Onboarding".
  //
  // The resolver is what every list, card, tab and breadcrumb already uses,
  // and it clips the goal fallback at a WORD boundary, so the pathological
  // case degrades to a readable phrase instead of a severed sentence. Rare
  // before this week: `focus_session.update` only started reaching the gate
  // when criteria updates began proposing.
  //
  // An update names the session by the display-only `sessionName` its door
  // resolved when it was filed (`session-update-goal.ts`): the payload no
  // longer carries the goal unless it changes, and a rename's `title` is the
  // name it WILL have, not the one the reviewer knows it by.
  const sessionName =
    subjectType === "focus_session"
      ? (payloadName(data.sessionName) ??
        (resolveSessionTitle({
          title: (data.title ?? data.targetName) as string | null | undefined,
          goal: data.goal as string | null | undefined,
        }) ||
          undefined))
      : undefined;
  // goal is a first-class label for focus_session (and harmless elsewhere)
  const objectName =
    sessionName ??
    ((data.targetName || data.title || data.name || data.goal || data.slug) as
      string | undefined) ??
    composite?.objectName;
  // The remainder is DISCLOSED, never hidden: naming one of three operations
  // and staying silent about the other two tells the reviewer something true
  // and something misleading in the same sentence.
  const head = withRemainder(
    buildObjectActionTitle({ action, objectKind, objectName }),
    composite?.extraCount ?? 0
  );
  // A new kind whose fields ride its proposal (ticket a375443d): approving it
  // creates them too, so the sentence the reviewer reads names them — the
  // review card lists no `kindFields` rows for a profile payload yet.
  if (subjectType === "profile") return head + carriedFieldsClause(data);
  // A code skill's declared tools are a SCOPE grant (its own provider calls to
  // them skip a second review), so the sentence the person approves names them.
  if (subjectType === "skill")
    return head + requiredToolsClause(data) + boxClause(data);
  return head;
}

/**
 * ` — runs on your computer in a box (python, pandas==2.2.3; may reach
 * api.example.com; up to 15 min)` for a box skill payload: the packages and
 * hosts are what the person approves besides the code. A declaration that
 * does not parse still says where it runs: an unreadable one is not "nothing
 * to say".
 */
function boxClause(data: Record<string, unknown>): string {
  if (data.executionMode !== "box") return "";
  const meta =
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : {};
  const parsed = parseBoxDeclaration(meta.box);
  return parsed.ok
    ? ` — ${describeBoxDeclaration(parsed.box)}`
    : " — runs on your computer in a box (its declaration could not be read)";
}

/** ` using tools: apify_api` for a skill payload carrying `requiredToolNames`. */
function requiredToolsClause(data: Record<string, unknown>): string {
  if (!Array.isArray(data.requiredToolNames)) return "";
  const names = (data.requiredToolNames as unknown[]).filter(
    (n): n is string => typeof n === "string" && n.length > 0
  );
  if (names.length === 0) return "";
  return ` using ${names.length === 1 ? "tool" : "tools"}: ${names.join(", ")}`;
}

/** ` with 2 fields: botscore, handle` for a profile payload carrying `kindFields`. */
function carriedFieldsClause(data: Record<string, unknown>): string {
  if (!Array.isArray(data.kindFields) || data.kindFields.length === 0)
    return "";
  const n = data.kindFields.length;
  return ` with ${n} field${n === 1 ? "" : "s"}:${fieldSlugList(data.kindFields)}`;
}

/** ` botscore, handle and 3 more`: the slugs of a `kindFields` list. */
function fieldSlugList(fields: unknown[]): string {
  const slugs = fields.flatMap((f) =>
    f &&
    typeof f === "object" &&
    typeof (f as { slug?: unknown }).slug === "string"
      ? [(f as { slug: string }).slug]
      : []
  );
  const SHOWN = 8;
  const listed = slugs.slice(0, SHOWN).join(", ");
  const more = slugs.length > SHOWN ? ` and ${slugs.length - SHOWN} more` : "";
  return ` ${listed}${more}`;
}

// The held-writes pack's identity lives in a leaf module so a reader of it
// (`session-content-redaction.ts`) does not import this whole gate.
export {
  HELD_WRITES_TARGET_TYPE,
  HELD_WRITES_PROPOSAL_TYPE,
} from "./held-writes-pack.js";
/**
 * Writes one day's pack may hold. Its OWN constant: it was once tied to the
 * default daily ceiling (500), and that default is now "no limit" (null), but
 * the pack — one proposal row a person reviews — still needs a finite size.
 */
export const HELD_WRITES_MAX = 500;
/** The rung 2.56 reason code that routes a write to the pack. */
const DAILY_WRITE_CEILING_CODE =
  "DAILY_WRITE_CEILING" satisfies keyof typeof PROPOSE_REASON;

/** The words for a write held on today's pack (`perm.deferred`). */
export const HELD_WRITE_MESSAGE =
  "You used up today's automatic writes, so this write is held with the rest " +
  "of today's in ONE review for the person. Each write they keep is replayed " +
  "for you when they approve — do not resend it.";

/**
 * The `message` a governed door returns on its proposed branch: a write held
 * on today's pack says so, any other proposal says what was proposed.
 */
export function proposedMessageFor(
  proposalType: string | undefined | null,
  contentMessage: string
): string {
  return proposalType === HELD_WRITES_PROPOSAL_TYPE
    ? HELD_WRITE_MESSAGE
    : contentMessage;
}

/**
 * Build the envelope of fields returned on any "proposed" response. Used both
 * by `createProposal()` (via the perm helper) and by event-backed proposal
 * callers that need to return the same review URL/summary envelope.
 */
export function buildProposalResponseFields(opts: {
  proposalId: string;
  subjectType: string;
  action: string;
  data: Record<string, unknown>;
  reasoning?: string;
}): {
  summary: string;
  reasoning: string;
  reviewPath: string;
  reviewUrl: string;
} {
  const summary = buildProposalSummary(
    opts.subjectType,
    opts.action,
    opts.data
  );
  return {
    summary,
    reasoning: opts.reasoning ?? defaultApprovalSentence(),
    reviewPath: openPath(opts.proposalId),
    reviewUrl: openLink(opts.proposalId),
  };
}

export interface CreatePendingProposalInput {
  userId: string;
  workspaceId: string | null;
  targetType: string;
  targetId: string;
  proposalType: string;
  data: Record<string, unknown>;
  agentUserId?: string | null;
  createdBy?: string | null;
  /** The HUMAN userId that filed this proposal (NULL for agent-authored rows). */
  proposedByUserId?: string | null;
  threadId?: string | null;
  commandRunId?: string | null;
  sourceMessageId?: string | null;
  correlationId?: string | null;
  requestedEventId?: string | null;
  sessionId?: string | null;
  /** How `sessionId` was arrived at — see `SessionSource` (@synap/database). */
  sessionSource?: "explicit" | "derived";
  projectId?: string | null;
  /** Workflow attribution: the automation step run + flow node that produced
   *  this proposal. Both optional — non-automation proposals omit them. */
  stepRunId?: string | null;
  nodeId?: string | null;
  expiresAt?: Date | null;
  notificationDescription?: string;
  /** Structured governance reason (PROPOSE_REASON key) → `governance_reason`. */
  governanceReason?: string | null;
}

/**
 * The chat-AI door onto pending-proposal creation: the raw INSERT is the shared
 * SSOT `insertPendingProposal` (@synap/database) — the SAME row shape the
 * automation door (`proposeAutomationWrite`) uses — and this wrapper adds the
 * post-commit notifications / proposal_event hooks on top. (The automation door
 * omits those by design.) Keeps provenance and expiry consistent across doors.
 */
/** Drizzle transaction handle — same surface as `db` for our inserts. */
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Post-commit notifications for a freshly-created pending proposal. Kept SEPARATE
 * from the INSERT so it can run AFTER the transaction commits — we never hold a
 * tx open across this notification network/queue work (would pin a pool conn).
 */
export async function notifyProposalCreated(
  proposal: typeof proposals.$inferSelect,
  input: CreatePendingProposalInput
): Promise<void> {
  const requestId =
    typeof input.data.requestId === "string"
      ? input.data.requestId
      : proposal.id;
  // Fire-and-forget: the proposal is already durably committed above. The
  // realtime broadcast is a best-effort nudge and must NOT block the response —
  // awaiting it hangs every proposal for the full fetch timeout (~5s) whenever
  // the realtime service is unreachable. Mirrors the fire-and-forget pattern
  // used for NotificationService.fromProposal below.
  void broadcastNotification({
    userId: input.userId,
    requestId,
    message: {
      type: "proposal:created",
      data: {
        proposalId: proposal.id,
        targetType: input.targetType,
        targetId: input.targetId,
        changeType: input.proposalType,
        status: ProposalStatus.PENDING,
      },
      requestId,
      status: "success",
      timestamp: new Date().toISOString(),
    },
  }).catch(() => {
    // Broadcast failure is non-critical.
  });

  if (input.workspaceId) {
    NotificationService.fromProposal({
      proposalId: proposal.id,
      workspaceId: input.workspaceId,
      userId: input.userId,
      proposalType: `${input.targetType}.${input.proposalType}`,
      description:
        input.notificationDescription ??
        `${input.proposalType} ${input.targetType}`,
      agentUserId: input.agentUserId ?? undefined,
      sessionId: proposal.sessionId,
    }).catch(() => {});
  }
  // Pod-wide proposal (workspaceId === null): no workspace membership to notify,
  // so the "needs you" attention goes to the pod owner + pod admins instead —
  // see the `podWide` arm below.

  // The ONE ordered door: the pod-wide fan-out runs to completion FIRST, then
  // the `proposal.created` side effect — otherwise that emit's reactor and this
  // fan-out race the idempotency SELECT and the human gets told twice. A
  // WORKSPACE proposal passes `podWide: null`: its attention is
  // `NotificationService.fromProposal` above, and the reactor bails on it.
  await notifyProposalCreatedOrdered({
    podWide: input.workspaceId
      ? null
      : {
          proposalId: proposal.id,
          proposalType: `${input.targetType}.${input.proposalType}`,
          description:
            input.notificationDescription ??
            `${input.proposalType} ${input.targetType}`,
          agentUserId: input.agentUserId ?? undefined,
          sessionId: proposal.sessionId,
          onlyFor: isPersonalTarget(input.targetType) ? input.userId : null,
        },
    proposalId: proposal.id,
  });
}

export async function createPendingProposal(
  input: CreatePendingProposalInput,
  /**
   * Optional transaction handle. When provided, the proposal INSERT runs inside
   * the caller's transaction and notifications are SKIPPED here — the caller must
   * invoke notifyProposalCreated() AFTER the tx commits (see createProposal).
   */
  tx?: DbTx,
  /**
   * `canApplyAsked`: the caller asked the one filing check itself, before
   * the event it writes first (`createEventBackedProposal`).
   */
  opts: { canApplyAsked?: true } = {}
) {
  // Public shape unchanged (returns the row) so the many simple callers stay
  // as-is; they still benefit transparently from the SSOT's dedup guard (they
  // get the existing row back, no duplicate). Only createProposal needs the
  // `deduped` signal — it uses createPendingProposalRow directly.
  const { proposal } = await createPendingProposalRow(input, tx, opts);
  return proposal;
}

/**
 * The ONE input both receipt doors hand the session packager: grouped by the
 * calling client (never the per-write goal — N writes used to make N
 * receipts), and named by the shared derived builder so no id reaches a title.
 * Per-proposal correlation UUIDs would force one session per row, so
 * correlation is never treated as stable here.
 */
async function receiptSessionInput(input: {
  userId: string;
  agentUserId: string;
  workspaceId?: string | null;
  projectId?: string | null;
  channelId?: string | null;
  goal: string;
}): Promise<ResolveOrCreateAgentProposalSessionInput> {
  return {
    ...input,
    title: buildDerivedSessionTitle({ kind: "receipt", doing: input.goal }),
    stableCorrelation: false,
    // A receipt opened inside a request that asks first asks first too.
    asksFirst: (await readStrictestSessionRule([])).forceProposeWrites,
  };
}

/**
 * The calling client's RECEIPT for an agent's work that named no session —
 * through the ONE mint point the gate itself uses (R2, memoised per request),
 * with the gate's project key (the caller's project, else the conversation's
 * declared focus). For a door that must hold the run's session BEFORE its
 * writes reach the gate: the MCP capture graph records its raw source on it,
 * so a run gets one room, not an intake room plus a receipt (W-A3).
 */
export async function resolveAgentRunReceipt(input: {
  userId: string;
  agentUserId: string;
  workspaceId?: string | null;
  projectId?: string | null;
  goal: string;
}): Promise<string | null> {
  return resolveAgentProposalSessionOnce(
    await receiptSessionInput({
      ...input,
      projectId:
        input.projectId ?? (await getAgentFocusProjectId(input.agentUserId)),
    })
  );
}

/** Where a filing goes when its caller did not say all of it. */
interface FilingPlace {
  /** The acting agent's declared project focus, when no project was named. */
  focusProjectId: string | null;
  /** The session it was filed with, else the agent's receipt. */
  sessionId: string | null;
}

/**
 * Read the place of a filing. Its reads, and the receipt session it may open,
 * use the pod's own connections: a caller that files in a transaction asks
 * this BEFORE it opens it (`createProposal`), so a filing that holds one
 * connection never waits for a second.
 */
async function placeFiling(
  input: CreatePendingProposalInput
): Promise<FilingPlace> {
  // Wave 2 — agent writes without a session get packaged into a focus session
  // (teammate metaphor). Humans and already-sessioned callers are untouched.
  // Never mint for focus_session self-writes (recursion). Best-effort.
  // GUARD on `targetType` (the SUBJECT), not `proposalType`: this door is passed
  // the bare ACTION ("create" / "update"), so the old `proposalType` test never
  // fired — every agent session proposal also minted a junk "Start session …"
  // package session. Same rule as the hoist in `checkPermissionOrPropose`.
  // Rung 3.5 of the project ladder — the acting agent's DECLARED sticky focus.
  // Read ONLY when nothing more specific could pin a project, so the extra
  // lookup costs nothing on the common path. Same lazy shape `entities/create.ts`
  // uses, and the SAME reader (`getAgentFocusProjectId`) — this is a DECLARATION
  // made through `synap_set_project_focus`, never anything derived from content.
  //
  // HOISTED ABOVE THE SESSION MINT, and that ordering is the whole point. This
  // lookup used to sit BELOW the mint, so the PROPOSAL row got the focused
  // project while the receipt SESSION minted just above it got `projectId:
  // null` — every ambient agent write landed in a FLOATING session, invisible
  // from the project it belonged to. Observed live: an evening of lead sourcing
  // for a project whose page showed one unrelated session. The ladder was
  // right; only the call order was wrong. Keep the read before the mint.
  const focusProjectId =
    !input.projectId && input.agentUserId
      ? await getAgentFocusProjectId(input.agentUserId)
      : null;

  // The project this write belongs to, resolved ONCE and used by BOTH the
  // receipt session and the proposal row — they can no longer disagree.
  const resolvedProjectId = input.projectId ?? focusProjectId;

  let sessionId = input.sessionId ?? null;
  if (
    input.agentUserId &&
    !sessionId &&
    !input.targetType.startsWith("focus_session") &&
    // A held-writes pack is one agent's writes for a whole UTC day, across
    // every session it worked in: it belongs to none of them. Stamping the
    // first write's conversation session made the whole pack undecidable for
    // anyone who could not read THAT session (the review session rung).
    input.proposalType !== HELD_WRITES_PROPOSAL_TYPE &&
    // A rule or skill request filed for a pod admin belongs to none either (the
    // same reason): the door marks it, and only a create or update of a rule or
    // skill is asked.
    !(
      (input.targetType === "rule" || input.targetType === "skill") &&
      (input.proposalType === "create" || input.proposalType === "update") &&
      markedForAPodAdmin(input.data)
    )
  ) {
    try {
      sessionId = await resolveOrCreateAgentProposalSession(
        await receiptSessionInput({
          userId: input.userId,
          agentUserId: input.agentUserId,
          workspaceId: input.workspaceId,
          projectId: resolvedProjectId,
          goal: deriveAgentProposalSessionGoal({
            data: input.data,
            proposalType: input.proposalType,
            targetType: input.targetType,
            notificationDescription: input.notificationDescription,
            // Same sentence, same reason as the hoist above — this is the second
            // of the two doors that mint an agent receipt session.
            summary: buildProposalSummary(
              singularSubjectType(input.targetType),
              input.proposalType,
              input.data
            ),
          }),
        })
      );
    } catch {
      sessionId = null;
    }
  }
  return { focusProjectId, sessionId };
}

/**
 * Same as createPendingProposal but also reports whether the SSOT deduped the
 * write (an identical PENDING agent proposal already existed). Threaded up by
 * createProposal so it can skip the "created" notification for a dedup hit and
 * tell the agent it already proposed this.
 */
async function createPendingProposalRow(
  input: CreatePendingProposalInput,
  tx?: DbTx,
  opts: {
    /**
     * The caller asked the one filing check itself, before its transaction
     * (`createProposal`). Every other caller is asked here.
     */
    canApplyAsked?: true;
    /** Read by the caller, before its transaction ({@link placeFiling}). */
    place?: FilingPlace;
  } = {}
): Promise<InsertPendingProposalResult> {
  refuseInCheck("a request");
  // CAN IT APPLY? The ONE check per proposal kind (`can-apply.ts`, plan
  // 8032a127 D1), asked here because every API door files through this row:
  // a proposal its approval would refuse is refused NOW, before a receipt
  // session is minted or a row inserted, with the approval's own sentence.
  // A read that fails files as before. Its own reads go through the caller's
  // transaction when there is one.
  if (!opts.canApplyAsked) {
    const { proposalCannotApply, ProposalCannotApplyError } =
      await import("../services/proposals/can-apply.js");
    const cannotApply = await proposalCannotApply({
      targetType: input.targetType,
      targetId: input.targetId,
      proposalType: input.proposalType,
      data: input.data,
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      agentUserId: input.agentUserId ?? null,
      sessionId: input.sessionId ?? null,
      ...(tx ? { reader: tx } : {}),
    });
    if (cannotApply) throw new ProposalCannotApplyError(cannotApply);
  }

  const { focusProjectId, sessionId } =
    opts.place ?? (await placeFiling(input));

  // Shared PENDING-proposal INSERT (SSOT in @synap/database) — the same row
  // shape the automation write path uses via proposeAutomationWrite. createdBy
  // keeps this path's fallback (explicit → agent → requesting user).
  const result = await insertPendingProposal(
    {
      workspaceId: input.workspaceId,
      targetType: input.targetType,
      targetId: input.targetId,
      proposalType: input.proposalType,
      data: input.data,
      createdBy: input.createdBy ?? input.agentUserId ?? input.userId,
      proposedByUserId: input.proposedByUserId,
      // OWNER FLOOR (0248): `input.userId` is the HUMAN this door already treats
      // as the subject — it is who `notifyProposalCreated` tells, and on the
      // agent path it is `AccessContext.userId` ("the human whose data is in
      // scope; attribution owner on AI actions"), never the agent. So the owner
      // is read from the field that already carries that meaning rather than
      // from the overloaded `createdBy`.
      subjectUserId: input.userId,
      agentUserId: input.agentUserId,
      threadId: input.threadId,
      commandRunId: input.commandRunId,
      sourceMessageId: input.sourceMessageId,
      correlationId: input.correlationId,
      requestedEventId: input.requestedEventId,
      sessionId,
      // A session this door MINTED or REUSED above (agent+goal) was never named
      // by the caller, so it is derived: it groups the proposal, places nothing.
      sessionSource:
        sessionId === (input.sessionId ?? null)
          ? input.sessionSource
          : "derived",
      projectId: input.projectId,
      focusProjectId,
      stepRunId: input.stepRunId,
      nodeId: input.nodeId,
      expiresAt: input.expiresAt,
      governanceReason: input.governanceReason,
      // APP ATTRIBUTION (App Connect v1): when this request authenticated with
      // an APP's key, its grant carries the app's `public_id` — record it so
      // the proposal reads "via <app>" while still naming the human.
      appId: getRequestGrant()?.clientId ?? null,
    },
    tx
  );

  // Standalone callers get notifications inline; transaction callers run
  // notifyProposalCreated() themselves after commit. A dedup hit skips the
  // notification — the row already notified when it was first created.
  if (!tx && !result.deduped) {
    await notifyProposalCreated(result.proposal, input);
  }
  // The versions this one replaced: the rest of their withdrawal, after the
  // commit (a transaction caller's rows are settled by `createProposal`).
  if (!tx) await settleSupersededProposals(result.superseded, input.userId);

  return result;
}

/**
 * Create a proposal for an AI-sourced action that requires review.
 */
/**
 * Default BASE cap on how many proposals an agent may have SIMULTANEOUSLY
 * PENDING — the F2 anti-flood floor's fallback. A scheduled or chained agent
 * that keeps proposing must not be able to flood a user's review queue: past
 * this many still-unreviewed proposals, the agent write is REFUSED (neither
 * executed nor proposed). This is a DEFAULT, not the ceiling: the user-editable
 * override lives in `governance_ceilings` (axis `pending_proposal_cap`, read by
 * `resolvePendingProposalCap`), and a trusted agent's fallback is scaled up —
 * see `agentProposalCap()`. The hygiene worker's MAX_PROPOSALS_PER_USER_PER_DAY
 * is a DIFFERENT concept (per-user merge proposals filed per night) and is
 * deliberately not consolidated with this.
 */
export const AGENT_PENDING_PROPOSAL_CAP = 10;

/** Multiplier applied to the base cap for a proven-trustworthy agent. */
const TRUSTED_AGENT_CAP_MULTIPLIER = 3;
/** Minimum proposal volume (within the trust window) before trust can raise the cap. */
const TRUSTED_AGENT_MIN_TOTAL = 100;
/** Minimum approve rate (within the trust window) before trust can raise the cap. */
const TRUSTED_AGENT_MIN_APPROVE_RATE = 0.95;
/**
 * Recent-proposal window the trust check scores over: the agent's newest 500
 * proposals. Trust is earnable back over an agent's RECENT behavior rather
 * than accumulating forever over its lifetime.
 *
 * NOT the scorecard's window any more. The card (`agent-scorecard.ts`) used
 * to scan the same newest 500 and now counts its last 7 days in SQL
 * (`scorecardWindow`), because 500 rows of a busy agent covered under a day
 * and hid that day's rejections. For an agent filing fewer than 500 a week
 * the cap's set is a superset of the card's; for a busier one it is a subset.
 */
const CAP_TRUST_WINDOW = 500;

/** UTC midnight for "today" — the same day boundary the hygiene worker uses. */
export function startOfUtcDay(): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
}

/**
 * Count the proposals attributed to THIS agent (not its owner's whole roster)
 * that are STILL PENDING review — the population the F2 cap protects. Per-agent:
 * `agentUserId` + `status = PENDING` are the WHOLE predicate, and
 * `agent-scorecard.ts` CALLS this function rather than re-deriving it, so the
 * enforced count and the reported posture are one query.
 *
 * Why PENDING (and why no `createdBy`, and no UTC-day bound) — the three prior
 * defects this predicate exists to end:
 *
 *   1. The budget's docstring is "must not be able to flood a user's REVIEW
 *      QUEUE", and its gate sits on the PROPOSE path only — an auto-approved
 *      write returns `{ granted: true, autoApprovedProposalId }` earlier and
 *      never reaches it. Counting "created today, not auto-approved" therefore
 *      measured WRITE VOLUME against a QUEUE-PRESSURE budget: approving a
 *      pending proposal (status → `approved`) did NOT free budget, so "review
 *      or clear pending to free budget" was a lie and only UTC midnight helped.
 *      Counting PENDING makes clearing the queue genuinely free budget; an
 *      approved / rejected / withdrawn / expired row — all RESOLVED, none still
 *      in the queue — stops consuming it.
 *   2. No UTC-day bound: a stale-but-unexpired pending row is still unreviewed
 *      backlog. `expire-lapsed-proposals` retires it on its own schedule; until
 *      then it is exactly the pressure the cap exists to bound.
 *   3. `createdBy` is deliberately absent (it is an OVERLOADED column — "userId
 *      or agentUserId that authored this row" — and its old AND-pair made the
 *      cap inert for MCP-shaped rows). `agentUserId` alone is sufficient and
 *      admits no other human's rows: an agent-user belongs to exactly ONE human
 *      (`users.createdByUserId`, partial UNIQUE via migration 0228).
 *
 * This predicate is pinned by `agent-daily-cap-counter.test.ts`. Before that,
 * every cap test MOCKED the count as an input, so nothing would have caught a
 * wrong predicate here.
 */
export async function countPendingAgentProposals(
  agentUserId: string
): Promise<number> {
  const [row] = await db
    .select({ count: drizzleSql<number>`count(*)::int` })
    .from(proposals)
    .where(
      and(
        eq(proposals.agentUserId, agentUserId),
        eq(proposals.status, ProposalStatus.PENDING)
      )
    );
  return row?.count ?? 0;
}

/**
 * The ONE sentence for an agent at its proposal limit — the refusal
 * `createProposal` returns, and the hand-off preview (`readAgentsForHandoff`)
 * that predicts it. `raise` is the cap-raise request the refusal filed, if any.
 */
export function agentProposalLimitLine(
  cap: number,
  raise: { proposedLimit: number; link: string } | null
): string {
  const planDoorHint =
    " If you are building STRUCTURE, file it as ONE plan instead of N proposals: a single `synap_capture` call takes projects[]/sessions[]/documents[]/links[]/entities[]/skills[]/automations[]/rules[] together and costs one slot.";
  return raise
    ? `Agent proposal limit reached (${cap} pending). Nothing was written. A request to raise this agent's limit to ${raise.proposedLimit} is waiting for your review: ${raise.link} — approving it unblocks this agent. Otherwise, review or clear this agent's pending proposals to free budget.${planDoorHint}`
    : `Agent proposal limit reached (${cap} pending). Nothing was written. Review or clear this agent's pending proposals to free budget.${planDoorHint}`;
}

/**
 * Resolve the effective cap on how many proposals this agent may have
 * simultaneously PENDING. An explicit user-editable ceiling wins — a
 * `governance_ceilings` row (axis `pending_proposal_cap`) for this agent (or
 * pod-wide `any`), read by `resolvePendingProposalCap`. Absent one, fall back to
 * a lightweight trust check: scored over the agent's most recent
 * `CAP_TRUST_WINDOW` proposals (NOT its unbounded lifetime), NOT the full
 * `diagnose` scorecard (which also runs fingerprint-clustering for a duplicate
 * rate — too heavy for this hot path). A proven agent (>=100 proposals, >=95%
 * approve rate, both within that recent window) gets a 3x ceiling; everyone
 * else gets the base cap.
 *
 * D4a: previously scored the agent's ENTIRE lifetime, so an agent could show
 * a dropping recent rate on its scorecard while still holding the 3x cap
 * earned from old history. A recent window lets trust be earned back / lost
 * based on recent conduct (the card's own window is 7 days: see
 * `CAP_TRUST_WINDOW`).
 */
export async function agentProposalCap(agentUserId: string): Promise<number> {
  const explicit = await resolvePendingProposalCap({ db, agentUserId });
  if (explicit != null) return explicit;

  // `isPartial` is computed IN SQL rather than fetching `data`: this is a hot
  // path (every proposal creation) and `data` is an unbounded JSONB payload we
  // would otherwise pull for up to CAP_TRUST_WINDOW rows just to read one flag.
  // Same predicate as `allAgentsScorecard`'s and as the JS-side
  // `isPartiallyApprovedData` — one question, asked three ways only because the
  // three call sites have different shapes available.
  const recentRows = await db
    .select({
      status: proposals.status,
      isPartial: drizzleSql<boolean>`coalesce(jsonb_path_exists(${proposals.data}, '$.dispositions.* ? (@.status == "reject" && !(@.reasonCode == "not_confirmed"))'), false)`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.agentUserId, agentUserId),
        // A receipt (`auto_approved`) is the pod's own decision, not a
        // person's: counted as an approval, the system cited itself as the
        // trust that raised its own cap. Only reviewable rows are evidence.
        drizzleSql`${proposals.status} <> ${ProposalStatus.AUTO_APPROVED}`
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(CAP_TRUST_WINDOW);

  const total = recentRows.length;
  // A PARTIAL apply is not an approval. Per-item dispositions let a reviewer
  // gut a composite and keep the remainder; the row still stores plain
  // `"approved"`. Counting that here would hand a 3x daily cap to an agent
  // whose packages are routinely thrown away — the same miscount the widening
  // lane scanner had (`computeQualification`), on a second trust gate.
  const approved = recentRows.filter(
    (r) => !r.isPartial && r.status === ProposalStatus.APPROVED
  ).length;
  const approveRate = total > 0 ? approved / total : 0;

  if (
    total >= TRUSTED_AGENT_MIN_TOTAL &&
    approveRate >= TRUSTED_AGENT_MIN_APPROVE_RATE
  ) {
    return AGENT_PENDING_PROPOSAL_CAP * TRUSTED_AGENT_CAP_MULTIPLIER;
  }
  return AGENT_PENDING_PROPOSAL_CAP;
}

/**
 * The ONE pending-proposal budget (F2), for every lane that files an agent's
 * proposal: `createProposal` (the single-entity gate) and the capture graph
 * lane (`submitCaptureGraph`, which files through `createEventBackedProposal`
 * and used to skip it while its rows still spent the other doors' budget).
 * `null` = under the cap, file it. Otherwise the refusal: nothing is written,
 * a cap-raise request is filed (or found), and the refusal is recorded.
 */
export async function refuseAtAgentPendingCap(args: {
  attributionAgentUserId: string;
  userId: string;
  workspaceId: string | null | undefined;
  subjectType: string;
  action: string;
  correlationId: string;
}): Promise<Extract<PermissionResult, { denied: true }> | null> {
  const { attributionAgentUserId, userId, workspaceId, subjectType, action } =
    args;
  const resolvedCorrelationId = args.correlationId;
  const [pendingCount, cap] = await Promise.all([
    countPendingAgentProposals(attributionAgentUserId),
    agentProposalCap(attributionAgentUserId),
  ]);
  if (pendingCount < cap) return null;
  logger.warn(
    {
      userId,
      agentUserId: attributionAgentUserId,
      pendingCount,
      cap,
      subjectType,
      action,
    },
    "Agent proposal cap reached — refusing further agent proposals"
  );
  // THE REFUSAL IS THE DOOR. Naming a remedy in prose ("raise its cap via a
  // governance ceiling") names nothing CALLABLE: the raise lives behind a
  // builtin verb that `synap_list_capabilities` folds out of its default
  // view, so an agent that hunts for it finds nothing and reports the cap as
  // unconfigurable. So the refusal FILES the remedy itself and returns its
  // review link — which makes this work identically on every door (pod MCP,
  // Hub REST, Raycast, claude.ai) with no new tool exposure, because they
  // all refuse through THIS function.
  //
  // Deduped by the filer: one open request per agent, so a flooding agent
  // gets the same id + link on every refusal, never a second row.
  //
  // Best-effort by contract (mirrors the emitAiDecision comment below): a
  // filer failure must degrade to the plain refusal, never turn a refusal
  // into a 500. DYNAMIC import for the same two reasons emitAiDecision is
  // deferred — the recommender imports THIS module (a static import would
  // be a cycle), and it pulls `@synap/database`, which this module's suites
  // replace with a TOTAL `vi.mock`.
  let capRaise: RaiseProposalCapRequest | null = null;
  try {
    const { requestRaiseProposalCap } =
      await import("../services/proposals/recommend-raise-proposal-cap.js");
    capRaise = await requestRaiseProposalCap(attributionAgentUserId, {
      pendingCount,
      cap,
    });
  } catch (err) {
    logger.warn(
      { err, agentUserId: attributionAgentUserId },
      "Agent proposal cap: failed to file a cap-raise request (refusal stands)"
    );
  }
  // Plain words, in the order a blocked agent needs them: nothing was
  // written · a raise is waiting for review (here) · the other way out.
  // The THIRD way out, and the one a structure-building agent needs most:
  // the budget is per PROPOSAL, not per object, so a connected plan filed
  // as ONE `synap_capture` call costs ONE slot instead of N. An agent that
  // is told only "raise the cap or clear the queue" files its objects one
  // at a time and duplicates what it already proposed — observed live.
  const capReason = agentProposalLimitLine(
    cap,
    capRaise
      ? {
          proposedLimit: capRaise.proposedLimit,
          link: openLink(capRaise.proposalId),
        }
      : null
  );
  // HUMAN-facing record of the refusal. A `logger.warn` reaches no user, so
  // a capped agent and a dead agent were byte-identical from the UI: the
  // write neither executed nor proposed, and NOTHING said so. This event is
  // the agent_write ledger's refusal row — `listAgentWriteRuns`
  // (services/runs/index.ts) synthesises a `blocked_by_policy` run from it,
  // exactly as the capability ledger already synthesises a direct run from a
  // `capability_run` event. Best-effort by contract: emitAiDecision swallows
  // + logs and never throws, so telemetry cannot turn a refusal into a 500.
  // DYNAMIC import: `ai-feedback-events` pulls `lib/ai-events` →
  // `@synap/database`, and this module's suites replace that package with a
  // TOTAL `vi.mock`. A static import would kill every test in those files at
  // load time; loading it only on the refusal path keeps the hazard out of
  // the module graph. (Same reason execute-capability defers
  // `capability-registry`.)
  const { emitAiDecision } = await import("./ai-feedback-events.js");
  await emitAiDecision({
    action: AGENT_WRITE_EVENT_KIND,
    userId,
    workspaceId: workspaceId ?? null,
    correlationId: resolvedCorrelationId,
    data: {
      kind: AGENT_WRITE_EVENT_KIND,
      outcome: "refused",
      refusalReason: "capped",
      subjectType,
      writeAction: action,
      agentUserId: attributionAgentUserId,
      pendingCount,
      cap,
      reason: capReason,
      ...(capRaise ? { capRaiseProposalId: capRaise.proposalId } : {}),
      // Read by getRun's agent_write branch as the activity row's hint.
      fixHint: capRaise
        ? `Approve the pending request to raise this agent's limit to ${capRaise.proposedLimit}, or review/clear its pending proposals to free budget.`
        : "Review or clear this agent's pending proposals to free budget, or raise its cap via a governance ceiling.",
    },
  });
  return {
    denied: true,
    reason: capReason,
    ...(capRaise
      ? {
          capRaiseProposalId: capRaise.proposalId,
          capRaiseReviewUrl: openLink(capRaise.proposalId),
        }
      : {}),
  };
}

async function createProposal(args: {
  /**
   * The immutable attribution+provenance envelope, stamped ONCE at the write-gate
   * boundary. Identity (userId / agentUserId) is READ off `envelope.access`; the
   * per-request provenance (source / correlation / thread / command run / source
   * message / session / project) off `envelope.provenance`. This replaces the
   * field-by-field re-threading that let `agentUserId` silently drop between doors.
   */
  envelope: WriteEnvelope;
  /**
   * The HUMAN userId that filed this proposal. Set ONLY on the human-proposer
   * path (an insufficient-role member proposing) so the row records who
   * proposed it, distinct from `createdBy`. Left undefined for agent proposals
   * (they carry `agentUserId` on the envelope's access instead).
   */
  proposedByUserId?: string;
  /** A machine author (`PermissionCheckOpts.machineAuthor`) — else `userId`. */
  createdBy?: string;
  workspaceId: string | null | undefined;
  subjectType: string;
  action: string;
  data: Record<string, unknown>;
  /** The PROPOSER's reasoning — stored on the row as its why. */
  reasoning?: string;
  /**
   * The POLICY's sentence for why a person must approve (the governance
   * engine's `PROPOSE_REASON`). Returned to the caller and used for the
   * reviewer notification when the proposer gave no reasoning — NEVER stored
   * as `data.reasoning`: the review page rendered it as the agent's own WHY.
   * The engine's code is stored as `governanceReason`.
   */
  policyReason?: string;
  /**
   * SLOT CLAIM — which declared expected output of the ambient session this
   * change is for, resolved by `resolveSessionSlotClaim`. Stored at the TOP
   * LEVEL of `proposals.data` (never inside the nested gate payload, which the
   * executors parse), and read back by `readProposalExpectedLabel` when the
   * approval stamps `done`. A claim, never a stamp.
   */
  expectedLabel?: string;
  /** The same claim by slot KEY (`slot-keys.ts`) — `readProposalExpectedKey` reads it. */
  expectedKey?: string;
  /**
   * Structured governance reason — the PROPOSE_REASON KEY the pure engine
   * stamped (from `gov.reasonCode`). Persisted to `governance_reason` so the
   * review UI can branch on WHY the write needs a human. Omitted for the
   * RBAC-role-exceed propose paths (those carry no governance-engine verdict).
   */
  governanceReason?: string;
  /** Which rule and which pass made an agent's write ask (`proposal-governance-decision.ts`). */
  governanceDecision?: StoredGovernanceDecision;
  /** Workflow attribution forwarded to the row: automation step run + flow node. */
  stepRunId?: string | null;
  nodeId?: string | null;
  /** See `SessionSource` (@synap/database). Carried beside the envelope, which has no such slot. */
  sessionSource?: "explicit" | "derived";
  /** The duplicate door's answer (B2) — top level, beside the envelope, like `expectedLabel`. */
  duplicateCheck?: DuplicateCheck;
  /** The required-link check — top level, beside `duplicateCheck`. */
  requiredLinks?: RequiredLinkCheck;
  // Returns PermissionResult — the proposed envelope on success, OR a denial
  // when the agent's daily proposal budget is exhausted (the F2 safety floor).
}): Promise<PermissionResult> {
  const {
    envelope,
    proposedByUserId,
    createdBy: machineAuthor,
    workspaceId,
    subjectType,
    action,
    data,
    reasoning,
    policyReason,
    expectedLabel,
    expectedKey,
    governanceReason,
    governanceDecision,
    stepRunId,
    nodeId,
    sessionSource,
    duplicateCheck,
    requiredLinks,
  } = args;
  // Identity off the boundary-minted AccessContext; provenance off the frozen
  // per-request slice. Same values as the old loose params — now single-sourced.
  const { userId, agentUserId } = envelope.access;
  const {
    source,
    correlationId,
    requestedEventId,
    threadId,
    commandRunId,
    sourceMessageId,
    sessionId,
    projectId,
  } = envelope.provenance;

  // The target the proposal names (`utils/proposal-target-id.ts`: an entity
  // write names `data.id`, a document create names the document it will make).
  const targetId = resolveProposalTargetId(subjectType, action, data);
  // PINNED LITERAL — `severed-approval-doors.test.ts` (5) source-scans for this
  // exact shape, paired with `subjectType: "workspaces"` in routers/workspaces.ts,
  // to prove the gate's plural subject and the executor's singular key still
  // agree. Left inline for that reason, NOT because the helper below is wrong:
  // collapsing it into `singularSubjectType(subjectType)` is behaviour-identical
  // and blinds that guard. Change one, change both.
  const singularType = subjectType.endsWith("s")
    ? subjectType.slice(0, -1)
    : subjectType;
  // A credential attach or detach carries ids only: its words are looked up.
  // Loaded on use, like `can-apply` below: total `vi.mock` suites.
  const credentialNames: ToolCredentialNames =
    singularType === "tool" && isToolCredentialAction(action)
      ? await (
          await import("../services/tools/credential-request-words.js")
        ).resolveToolCredentialNames(action, data, userId)
      : {};
  const targetName =
    credentialNames.targetName ??
    (await resolveProposalTargetName(singularType, targetId, data));
  // A skill is named as what it IS: a rule reads `Update Rule "work-units"`,
  // never "Update Tool" (proposal 0a641510). Display only: the summary input
  // carries it, the stored payload the executor replays does not.
  const targetObjectKind =
    singularType === "skill"
      ? await resolveSkillObjectKind(targetId, data)
      : undefined;
  const spaceNames = await resolveSpaceOpNames(
    singularType,
    action,
    targetId,
    data,
    userId
  );
  const summary = buildProposalSummary(singularType, action, {
    ...data,
    ...(targetName ? { targetName } : {}),
    ...(targetObjectKind ? { targetObjectKind } : {}),
    ...spaceNames,
    ...credentialNames,
  });

  // Event-spine linkage. The proposal must always be traceable to a
  // `{subject}.{action}.requested` event:
  //   - If the caller already appended one (e.g. the user path), reuse its id
  //     and correlationId — DO NOT emit a second event (dedupe).
  //   - Otherwise (agent / Feature-C / View-SDK paths), emit one here.
  const resolvedCorrelationId = correlationId ?? randomUUID();

  // ATTRIBUTION (B1): a self-hosted IS write arrives WITHOUT an explicit
  // agentUserId (its "system"-owned key can't stamp one) but WITH source
  // "ai"/"intelligence" — so it reached this legacy-AI propose path with a null
  // agent, and the review UI would attribute the proposal to the human operator
  // (agentUserId ?? createdBy ?? sourceId → the human). Resolve the operator's
  // own pod-wide personal agent (the self-hosted orchestrator's identity) and
  // stamp it PURELY for attribution. This runs AFTER the governance ladder has
  // already decided (on the operator, via the legacy path) — so the write's
  // auto-approve/propose/deny OUTCOME is unchanged; only the proposal's
  // attributed agentUserId + audit differ. Explicit-agent writes (agentUserId
  // set) and human-member proposals (proposedByUserId set) are untouched; an
  // operator with no personal agent yet → null attribution, exactly as before.
  let attributionAgentUserId = agentUserId;
  if (
    !attributionAgentUserId &&
    !proposedByUserId &&
    (source === "ai" || source === "intelligence")
  ) {
    const [personalAgent] = await db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.userType, "agent"),
          eq(users.createdByUserId, userId),
          eq(users.isPersonalAgent, true)
        )
      )
      .orderBy(users.createdAt)
      .limit(1);
    attributionAgentUserId = personalAgent?.id;
  }
  const authorshipMode = deriveAuthorshipMode(userId, attributionAgentUserId);

  // W-B1: a write the daily ceiling held joins today's held-writes pack when
  // one is pending. That adds no pending proposal, so it never meets the cap
  // below: the pack counts ONCE. The first held write of the day files the
  // pack after the cap check, like any new proposal.
  const heldWrite =
    governanceReason === DAILY_WRITE_CEILING_CODE &&
    attributionAgentUserId &&
    replayableDeferredPair(subjectType, action)
      ? buildDeferredWrite({
          subjectType,
          action,
          data,
          workspaceId: workspaceId ?? null,
          agentUserId: attributionAgentUserId,
          userId,
          sessionId: sessionId ?? null,
          projectId,
          reasoning,
          expectedLabel,
          sourceMessageId,
        })
      : null;
  if (heldWrite) {
    const joined = await joinTodaysHeldWrites(heldWrite, summary);
    if (joined) return joined;
  }

  // Safety floor (F2): a runaway or scheduled agent cannot flood the review
  // queue. Only the AGENT path is budgeted — attributionAgentUserId is set for
  // both an explicit agent write and a legacy AI-source write whose personal
  // agent we just resolved. Human-member proposals (proposedByUserId, no agent
  // attribution) are never capped. The cap is PER AGENT (not shared across an
  // owner's whole roster), counts SIMULTANEOUSLY-PENDING proposals (so clearing
  // the queue genuinely frees budget), and resolves from a user-editable
  // `governance_ceilings` override with a trust-scaled fallback — see
  // `agentProposalCap()`. `governance.*` proposals (e.g.
  // `governance.widen_lane`) are meta-actions, not a data flood, and are
  // exempt. At the cap the write is REFUSED (neither executed nor proposed) —
  // the agent gets a denial it can surface.
  const isGovernanceMetaProposal = action.startsWith("governance.");
  if (attributionAgentUserId && !isGovernanceMetaProposal) {
    const refusal = await refuseAtAgentPendingCap({
      attributionAgentUserId,
      userId,
      workspaceId,
      subjectType,
      action,
      correlationId: resolvedCorrelationId,
    });
    if (refusal) return refusal;
  }

  if (heldWrite) return fileHeldWrites(heldWrite, summary);

  // Capture a BEFORE-snapshot for entity UPDATE proposals so the review layer can
  // render a durable before→after field diff. Without this the diff relies on the
  // live entity still holding its pre-update state at read time, which breaks once
  // the proposal is approved (entity now mutated) or the entity is edited
  // concurrently. We snapshot ONLY the fields the proposed `data` touches.
  const previousData = await captureEntityPreviousData(
    singularType,
    action,
    targetId,
    data
  );

  // Build the stored proposal payload ONCE, up front. `requestedEventId` is the
  // only field that must wait for the TX (it comes from the `.requested` event
  // stamped there) — it is a VOLATILE dedup key (stripped from the hash), so
  // injecting it inside the TX does NOT change the dedup identity computed here.
  const proposalData: RequestShapedProposalData = {
    requestId: randomUUID(),
    source: (source || "intelligence") as RequestShapedProposalData["source"],
    sourceId: userId,
    workspaceId: workspaceId ?? null,
    targetType: singularType as RequestShapedProposalData["targetType"],
    targetId,
    ...(targetName ? { targetName } : {}),
    changeType: action as RequestShapedProposalData["changeType"],
    data,
    // The PROPOSER's words, or nothing. The no-reason placeholder is the pod's
    // sentence and was drawn as the proposer's WHY; it now only answers the
    // caller (the return below).
    ...(reasoning ? { reasoning } : {}),
    summary,
    correlationId: resolvedCorrelationId,
    ...(previousData ? { previousData } : {}),
  };

  // COMPOSITE PASS-THROUGH: when the gate `data` IS a composite operations graph
  // (N create_entity + M create_relation — what the capture door proposes),
  // hoist `operations` to the TOP LEVEL of the stored payload. The approve flow
  // branches on `isCompositeProposalData(proposal.data)` BEFORE the single-op
  // executors, and that guard reads a top-level `operations` — nested under the
  // request-shaped `data` it is invisible, so the reviewer would get an
  // `entity/create` executor that throws "missing profileSlug" and the proposal
  // could never be approved. The request-shaped envelope is PRESERVED alongside
  // it. INERT for every existing caller — none passes `operations` in gate data.
  const compositeOperations = isCompositeProposalData(
    data as unknown as Parameters<typeof isCompositeProposalData>[0]
  )
    ? (data as unknown as { operations: unknown[] }).operations
    : undefined;
  // Beside `operations`, the raw captures that composite was made from. The
  // approval's `stampMaterialized` reads the top-level `data.sourceDocumentIds`
  // to write `document --produced--> entity`; nested under the request-shaped
  // `data` it is invisible and the approved entities show nothing made-from.
  // Ownership is checked by the edge writer, not here.
  const compositeSourceDocumentIds =
    compositeOperations &&
    Array.isArray(
      (data as { sourceDocumentIds?: unknown }).sourceDocumentIds
    ) &&
    (data as { sourceDocumentIds: unknown[] }).sourceDocumentIds.length > 0
      ? (data as { sourceDocumentIds: unknown[] }).sourceDocumentIds
      : undefined;

  const storedData: Record<string, unknown> = {
    ...(proposalData as unknown as Record<string, unknown>),
    ...(authorshipMode ? { authorshipMode } : {}),
    ...(compositeOperations ? { operations: compositeOperations } : {}),
    ...(compositeSourceDocumentIds
      ? { sourceDocumentIds: compositeSourceDocumentIds }
      : {}),
    // The slot claim rides at the TOP LEVEL, beside the request-shaped envelope
    // — `readProposalExpectedLabel` is the ONE reader.
    ...(expectedLabel ? { expectedLabel } : {}),
    ...(expectedKey ? { expectedKey } : {}),
    // The duplicate door's answer (B2) — `readDuplicateCheck` is the one reader.
    ...(duplicateCheck ? { duplicateCheck } : {}),
    // The required-link check — `readRequiredLinkCheck` is the one reader.
    ...(requiredLinks ? { requiredLinks } : {}),
    // Why it asked — `readStoredGovernanceDecision` is the one reader.
    ...(governanceDecision
      ? { [GOVERNANCE_DECISION_KEY]: governanceDecision }
      : {}),
  };

  // G1 PEEK-BEFORE-EVENT: for an agent-authored write that exactly matches an
  // existing PENDING proposal, dedup is a NO-OP — return the existing proposal
  // WITHOUT stamping a second `.requested` event or inserting a duplicate row.
  // (Stamping-then-deduping left a spurious `.requested` event dangling on every
  // agent retry.) Uses the SAME hash the SSOT insert stores, so peek and insert
  // agree. Human-authored proposals (no attribution agent) are never deduped.
  if (attributionAgentUserId) {
    const existing = await findExistingPendingDuplicate({
      workspaceId: workspaceId ?? null,
      targetType: singularType,
      targetId,
      proposalType: action,
      data: storedData,
      agentUserId: attributionAgentUserId,
    });
    if (existing) {
      logger.info(
        { proposalId: existing.id, deduped: true },
        "proposal deduped (peek — skipped .requested event + insert)"
      );
      return {
        granted: false,
        proposalId: existing.id,
        proposalType: `${subjectType}.${action}`,
        summary,
        reasoning: reasoning || policyReason || defaultApprovalSentence(),
        reviewPath: openPath(existing.id),
        reviewUrl: openLink(existing.id),
        deduped: true,
      };
    }
  }

  // TX-1: append the `.requested` event AND insert the proposal atomically, so a
  // proposal can never exist without its originating spine event (and the
  // correlation linkage is always consistent). BEHAVIOR CHANGE (intentional): a
  // `.requested` append failure now ROLLS BACK the proposal instead of being
  // swallowed — an un-traceable proposal is worse than a surfaced error.
  // Notifications run AFTER commit (never hold the tx across network/queue work).
  //
  // CAN IT APPLY? The ONE filing check (`can-apply.ts`), asked HERE, before
  // the transaction: its reads are not the transaction's, and a proposal its
  // approval would refuse writes neither the event nor the row. It comes
  // back as this gate's denial, with the approval's own sentence and code.
  const { proposalCannotApply } =
    await import("../services/proposals/can-apply.js");
  const cannotApply = await proposalCannotApply({
    targetType: singularType,
    targetId,
    proposalType: action,
    data: storedData,
    userId,
    workspaceId: workspaceId ?? null,
    agentUserId: attributionAgentUserId ?? null,
    sessionId: sessionId ?? null,
  });
  if (cannotApply) {
    return {
      denied: true,
      reason: cannotApply.message,
      reasonCode: cannotApply.reasonCode,
      ...(cannotApply.errorClass ? { errorClass: cannotApply.errorClass } : {}),
    };
  }
  const filing: CreatePendingProposalInput = {
    userId,
    workspaceId: workspaceId ?? null,
    targetType: singularType,
    targetId,
    proposalType: action,
    data: storedData,
    agentUserId: attributionAgentUserId ?? undefined,
    createdBy: machineAuthor ?? userId,
    proposedByUserId: proposedByUserId ?? null,
    threadId: threadId ?? null,
    commandRunId: commandRunId ?? null,
    sourceMessageId: sourceMessageId ?? null,
    sessionId: sessionId ?? null,
    sessionSource,
    projectId: projectId ?? null,
    correlationId: resolvedCorrelationId,
    stepRunId: stepRunId ?? null,
    nodeId: nodeId ?? null,
    notificationDescription:
      reasoning ?? policyReason ?? `${action} ${singularType}`,
    governanceReason: governanceReason ?? null,
  };
  const place = await placeFiling(filing);
  const { proposal, pendingInput, deduped, superseded } = await db.transaction(
    async (tx) => {
      let reqEventId = requestedEventId;
      if (!reqEventId) {
        reqEventId = await logRequested(
          userId,
          requestedEventTypeFor(singularType, action),
          { targetId, ...(targetName ? { targetName } : {}), summary },
          {
            subjectId: targetId,
            subjectType: singularType,
            source: source ?? "api",
            metadata: { correlationId: resolvedCorrelationId },
          },
          tx
        );
      }

      const pendingInput: CreatePendingProposalInput = {
        ...filing,
        data: {
          ...storedData,
          ...(reqEventId ? { requestedEventId: reqEventId } : {}),
        },
        requestedEventId: reqEventId ?? null,
      };

      const {
        proposal: created,
        deduped,
        superseded,
      } = await createPendingProposalRow(pendingInput, tx, {
        canApplyAsked: true,
        place,
      });
      return { proposal: created, pendingInput, deduped, superseded };
    }
  );

  // Post-commit notifications (broadcast / side-effects / notification center).
  // A dedup hit returned a pre-existing proposal — it already notified when
  // first created, so don't re-notify (avoids a double toast for the reviewer).
  if (deduped) {
    logger.info(
      { proposalId: proposal.id, deduped: true },
      "proposal deduped (returned existing)"
    );
  } else {
    await notifyProposalCreated(proposal, pendingInput);
  }
  await settleSupersededProposals(superseded, userId);

  return {
    granted: false,
    proposalId: proposal.id,
    proposalType: `${subjectType}.${action}`,
    summary,
    reasoning: reasoning ?? policyReason ?? defaultApprovalSentence(),
    reviewPath: openPath(proposal.id),
    reviewUrl: openLink(proposal.id),
    ...(deduped ? { deduped: true } : {}),
  };
}

/** `verifyPermission`'s reason for an actor that is not a member of the space. */
export const WORKSPACE_MEMBERSHIP_MISS =
  "User is not a member of this workspace";

/** An agent's write in a space its person is not a member of. */
export const AGENT_PERSON_NOT_MEMBER =
  "The person you act for is not a member of this space. An agent works only " +
  "where its person is a member: an owner of the space can add them. Nothing was written.";

/**
 * THE membership check of the gate (rung 4): may `userId` (the person, never
 * the agent acting for them) do `requiredPermission` in `workspaceId`? An
 * agent acts with the person's role capped at editor (`asAgent`). Shared with
 * the doors that check membership BEFORE they write, so they read the same
 * answer the gate gives at each write.
 */
async function verifyWorkspaceAccess(opts: {
  userId: string;
  workspaceId: string;
  requiredPermission: ReturnType<typeof requiredPermissionFor>;
  asAgent?: boolean;
}) {
  const { verifyPermission } = await import("@synap/database");
  return verifyPermission({
    db,
    userId: opts.userId,
    workspace: { id: opts.workspaceId },
    requiredPermission: opts.requiredPermission,
    asAgent: opts.asAgent,
  });
}

/**
 * Would the gate's membership check admit this write in `workspaceId`? Asked
 * before a door picks a space: the session space ladder
 * (`resolveSessionWorkspacePlacement`) places a start only where this says
 * yes, so the ladder and the gate cannot disagree.
 */
export async function gateAdmitsWorkspace(opts: {
  userId: string;
  workspaceId: string;
  action: string;
}): Promise<boolean> {
  const result = await verifyWorkspaceAccess({
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    requiredPermission: requiredPermissionFor(opts.action),
  });
  return result.allowed;
}

/** What {@link requestWorkspaceJoin} answers. */
export type WorkspaceJoinRequestResult =
  | {
      status: "member";
      workspaceId: string;
      /** The person's role in the space. */
      role: string | null;
      /** Set when the role does not cover writing: writes are proposed. */
      note?: string;
    }
  | { status: "refused"; workspaceId: string; reason: string };

/**
 * May this caller work in `workspaceId`? An agent never joins a space: it
 * works where its person is a member, within its key's grant. Answers the
 * person's membership, or why not (the grant does not cover the space whole,
 * no such space, an archived space, the person is not a member).
 */
export async function requestWorkspaceJoin(opts: {
  userId: string;
  agentUserId?: string;
  workspaceId: string;
}): Promise<WorkspaceJoinRequestResult> {
  const { workspaceId } = opts;
  const grant = getRequestGrant();
  if (
    grant &&
    !grant.scopes.some((scope) => {
      const spaces = spacesCoveredWhole(scope);
      return (
        spaces === "anywhere" ||
        (spaces !== null && spaces.includes(workspaceId))
      );
    })
  ) {
    return {
      status: "refused",
      workspaceId,
      reason:
        "This key's grant does not reach this whole space. The person can add the space to this key's permissions, or give you a key that has it.",
    };
  }
  const [ws] = await db
    .select({ name: workspaces.name, archivedAt: workspaces.archivedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!ws) {
    return {
      status: "refused",
      workspaceId,
      reason: "No space has this id: find it with synap_list_workspaces.",
    };
  }
  if (ws.archivedAt) {
    return {
      status: "refused",
      workspaceId,
      reason: `The space "${ws.name}" is archived, so an agent cannot write there. A person must do this, or restore the space first.`,
    };
  }
  const access = await verifyWorkspaceAccess({
    userId: opts.userId,
    workspaceId,
    requiredPermission: requiredPermissionFor("create"),
    asAgent: !!opts.agentUserId,
  });
  if (access.reason === WORKSPACE_MEMBERSHIP_MISS) {
    return { status: "refused", workspaceId, reason: AGENT_PERSON_NOT_MEMBER };
  }
  return {
    status: "member",
    workspaceId,
    role: access.role ?? null,
    ...(access.allowed
      ? {}
      : {
          note: `${access.reason}: a write beyond this role is proposed for the person's review.`,
        }),
  };
}

/**
 * The person a held write is for: the gate's `userId`, unless the door gated
 * as the agent itself (the document door), which records its request's
 * person as `data.userId`.
 */
function heldWritePerson(w: {
  data: Record<string, unknown>;
  agentUserId: string;
  userId: string;
}): string {
  if (w.userId !== w.agentUserId) return w.userId;
  return typeof w.data.userId === "string" ? w.data.userId : w.userId;
}

/** The deferred-write record for one blocked write (pure but for the grant read). */
function buildDeferredWrite(w: {
  subjectType: string;
  action: string;
  data: Record<string, unknown>;
  workspaceId: string | null;
  agentUserId: string;
  userId: string;
  sessionId: string | null;
  projectId?: string | null;
  reasoning?: string;
  expectedLabel?: string;
  sourceMessageId?: string;
}): DeferredWrite {
  // The grant that bounded the key — the replay runs inside it again, so a
  // kept write can never reach further than the key could when it wrote.
  const grant = getRequestGrant();
  return {
    ref: randomUUID(),
    subjectType: w.subjectType,
    action: w.action,
    data: w.data,
    sessionId: w.sessionId,
    agentUserId: w.agentUserId,
    userId: w.userId,
    personId: heldWritePerson(w),
    at: new Date().toISOString(),
    // The proposal SSOT's own identity of a change (minted ids stripped), so
    // a resend of the same write matches and is kept once.
    fingerprint: computeProposalDedupHash({
      workspaceId: w.workspaceId,
      proposalType: w.action,
      targetType: w.subjectType,
      targetId: typeof w.data.id === "string" ? w.data.id : "",
      data: w.data,
    }),
    workspaceId: w.workspaceId,
    ...(w.projectId ? { projectId: w.projectId } : {}),
    ...(w.reasoning ? { reasoning: w.reasoning } : {}),
    ...(w.expectedLabel ? { expectedLabel: w.expectedLabel } : {}),
    ...(w.sourceMessageId ? { sourceMessageId: w.sourceMessageId } : {}),
    ...(grant
      ? {
          grant: {
            scopes: [...grant.scopes] as unknown[],
            clientId: grant.clientId,
          },
        }
      : {}),
  };
}

/**
 * Keep `write` on the pending held-writes pack `proposalId`. ONE
 * statement appends it, so concurrent writes all land, and the WHERE holds the
 * three rules: still pending, under the cap, not already kept (same
 * fingerprint). When nothing was written the row is re-read to say which rule
 * held; `decided` marks a row that left pending meanwhile.
 */
async function appendDeferredWrite(
  proposalId: string,
  write: DeferredWrite
): Promise<
  { ref: string; deduped?: boolean } | { refused: string; decided?: true }
> {
  const max = HELD_WRITES_MAX;
  const appended = await db
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(coalesce(${proposals.data}, '{}'::jsonb), '{deferredWrites}', coalesce(${proposals.data} -> 'deferredWrites', '[]'::jsonb) || jsonb_build_array(${JSON.stringify(write)}::jsonb), true)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(proposals.id, proposalId),
        eq(proposals.status, ProposalStatus.PENDING),
        drizzleSql`jsonb_array_length(coalesce(${proposals.data} -> 'deferredWrites', '[]'::jsonb)) < ${max}`,
        drizzleSql`not (coalesce(${proposals.data} -> 'deferredWrites', '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('fingerprint', ${write.fingerprint}::text)))`
      )
    )
    .returning({ id: proposals.id });
  if (appended.length > 0) return { ref: write.ref };

  const [row] = await db
    .select({ status: proposals.status, data: proposals.data })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  const kept = readDeferredWrites(row?.data).writes;
  const same = kept.find((w) => w.fingerprint === write.fingerprint);
  if (row?.status === ProposalStatus.PENDING && same) {
    return { ref: same.ref, deduped: true };
  }
  if (row?.status === ProposalStatus.PENDING) {
    return {
      refused:
        `Today's held writes already number ${kept.length} (the limit ` +
        `is ${max}). Nothing was kept for this one: stop writing until ` +
        "the person reviews them, or until the next UTC day.",
    };
  }
  return {
    refused:
      "Today's held writes were decided while this write was being kept, " +
      "so it was not kept. Send the write again.",
    decided: true,
  };
}

/** UTC calendar day of `at` — the ceiling's own day boundary (`startOfUtcDay`). */
function utcDay(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

/** The proposed envelope of a write kept on a held-writes pack. */
function heldWriteEnvelope(
  proposalId: string,
  summary: string,
  kept: { ref: string; deduped?: boolean }
): PermissionResult {
  return {
    granted: false,
    proposalId,
    proposalType: HELD_WRITES_PROPOSAL_TYPE,
    summary,
    reasoning: HELD_WRITE_MESSAGE,
    reviewPath: openPath(proposalId),
    reviewUrl: openLink(proposalId),
    ...(kept.deduped ? { deduped: true } : {}),
    deferred: true as const,
    deferredRef: kept.ref,
  };
}

/**
 * W-B1: keep a write the daily ceiling held on the agent's PENDING pack for
 * today. Null when there is none (or it was decided meanwhile): the caller
 * then files one through {@link fileHeldWrites}.
 */
async function joinTodaysHeldWrites(
  write: DeferredWrite,
  summary: string
): Promise<PermissionResult | null> {
  const [pack] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, HELD_WRITES_TARGET_TYPE),
        eq(proposals.proposalType, HELD_WRITES_PROPOSAL_TYPE),
        eq(proposals.agentUserId, write.agentUserId),
        // One pack per person: a shared agent's writes for two people wait
        // on two packs, each decided by its own person.
        eq(proposals.subjectUserId, write.personId ?? write.userId),
        eq(proposals.status, ProposalStatus.PENDING),
        drizzleSql`${proposals.data} ->> 'day' = ${utcDay()}`
      )
    )
    .limit(1);
  if (!pack) return null;
  const kept = await appendDeferredWrite(pack.id, write);
  if ("refused" in kept) {
    return kept.decided ? null : { denied: true, reason: kept.refused };
  }
  return heldWriteEnvelope(pack.id, summary, kept);
}

/** W-B1: file today's held-writes pack, holding its first write. */
async function fileHeldWrites(
  write: DeferredWrite,
  summary: string
): Promise<PermissionResult> {
  const [agent] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, write.agentUserId))
    .limit(1);
  const { createEventBackedProposal } =
    await import("./event-backed-proposal.js");
  const { proposal: row } = await createEventBackedProposal({
    // The pack is the person's: its subject is who the writes are for.
    userId: write.personId ?? write.userId,
    workspaceId: null,
    targetType: HELD_WRITES_TARGET_TYPE,
    targetId: write.agentUserId,
    proposalType: HELD_WRITES_PROPOSAL_TYPE,
    action: HELD_WRITES_PROPOSAL_TYPE,
    source: "intelligence",
    summary: `${agent?.name ?? "An agent"} reached today's limit of automatic writes — its next writes today wait here`,
    agentUserId: write.agentUserId,
    createdBy: write.agentUserId,
    governanceReason: DAILY_WRITE_CEILING_CODE,
    data: {
      day: utcDay(new Date(write.at)),
      agentUserId: write.agentUserId,
      // The pack's title names the agent from its own data (F6,
      // `heldWritesPackName`): every door that titles a proposal reads it
      // without a users join.
      ...(agent?.name ? { agentName: agent.name } : {}),
      deferredWrites: [write],
      source: "agent",
    },
  });
  return heldWriteEnvelope(row.id, summary, { ref: write.ref });
}

/**
 * Snapshot the BEFORE state of an entity for an UPDATE proposal, scoped to the
 * fields the proposed `data` actually touches. Returns `undefined` for any
 * non-entity / non-update target, when the targetId is not a real entity UUID,
 * or when the entity can't be loaded (best-effort — never blocks proposal
 * creation). The shape mirrors `RequestShapedProposalData["previousData"]`.
 */
export async function captureEntityPreviousData(
  subjectType: string,
  action: string,
  targetId: string,
  data: Record<string, unknown>
): Promise<EntityPreviousData | undefined> {
  const normalizedAction = action === "edit" ? "update" : action;
  if (subjectType !== "entity" || normalizedAction !== "update")
    return undefined;
  if (!isLikelyUUID(targetId)) return undefined;

  try {
    const [entity] = await db
      .select({
        title: entities.title,
        preview: entities.preview,
        type: entities.type,
        documentId: entities.documentId,
        homeWorkspaceId: entities.homeWorkspaceId,
        properties: entities.properties,
      })
      .from(entities)
      .where(eq(entities.id, targetId))
      .limit(1);
    if (!entity) return undefined;

    const snapshot: EntityPreviousData = {};
    if (data.title !== undefined) snapshot.title = entity.title ?? null;
    if (data.description !== undefined)
      snapshot.description = entity.preview ?? null;
    if (data.profileSlug !== undefined)
      snapshot.profileSlug = entity.type ?? null;
    if (data.documentId !== undefined)
      snapshot.documentId = entity.documentId ?? null;
    if (data.homeWorkspaceId !== undefined)
      snapshot.homeWorkspaceId = entity.homeWorkspaceId ?? null;

    // Snapshot only the property keys the proposal sets or deletes, so the
    // before-map stays scoped to what actually changes.
    const proposedProps =
      data.properties && typeof data.properties === "object"
        ? (data.properties as Record<string, unknown>)
        : {};
    const deleteKeys = Array.isArray(data.deleteProperties)
      ? (data.deleteProperties as unknown[]).filter(
          (k): k is string => typeof k === "string"
        )
      : [];
    const touchedKeys = new Set<string>([
      ...Object.keys(proposedProps),
      ...deleteKeys,
    ]);
    if (touchedKeys.size > 0) {
      const currentProps =
        entity.properties && typeof entity.properties === "object"
          ? (entity.properties as Record<string, unknown>)
          : {};
      // A key ABSENT at propose time is recorded as `null` ("was empty"):
      // `undefined` would vanish in JSON, and an unrecorded key reads as
      // UNKNOWN downstream (drift `unknown`, no before) — the newly-set field,
      // the commonest update, could then never be measured.
      const beforeProps: Record<string, unknown> = {};
      for (const key of touchedKeys) {
        beforeProps[key] = Object.hasOwn(currentProps, key)
          ? currentProps[key]
          : null;
      }
      snapshot.properties = beforeProps;
    }

    return Object.keys(snapshot).length > 0 ? snapshot : undefined;
  } catch (err) {
    logger.warn(
      { err, targetId },
      "captureEntityPreviousData failed (proposal created without before-snapshot)"
    );
    return undefined;
  }
}

/** What a skill's title reads of its row: its name and what makes it a rule. */
async function readSkillTitleRow(
  targetId: string
): Promise<(RuleSkillLike & { name: string }) | undefined> {
  const [skill] = await db
    .select({
      name: skills.name,
      slug: skills.slug,
      category: skills.category,
      metadata: skills.metadata,
      kind: skills.kind,
    })
    .from(skills)
    .where(eq(skills.id, targetId))
    .limit(1);
  return skill;
}

/**
 * The object kind a skill proposal names (`skillObjectKind`: "rule",
 * "instruction_skill" (a Skill) or "skill" (a Tool)), read from the row as
 * the reviewer knows it now; a create (no row yet) is judged on the payload
 * it will write, its kind derived as `skills.create` derives it (code present
 * makes it code). Title only: a failed read names it a skill, it never blocks
 * the proposal.
 */
export async function resolveSkillObjectKind(
  targetId: string,
  data: Record<string, unknown>
): Promise<SkillObjectKind> {
  if (isLikelyUUID(targetId)) {
    try {
      const skill = await readSkillTitleRow(targetId);
      if (skill) return skillObjectKind(skill);
    } catch (err) {
      logger.warn(
        { err, targetId },
        "resolveSkillObjectKind: skill lookup failed"
      );
    }
  }
  return skillObjectKind({
    category: typeof data.category === "string" ? data.category : null,
    metadata: data.metadata,
    slug: typeof data.slug === "string" ? data.slug : null,
    kind:
      typeof data.kind === "string"
        ? data.kind
        : typeof data.code === "string" && data.code.trim()
          ? "code"
          : "instruction",
  });
}

export async function resolveProposalTargetName(
  subjectType: string,
  targetId: string,
  data: Record<string, unknown>
): Promise<string | undefined> {
  // A session update names its session by the display name its door resolved
  // (`session-update-goal.ts`) — not by a goal it may be CHANGING.
  if (subjectType === "focus_session") {
    const named = stringField(data, "sessionName");
    if (named) return named;
  }
  // A skill is named by the name the reviewer knows it by: its CURRENT name.
  // An update patch carries `name` only when it renames, and then it is the
  // NEW name, so the inline read below would title a rename by a name nobody
  // knows yet. No row (a create) falls through to the inline name. A rule
  // kept under `rules/<ref>` is known by its ref (`skillTitleName`).
  if (subjectType === "skill" && isLikelyUUID(targetId)) {
    try {
      const skill = await readSkillTitleRow(targetId);
      const name = skill ? skillTitleName(skill) : undefined;
      if (name) return name;
    } catch (err) {
      // Title only, as for a playbook below: never blocks the proposal.
      logger.warn(
        { err, targetId },
        "resolveProposalTargetName: skill name lookup failed"
      );
    }
  }
  // A surface proposal's `title` is the door's SENTENCE (`Create Document
  // "X"`), never the object's name: read as the name it was wrapped again,
  // `Create Surface "Create Document "X""` (founder, 29 Nov 2026). Its object
  // is named by `name` (create: the body's title; attach: the surface's).
  if (subjectType === "surface") {
    return stringField(data, "name") ?? stringField(data, "label");
  }
  // An automation is named by its CURRENT name: its archive, activate and
  // update payloads carry only `automationId` (an update's patch sits in
  // `update`), so the review page titled it "Untitled" (29 Nov 2026).
  if (subjectType === "automation") {
    const automationId = isLikelyUUID(targetId)
      ? targetId
      : stringField(data, "automationId");
    if (automationId && isLikelyUUID(automationId)) {
      try {
        const [row] = await db
          .select({ name: automations.name })
          .from(automations)
          .where(eq(automations.id, automationId))
          .limit(1);
        if (row?.name) return row.name;
      } catch (err) {
        // Title only, as for a skill above: never blocks the proposal.
        logger.warn(
          { err, targetId },
          "resolveProposalTargetName: automation name lookup failed"
        );
      }
    }
  }
  const inline =
    stringField(data, "goal") ??
    stringField(data, "title") ??
    stringField(data, "name") ??
    stringField(data, "displayName") ??
    stringField(data, "label");
  if (inline) return inline;

  if (subjectType === "entity" && isLikelyUUID(targetId)) {
    try {
      const [entity] = await db
        .select({ title: entities.title, preview: entities.preview })
        .from(entities)
        .where(eq(entities.id, targetId))
        .limit(1);
      return entity?.title ?? entity?.preview ?? undefined;
    } catch {
      return undefined;
    }
  }

  // Mirror entity title lookup for focus sessions, named by the ONE
  // display-name door (title, else the goal's first line).
  if (subjectType === "focus_session" && isLikelyUUID(targetId)) {
    try {
      const [session] = await db
        .select({ title: focusSessions.title, goal: focusSessions.goal })
        .from(focusSessions)
        .where(eq(focusSessions.id, targetId))
        .limit(1);
      return session ? resolveSessionTitle(session) || undefined : undefined;
    } catch {
      return undefined;
    }
  }

  // A playbook edit carries `name` only when it renames, so a steps/settings
  // change titled itself "Update Template" with no template named.
  if (subjectType === "playbook" && isLikelyUUID(targetId)) {
    try {
      const [playbook] = await db
        .select({ name: playbooks.name })
        .from(playbooks)
        .where(eq(playbooks.id, targetId))
        .limit(1);
      return playbook?.name ?? undefined;
    } catch (err) {
      // Title only: a failed read degrades the summary to "Update Template",
      // it never blocks the proposal. Logged so it is not a silent blank.
      logger.warn(
        { err, targetId },
        "resolveProposalTargetName: playbook name lookup failed"
      );
      return undefined;
    }
  }

  // Same for a skill edit: a rewrite of its instructions or code carries no
  // `name`, so it read "Update Tool" with no tool named.
  if (subjectType === "skill" && isLikelyUUID(targetId)) {
    try {
      const [skill] = await db
        .select({ name: skills.name })
        .from(skills)
        .where(eq(skills.id, targetId))
        .limit(1);
      return skill?.name ?? undefined;
    } catch (err) {
      logger.warn(
        { err, targetId },
        "resolveProposalTargetName: skill name lookup failed"
      );
      return undefined;
    }
  }

  return undefined;
}

function stringField(
  record: Record<string, unknown>,
  key: string
): string | undefined {
  const value = record[key];
  // BACKSTOP for the title seam: an agent that XML-escaped its argument
  // (`A &amp; B`) must not put the escape into the proposal's display name.
  return typeof value === "string" && value.trim()
    ? decodeHtmlEntities(value)
    : undefined;
}
