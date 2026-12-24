import { TRPCError } from "@trpc/server";
import { db, proposals, eq, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { removeCredential } from "../../../services/capabilities/capability-connections.js";
import {
  registerProposalExecutor,
  attachFailureMeta,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";

/** Register the capability credential approve executors (removal). */
export function registerCapabilityCredentialExecutors(): void {
  // ── capability/delete_credential ───────────────────────────────────────────
  // An agent asked to remove a credential (`DELETE
  // /capabilities/:id/credentials/:credentialId`). Approving removes it through
  // the same service door as the person's own call, as the approver: the
  // service's owner / pod-admin floor decides, so a person who may not remove it
  // cannot approve its removal. Re-approving does nothing.
  registerProposalExecutor({
    key: "capability/delete_credential",
    async execute({ proposal, payload, userId, input, deps }) {
      const [current] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (current?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const raw = (payload ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? raw) as Record<string, unknown>;
      const capabilityId = inner.capabilityId as string | undefined;
      const credentialId =
        (inner.credentialId as string | undefined) ?? proposal.targetId;
      if (!capabilityId || !credentialId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Credential removal proposal is missing its capability or credential. Nothing was removed.",
        });
      }

      let removed: Awaited<ReturnType<typeof removeCredential>>;
      try {
        removed = await removeCredential({
          capabilityId,
          credentialId,
          actorUserId: userId,
        });
      } catch (err) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Couldn't apply — ${
              err instanceof Error
                ? err.message
                : "the credential could not be removed"
            }. Nothing was removed.`,
          }),
          { errorClass: "conflict" }
        );
      }

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          data: {
            ...(payload ?? {}),
            applied: {
              removedAt: new Date().toISOString(),
              promotedDefaultId: removed.promotedDefaultId ?? null,
            },
          } as unknown as NonNullable<typeof payload>,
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
