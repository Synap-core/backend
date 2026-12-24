/**
 * `widen_auto_approve` (cleanup pack v3, pod health W2 D4 + founder Q10):
 * an agent whose writes of one kind the person has approved every time, with
 * no rejection and no undo, is offered the narrowest rule that lets that work
 * through without asking. Only a reversible write the widen door would offer,
 * and only where no rule covers it yet (a gap).
 *
 * THE PRESENCE PROOF IS NEVER BYPASSED. A governance rule is written only at
 * a door that asks the person to confirm it is them FOR A GOVERNANCE ACT:
 * `governanceRules.create` / `widenCell` / `proposeNextRung`
 * (`credentialProcedure`, `SENSITIVE_ACTIONS` reason `governance`), or the
 * approval of a `settings.update` request (`SENSITIVE_APPROVALS`, reason
 * `governance`). Approving a cleanup pack does ask a proof, but as a
 * DELETION (`SENSITIVE_APPROVALS["pod_hygiene/cleanup_pack"]`): the person
 * confirms a cleanup, and a pod admin can switch that row off on its own
 * while the governance rows still ask. So this item never writes the rule
 * (until the founder decides a pack's proof may stand for a grant): approving
 * it files the governed `settings.update` through the widen door's own back
 * half (`fileRuleGrant`, `mayGrant: false`), for the agent's owner to approve
 * with a governance proof. That request carries `fromCleanupPack` (the pack,
 * the item, its origin and the agent that filed it); the rule its approval
 * writes names the request as its `sourceProposalId`, so every such rule
 * reads back to the AI-proposed item.
 *
 * Measured, never trusted: the draft must be the one the widen door drafts
 * (`draftMatrixWiden`: not behind a floor, a reversible write, an answer a
 * rule can change), no active rule may cover it, and in the last
 * WIDEN_WINDOW_DAYS the agent's decisions on exactly that grant key must hold
 * at least WIDEN_MIN_APPROVALS deliberate approvals in a row (THE streak rule,
 * `earnedStreak`) and no rejection or undo at all.
 *
 * Undo: a request still waiting is withdrawn (by the person who filed it,
 * the approver); once approved, the rule it wrote is revoked through
 * `governanceRules.revoke`.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  isNull,
  users,
  proposals,
  governanceRules,
  ProposalStatus,
  UNDECIDED_PROPOSAL_STATUSES,
} from "@synap/database";
import {
  earnedStreak,
  STREAK_NEEDED,
  type StreakDecision,
} from "@synap-core/types/trust-ladder";
import {
  CLEANUP_ACTION_HUMAN_APPROVAL_ONLY,
  widenRuleQualifier,
  type CleanupWidenRule,
} from "@synap-core/types/pod-hygiene";
import type { Context } from "../../../context.js";
import { isPodAdmin } from "../../../utils/workspace-role.js";
import { draftMatrixWiden } from "../../governance/widen-cell.js";
import {
  fileRuleGrant,
  findCoveringRules,
  readGrantKeyDecisions,
  ruleKey,
} from "../../proposals/next-rung.js";
import { registerCleanupAction } from "./registry.js";

/** How far back the agent's decisions on the grant key are read. */
export const WIDEN_WINDOW_DAYS = 30;
/** Deliberate approvals in a row needed, the trust ladder's own bar. */
export const WIDEN_MIN_APPROVALS = STREAK_NEEDED;
/** Most decisions read on one key (the window bounds it first). */
export const WIDEN_DECISIONS_READ = 200;

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (v: Date | string): string => new Date(v).toISOString();

/** What the undo reads back: the request this item filed. */
interface WidenMaterialized {
  requestId: string;
}

function isReverted(d: StreakDecision): boolean {
  return (
    d.status === ProposalStatus.REVERTED ||
    (!!d.data &&
      typeof d.data === "object" &&
      typeof (d.data as { revertedAt?: unknown }).revertedAt === "string")
  );
}

/** The widen door's refusal in words, without its machine prefix. */
function refusalOf(err: unknown): string | null {
  if (!(err instanceof TRPCError)) return null;
  return err.message.replace(/^[A-Z_]+:\s*/, "");
}

