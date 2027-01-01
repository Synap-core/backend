/**
 * Automation Governance Gate
 *
 * Closes the governance gap for the automation write path. Automation output
 * steps (`entity_create` / `entity_update`) must pass through the SAME
 * governance policy as chat-AI writes — keyed off the owning AGENT's user id —
 * so that per the agent's capabilities the write either auto-approves or
 * becomes a PENDING, ATTRIBUTED proposal in the Reactions queue.
 *
 * SHARED LADDER (no longer a fork):
 *   This door runs the SAME agent-governance ladder as the chat door
 *   (`checkPermissionOrPropose`). Steps (b)-(e) — confirm-agent → load workspace
 *   settings → `decideAgentPolicy` → verdict — are the SINGLE SOURCE OF TRUTH
 *   `resolveAgentGovernanceDecision` (@synap/database). The inline copy that
 *   used to live here (with its documented drift risk) is gone. What stays here
 *   is only this door's own concerns: step (a) RBAC + its simple deny, and the
 *   `propose` side effect (`proposeAutomationWrite`). @synap/database is the
 *   home because @synap/api → @synap/jobs (a helper in api would be a circular
 *   import for this jobs-side door), and both layers already depend on it.
 *
 * ATTRIBUTION / Reactions queue: the Reactions queue is DB-driven — the
 * proposals router lists rows WHERE status = 'pending' AND agent_user_id IS NOT
 * NULL (see packages/api/src/routers/proposals.ts). We therefore guarantee
 * attribution by writing a PENDING `proposals` row carrying `agentUserId`,
 * exactly like `createPendingProposal` does. The realtime broadcast
 * is a supplementary nudge, mirrored here for parity.
 *
 * Ladder (precedence order, all in `resolveAgentGovernanceDecision` except RBAC):
 *   1. RBAC via teamRoleAllows (effective user = owning agent's user id) — here
 *   2. CBAC capabilities allowlist (deny if the agent lacks the capability)
 *   3. ADMIN_ACTIONS → always propose
 *   4. writesRequireProposal → propose on writes
 *   5. agent-owned workspace + destructive → propose
 *   6. autoApproveFor whitelist → auto-approve (granted)
 *   7. default → propose
 *
 * NEVER loosens an existing check. When the owning agent cannot be resolved as
 * an agent user (e.g. createdBy is a plain human), governance falls back to the
 * SAME human-RBAC path a direct human write would take (teamRoleAllows only),
 * which is not a relaxation — it is identical to a human acting directly.
 */

