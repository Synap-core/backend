import { TRPCError } from "@trpc/server";
import { isRuleStrength } from "@synap-core/types/skill-rule";
import { db, proposals, eq, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { registerProposalExecutor } from "../execution-registry.js";
import { assertApplied, reportApproved } from "./shared.js";
import { isEditBase } from "../../../services/proposals/edit-base.js";
import { personInRequestSpace } from "../../../services/proposals/approved-request.js";
import { personIsApproving } from "../../../services/capabilities/skill-born-approved.js";

/**
 * Register the rule/* approve executors (NS1 Rule Loop).
 *
 * A rule filed by an agent (or by a member whose role lacks `create`) lands
 * here on approval. Without this half, approval would fall to the `*\/*`
 * catch-all — which for a gate-made proposal does NOT throw: it emits
 * `.validated`, flips the row APPROVED and returns success while NOTHING is
 * written. That silent-success defect has shipped three times in this repo.
 *
 * Materializes through the SAME `createRuleGoverned` door the direct path
 * uses, its gate asked for the APPROVER (no `agentUserId` ⇒ the operator is
 * the authority ⇒ the re-entrant gate auto-grants), so the divergence snapshot
 * and the lineage edges are those of a direct create. The rule and its
 * automation belong to the request's own person (`ownerUserId`).
 *
 * REPLAY SUFFICIENCY: the propose gate stores the FULL payload — intent,
 * scope (kind + workspaceId + projectId), expiresAt, factSkillId,
 * automationIds, routing — not just `{ id }`. Everything the replay needs is in
 * `data.data`.
 *
 * OLD PAYLOADS: a proposal filed before `trust` was dropped still carries
 * `data.data.trust`. It is not read — an unknown key in the stored blob is
 * inert, so an in-flight proposal replays fine and the removed field grants
 * nothing. Same for a payload with no `expiresAt`: absent = no expiry.
 *
 * ROUTING is deliberately NOT read back off the payload. `createRuleGoverned`
 * classifies from `intent` with an EMPTY context, so the classifier is a pure
 * function of a field this executor already replays byte-for-byte — re-running
 * it reproduces `data.routing` exactly. Reading the stored blob instead would
 * make the payload a second source for a value the door already owns, and this
 * repo's dominant defect is exactly that kind of fork. The payload copy exists
 * so a REVIEWER can see the shape before approving, not so the replay can
 * trust it.
 */
/**
 * A stage worker's overlap refusal (`assertNoWorkerOverlap`) as the approval's
 * CONFLICT. A rule that is not a worker's passes untouched.
 */
async function refuseWorkerOverlap(input: {
  seed: { template: string; key: string } | null;
  ruleId?: string;
}): Promise<void> {
  // Nothing to identify the rule by: a plain create, never a worker's.
  if (!input.seed && !input.ruleId) return;
  const { assertNoWorkerOverlap, WorkerScopeOverlapError } =
    await import("../../../services/playbooks/workers.js");
  try {
    await assertNoWorkerOverlap(input);
  } catch (err) {
    if (err instanceof WorkerScopeOverlapError) {
      throw new TRPCError({
        code: "CONFLICT",
        message: err.message,
        cause: err,
      });
    }
    throw err;
  }
}

export function registerRuleExecutors(): void {
  registerProposalExecutor({
    key: "rule/create",
    async execute({ proposal, userId, input, ctx, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const intent = innerData.intent as string | undefined;
      if (!intent || !intent.trim()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Rule proposal is missing intent",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch, and
      // createRuleGoverned mints a fresh id, so a re-approve without this guard
      // would double-create.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const { readRuleScope, readRuleSeed, readRuleReaction } =
        await import("../../../services/rules/index.js");
      const { readExpiresAt } =
        await import("../../../services/rules/expiry.js");
      const scope = readRuleScope(innerData.scope);
      const expiresAt = readExpiresAt(innerData.expiresAt);

      // An agent's worker enable: a person may have enabled the same worker
      // over the same things since it was filed.
      await refuseWorkerOverlap({ seed: readRuleSeed(innerData.seed) });

      const { createRuleGoverned } =
        await import("../../../services/rules/create.js");
      const result = await createRuleGoverned({
        // The approver gives the right to create it: no agentUserId, so the
        // re-entrant gate auto-grants. The rule is the request's person's.
        userId,
        ownerUserId: await personInRequestSpace(proposal, userId),
        agentUserId: undefined,
        // An agent's rule: the compiled automation's actor is that agent, and
        // its status reads whether a person (not an agent reviewer) approved.
        ...(proposal.agentUserId
          ? {
              approval: {
                authorAgentUserId: proposal.agentUserId,
                personApproved: await personIsApproving(ctx, userId),
              },
            }
          : {}),
        workspaceId: proposal.workspaceId ?? null,
        intent,
        scope,
        ...(expiresAt ? { expiresAt } : {}),
        ...(typeof innerData.factSkillId === "string"
          ? { factSkillId: innerData.factSkillId }
          : {}),
        // A rule filed as a draft approves INTO a draft.
        ...(innerData.draft === true ? { draft: true } : {}),
        // The BEHAVIOUR half of the replay. The payload stores the structured
        // sentence, so the approved rule compiles the same automation the
        // reviewer saw described — and `createRuleGoverned` REFUSES here if it
        // no longer compiles (a command deleted since the proposal was filed),
        // which surfaces as a FORBIDDEN below instead of a rule with no
        // behaviour. Absent for a prose-only `fact` rule and for every proposal
        // filed before rules compiled at all; absence is inert.
        ...(innerData.sentence !== undefined
          ? { sentence: innerData.sentence }
          : {}),
        automationIds: Array.isArray(innerData.automationIds)
          ? (innerData.automationIds as string[]).filter(
              (id): id is string => typeof id === "string"
            )
          : [],
        auditSource: "proposal_approval",
        // Template provenance: an approved template rule is stamped exactly
        // like a direct one, or the next template reconcile could not find it
        // by its key and would install it a second time.
        ...(readRuleSeed(innerData.seed)
          ? { seed: readRuleSeed(innerData.seed)! }
          : {}),
        // A reaction's rule approves INTO one (the compile pass finds it).
        ...(readRuleReaction(innerData.reaction)
          ? { reaction: readRuleReaction(innerData.reaction)! }
          : {}),
        // A Must filed for review approves into a Must; stored data, so only
        // a known strength is read.
        ...(isRuleStrength(innerData.strength)
          ? { strength: innerData.strength }
          : {}),
      });

      if (result.status === "denied") {
        throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
      }
      // The approver IS the authority — a nested proposal means the replay
      // filed a SECOND proposal instead of applying the first.
      assertApplied(result);

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
          // Store what the replay produced so revert/audit can read it.
          data: {
            ...((proposal.data as Record<string, unknown>) ?? {}),
            materialized: {
              ruleId: result.status === "created" ? result.ruleId : undefined,
              factSkillId: innerData.factSkillId,
              // From the RESULT, not the request payload. The payload holds only
              // the ids that already existed when the proposal was filed; the
              // automation compiled from the sentence is created BY this
              // approval, so reading the payload left the one thing the approval
              // actually made unreachable to revert and audit.
              automationIds:
                result.status === "created"
                  ? result.automationIds
                  : (innerData.automationIds ?? []),
            },
          },
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });
  // ── rule/update — the EDIT half, and the one that ACTIVATES a draft ────────
  //
  // Registered for exactly the reason `rule/create` is: without it, approval
  // falls to the `*/*` catch-all, which for a gate-made proposal does NOT
  // throw — it emits `.validated`, flips the row APPROVED and returns success
  // while NOTHING is written. That silent-success defect has shipped three
  // times in this repo, and an edit that reports success while leaving the old
  // sentence running is the worst-shaped version of it: the reviewer believes
  // they changed what fires, and what fires is unchanged.
  //
  // Replays through the SAME `updateRuleGoverned` door the direct path uses, as
  // the APPROVER, so the rewritten automation, the re-earned divergence
  // snapshot and the lineage edges are byte-identical to a direct edit. Crucially
  // the replay RECOMPILES: approving an edit whose THEN has since become
  // unrunnable is REFUSED (FORBIDDEN) rather than applied half-way, and
  // approving a DRAFT approves into a draft rather than arming it.
  registerProposalExecutor({
    key: "rule/update",
    async execute({ proposal, payload, userId, input, ctx, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const ruleId = innerData.id as string | undefined;
      const intent = innerData.intent as string | undefined;
      if (!ruleId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Rule update proposal is missing the rule id",
        });
      }
      if (!intent || !intent.trim()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Rule update proposal is missing intent",
        });
      }

      // Idempotency, same contract as `rule/create`: approve is not
      // status-guarded before dispatch. An update is closer to idempotent than
      // a create, but a second replay would still re-archive and re-materialize
      // the automation — a new id, and the run history this door exists to
      // preserve lost on the retry.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const { readRuleScope, readRuleSeed } =
        await import("../../../services/rules/index.js");
      const { readExpiresAt } =
        await import("../../../services/rules/expiry.js");
      const scope = readRuleScope(innerData.scope);
      const expiresAt = readExpiresAt(innerData.expiresAt);

      // An edit that leaves the rule live (an agent's worker resume, among
      // others) must not arm a second enablement over the same things.
      if (innerData.draft !== true) {
        await refuseWorkerOverlap({
          seed: readRuleSeed(innerData.seed),
          ruleId,
        });
      }

      const { updateRuleGoverned } =
        await import("../../../services/rules/update.js");
      const result = await updateRuleGoverned({
        userId,
        // An automation this edit makes is the request's person's.
        ownerUserId: await personInRequestSpace(proposal, userId),
        agentUserId: undefined,
        ...(proposal.agentUserId
          ? {
              approval: {
                authorAgentUserId: proposal.agentUserId,
                personApproved: await personIsApproving(ctx, userId),
              },
            }
          : {}),
        ...(isEditBase(innerData.__editBase)
          ? { editBase: innerData.__editBase }
          : {}),
        ruleId,
        workspaceId: proposal.workspaceId ?? null,
        intent,
        scope,
        // THREE states, and they must stay three: a date, an explicit CLEAR,
        // and "not part of this edit". Collapsing the last two would make every
        // approved edit silently strip the rule's review date.
        ...(innerData.clearExpiresAt === true
          ? { expiresAt: null }
          : expiresAt
            ? { expiresAt }
            : {}),
        ...(typeof innerData.factSkillId === "string"
          ? { factSkillId: innerData.factSkillId }
          : {}),
        // Same three states as on the direct path. `clearSentence` is what
        // keeps "the author removed the behaviour" distinguishable from "the
        // author did not mention it" across the approval hop — without it the
        // replay would carry the stored sentence forward and quietly restore a
        // behaviour the reviewer had approved the deletion of.
        ...(innerData.clearSentence === true
          ? { sentence: null }
          : innerData.sentence !== undefined
            ? { sentence: innerData.sentence }
            : {}),
        ...(innerData.draft === true ? { draft: true } : {}),
        automationIds: Array.isArray(innerData.automationIds)
          ? (innerData.automationIds as string[]).filter(
              (id): id is string => typeof id === "string"
            )
          : [],
        auditSource: "proposal_approval",
        // A template restamp rides the payload (see the create replay above).
        ...(readRuleSeed(innerData.seed)
          ? { seed: readRuleSeed(innerData.seed)! }
          : {}),
        // Absent stays absent: an edit that did not name a strength keeps it.
        ...(isRuleStrength(innerData.strength)
          ? { strength: innerData.strength }
          : {}),
      });

      if (result.status === "not_found") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "The rule this proposal edits no longer exists, so the edit cannot be applied.",
        });
      }
      if (result.status === "denied") {
        throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
      }
      // The approver IS the authority — a nested proposal means the replay filed
      // a SECOND proposal instead of applying the first.
      assertApplied(result);

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
          data: {
            ...((proposal.data as Record<string, unknown>) ?? {}),
            materialized: {
              ruleId,
              // From the RESULT: the automation the approval rewrote or created
              // is the thing a revert has to reach.
              automationIds:
                result.status === "updated" ? result.automationIds : [],
              draft: result.status === "updated" ? result.draft : undefined,
            },
          },
        },
        where: eq(proposals.id, input.proposalId),
      });

      void payload;
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });
}