registerCleanupAction({
  action: "widen_auto_approve",
  // Only a PERSON's approval applies it: a request that leads to a rule letting
  // an agent act without asking is never filed by an automatic approval or an
  // agent principal (the executor refuses it with NEEDS_A_PERSON).
  humanApprovalOnly: CLEANUP_ACTION_HUMAN_APPROVAL_ONLY.widen_auto_approve,

  async inspect({ ownerUserId, subjectId, params }) {
    const rule = params?.rule;
    if (!rule || rule.agentUserId !== subjectId) {
      return { ok: false, reason: "The rule must name this agent" };
    }
    if (
      rule.principalKind !== "agent" ||
      rule.targetKind !== "action" ||
      rule.verdict !== "auto"
    ) {
      return {
        ok: false,
        reason: "Only an action rule for one agent is widened here",
      };
    }
    const [agent] = await db
      .select({
        name: users.name,
        email: users.email,
        userType: users.userType,
        owner: users.createdByUserId,
        pausedAt: users.agentPausedAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, subjectId));
    if (!agent || agent.userType !== "agent") {
      return { ok: false, reason: "No such agent" };
    }
    if (agent.pausedAt) return { ok: false, reason: "The agent is paused" };
    // The request goes to the agent's owner: none, nobody to decide it.
    if (!agent.owner) {
      return { ok: false, reason: "The agent has no owner to decide this" };
    }
    if (agent.owner !== ownerUserId && !(await isPodAdmin(ownerUserId))) {
      return { ok: false, reason: "Not this person's agent" };
    }

    // The widen door's own checks, asked of the one resolver now.
    let draft: CleanupWidenRule;
    try {
      draft = await draftMatrixWiden(
        {
          agentUserId: subjectId,
          workspaceId:
            rule.scopeKind === "workspace" ? (rule.workspaceId ?? null) : null,
          action: rule.targetPattern,
          profileSlug: rule.targetProfile ?? null,
        },
        agent.owner
      );
    } catch (err) {
      const reason = refusalOf(err);
      if (reason === null) throw err;
      return { ok: false, reason: `The widen door refuses it: ${reason}` };
    }
    if (widenRuleQualifier(draft) !== widenRuleQualifier(rule)) {
      return {
        ok: false,
        reason: `Not the rule the widen door drafts (${widenRuleQualifier(draft)})`,
      };
    }
    if ((await findCoveringRules([draft])).has(ruleKey(draft))) {
      return { ok: false, reason: "A rule already lets this through" };
    }

    const since = new Date(Date.now() - WIDEN_WINDOW_DAYS * DAY_MS);
    const decisions = await readGrantKeyDecisions(
      draft,
      since,
      WIDEN_DECISIONS_READ
    );
    const reverts = decisions.filter(isReverted).length;
    const rejections = decisions.filter(
      (d) => !isReverted(d) && d.status === ProposalStatus.REJECTED
    ).length;
    const approvals = decisions.filter(
      (d) => !isReverted(d) && d.status === ProposalStatus.APPROVED
    ).length;
    const streak = earnedStreak(decisions, subjectId);
    const decided = approvals + rejections + reverts;
    const facts = [
      { key: "approvals", value: approvals },
      { key: "rejections", value: rejections },
      { key: "reverts", value: reverts },
      {
        key: "approveRatePercent",
        value: decided > 0 ? Math.round((approvals / decided) * 100) : null,
      },
      { key: "deliberateApprovalsInARow", value: streak.count },
      { key: "windowDays", value: WIDEN_WINDOW_DAYS },
      { key: "minApprovals", value: WIDEN_MIN_APPROVALS },
    ];
    if (rejections > 0 || reverts > 0) {
      return {
        ok: false,
        reason: `Rejected or undone in the last ${WIDEN_WINDOW_DAYS} days (${rejections} rejected, ${reverts} undone)`,
      };
    }
    if (streak.count < WIDEN_MIN_APPROVALS) {
      return {
        ok: false,
        reason: `${streak.count} deliberate approvals in a row in the last ${WIDEN_WINDOW_DAYS} days; ${WIDEN_MIN_APPROVALS} needed`,
      };
    }
    const instants = decisions
      .map((d) => d.reviewedAt ?? d.createdAt)
      .map(iso)
      .sort();
    return {
      ok: true,
      subjectName: agent.name?.trim() || agent.email,
      evidence: {
        createdAt: instants[0] ?? iso(agent.createdAt),
        lastActivityAt: instants[instants.length - 1] ?? null,
        facts,
      },
      snapshot: {
        updatedAt: iso(agent.createdAt),
        fingerprint: `${widenRuleQualifier(draft)}|${agent.owner}`,
      },
      params: { rule: draft },
    };
  },

  async apply(item, ctx) {
    const [pack] = await db
      .select({ agentUserId: proposals.agentUserId })
      .from(proposals)
      .where(eq(proposals.id, ctx.packId));
    // NEVER `mayGrant: true`: this approval's proof was asked as a deletion,
    // not as a grant, so the rule is the owner's to approve on the request
    // this files, with the governance proof.
    const filed = await fileRuleGrant({
      userId: ctx.approverUserId,
      rule: item.params.rule,
      mayGrant: false,
      fromProposalId: null,
      fromCleanupPack: {
        packId: ctx.packId,
        itemRef: item.ref,
        origin: item.origin ?? "scan",
        filedByAgentUserId: pack?.agentUserId ?? null,
      },
    });
    if (filed.outcome === "already_covered") {
      throw new Error("A rule already lets this through: nothing was filed");
    }
    if (filed.outcome === "created") {
      // Unreachable with mayGrant false; said loudly if it ever is not.
      throw new Error("A rule was written without the owner's proof");
    }
    const materialized: WidenMaterialized = { requestId: filed.proposalId };
    return { materialized };
  },

  async revert(_item, materialized, ctx) {
    const requestId = (materialized as Partial<WidenMaterialized> | null)
      ?.requestId;
    if (!requestId) throw new Error("This item left no request to undo");
    const [request] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, requestId));
    if (!request) throw new Error("Its request is gone");
    const status = request.status as ProposalStatus;
    if (UNDECIDED_PROPOSAL_STATUSES.includes(status)) {
      // Loaded at the call: the proposals router imports this registry.
      const { withdrawOwnProposal } =
        await import("../../../routers/proposals.js");
      // The person who approved the pack withdraws their own request; it
      // ends as the cleanup's ("Cleared by a cleanup you approved"), with no
      // withdrawReason (that field holds an author's words, never a helper's).
      await withdrawOwnProposal({ userId: ctx.approverUserId }, requestId, {
        reason: "cleanup_pack",
      });
      return;
    }
    if (status !== ProposalStatus.APPROVED) return; // decided no: nothing landed
    const rules = await db
      .select({ id: governanceRules.id })
      .from(governanceRules)
      .where(
        and(
          eq(governanceRules.sourceProposalId, requestId),
          isNull(governanceRules.revokedAt)
        )
      );
    if (rules.length === 0) return; // already taken back
    const { governanceRulesRouter } =
      await import("../../../routers/governance-rules.js");
    const caller = governanceRulesRouter.createCaller({
      db,
      authenticated: true as const,
      userId: ctx.approverUserId,
    } as unknown as Context);
    for (const r of rules) await caller.revoke({ id: r.id });
  },
});