import {
  db,
  teamRoleAllows,
  ProposalStatus,
  insertPendingProposal,
  findExistingPendingDuplicate,
  deriveProposalProjectId,
  proposals,
  entities,
  eq,
  isNull,
  and,
  inArray,
  drizzleSql,
  callingKeyAttribution,
  automations,
  automationRuns,
  desc,
  or,
  standsDeclinedSql,
  personOfOwner,
  recordRoleRequest,
  storedSpaceOf,
  teamRoleRefusalSentence,
  teamRoleWriteRefusal,
  type PlaybookRunWorkerSpec,
} from "@synap/database";
import { users } from "@synap/database/schema";
import { resolveAgentGovernanceDecision } from "@synap/database/agent-governance";
import { randomUUID } from "crypto";
import { broadcastNotification } from "./realtime-broadcast.js";
import { createLogger } from "@synap-core/core";
import {
  grantRequestKey,
  grantRequestKeys,
  requiredPermissionFor,
} from "@synap/governance-policy";
import {
  buildObjectActionTitle,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import {
  readRunSubjectIds,
  ruleBatchRunSentence,
} from "@synap-core/types/proposals";
import { ACT_OF_PERMISSION } from "@synap-core/types/grants";
import { queueReceiptReactions } from "../workers/reactions.js";
import { deterministicUuidV5 } from "./deterministic-uuid.js";
import type { ChannelDestination } from "./channel-destination.js";

const logger = createLogger({ module: "automation-governance" });

/**
 * A governance verdict that REFUSED an effect — an agent-produced trigger fired a
 * human-owned automation and the producer ladder (or a policy floor) denied or
 * would-only-propose the THEN-action, OR an entity/session write was itself denied
 * by the agent ladder. This is a GOVERNANCE OUTCOME ("policy said no"), NOT a
 * transport/infra error ("this broke"). The executor branches on it to finalize
 * the step/run as `blocked_by_policy` (calm ochre) instead of `failed` (red), and
 * the retry floor treats it as non-retryable (a policy verdict is deterministic —
 * a retry burns attempts for the identical refusal).
 *
 * MESSAGE PRESERVATION: the throw sites pass their EXISTING message strings through
 * `super(message)` unchanged, so the security suite's `.rejects.toThrow(/…/)`
 * assertions on `/confused-deputy guard/` and `/denied by producer-agent
 * governance/` still match. `kind` distinguishes a hard `deny` (a floor refused)
 * from a `review` (forcePropose turned an otherwise-auto effect into a proposal an
 * automation has no interactive surface to satisfy) — carried for callers that
 * want the nuance; the single `blocked_by_policy` status intentionally does not
 * split on it (the errorMessage already carries the human reason).
 */
export class PolicyBlockedError extends Error {
  constructor(
    public readonly kind: "deny" | "review",
    message: string
  ) {
    super(message);
    this.name = "PolicyBlockedError";
  }
}

/** Narrow an unknown caught value to a governance policy-block. */
export function isPolicyBlocked(e: unknown): e is PolicyBlockedError {
  return e instanceof PolicyBlockedError;
}

// Governance POLICY (the constants + the agent precedence ladder + PROPOSAL_TTL_DAYS)
// now lives in @synap/governance-policy — the SINGLE SOURCE OF TRUTH shared with
// checkPermissionOrPropose(). The forked mirror that used to live here is gone;
// this module keeps only the jobs-side side effects (proposeAutomationWrite).

export type AutomationGovernanceResult =
  | { granted: true }
  | { proposed: true; proposalId: string }
  | { denied: true; reason: string };

export interface AutomationGovernanceOpts {
  /**
   * The write MOVES a lifecycle status (work model W14), classified by the
   * `moveStatus` door — feeds the engine's lifecycle rungs.
   */
  lifecycleMove?: {
    intoTerminal: boolean;
    humanOnly: boolean;
    /** It takes a done or lost thing back to an open status (`reopensFinished`). */
    outOfTerminal?: boolean;
  };
  /**
   * The automation's owner (`createdBy`), the person it runs for: RBAC and the
   * proposal floor.
   */
  ownerId: string;
  /** The authoring agent (`agent_user_id`): the ladder judges it, else `ownerId`. */
  actorAgentUserId?: string | null;
  /**
   * The automation is stamped to ask first (`automationAsksFirst`): a person's
   * own run proposes its writes instead of granting them. Set from the run's
   * `RunChainContext.asksFirstWrites`, never from a payload.
   */
  asksFirstWrites?: boolean;
  workspaceId: string | null;
  /**
   * The write changes the owner's record that is in no space. `workspaceId`
   * still judges it; a request and its receipt are filed in no space, for the
   * owner, so the space's members never read the record's new values.
   */
  privateRecord?: boolean;
  subjectType: string;
  /** "create" | "update" — the write action being governed. */
  action: string;
  data: Record<string, unknown>;
  /** The automation author's OWN why (a step's configured reason) — drawn as
   * the proposal's WHY. Never a sentence the pod composes. */
  reasoning?: string;
  /**
   * The pod's own words about the write ("Automation proposed creating an
   * entity.", a lifecycle move's default) — stored as `policyReason` on the
   * envelope, never as `reasoning`, so the review never draws the mechanism as
   * the proposer's WHY.
   */
  policyReason?: string;
  /**
   * The write SUBJECT's entity profile slug (D3 — automation-door parity with
   * the chat door, which has carried this since `resolveAgentGovernanceDecision`
   * was introduced). Governs by KIND: e.g. lets a "note" write auto-approve
   * while a "lead" write on the same automation still proposes, via a
   * `target_kind: "profile"` governance_rules row. Absent → no profile-kind
   * rule can match (byte-identical to before this field existed).
   */
  subjectProfileSlug?: string | null;
  /** Provenance: the automation run that triggered this write. */
  automationRunId?: string;
  correlationId?: string;
  /** The focus session this run opened (see openRunSession) — stamped onto
   *  the created proposal so it groups under the session's reviewable card. */
  sessionId?: string;
  /**
   * Opens the run's session when it has none yet (decision d475fb8c R9).
   * Called only to file a NEW pending proposal; a write that is granted,
   * denied or deduped opens none.
   */
  openSession?: () => Promise<string | undefined>;
  /** Workflow attribution (D3a): the executing step run + flow node id, stamped
   *  onto the proposal so a rejected proposal traces to the exact step. */
  stepRunId?: string;
  nodeId?: string;
  /**
   * CONFUSED-DEPUTY GUARD (the keystone). The userId of the actor whose event
   * PRODUCED the trigger that fired this automation run (threaded from the
   * trigger matcher via the executor). When this actor is an AGENT, it is in the
   * causal chain of this write — so even if the automation OWNER is a human (the
   * `not-agent` path, which today auto-executes under owner RBAC alone), the
   * THEN-action MUST be governed against the PRODUCER agent: at minimum a
   * PROPOSAL, never an ungoverned effect. A human/system producer (or absent) is
   * a no-op — the owner path is byte-identical to before.
   */
  producerAgentUserId?: string | null;
}

export const AUTOMATION_WRITE_NEEDS_SPACE =
  "This run is in no space, and saving or changing a record needs one. Choose the space it saves to in the automation, or start it on something that belongs to a space.";

const PRIVATE_REQUEST_NOT_POSSIBLE =
  "This change to your record that is in no space needs approval, and the request would be shown to another person, so nothing was filed or changed.";

/**
 * The VERDICT half of {@link checkAutomationWriteOrPropose}: RBAC, the agent
 * ladder and the confused-deputy guard, read-only. It files nothing: the
 * proposal and the auto-approve receipt are the gate's side effects, applied
 * by {@link checkAutomationWriteOrPropose} from this verdict.
 *
 * Split out so the automation DRY RUN (`workers/automation-dry-run.ts`) says
 * whether a step would need approval through the SAME decision the live gate
 * takes, never a second ladder.
 *
 *   - `denied`  → the live gate returns `{ denied }`;
 *   - `propose` → the live gate files a PENDING proposal for `propose.agentUserId`;
 *   - `granted` → the live gate returns `{ granted }`, after filing the run's
 *                 auto-approve receipt for `receiptAgentUserId` when one is set.
 */
export type AutomationWriteDecision =
  | { verdict: "denied"; reason: string }
  | {
      verdict: "propose";
      /** Who the proposal is filed for: `proposeAutomationWrite`'s own fields. */
      propose: Pick<
        Parameters<typeof proposeAutomationWrite>[0],
        "agentUserId" | "subjectUserId" | "policyReason" | "governanceReason"
      >;
    }
  | { verdict: "granted"; receiptAgentUserId?: string };

type AutomationWriteDecisionOpts = Omit<
  AutomationGovernanceOpts,
  | "reasoning"
  | "automationRunId"
  | "correlationId"
  | "sessionId"
  | "openSession"
  | "stepRunId"
  | "nodeId"
>;

export async function decideAutomationWrite(
  opts: AutomationWriteDecisionOpts
): Promise<AutomationWriteDecision> {
  const decision = await judgeAutomationWrite(opts);
  if (decision.verdict !== "propose" || !opts.privateRecord) return decision;
  // A request in no space is also read, and decided, by the person behind the
  // AI that files it (`unplacedRequestVisibleWhere`): only the owner's own.
  const by = decision.propose.agentUserId;
  if (by === opts.ownerId || (await personOfOwner(db, by)) === opts.ownerId) {
    return decision;
  }
  return { verdict: "denied", reason: PRIVATE_REQUEST_NOT_POSSIBLE };
}

async function judgeAutomationWrite(
  opts: AutomationWriteDecisionOpts
): Promise<AutomationWriteDecision> {
  const decision = await decideAutomationWriteByLadder(opts);
  // ── ASKS FIRST (founder, 27 Dec 2026, session dacc0961): an automation
  // stamped `metadata.governance.forceProposeWrites` proposes its writes even
  // for its owner. Applied to EVERY grant the ladder gives, whichever branch
  // gave it: a person's own run, an agent's run its ladder auto-executes, a
  // run an agent produced whose ladder lifted the force. A denial and a
  // proposal stand as they are (RBAC and every floor ran first, never
  // skipped). Filed for the agent whose ladder granted it, else the owner.
  // Absent stamp: the ladder's verdict, unchanged.
  if (opts.asksFirstWrites === true && decision.verdict === "granted") {
    // The subject is the automation's owner, exactly as the ladder's own two
    // proposal branches stamp it (the column contract in schema/proposals.ts).
    const { ownerId } = opts;
    return {
      verdict: "propose",
      propose: {
        agentUserId: decision.receiptAgentUserId ?? ownerId,
        subjectUserId: ownerId,
        policyReason:
          opts.policyReason ?? "This automation asks you before it writes.",
      },
    };
  }
  return decision;
}

/** RBAC, the agent ladder and the confused-deputy guard: the verdict before ASKS FIRST. */
async function decideAutomationWriteByLadder(
  opts: AutomationWriteDecisionOpts
): Promise<AutomationWriteDecision> {
  const {
    ownerId,
    workspaceId,
    subjectType,
    action,
    policyReason,
    subjectProfileSlug,
    producerAgentUserId,
  } = opts;
  const governedId = opts.actorAgentUserId || ownerId;

  // Map action → required RBAC permission (canonical map in @synap/governance-policy).
  const requiredPermission = requiredPermissionFor(action);

  // 1. RBAC: what the owner's team role in the space answers for the act
  // (no space: refused).
  const rbac = await teamRoleAllows({
    db,
    userId: ownerId,
    workspaceId,
    act: ACT_OF_PERMISSION[requiredPermission],
  });

  if (!rbac.allowed) {
    logger.warn(
      { ownerId, workspaceId, requiredPermission, reason: rbac.reason },
      "Automation write denied by RBAC"
    );
    return {
      verdict: "denied",
      // No space to judge in: say what the person can act on.
      reason: workspaceId
        ? rbac.reason || "Permission denied"
        : AUTOMATION_WRITE_NEEDS_SPACE,
    };
  }

  // 1b. The owner's team role (design 0c7c93e2, step 4): an automation runs
  //     as its owner, so it writes no more than their role lets them write,
  //     by the same check as the gate (`teamRoleWriteRefusal`). Refused, never
  //     proposed. Past RBAC a write always has the owner's seat role.
  const refused = !rbac.role
    ? null
    : await teamRoleWriteRefusal(db, {
        personId: ownerId,
        requests: async () => {
          if (subjectType === "entity")
            return [
              await recordRoleRequest(db, {
                action: grantRequestKey(subjectType, action).action,
                workspaceId,
                data: opts.data,
                kind: subjectProfileSlug,
              }),
            ];
          const { subject, action: act } = grantRequestKey(subjectType, action);
          const id = opts.data?.id;
          // A stored row is judged where it sits, whatever the run's space.
          const stored =
            typeof id === "string" && act !== "create"
              ? await storedSpaceOf(db, subject, id)
              : undefined;
          return [
            {
              subject,
              action: act,
              workspaceId: stored === undefined ? workspaceId : stored,
              entityId: typeof id === "string" ? id : null,
              projectIds: null,
            },
          ];
        },
        actions: grantRequestKeys(subjectType, action).map((k) => k.action),
      });
  if (refused) {
    logger.warn(
      { ownerId, workspaceId, subjectType, action, key: refused.key },
      "Automation write refused by the owner's team role"
    );
    return { verdict: "denied", reason: teamRoleRefusalSentence(refused) };
  }

  // 2. Agent governance ladder — steps (b)-(e) are the SHARED SSOT
  //    `resolveAgentGovernanceDecision` (@synap/database), the SAME ladder the
  //    chat door runs. It confirms the owner is an agent user, loads the
  //    workspace settings, and applies decideAgentPolicy. Automation writes are
  //    never channel writes and never force a proposal, so the per-channel /
  //    subject-kind / forcePropose inputs are omitted; `preferAgentMetadata
  //    AutoApproveFor: false` preserves this door's workspace-only autoApproveFor.
  const gov = await resolveAgentGovernanceDecision({
    db,
    agentUserId: governedId,
    workspaceId,
    subjectType,
    action,
    // D3: thread the write subject's profile slug so a profile-KIND
    // governance_rules row (e.g. "note" auto vs "lead" propose) applies to
    // automation writes too — full parity with the chat door.
    subjectProfileSlug,
    lifecycleMove: opts.lifecycleMove,
    preferAgentMetadataAutoApproveFor: false,
  });

  if (gov.decision === "not-agent") {
    // Owner is a human (or an unresolved principal). A human-owned automation
    // write is governed by the human's RBAC only — identical to that human
    // acting directly. This is NOT a relaxation of agent governance: no agent
    // is involved, so there is nothing to attribute to an agent. RBAC above
    // already gated it.
    //
    // ── CONFUSED-DEPUTY GUARD ────────────────────────────────────────────────
    // …UNLESS an AGENT produced the trigger that fired this run. Then the agent
    // IS in the causal chain, and auto-granting here would let the human-owned
    // automation launder the agent's write into an UNGOVERNED effect. Re-resolve
    // the SAME agent ladder against the PRODUCER agent — its own rules/ceilings/
    // floors apply — with `forcePropose` so, at minimum, the THEN-action becomes
    // a PROPOSAL (never auto-executes). The proposal is attributed to the
    // PRODUCER agent (so its scorecard/ceilings account for it and the review
    // shows the right principal). If the producer does not resolve as an agent
    // user (a human/system producer), there is no agent in the chain after all
    // and we fall through to the human-RBAC grant, exactly as before.
    // Reached only for a person's own automation: an agent-authored one was
    // governed by its actor's ladder above. `!== governedId` no-ops an actor
    // that is also the producer.
    const producerInChain =
      typeof producerAgentUserId === "string" &&
      producerAgentUserId.length > 0 &&
      producerAgentUserId !== governedId;

    if (producerInChain) {
      const producerGov = await resolveAgentGovernanceDecision({
        db,
        agentUserId: producerAgentUserId as string,
        workspaceId,
        subjectType,
        action,
        subjectProfileSlug,
        // The done/lost and person-only floors, should the force be lifted.
        lifecycleMove: opts.lifecycleMove,
        // Never auto-execute a write an agent produced into a human-owned
        // automation — the founder's non-negotiable. forcePropose keeps the
        // producer's own deny-floors intact (a floor still denies) while making
        // the otherwise-auto case PROPOSE.
        forcePropose: true,
        // …and the force names its own why: the person's automation, set off
        // by this AI's change (`AGENT_SET_OFF_AUTOMATION`, a floor), never the
        // scope/identity fallback "Changes its kind" (finding 1ea9774b).
        setOffAutomation: true,
        // …except a write that stays inside the pod on an optimistic pod
        // (founder, 17 Dec 2026: only a reaction that reaches OUTSIDE is
        // gated): the resolver lifts the force there (`setOffFollowsPod`),
        // and the producer's own ladder decides.
        setOffFollowsPod: true,
        preferAgentMetadataAutoApproveFor: false,
      });

      if (producerGov.decision === "deny") {
        logger.warn(
          {
            ownerId,
            producerAgentUserId,
            workspaceId,
            eventKey: `${subjectType}.${action}`,
          },
          "Automation write denied by PRODUCER agent governance (confused-deputy guard)"
        );
        return { verdict: "denied", reason: producerGov.reason };
      }
      if (producerGov.decision === "propose") {
        return {
          verdict: "propose",
          propose: {
            agentUserId: producerAgentUserId as string,
            // The engine's sentence is the POLICY's words, not the proposer's.
            policyReason: policyReason ?? producerGov.reason,
            governanceReason: producerGov.reasonCode,
            // OWNER FLOOR (0248): this branch is reached only when the automation's
            // owning principal resolved `not-agent` — i.e. `ownerId` is the HUMAN.
            subjectUserId: ownerId,
          },
        };
      }
      if (producerGov.decision === "execute") {
        // Reachable only with the force lifted (an internal write on an
        // optimistic pod, `setOffFollowsPod`):
        // the producer's ladder applied it, so its receipt is the producer's,
        // with Undo like any write that agent made directly.
        return {
          verdict: "granted",
          receiptAgentUserId: producerAgentUserId as string,
        };
      }
      // `"not-agent"` means the producer is not an agent → fall through to grant.
    }

    // (ASKS FIRST is applied by `decideAutomationWrite` to this grant and
    // to every other one below.)
    return { verdict: "granted" };
  }

  if (gov.decision === "deny") {
    logger.warn(
      {
        ownerId,
        agentUserId: governedId,
        workspaceId,
        eventKey: `${subjectType}.${action}`,
      },
      "Automation write denied by agent governance policy"
    );
    return { verdict: "denied", reason: gov.reason };
  }

  if (gov.decision === "propose") {
    return {
      verdict: "propose",
      propose: {
        agentUserId: governedId,
        subjectUserId: ownerId,
        // gov.reason carries the per-branch default (the POLICY's words, never
        // the proposer's WHY); undefined for the plain default-propose case.
        policyReason: policyReason ?? gov.reason,
        // gov.reasonCode is the STRUCTURED companion (the PROPOSE_REASON key, e.g.
        // "DAILY_WRITE_CEILING") — persisted to `governance_reason` so the review
        // UI can branch on WHY, exactly as the chat door stamps it in permission-check.
        governanceReason: gov.reasonCode,
      },
    };
  }

  // gov.decision === "execute": auto-approved → the caller may write directly,
  // after the RUN's auto-approve receipt is filed (see the helper's contract
  // for why it is per RUN and not per row).
  return { verdict: "granted", receiptAgentUserId: governedId };
}

/**
 * Governance gate for automation entity writes: {@link decideAutomationWrite}
 * plus its side effects.
 *
 * Returns:
 *   - { granted }  → the caller MAY perform the direct write.
 *   - { proposed } → a PENDING attributed proposal was created; the caller must
 *                    NOT write. The change awaits human review in Reactions.
 *   - { denied }   → RBAC / capabilities forbid the action; the caller must NOT
 *                    write and should surface the reason.
 */
export async function checkAutomationWriteOrPropose(
  opts: AutomationGovernanceOpts
): Promise<AutomationGovernanceResult> {
  const {
    workspaceId,
    subjectType,
    action,
    data,
    reasoning,
    automationRunId,
    correlationId,
    sessionId,
    openSession,
    stepRunId,
    nodeId,
  } = opts;

  const decision = await decideAutomationWrite(opts);

  if (decision.verdict === "denied") {
    return { denied: true, reason: decision.reason };
  }

  const { ownerId } = opts;
  // Where the request and receipt are filed: see `privateRecord`.
  const filedIn = opts.privateRecord ? null : workspaceId;

  if (decision.verdict === "propose") {
    return proposeAutomationWrite({
      ...decision.propose,
      // `sourceId` is the person it is for: the review ladder's owner rung.
      ...(opts.privateRecord
        ? { subjectUserId: ownerId, sourceId: ownerId }
        : {}),
      workspaceId: filedIn,
      subjectType,
      action,
      data,
      reasoning,
      automationRunId,
      correlationId,
      sessionId,
      openSession,
      stepRunId,
      nodeId,
    });
  }

  // Granted. File the RUN's auto-approve receipt first when the ladder
  // executed it, so an auto-approved automation write is packaged the same
  // way a proposed one is.
  if (decision.receiptAgentUserId) {
    await recordAutomationAutoApproveReceipt({
      agentUserId: decision.receiptAgentUserId,
      ownerId: opts.ownerId,
      workspaceId: filedIn,
      subjectType,
      action,
      automationRunId,
      correlationId,
      sessionId,
      stepRunId,
      nodeId,
    });
  }
  return { granted: true };
}

/**
 * AUTO-APPROVE RECEIPT for the automation door — the missing half of the
 * governance ledger on this path.
 *
 * The chat door records an `AUTO_APPROVED` `proposals` row for every write the
 * ladder auto-executes (permission-check's `_autoApprove` branch), which is what
 * makes "what did this agent do, ungated" answerable. The automation door filed
 * NOTHING on `decision === "execute"` — it returned `{ granted: true }` and the
 * caller wrote directly. Since `entity.create` sits in DEFAULT_AUTO_APPROVE,
 * that is the DEFAULT path for automation entity writes, which is exactly why
 * `stepRunId` measured 0% across 2961 proposals on 2026-09-03: the only door
 * that ever sets that column is the automation PROPOSE path, and automations
 * almost never propose.
 *
 * ── PER RUN, NOT PER ROW (measured) ──────────────────────────────────────────
 * A receipt per WRITE would mirror the chat door exactly, and it is the wrong
 * shape here. `checkAutomationWriteOrPropose` is called once per output-step
 * EXECUTION, and `automation-executor.ts` runs an output step once per loop item
 * with `MAX_LOOP_ITERATIONS = 100`. So a single loop node can auto-approve 100
 * writes, and a run with several such nodes multiplies from there — against a
 * whole-pod census of 2961 proposal rows, one busy nightly automation would
 * dominate the table and the review queue's counts. A per-row receipt buys
 * per-row `nodeId` precision at the cost of making the ledger unreadable.
 *
 * So: ONE receipt per automation run, carrying the step/node attribution of the
 * FIRST auto-approved write in that run, and `writeAction`/`subjectType` of that
 * same first write. It answers "this run performed ungated writes, here is the
 * agent, the session, the project and the step it started at" at a fixed cost of
 * one row per run. Per-step detail remains in `automation_step_runs`, which is
 * the table that already owns it.
 *
 * IDEMPOTENCY, two layers, both needed:
 *   - an in-process memo, so the other 99 loop iterations cost NOTHING (no probe,
 *     no insert) — this is what keeps the hoist off the hot path;
 *   - a DB probe on (targetType, targetId) for the memo's cold cases: a pg-boss
 *     step redelivery, or a run whose steps span worker processes.
 *
 * BEST-EFFORT by contract, exactly like the chat door's receipt: a failure here
 * is logged and swallowed. The primary durable audit of an auto-approved write
 * is the event spine, and an audit-row failure must never turn a granted write
 * into a denied one.
 */
const AUTO_APPROVE_RECEIPT_TARGET_TYPE = "automation_run";
const AUTO_APPROVE_RECEIPT_PROPOSAL_TYPE = "automation_run.auto_approved";

/** Runs whose receipt this process has already filed (or found). */
const receiptedRuns = new Set<string>();
/** Bound the set — a long-lived worker would otherwise retain every run id. */
const RECEIPTED_RUNS_MAX = 2000;

/** Test seam — drops the per-process receipt memo. Never called in production. */
export function __resetAutomationAutoApproveReceipts(): void {
  receiptedRuns.clear();
}

async function recordAutomationAutoApproveReceipt(opts: {
  agentUserId: string;
  /** Whose automation ran: they find the receipt, whichever AI set it off. */
  ownerId: string;
  workspaceId: string | null;
  subjectType: string;
  action: string;
  automationRunId?: string;
  correlationId?: string;
  sessionId?: string;
  stepRunId?: string;
  nodeId?: string;
}): Promise<void> {
  const { automationRunId, ownerId } = opts;
  // No run id → no stable per-run identity to dedup on. Filing an undedupable
  // row per write is the exact volume failure this shape exists to avoid, so
  // skip rather than guess. (Every real automation write carries one.)
  if (!automationRunId) return;
  if (receiptedRuns.has(automationRunId)) return;

  try {
    const [existing] = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, AUTO_APPROVE_RECEIPT_TARGET_TYPE),
          eq(proposals.targetId, automationRunId)
        )
      )
      .limit(1);
    if (existing) {
      receiptedRuns.add(automationRunId);
      return;
    }

    // PROJECT LENS: the SAME shared derivation both other doors use — never a
    // third copy (re-implementation per door is what produced the measured
    // 0-of-670 `projectId` coverage).
    const projectId = await deriveProposalProjectId({
      sessionId: opts.sessionId ?? null,
    });

    const receiptId = randomUUID();
    await db.insert(proposals).values({
      id: receiptId,
      workspaceId: opts.workspaceId,
      targetType: AUTO_APPROVE_RECEIPT_TARGET_TYPE,
      targetId: automationRunId,
      proposalType: AUTO_APPROVE_RECEIPT_PROPOSAL_TYPE,
      data: {
        automationRunId,
        agentUserId: opts.agentUserId,
        authorshipMode: "autonomous",
        source: "automation",
        // The FIRST auto-approved write of the run — what this receipt is
        // anchored to. Later writes in the same run are covered by the run, not
        // enumerated here (see the per-run rationale above).
        firstWrite: {
          subjectType: opts.subjectType,
          writeAction: opts.action,
          ...(opts.stepRunId ? { stepRunId: opts.stepRunId } : {}),
          ...(opts.nodeId ? { nodeId: opts.nodeId } : {}),
        },
        _autoApprove: {
          approvedAt: new Date().toISOString(),
          approvedBy: "system:auto_approve",
          scope: "run",
        },
      },
      status: ProposalStatus.AUTO_APPROVED,
      createdBy: opts.agentUserId,
      agentUserId: opts.agentUserId,
      subjectUserId: ownerId,
      correlationId: opts.correlationId ?? randomUUID(),
      sessionId: opts.sessionId ?? undefined,
      projectId: projectId ?? undefined,
      stepRunId: opts.stepRunId ?? undefined,
      nodeId: opts.nodeId ?? undefined,
      // KEY ATTRIBUTION (0346). A run executes outside any key request, so
      // this is `{}` today; spread here so the one rule holds at every door.
      ...callingKeyAttribution(),
    });
    // Born decided: the rules that listen to an approval are queued here
    // (its insert owes no transition). Best-effort, never throws.
    await queueReceiptReactions(receiptId);
    receiptedRuns.add(automationRunId);
    if (receiptedRuns.size > RECEIPTED_RUNS_MAX) {
      const oldest = receiptedRuns.values().next();
      if (!oldest.done) receiptedRuns.delete(oldest.value);
    }
  } catch (err) {
    logger.error(
      {
        err,
        automationRunId,
        workspaceId: opts.workspaceId,
        agentUserId: opts.agentUserId,
      },
      "Automation auto-approve receipt insert failed (write still granted; event spine remains the primary audit)"
    );
  }
}

