import { TRPCError } from "@trpc/server";
import { db, proposals, eq, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import type { Context } from "../../../context.js";
import { relationDefsRouter } from "../../relation-defs.js";
import { registerProposalExecutor } from "../execution-registry.js";
import { assertApplied, reportApproved } from "./shared.js";

/** Register the relation_def/* approve executors. */
export function registerRelationDefExecutors(): void {
  // ── relation_def / create ───────────────────────────────────────────────────
  // Replayed on the yes through the SAME relationDefs.create the direct path
  // uses, as the APPROVER. The door finds a type of the same name first, so a
  // second replay makes no second type.
  registerProposalExecutor({
    key: "relation_def/create",
    async execute({ proposal, userId, input, deps }) {
      const inner = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const workspaceId = proposal.workspaceId;
      if (!workspaceId || !inner.slug || !inner.displayName) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "The request to create a relation type is missing its space, slug or name",
        });
      }
      const [row] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (row?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const caller = relationDefsRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        workspaceId,
      } as unknown as Context);
      const made = await caller.create({
        id: inner.id,
        slug: inner.slug,
        displayName: inner.displayName,
        description: inner.description,
        uiHints: inner.uiHints,
        isDirectional: inner.isDirectional,
      } as Parameters<typeof caller.create>[0]);
      assertApplied(made);

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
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
}
