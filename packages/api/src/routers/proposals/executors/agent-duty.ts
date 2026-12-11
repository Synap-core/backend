/**
 * `agentDuty/create` — the approval half of an AGENT's "Add a duty"
 * (`services/agent-duties.ts`, `addAgentDuty`). An agent never adds a duty
 * itself: it files this proposal, and the person's approval writes the
 * pod-local duty — re-checked here (the draft is parsed again, and a slug
 * taken since the filing is refused, never overwritten). Since 0504 a duty
 * IS a pod-wide personality: the approval writes that row.
 */

import { TRPCError } from "@trpc/server";
import { parseAgentDutyDraft } from "@synap-core/types/agents";
import {
  registerProposalExecutor,
  type ProposalExecutorResult,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";
import {
  insertPodDuty,
  isAgentDutyProposalApproved,
  markAgentDutyProposalApproved,
} from "../../../services/agent-duties.js";

export function registerAgentDutyExecutors(): void {
  registerProposalExecutor({
    key: "agentDuty/create",
    async execute({
      proposal,
      userId,
      input,
      deps,
    }): Promise<ProposalExecutorResult> {
      if (await isAgentDutyProposalApproved(input.proposalId))
        return { success: true, alreadyApproved: true };

      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const asked = (raw.duty ?? {}) as Record<string, unknown>;
      const parsed = parseAgentDutyDraft({
        label: typeof asked.label === "string" ? asked.label : "",
        sentence: typeof asked.sentence === "string" ? asked.sentence : "",
        skills: Array.isArray(asked.skills)
          ? asked.skills.filter((s): s is string => typeof s === "string")
          : [],
        writeMode:
          asked.writeMode === "ask-first" ||
          asked.writeMode === "create-with-undo"
            ? asked.writeMode
            : null,
        worker: asked.worker === true,
      });
      if (!parsed.ok)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This duty proposal cannot be applied: its ${parsed.problems.join(", ")} is not valid.`,
        });

      const duty = await insertPodDuty({
        duty: parsed.duty,
        // The person who approved it adds it; the agent only asked.
        createdByUserId: userId,
        metadata: {
          proposalId: input.proposalId,
          proposedByAgentUserId: proposal.agentUserId ?? null,
        },
      });

      await markAgentDutyProposalApproved(input.proposalId, userId, duty.slug);
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        effect: { applied: "verified", rows: 1, subject: "personalities" },
      };
    },
  });
}