/**
 * CONFUSED-DEPUTY GUARD for the NON-ENTITY effect nodes: facet_attach/update/
 * detach, relation_create, the capability/skill/command/playbook_run steps, AND
 * the two DIRECT-effect output nodes that reach a trust boundary without a
 * capability dispatch — `webhook` (external POST with the owner's vault creds) and
 * `channel_message` (post under the owner's identity, may mirror externally).
 *
 * The 3 entity/session write nodes close the confused-deputy leak INSIDE
 * `checkAutomationWriteOrPropose` (they re-resolve the producer ladder and file a
 * PROPOSAL). The rest run as the automation's own principal (`ownerId` for
 * skill/capability/command/playbook/webhook/channel_message, `actingUserId` for
 * facet/relation) — so on the OBSERVATIONS path (human principal + agent producer)
 * they would run under OWNER-BYPASS, ungoverned: the exact leak the entity guard
 * closes, one door over. This helper extends the SAME cross-check to those nodes.
 * (webhook/channel_message were originally missed because they emit directly
 * rather than through the capability gate — a fail-closed backstop over an
 * explicit reviewed-types allowlist now prevents a future node from slipping the
 * same way; see PRODUCER_REVIEWED_OUTPUT_TYPES in steps/output.ts.)
 *
 * It does NOT build a proposal: an entity-shaped `proposals` row (what
 * `proposeAutomationWrite` writes) cannot be applied by the approve-executors for
 * a relation / facet / capability, and automations have no interactive review
 * surface anyway — which is exactly WHY `dispatchViaCapabilityRouter` already
 * FAILS CLOSED (suppressProposal → `deny`; a `proposed` verdict throws). So this
 * returns a verdict and the CALLERS fail closed on a block (throw), matching that
 * established behavior. The result: an agent anywhere in the causal chain ⇒ these
 * effects are governed (blocked here), never auto-executed under owner-bypass.
 *
 * Mirrors `checkAutomationWriteOrPropose`'s guard EXACTLY:
 *   - fires only when a producer agent is in the chain AND distinct from the
 *     principal the effect runs as (`producer !== principalUserId`);
 *   - only when that principal is a HUMAN (`not-agent`) — an agent principal's
 *     OWN ladder already governs the dispatch (guardrail: agent-owned automations
 *     are unchanged);
 *   - `forcePropose` keeps the producer's deny-floors intact (a floor still
 *     denies) while turning an otherwise-auto effect into a block.
 *
 * Absent / human / system producer (or producer === principal) → `{ proceed }`,
 * byte-identical to before this guard existed.
 */
