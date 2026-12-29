import { TRPCError } from "@trpc/server";
import { db, proposals, eq, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { resolveBroker } from "../../../connectors/index.js";
import { disconnectOwnedConnection } from "../../../services/capabilities/capability-nango-sync.js";
import {
  attachFailureMeta,
  registerProposalExecutor,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";

const cannotApply = (why: string) =>
  attachFailureMeta(
    new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Couldn't apply — ${why}. Nothing was disconnected.`,
    }),
    { errorClass: "conflict" }
  );

/** Register the connected-account approve executor (disconnect). */
export function registerConnectionExecutors(): void {
  // ── connection/delete_account ──────────────────────────────────────────────
  // An agent asked to disconnect an account (`DELETE
  // /connectors/connections/:id`, `POST /connectors/disconnect`). Approving
  // disconnects it through the same service as the person's own call, as the
  // approver: only an account in THEIR list is ever revoked. One already gone
  // is a conflict, so a re-approve cuts nothing twice.
  registerProposalExecutor({
    key: "connection/delete_account",
    async execute({ proposal, userId, input, deps }) {
      const resolved = await resolveBroker("nango");
      if (!resolved.ok) {
        throw cannotApply("this pod's connection service is not available");
      }
      const outcome = await disconnectOwnedConnection({
        broker: resolved.broker,
        userId,
        connectionId: proposal.targetId,
      });
      if (!outcome.ok) {
        throw cannotApply(
          outcome.reason === "not_found"
            ? "this account is not yours, or it is already disconnected"
            : "the account could not be checked"
        );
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
