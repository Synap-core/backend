import { TRPCError } from "@trpc/server";
import { db, proposals, and, eq, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import type { ProposalLandedKind } from "@synap-core/types/proposals/landed";
import type {
  AttachableSurfaceType,
  SurfaceAnchor,
} from "@synap-core/types/surfaces";
import { registerProposalExecutor } from "../execution-registry.js";
import { reportApproved, storedProposalFields } from "./shared.js";
import {
  anchorWorkspaceId,
  applyApprovedSurfaceLink,
} from "../../../services/surfaces/attach.js";
import { assertDecidesWhereKept } from "../written-space.js";
import { applyCreateSurface } from "../../../services/surfaces/create.js";

/**
 * The landed kind of each body a surface is stored as. A placed cell is a
 * `cell_instances` row, not the defined cell the `cell` kind opens: null.
 */
const LANDED_KIND_OF_SURFACE: Record<
  AttachableSurfaceType,
  ProposalLandedKind | null
> = { document: "document", view: "view", cell_instance: null };

/**
 * Approve-executors for an ATTACHED surface:
 * `surface/create` (a body made for an object, and its `attaches` edge),
 * `surface/attach` and `surface/detach` (the edge alone).
 *
 * REPLAY, never reconstruct: each runs the same service the direct path runs
 * (`services/surfaces/attach.ts`, `create.ts`), re-floored NOW as the
 * proposal's OWNER (`proposals.subjectUserId` — never the approver, never the
 * payload; see `applyApprovedBlockedBy` in `catch-all.ts` for why). A refusal
 * writes nothing and says why.
 */
export function registerSurfaceExecutors(): void {
  for (const action of ["attach", "detach", "create"] as const) {
    const key = `surface/${action}` as const;
    registerProposalExecutor({
      key,
      async execute({ proposal, userId, input, deps }) {
        const refuse = (why: string) =>
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Approval for '${key}' refused: ${why} Nothing was changed.`,
          });
        // Every apply below is idempotent (the reserved body id, the unique
        // edge, a detach of what is gone), so a second approval re-runs it
        // harmlessly; the claim on PENDING below says which one landed it.
        const data = storedProposalFields(proposal);

        // Its person's right on both ends is asked below, as at the direct
        // door. Its approver decides where the object is kept, and where a new
        // body lands, whatever space the request names.
        const anchor = data.anchor as SurfaceAnchor | undefined;
        if (anchor?.kind && anchor.id)
          await assertDecidesWhereKept(
            proposal,
            userId,
            await anchorWorkspaceId(anchor)
          );
        if (action === "create" && typeof data.bodyWorkspaceId === "string")
          await assertDecidesWhereKept(proposal, userId, data.bodyWorkspaceId);

        let rows: number;
        let primaryId: string | undefined;
        let primaryKind: ProposalLandedKind | null = null;
        if (action === "create") {
          const made = await applyCreateSurface({
            ownerUserId: proposal.subjectUserId,
            agentUserId: proposal.agentUserId ?? null,
            data,
            proposalId: input.proposalId,
            sessionId: proposal.sessionId ?? null,
          });
          if (!made.ok) throw refuse(made.why);
          rows = 1;
          primaryId = made.surface.id;
          primaryKind = LANDED_KIND_OF_SURFACE[made.surface.type];
        } else {
          const applied = await applyApprovedSurfaceLink({
            action,
            data,
            ownerUserId: proposal.subjectUserId,
            proposalId: input.proposalId,
          });
          if (!applied.ok) throw refuse(applied.why);
          rows = applied.rows;
        }

        const [claimed] = await transitionProposal(db, {
          to: ProposalStatus.APPROVED,
          set: {
            reviewedBy: userId,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          },
          where: and(
            eq(proposals.id, input.proposalId),
            eq(proposals.status, ProposalStatus.PENDING)
          ),
        }).returning({ id: proposals.id });
        if (!claimed) return { success: true, alreadyApproved: true };
        reportApproved(deps, proposal, input.proposalId);
        deps.emitProposalReviewed(
          input.proposalId,
          proposal.workspaceId,
          "approved",
          userId
        );
        return {
          success: true,
          ...(primaryId ? { primaryId, primaryKind } : {}),
          // `rows` is the statement's own count: `0` = already there / gone.
          effect: { applied: "verified" as const, rows, subject: "link" },
        };
      },
    });
  }
}