export type ProducerEffectGuardResult =
  { proceed: true } | { block: true; kind: "deny" | "review"; reason?: string };

export async function guardProducerEffect(opts: {
  producerAgentUserId?: string | null;
  /**
   * The principal the effect would otherwise run / be governed as — `ownerId`
   * for skill/capability/command/playbook (they dispatch as the owner), or
   * `actingUserId` for the facet/relation output verbs.
   */
  principalUserId: string;
  workspaceId: string | null;
  subjectType: string;
  action: string;
  subjectProfileSlug?: string | null;
}): Promise<ProducerEffectGuardResult> {
  const {
    producerAgentUserId,
    principalUserId,
    workspaceId,
    subjectType,
    action,
    subjectProfileSlug,
  } = opts;

  const producerInChain =
    typeof producerAgentUserId === "string" &&
    producerAgentUserId.length > 0 &&
    producerAgentUserId !== principalUserId;
  // Fast path: no distinct producer agent → zero DB work, unchanged behavior.
  if (!producerInChain) return { proceed: true };

  // Only the HUMAN-principal owner-bypass case leaks. If the principal is itself
  // an agent, its own ladder already governs the dispatch — mirror the entity
  // guard, whose cross-check runs only in the `not-agent` branch. (Guardrail: do
  // not change behavior for agent-owned automations.)
  const principalGov = await resolveAgentGovernanceDecision({
    db,
    agentUserId: principalUserId,
    workspaceId,
    subjectType,
    action,
    subjectProfileSlug,
    preferAgentMetadataAutoApproveFor: false,
  });
  if (principalGov.decision !== "not-agent") return { proceed: true };

  // Human principal + agent producer in the chain → govern against the PRODUCER
  // with forcePropose. A floor still denies; everything else becomes a block
  // (the callers fail closed). The optimistic pod does NOT lift this force:
  // these steps are named by a verb id (`entity_facet.attach`, a capability's
  // own name), not a typed gate door, so no reach can be read for them.
  const producerGov = await resolveAgentGovernanceDecision({
    db,
    agentUserId: producerAgentUserId as string,
    workspaceId,
    subjectType,
    action,
    subjectProfileSlug,
    forcePropose: true,
    preferAgentMetadataAutoApproveFor: false,
  });
  if (producerGov.decision === "deny") {
    return { block: true, kind: "deny", reason: producerGov.reason };
  }
  if (producerGov.decision === "propose") {
    // forcePropose turned an otherwise-auto effect into a proposal — fail closed
    // as "needs review" (automations have no interactive review surface).
    return { block: true, kind: "review", reason: producerGov.reason };
  }
  // `not-agent` (producer is not an agent) or the `execute` case that
  // forcePropose makes unreachable → nothing to govern against; proceed.
  return { proceed: true };
}

/**
 * OUTWARD STEPS OF AN AGENT'S AUTOMATION (H2 of the Simple/Careful research).
 *
 * `guardProducerEffect` covers a PERSON's automation set off by an agent. It
 * says nothing about a run judged under its AGENT's rules
 * (`resolveAutomationPrincipal`: an agent's automation the owner never
 * approved in this exact definition, edited since, asked for by an agent, or
 * fired by its own agent's event). Such a run executes as its owner (the
 * webhook resolves the owner's vault references, the channel post is under the
 * owner's name), so before this guard its outward steps sent with no rung of
 * the agent's ladder consulted at all: the entity writes of the same run were
 * judged, the webhook beside them was not.
 *
 * Governed here as outward: the keys are on the engine's outward floor
 * (`NAMED_RULE_ONLY_EVENT_KEYS`) and, since act types, are `send_outside`,
 * floored at rung 2.52: no rule, not even one naming the send, lets it go
 * without a person. A
 * `propose` or `deny` blocks the step and the caller fails closed, exactly as
 * a capability step of the same run does on a propose verdict (automations
 * have no interactive review surface).
 *
 * `governedAgentUserId` null (a person's own automation, or an agent's one the
 * owner approved in this exact definition) → `{ proceed }`, unchanged. (Writes
 * are another matter: an automation stamped `forceProposeWrites` asks first even
 * for its owner, `decideAutomationWrite`; founder, 27 Dec 2026, session dacc0961.
 * This outward guard is not widened by it.)
 */
export async function guardAgentOutwardEffect(opts: {
  /** The run's governed agent: `RunChainContext.actorAgentUserId`. */
  governedAgentUserId?: string | null;
  workspaceId: string | null;
  /** An outward key only: each is on the engine's outward floor. */
  subjectType: "webhook" | "channel_message";
  action: "send";
}): Promise<ProducerEffectGuardResult> {
  const { governedAgentUserId, workspaceId, subjectType, action } = opts;
  if (!governedAgentUserId) return { proceed: true };
  const gov = await resolveAgentGovernanceDecision({
    db,
    agentUserId: governedAgentUserId,
    workspaceId,
    subjectType,
    action,
    preferAgentMetadataAutoApproveFor: false,
  });
  if (gov.decision === "execute") return { proceed: true };
  if (gov.decision === "deny") {
    return { block: true, kind: "deny", reason: gov.reason };
  }
  // `propose`, or a governed id that no longer resolves as an agent: fail
  // closed. The principal resolver named this agent; an unreadable one is not
  // "the owner".
  return {
    block: true,
    kind: "review",
    reason: gov.decision === "propose" ? gov.reason : undefined,
  };
}

/**
 * ASKS FIRST, for the sends an automation makes outside the governed write
 * doors: a `webhook`, a `fetch` that writes, a `channel_message` (founder,
 * 27 Dec 2026, session dacc0961: an automation stamped `forceProposeWrites`
 * makes no write without its owner's yes). Under the stamp the step does not
 * send: it files ONE proposal holding the PLAN (what would leave, and where),
 * and the owner's approval sends exactly that plan, once
 * (`utils/asks-first-send.ts`, run by the api's `automation.send` executor).
 * The confused-deputy and agent-outward guards run BEFORE this and keep
 * blocking as they did: asks first only turns what would otherwise be sent
 * into a proposal.
 *
 * THE PLAN HOLDS NO SECRET. Headers keep a `vault://` reference as written;
 * the secret is resolved at approval, under the automation owner, after the
 * SSRF check runs again.
 *
 * FILED IN NO SPACE, for the owner (`sourceId`, `subjectUserId`): a request in
 * no space is read by its person and by a pod admin (`unplacedRequestVisibleWhere`,
 * pod-wide policy), so a pod admin can read the plan (its non-secret headers and
 * the run data in its body; never a `vault://` secret). Only the owner decides
 * it (the review ladder's send rung). The run's space travels in the plan, for
 * the approval.
 *
 * IT EXPIRES ({@link ASKS_FIRST_SEND_LIFETIME_HOURS}): a send planned from a
 * run's data is a moment that passes; approved days later it would send stale
 * data. Set as the row's `expiresAt`, NOT as the `ephemeral` class: that class
 * also dies with its session, and the run closes its own session when it
 * finishes, which would end the request before anyone saw it.
 */
export const ASKS_FIRST_SEND_PROPOSAL_TYPE = "automation.send";

/** How long a planned send stays answerable (the `ephemeral` class's 24 h). */
export const ASKS_FIRST_SEND_LIFETIME_HOURS = 24;

/**
 * A post that wakes an agent stays refused under the stamp: the agent's turn
 * belongs to the run (its chain, its budget, its session), which is over by
 * the time the owner answers.
 */
export const ASKS_FIRST_WAKE_REFUSAL =
  "this automation asks you before it writes, and a post that wakes an agent cannot wait for your yes. Nothing was posted.";

/** A request a `webhook` or a writing `fetch` would send, before any secret. */
export interface AsksFirstHttpPlan {
  kind: "http";
  /** The step that planned it. */
  step: "webhook" | "fetch";
  method: string;
  /** The URL it requests, templates resolved. */
  url: string;
  /** The URL as written in the node: the only origin a vault secret may go to. */
  authoredUrl: string | null;
  /**
   * Headers as they will be sent, templates resolved. A `vault://` reference
   * is kept as the reference: its secret is never in the plan.
   */
  headers: Record<string, string>;
  /** The node's headers as written: which references the author wrote. */
  authoredHeaders: Record<string, unknown>;
  /** The body as it will be sent, or null. */
  body: string | null;
}

/** A `channel_message` post, its room planned (`utils/channel-destination.ts`). */
export interface AsksFirstChannelPlan {
  kind: "channel_post";
  destination: ChannelDestination;
  content: string;
  /** The message metadata, as the live step composes it. */
  metadata: Record<string, unknown>;
}

export type AsksFirstSendPlan = AsksFirstHttpPlan | AsksFirstChannelPlan;

/** What the proposal stores (`proposals.data.data`). */
export type AsksFirstSendPayload = AsksFirstSendPlan & {
  automationId: string;
  /** The run's own space: where the approval re-checks and opens the room. */
  runWorkspaceId: string | null;
};

/**
 * File the proposal an asks-first send owes. One per place in the run (run,
 * node, loop iteration), in ANY status: a redelivered step returns the one it
 * filed, and two iterations of a loop never share one.
 */
export async function proposeAsksFirstSend(opts: {
  ownerId: string;
  runWorkspaceId: string | null;
  automationId: string;
  plan: AsksFirstSendPlan;
  /** The step's place in its run: run, node, loop iteration. */
  placeKey: string;
  automationRunId?: string;
  correlationId?: string;
  sessionId?: string;
  openSession?: () => Promise<string | undefined>;
  stepRunId?: string;
  nodeId?: string;
}): Promise<{ proposalId: string; deduped: boolean }> {
  const { ownerId, plan } = opts;
  const payload: AsksFirstSendPayload = {
    ...plan,
    automationId: opts.automationId,
    runWorkspaceId: opts.runWorkspaceId,
  };
  const result = await proposeAutomationWrite({
    agentUserId: ownerId,
    subjectUserId: ownerId,
    sourceId: ownerId,
    workspaceId: null,
    subjectType: plan.kind === "http" ? "webhook" : "channel_message",
    action: ASKS_FIRST_SEND_PROPOSAL_TYPE,
    data: payload as unknown as Record<string, unknown>,
    policyReason:
      plan.kind === "http"
        ? "This automation asks you before it sends a request outside the pod."
        : "This automation asks you before it posts a message.",
    automationRunId: opts.automationRunId,
    correlationId: opts.correlationId,
    sessionId: opts.sessionId,
    openSession: opts.openSession,
    stepRunId: opts.stepRunId,
    nodeId: opts.nodeId,
    placeId: deterministicUuidV5(`asks_first_send:${opts.placeKey}`),
    expiresAt: new Date(
      Date.now() + ASKS_FIRST_SEND_LIFETIME_HOURS * 60 * 60 * 1000
    ),
  });
  return { proposalId: result.proposalId, deduped: result.deduped === true };
}

/**
 * Tell the person a NEW proposal is waiting: the realtime `proposal:created`
 * nudge (the `proposal.created` FACT is owed by `insertPendingProposal`, in the
 * insert's transaction). The Reactions queue itself is DB-driven,
 * so a failed broadcast never blocks governance — it is logged, not thrown.
 * Callers skip it on a dedup hit: the existing row already announced itself.
 */
async function announceProposal(p: {
  proposalId: string;
  userId: string;
  targetType: string;
  targetId: string | null | undefined;
  changeType: string;
}): Promise<void> {
  try {
    await broadcastNotification({
      userId: p.userId,
      requestId: p.proposalId,
      message: {
        type: "proposal:created",
        data: {
          proposalId: p.proposalId,
          targetType: p.targetType,
          targetId: p.targetId,
          changeType: p.changeType,
          status: ProposalStatus.PENDING,
        },
        requestId: p.proposalId,
        status: "success",
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    logger.warn(
      { err, proposalId: p.proposalId },
      "proposal:created broadcast failed (the queue is DB-driven; continuing)"
    );
  }
}

/**
 * Create a PENDING proposal attributed to the owning agent and surface it in
 * the Reactions queue. Mirrors createPendingProposal's persisted shape
 * (status=pending, agentUserId, TTL, broadcast, the owed `proposal.created`) so automation
 * proposals are indistinguishable from chat-AI proposals in the queue.
 */
async function proposeAutomationWrite(opts: {
  agentUserId: string;
  workspaceId: string | null;
  subjectType: string;
  action: string;
  data: Record<string, unknown>;
  reasoning?: string;
  /** The pod's own words about the write — stored as `policyReason`. */
  policyReason?: string;
  /** Structured governance reason (the PROPOSE_REASON key from gov.reasonCode) —
   *  persisted to `governance_reason`, mirroring the chat door. */
  governanceReason?: string;
  automationRunId?: string;
  correlationId?: string;
  /** The focus session this run opened — stamped onto the proposal row so it
   *  groups under the session's reviewable card. */
  sessionId?: string;
  /** Opens the run's session when `sessionId` is absent (see
   *  AutomationGovernanceOpts.openSession). */
  openSession?: () => Promise<string | undefined>;
  /** Workflow attribution (D3a): the executing step run + flow node id. */
  stepRunId?: string;
  nodeId?: string;
  /**
   * OWNER FLOOR (0248) — the EFFECTIVE USER of the principal this write runs
   * under. Passed by the confused-deputy branch, where the automation's owning
   * principal IS a human and the agent is only the step's author. Omitted on
   * the owner-is-an-agent branch, where the agent is its own principal and the
   * fallback below is `agentUserId`. Never `users.createdByUserId` — see the
   * column contract in `schema/proposals.ts`.
   */
  subjectUserId?: string | null;
  /** The person a request about their private record is for. */
  sourceId?: string;
  /**
   * The write's own place in its run, as a stable id (an asks-first send:
   * run, node, loop iteration). Given: it is the row's `targetId`, and a
   * proposal already filed for it, in ANY status, is returned instead of a
   * second; the (stepRunId, nodeId) check is skipped, because a loop body
   * shares one step run across its iterations.
   */
  placeId?: string;
  /** The row's expiry (an asks-first send lapses; see its filing door). */
  expiresAt?: Date;
}): Promise<{ proposed: true; proposalId: string; deduped?: boolean }> {
  const {
    agentUserId,
    workspaceId,
    subjectType,
    action,
    data,
    reasoning,
    policyReason,
    governanceReason,
    automationRunId,
    correlationId,
    stepRunId,
    nodeId,
  } = opts;

  // STEP-RUN IDEMPOTENCY (the pg-boss hole): the automation queue retries steps
  // (retryLimit:3) with NO idempotency, so a redelivered step would re-propose.
  // A (stepRunId, nodeId) pair identifies exactly one flow-node execution, so if
  // a proposal already exists for it — in ANY status (a redelivery must not
  // re-propose even when the first attempt was already approved/rejected) —
  // return it instead of creating a second. Runs BEFORE the governance write.
  const singularType = subjectType.endsWith("s")
    ? subjectType.slice(0, -1)
    : subjectType;
  if (opts.placeId) {
    const [existing] = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, singularType),
          eq(proposals.targetId, opts.placeId),
          eq(proposals.proposalType, action)
        )
      )
      .limit(1);
    if (existing) {
      return { proposed: true, proposalId: existing.id, deduped: true };
    }
  } else if (stepRunId && nodeId) {
    const [existing] = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(eq(proposals.stepRunId, stepRunId), eq(proposals.nodeId, nodeId))
      )
      .limit(1);
    if (existing) {
      return { proposed: true, proposalId: existing.id, deduped: true };
    }
  }

  const targetId = String(
    opts.placeId ?? data.entityId ?? data.documentId ?? data.id ?? randomUUID()
  );
  const resolvedCorrelationId = correlationId ?? randomUUID();

  // Shared PENDING-proposal INSERT (SSOT in @synap/database) — the same row
  // shape the chat-AI path uses via createPendingProposal. The hand-mirrored
  // insert that used to live here (with its documented drift risk) is gone; the
  // automation-specific `data` payload + side effects below stay here.
  // ENVELOPE SHAPE (bug fix): the approve executors read the write payload from
  // the REQUEST-SHAPED envelope `proposal.data.data` — the shape the canonical
  // chat door (`checkPermissionOrPropose` → `createProposal`) stores. This door
  // used to persist the payload FLAT, so approving a proposal-gated automation
  // `entity.create` threw "Entity proposal is missing profileSlug" and the
  // proposal could never be applied. We now emit the same request-shaped
  // envelope: `{ targetType, targetId, changeType, data: <payload>, reasoning,
  // correlationId }`. The automation-specific top-level keys (`source`,
  // `agentUserId`, `authorshipMode`, `automationRunId`) are UNCHANGED and stay
  // at the top level, so every existing reader of those keys is unaffected — the
  // only keys that moved are the write payload's own, which is exactly what the
  // approve side was already looking for one level down.
  const proposalData: Record<string, unknown> = {
    targetType: singularType,
    targetId,
    changeType: action,
    data,
    source: "automation",
    agentUserId,
    // autonomous: an agent acted on its own (no human in the loop for
    // automation runs). Mirrors deriveAuthorshipMode(undefined, agentUserId).
    authorshipMode: "autonomous",
    // No placeholder WHY: "matched no auto-approve rule" describes the
    // mechanism, not a cause (`automationWriteSentence` in
    // @synap-core/types/proposals recognises it on rows written before).
    ...(reasoning ? { reasoning } : {}),
    ...(policyReason ? { policyReason } : {}),
    correlationId: resolvedCorrelationId,
    ...(automationRunId ? { automationRunId } : {}),
    ...(opts.sourceId ? { sourceId: opts.sourceId } : {}),
  };

  // Only a NEW pending proposal opens the run's session (decision d475fb8c
  // R9). A change already pending (the same webhook event again: the run id
  // is not in the fingerprint) is returned and opens nothing. Two runs racing
  // past this peek both open one; the loser's insert returns the winner's row.
  if (!opts.sessionId && opts.openSession) {
    const pending = await findExistingPendingDuplicate(
      {
        workspaceId,
        targetType: singularType,
        targetId,
        proposalType: action,
        data: proposalData,
        agentUserId,
      },
      db
    );
    if (pending) {
      logger.info(
        { proposalId: pending.id, agentUserId, workspaceId, deduped: true },
        "Automation write matched an existing pending proposal (deduped)"
      );
      return { proposed: true, proposalId: pending.id, deduped: true };
    }
  }
  const sessionId = opts.sessionId ?? (await opts.openSession?.());

  // OWNER FLOOR (0248) — the EFFECTIVE USER of the acting principal. An
  // automation run has no request context, so unlike every other door there is
  // no `ctx.userId` to read. This door's own RBAC ladder already answers it:
  // step 1 above runs `teamRoleAllows` with "effective user = owning agent's
  // user id". So the fallback is `agentUserId` — the agent IS its own effective
  // principal here.
  //
  // IT USED TO BE `ownerRow.createdByUserId` AND THAT WAS A DEFECT. That column
  // is the ACCOUNTABILITY anchor (who created the agent), not the LINKAGE, and
  // every agent has one. Writing it here made a POD-WIDE agent — which acts as
  // its own principal by construction (`linkedUserId: null`) — indistinguishable
  // on the row from a human-linked one, so the principal reading (see the column
  // contract in `schema/proposals.ts`) rendered "Scout · for Antoine" for a
  // delegation that never happened.
  //
  // THE FLOOR IS UNCHANGED BY THIS. Reading 1 of the contract resolves an
  // agent-valued `subjectUserId` through that agent's `users.createdByUserId` —
  // which lands on exactly the human this line used to write. Same reviewer,
  // honest linkage.
  //
  // The SAME row also carries rung 3.5 of the project ladder — the agent's
  // DECLARED sticky project focus (`agentMetadata.focusProjectId`, set only by
  // `synap_set_project_focus`). Read here rather than through @synap/api's
  // `getAgentFocusProjectId` because jobs cannot import api (api → jobs); it is
  // the same field, fetched in the same single query, so this adds no round trip.
  // Without it an automation proposal — which frequently has no session and no
  // channel — could never reach the declared focus, which is precisely the rung
  // the hand-rolled proposal ladder was missing.
  const subjectUserId = opts.subjectUserId ?? agentUserId;
  let focusProjectId: string | null = null;
  const [ownerRow] = await db
    .select({
      agentMetadata: users.agentMetadata,
    })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  {
    const meta = ownerRow?.agentMetadata as
      { focusProjectId?: string } | null | undefined;
    focusProjectId = meta?.focusProjectId ?? null;
  }

  const { proposal, deduped } = await insertPendingProposal({
    workspaceId,
    targetType: singularType,
    targetId,
    proposalType: action,
    data: proposalData,
    createdBy: agentUserId,
    agentUserId,
    subjectUserId,
    // Who `proposal.created` is by: the matcher reads it as the producer.
    factUserId: agentUserId,
    focusProjectId,
    correlationId: resolvedCorrelationId,
    sessionId: sessionId ?? null,
    stepRunId: stepRunId ?? null,
    nodeId: nodeId ?? null,
    governanceReason: governanceReason ?? null,
    ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}),
  });

  // Supplementary realtime nudge — the Reactions queue itself is DB-driven, so
  // a broadcast failure must never block governance. Skipped on a dedup hit: the
  // pre-existing row already broadcast these when it was first created.
  if (!deduped) {
    await announceProposal({
      proposalId: proposal.id,
      userId: agentUserId,
      targetType: singularType,
      targetId,
      changeType: action,
    });
  }

  logger.info(
    {
      proposalId: proposal.id,
      agentUserId,
      workspaceId,
      eventKey: `${subjectType}.${action}`,
      deduped,
    },
    deduped
      ? "Automation write matched an existing pending proposal (deduped)"
      : "Automation write routed to attributed proposal"
  );

  return {
    proposed: true,
    proposalId: proposal.id,
    ...(deduped ? { deduped: true } : {}),
  };
}

/**
 * PROPOSE-MODE `playbook_run` — file the governed proposal a propose-mode rule
 * owes instead of starting a run.
 *
 * WHY NOT `checkPermissionOrPropose`. The gate decides propose-vs-execute from
 * the ACTOR's ladder, and a human-owned rule takes the human path and EXECUTES
 * (its `forcePropose` is honoured only on AI paths). Propose mode is the
 * rule's own instruction — "never start this, ask me" — so it must propose for
 * every owner. What it reuses is the existing proposal machinery, unchanged:
 *   - the row: `insertPendingProposal` (the SSOT insert every door uses);
 *   - the TYPE: `playbook/run` (targetType `playbook`, proposalType `run`) — the
 *     very type the gate files for a proposed `playbooks.run`, so approval runs
 *     the existing `playbook/run` executor, which replays `playbooks.run` →
 *     `runPlaybook` (visibility, write floor, subject IDOR guard, runs feed);
 *   - the payload: the gate's request-shaped envelope (`data.data` carries
 *     `playbookId`/`params`/`subjectId`) — the executor reads exactly that.
 *
 * DEDUP — ONE pending proposal per (playbook, subject), whichever rule files
 * it. A rule that fires again on the same subject while its proposal still
 * waits returns the pending one with `deduped: true` (the step records
 * `skipped / already_proposed`); so does ANOTHER rule that would start the
 * same thing ({@link joinSameStart} says what "the same" is), and the pending
 * one keeps that this rule asked too. Fires about one subject take a lock, so
 * two rules one event fires at once cannot both file. Subjectless rules (a
 * schedule) dedupe on the rule alone: one waiting proposal at a time.
 *
 * A NO HOLDS UNTIL THE THING CHANGES. A rule on a clock that picked the subject
 * itself (`pickedByRule`) offers whatever it finds each time, so a declined
 * thing came back every week and took a place from another. When the rule's
 * LAST card for this playbook and this thing is a person's no and the thing is
 * as it was at the no (`standsDeclinedSql`), nothing is filed (`declined`).
 * Never for a run a person starts by hand, a rule an event starts (a new event is a new occasion), nor for a
 * run with no thing or one fixed thing (a weekly report, a safety check): those
 * repeat on purpose.
 */
export async function proposeRulePlaybookRun(opts: {
  ownerId: string;
  actorAgentUserId?: string | null;
  workspaceId: string | null;
  automationId: string;
  automationRunId?: string;
  playbookId?: string;
  playbookName?: string;
  params: Record<string, unknown>;
  subjectId: string | null;
  /** The rule's goal for the run (replaces the playbook's goalTemplate). */
  goalOverride?: string;
  /** The rule's agent selector (`agents.slug`). */
  agentType?: string;
  /** Filing the approved run is born into (replayed by the approval executor). */
  projectId?: string;
  trackId?: string;
  /** The session the approved run is a child of (a session's worker). */
  parentSessionId?: string;
  sessionId?: string;
  stepRunId?: string;
  nodeId?: string;
  /**
   * The bulk run the triggering event belongs to (`data.batchId` on a role
   * attach, stamped by the facet door for one import / capture apply). Every
   * subject of ONE batch lands in ONE pending proposal for this rule — see
   * {@link coalesceIntoBatchProposal}. Absent = a single event, filed alone.
   */
  batchId?: string;
  /** The kind or role the batch's subjects are (`data.profileSlug`) — for its words. */
  batchSubjectKind?: string;
  /** The rule found the subject itself (a query, a loop), nothing named it. */
  pickedByRule?: boolean;
  /** The agent that asked for this run, when one did. */
  requestedByAgentUserId?: string | null;
  /**
   * The playbook's start that fired, kept on the request: the approval reads
   * it to tell whether the record moved on since (`@synap/api`
   * `start-moved-on.ts`).
   */
  worker?: PlaybookRunWorkerSpec;
}): Promise<{
  proposalId: string;
  deduped: boolean;
  coalesced?: boolean;
  declined?: boolean;
}> {
  const { workspaceId, automationId, playbookName, subjectId } = opts;

  const pendingWhere = eq(proposals.status, ProposalStatus.PENDING);
  const sameAct = or(
    ...(opts.playbookId
      ? [
          drizzleSql`${proposals.data}->'data'->>'playbookId' = ${opts.playbookId}`,
        ]
      : []),
    ...(playbookName
      ? [
          drizzleSql`${proposals.data}->'data'->>'playbookName' = ${playbookName}`,
        ]
      : [])
  );
  const mindsDeclines = opts.pickedByRule === true && subjectId !== null;
  // WHO STARTED THE RUN: a clock run names nobody. A person's "Run now" (or
  // rerun) is by hand, so an earlier no does not hold it back; an agent that
  // asks for the run is not that person. The rule must be on a clock too: an
  // event's run can name nobody either, and each event is a new occasion.
  const notByHand = drizzleSql`EXISTS (
    SELECT 1 FROM ${automationRuns} r JOIN ${automations} a ON a.id = r.automation_id
     WHERE r.id = ${opts.automationRunId ?? null} AND a.trigger_type = 'cron'
       AND (COALESCE(r.triggered_by, 'system') IN ('system', 'automation') OR ${opts.requestedByAgentUserId ?? null}::text IS NOT NULL))`;
  // The rule that filed it, or one that asked for the same start since.
  const askedByRule = drizzleSql`(${proposals.data}->>'automationId' = ${automationId}
    OR coalesce(${proposals.data}->'alsoAskedBy', '[]'::jsonb) @> ${JSON.stringify([{ automationId, subjectId }])}::jsonb)`;
  const file = async (
    executor: typeof db | BatchTx
  ): Promise<{
    proposalId: string;
    deduped: boolean;
    coalesced?: boolean;
    declined?: boolean;
    announce?: () => Promise<void>;
  }> => {
    const [last] = await executor
      .select({
        id: proposals.id,
        status: proposals.status,
        declined: mindsDeclines
          ? drizzleSql<boolean>`(${standsDeclinedSql()} AND ${notByHand})`
          : drizzleSql<boolean>`false`,
      })
      .from(proposals)
      .where(
        and(
          workspaceId
            ? eq(proposals.workspaceId, workspaceId)
            : isNull(proposals.workspaceId),
          eq(proposals.targetType, "playbook"),
          eq(proposals.proposalType, "run"),
          mindsDeclines ? or(pendingWhere, sameAct) : pendingWhere,
          askedByRule,
          // A subject already pending alone, or already inside a batch proposal.
          drizzleSql`(coalesce(${proposals.data}->'data'->>'subjectId', '') = ${subjectId ?? ""}
          OR coalesce(${proposals.data}->'data'->'subjectIds', '[]'::jsonb) @> jsonb_build_array(${subjectId ?? ""}::text))`
        )
      )
      // A waiting card answers first, else the last one filed.
      .orderBy(
        desc(drizzleSql`(${proposals.status} = ${ProposalStatus.PENDING})`),
        desc(proposals.createdAt)
      )
      .limit(1);
    if (last?.status === ProposalStatus.PENDING) {
      return { proposalId: last.id, deduped: true };
    }
    if (last?.declined) {
      return { proposalId: last.id, deduped: true, declined: true };
    }

    const same = subjectId
      ? await joinSameStart(executor as BatchTx, { ...opts, subjectId })
      : null;
    if (same) return { proposalId: same, deduped: true };

    // ONE batch, ONE proposal: under a lock on (rule, batch), join the batch's
    // pending proposal if one exists — else file it below, still under the lock,
    // so two records of one import racing here cannot both file.
    if (opts.batchId && subjectId) {
      await executor.execute(
        drizzleSql`select pg_advisory_xact_lock(hashtext(${`playbook-run-batch:${automationId}:${opts.batchId}`}))`
      );
      const joined = await coalesceIntoBatchProposal(executor as BatchTx, {
        workspaceId,
        automationId,
        batchId: opts.batchId,
        subjectId,
        playbookName,
        batchSubjectKind: opts.batchSubjectKind,
      });
      if (joined) return joined;
    }
    return fileRulePlaybookRunProposal(opts, executor);
  };

  // Always the subject's lock before the batch's, so two fires cannot deadlock.
  const { announce, ...filed } = subjectId
    ? await db.transaction(async (tx) => {
        await tx.execute(
          drizzleSql`select pg_advisory_xact_lock(hashtext(${`playbook-run-subject:${subjectId}`}))`
        );
        return file(tx);
      })
    : await file(db);
  await announce?.();
  return filed;
}

/**
 * Another rule's PENDING proposal that would start the SAME thing on this
 * subject, if there is one: this rule is added to it, and its id returned.
 *
 * THE SAME START: same owner and space, same playbook, this subject, the same
 * params (what `workerActivatorKey` tells two starts apart by; the ids that
 * only name the subject aside), the same instruction, agent and parent session.
 * WHEN each rule fires is not part of it. Where the run is filed (project,
 * goal) is not either, unless both name a different one: the waiting proposal
 * takes what it lacks, except a batch, whose other records it is not about.
 *
 * `alsoAskedBy` keeps each rule's own start: the proposal stands until EVERY
 * rule that asked has had its record move on (`@synap/api`
 * `start-moved-on.ts`), so joining never loses a start. The row is locked, and
 * a proposal that ended meanwhile no longer matches: the caller files.
 */
async function joinSameStart(
  tx: BatchTx,
  opts: Parameters<typeof proposeRulePlaybookRun>[0] & { subjectId: string }
): Promise<string | null> {
  const { workspaceId, automationId, playbookId, subjectId } = opts;
  const inner = drizzleSql`${proposals.data}->'data'`;
  const { subjectId: _s, entityId: _e, ...params } = opts.params;
  const isSame = (key: string, value: string | undefined) =>
    drizzleSql`coalesce(${inner}->>${key}::text, '') = ${value || ""}`;
  const mayFile = (key: string, value: string | undefined) =>
    value
      ? drizzleSql`(${inner}->>${key}::text = ${value}
          OR (${inner}->>${key}::text IS NULL AND ${inner}->'subjectIds' IS NULL))`
      : undefined;
  const byName = drizzleSql`${inner}->>'playbookName' = ${opts.playbookName ?? null}`;
  const [same] = await tx
    .select({ id: proposals.id, data: proposals.data })
    .from(proposals)
    .where(
      and(
        workspaceId
          ? eq(proposals.workspaceId, workspaceId)
          : isNull(proposals.workspaceId),
        eq(proposals.targetType, "playbook"),
        eq(proposals.proposalType, "run"),
        eq(proposals.status, ProposalStatus.PENDING),
        eq(proposals.createdBy, opts.ownerId),
        drizzleSql`${proposals.data}->>'source' = 'automation'`,
        // By id; by name only where one of the two names no id.
        playbookId
          ? drizzleSql`(${inner}->>'playbookId' = ${playbookId}
              OR (${inner}->>'playbookId' IS NULL AND ${byName}))`
          : byName,
        drizzleSql`(${inner}->>'subjectId' = ${subjectId}
          OR coalesce(${inner}->'subjectIds', '[]'::jsonb) @> jsonb_build_array(${subjectId}::text))`,
        drizzleSql`coalesce(${inner}->'params', '{}'::jsonb) - 'subjectId' - 'entityId' = ${JSON.stringify(params)}::jsonb`,
        isSame("goalOverride", opts.goalOverride),
        isSame("agentType", opts.agentType),
        isSame("parentSessionId", opts.parentSessionId),
        mayFile("projectId", opts.projectId),
        mayFile("trackId", opts.trackId)
      )
    )
    .orderBy(proposals.createdAt)
    .limit(1)
    .for("update");
  if (!same) return null;
  const outer = (same.data ?? {}) as Record<string, unknown>;
  const also = Array.isArray(outer.alsoAskedBy) ? outer.alsoAskedBy : [];
  await tx
    .update(proposals)
    .set({
      data: {
        ...outer,
        data: {
          ...(outer.data as Record<string, unknown>),
          ...(opts.projectId ? { projectId: opts.projectId } : {}),
          ...(opts.trackId ? { trackId: opts.trackId } : {}),
        },
        alsoAskedBy: [
          ...also,
          {
            automationId,
            subjectId,
            ...(opts.automationRunId
              ? { automationRunId: opts.automationRunId }
              : {}),
            ...(opts.worker ? { worker: opts.worker } : {}),
          },
        ],
      },
      updatedAt: new Date(),
    })
    .where(eq(proposals.id, same.id));
  logger.info(
    { proposalId: same.id, automationId, subjectId },
    "Propose-mode rule: another rule already asked for this start"
  );
  return same.id;
}

/**
 * The words of a batch proposal, through the vocabulary door, so every
 * existing renderer reads it: the TITLE (`data.summary`, which the pod's
 * display keeps because it names the playbook) says what approving does and
 * for how many — `Run Template "Qualify a lead" for 12 new leads` — and the
 * POLICY REASON (`policyReason`, never the WHY) names the first subjects. Recomputed on every join, so both always
 * tell the batch's real size.
 */
export function batchRunWords(input: {
  count: number;
  subjectKind?: string;
  playbookName?: string;
  /** Titles of the first subjects, in arrival order (at most 3 are named). */
  subjectNames?: string[];
}): { summary: string; policyReason: string } {
  const noun = input.subjectKind
    ? (input.count === 1
        ? resolveObjectNoun(input.subjectKind)
        : resolveObjectNounPlural(input.subjectKind)
      ).toLowerCase()
    : input.count === 1
      ? "record"
      : "records";
  const summary = `${buildObjectActionTitle({
    action: "run",
    objectKind: "playbook",
    objectName: input.playbookName,
  })} for ${input.count} new ${noun}`;
  const named = (input.subjectNames ?? []).filter(Boolean).slice(0, 3);
  const who =
    named.length > 0
      ? `${named.join(", ")}${input.count > named.length ? ` + ${input.count - named.length} more` : ""}`
      : `${input.count} new ${noun}`;
  const what = input.playbookName ? `"${input.playbookName}"` : "this playbook";
  return {
    summary,
    // The pod's words about the batch, not a proposer's WHY.
    policyReason: ruleBatchRunSentence({ who, what }),
  };
}

/** The titles of a batch's first subjects (the words name them). */
async function subjectNamesOf(
  executor: typeof db | BatchTx,
  subjectIds: string[]
): Promise<string[]> {
  const first = subjectIds.slice(0, 3);
  if (first.length === 0) return [];
  const rows = await executor
    .select({ id: entities.id, title: entities.title })
    .from(entities)
    .where(inArray(entities.id, first));
  const byId = new Map(rows.map((r) => [r.id, r.title ?? ""]));
  return first.map((id) => byId.get(id) ?? "").filter(Boolean);
}

type BatchTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Add `subjectId` to the PENDING proposal this rule filed for this batch, if
 * there is one. Returns null when there is none (the caller files it).
 * Caller holds the (rule, batch) advisory lock.
 */
async function coalesceIntoBatchProposal(
  tx: BatchTx,
  input: {
    workspaceId: string | null;
    automationId: string;
    batchId: string;
    subjectId: string;
    playbookName?: string;
    batchSubjectKind?: string;
  }
): Promise<{ proposalId: string; deduped: boolean; coalesced: true } | null> {
  const [batch] = await tx
    .select({ id: proposals.id, data: proposals.data })
    .from(proposals)
    .where(
      and(
        input.workspaceId
          ? eq(proposals.workspaceId, input.workspaceId)
          : isNull(proposals.workspaceId),
        eq(proposals.targetType, "playbook"),
        eq(proposals.proposalType, "run"),
        eq(proposals.status, ProposalStatus.PENDING),
        drizzleSql`${proposals.data}->>'automationId' = ${input.automationId}`,
        drizzleSql`${proposals.data}->>'batchId' = ${input.batchId}`
      )
    )
    .limit(1);
  if (!batch) return null;
  const outer = (batch.data ?? {}) as Record<string, unknown>;
  const inner = (outer.data ?? {}) as Record<string, unknown>;
  const subjectIds = readBatchSubjectIds(inner);
  if (subjectIds.includes(input.subjectId)) {
    return { proposalId: batch.id, deduped: true, coalesced: true };
  }
  subjectIds.push(input.subjectId);
  await tx
    .update(proposals)
    .set({
      data: {
        ...outer,
        data: { ...inner, subjectIds },
        ...batchRunWords({
          count: subjectIds.length,
          subjectKind: input.batchSubjectKind,
          playbookName: input.playbookName,
          subjectNames: await subjectNamesOf(tx, subjectIds),
        }),
      },
      updatedAt: new Date(),
    })
    .where(eq(proposals.id, batch.id));
  logger.info(
    { proposalId: batch.id, batchId: input.batchId, count: subjectIds.length },
    "Propose-mode rule: subject joined its batch proposal"
  );
  return { proposalId: batch.id, deduped: false, coalesced: true };
}

/**
 * A run proposal's subjects: `subjectIds` (a batch) or the one `subjectId`.
 * The ONE reader — the approval executor fans out over exactly this list.
 */
export function readBatchSubjectIds(inner: Record<string, unknown>): string[] {
  // The ONE reader lives in @synap-core/types so the review names exactly the
  // subjects this executor fans out over.
  return readRunSubjectIds(inner);
}

async function fileRulePlaybookRunProposal(
  opts: Parameters<typeof proposeRulePlaybookRun>[0],
  executor: typeof db | BatchTx
): Promise<{
  proposalId: string;
  deduped: boolean;
  announce: () => Promise<void>;
}> {
  const {
    ownerId,
    workspaceId,
    automationId,
    automationRunId,
    playbookId,
    playbookName,
    params,
    subjectId,
  } = opts;

  // An agent-authored rule proposes as its agent; a person's own carries none.
  const agentUserId = opts.actorAgentUserId ?? null;

  const targetId = playbookId ?? randomUUID();
  const correlationId = randomUUID();
  const payload: Record<string, unknown> = {
    ...(playbookId ? { playbookId } : {}),
    ...(playbookName ? { playbookName, name: playbookName } : {}),
    params,
    ...(subjectId ? { subjectId } : {}),
    // Replayed by the `playbook/run` approval executor into `playbooks.run`.
    ...(opts.goalOverride ? { goalOverride: opts.goalOverride } : {}),
    ...(opts.agentType ? { agentType: opts.agentType } : {}),
    ...(opts.projectId ? { projectId: opts.projectId } : {}),
    ...(opts.trackId ? { trackId: opts.trackId } : {}),
    ...(opts.parentSessionId ? { parentSessionId: opts.parentSessionId } : {}),
    // A batch proposal lists its subjects; `subjectId` stays the first, so a
    // batch of one reads (and runs) exactly like a single proposal.
    ...(opts.batchId && subjectId ? { subjectIds: [subjectId] } : {}),
  };

  const { proposal, deduped } = await insertPendingProposal(
    {
      workspaceId,
      targetType: "playbook",
      targetId,
      proposalType: "run",
      data: {
        targetType: "playbook",
        targetId,
        changeType: "run",
        data: payload,
        source: "automation",
        // The rule that asked — the dedup key above and the Rules page's
        // "proposals waiting" read.
        automationId,
        ...(automationRunId ? { automationRunId } : {}),
        ...(opts.worker ? { worker: opts.worker } : {}),
        ...(agentUserId ? { agentUserId, authorshipMode: "autonomous" } : {}),
        ...(opts.batchId ? { batchId: opts.batchId } : {}),
        ...(opts.batchId && subjectId
          ? batchRunWords({
              count: 1,
              subjectKind: opts.batchSubjectKind,
              playbookName,
              subjectNames: await subjectNamesOf(executor, [subjectId]),
            })
          : // No stored WHY for a single run: the review names the rule as
            // its origin, so "a rule … asks before starting this playbook"
            // (`ruleRunSentence`) would only repeat it in worse words.
            {}),
        correlationId,
      },
      createdBy: ownerId,
      agentUserId,
      subjectUserId: ownerId,
      correlationId,
      sessionId: opts.sessionId ?? null,
      stepRunId: opts.stepRunId ?? null,
      nodeId: opts.nodeId ?? null,
    },
    executor
  );

  logger.info(
    { proposalId: proposal.id, automationId, subjectId, deduped },
    "Propose-mode rule filed a playbook/run proposal"
  );
  // Announced by the caller AFTER its transaction commits — never a
  // notification about a row a reader cannot see yet.
  const announce = deduped
    ? async () => {}
    : () =>
        announceProposal({
          proposalId: proposal.id,
          userId: ownerId,
          targetType: "playbook",
          targetId,
          changeType: "run",
        });
  return { proposalId: proposal.id, deduped, announce };
}
