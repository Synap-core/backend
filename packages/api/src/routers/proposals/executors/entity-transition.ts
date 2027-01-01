import { TRPCError } from "@trpc/server";
import {
  db,
  drizzleSql,
  proposals,
  eq,
  transitionProposal,
  resolveStatusMoveTarget,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import {
  movePathOf,
  planPathApproval,
  type ForwardRefusal,
  type Hold,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import {
  moveStatus,
  type MoveStatusResult,
} from "../../../services/lifecycle/move-status.js";
import { statusWriteFrom } from "../../../services/lifecycle/status-write-floor.js";
import { REACTION_PROPOSAL_AUTHOR } from "../../../services/reactions/proposal-author.js";
import { registerProposalExecutor } from "../execution-registry.js";
import { reportApproved } from "./shared.js";
import { isPodAdmin } from "../../../utils/workspace-role.js";
import { APPLIED_MOVE_KEY } from "../applied-move.js";

/**
 * Approval half of the `moveStatus` door (work model L2): `entity/transition`.
 *
 * REPLAY, never reconstruct: the SAME door, with governance already decided
 * (`approvedProposalId`) and the agent's ORIGINAL belief as `expectedFrom`.
 * Strict compare-and-set — a person's move meanwhile is never overwritten.
 *
 * FORWARD MOVES (founder, 4 Dec 2026, request 4520800f): when the thing moved
 * FORWARD along its kind's declared path since the request was filed, and the
 * status asked for is still ahead, the move applies from where it stands now
 * (`planPathApproval`, `@synap-core/types/lifecycle`), and its transition
 * records that real `from`. Moved back, off the path, already at or past the
 * target, or no forward step declared: STALE (CONFLICT), nothing changed.
 *
 * A PATH request (two successive moves of one AI merged at filing,
 * `merge-pending-move.ts`) applies each step through `moveStatus`, in order,
 * so each step leaves its own transition; `stopAt` ("Stop at Fixed") applies
 * only the steps up to it.
 */
export function registerEntityTransitionExecutors(): void {
  registerProposalExecutor({
    key: "entity/transition",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (
        raw.data && typeof raw.data === "object" ? raw.data : raw
      ) as Record<string, unknown>;
      const entityId =
        typeof inner.entityId === "string" ? inner.entityId : undefined;
      const to = typeof inner.to === "string" ? inner.to : undefined;
      if (!entityId || !to) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Status-move proposal names no entity or no target status. Nothing was changed.",
        });
      }

      const [current] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (current?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const agentUserId = proposal.agentUserId ?? null;
      const role = typeof inner.role === "string" ? inner.role : null;
      const facetId = typeof inner.facetId === "string" ? inner.facetId : null;
      const filedFrom =
        typeof inner.expectedFrom === "string" ? inner.expectedFrom : null;
      const path = movePathOf({ to, path: inner.path });
      const stopAt = input.stopAt ?? null;
      if (stopAt !== null && !path.includes(stopAt)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `"${stopAt}" is not a step of this request (${path.join(" → ")}). Nothing was changed.`,
        });
      }

      // Where the thing stands NOW, through the move door's own resolution.
      const resolved = await resolveStatusMoveTarget(db, {
        entityId,
        role,
        facetId,
        workspaceId: proposal.workspaceId ?? null,
      });
      if (!resolved.ok) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${resolved.reason} Nothing was changed.`,
        });
      }
      // Whoever asked for it, or whose AI did, must still be allowed to move it:
      // a role taken off since ends that. Not the approver, who may decide a
      // request of the thing's own space about something they do not move
      // themselves; from any other space, they are asked too (below). The
      // gate stamps that somebody asked (`sourceId`), and the row says for whom
      // (`subjectUserId`); an automation's request has nobody there, and a
      // reaction's was asked for by nobody.
      if (
        typeof raw.sourceId === "string" &&
        proposal.createdBy !== REACTION_PROPOSAL_AUTHOR
      ) {
        if (!proposal.subjectUserId) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "This request does not say who asked for it, so nothing was changed. Refuse it and ask again.",
          });
        }
        if (
          !(await statusWriteFrom(
            resolved.target,
            proposal.subjectUserId,
            proposal.workspaceId ?? null
          ))
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Whoever asked for this may no longer change this status. Nothing was changed.",
          });
        }
      }
      // Asked from another space than the thing's own: its approver has their
      // own right on it, or is a pod admin.
      if (
        resolved.target.workspaceId !== (proposal.workspaceId ?? null) &&
        !(await statusWriteFrom(
          resolved.target,
          userId,
          proposal.workspaceId ?? null
        )) &&
        !(await isPodAdmin(userId))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "This status is on something kept elsewhere, where you may not change it. Nothing was changed.",
        });
      }
      const standing = resolved.target.current;
      const plan = planPathApproval(resolved.target.lifecycle, {
        filedFrom,
        current: standing,
        path,
        stopAt,
      });
      if (!plan.ok) {
        throw staleError(filedFrom, standing, plan.reason);
      }

      const replay = (
        expectedFrom: string | null,
        step: string,
        last: boolean
      ): Promise<MoveStatusResult> =>
        moveStatus({
          entityId,
          role,
          facetId,
          expectedFrom,
          to: step,
          actor: agentUserId
            ? {
                kind: "agent",
                userId: proposal.subjectUserId ?? userId,
                agentUserId,
              }
            : { kind: "human", userId },
          reason: typeof inner.reason === "string" ? inner.reason : null,
          workspaceId: proposal.workspaceId ?? null,
          approvedProposalId: input.proposalId,
          // The approver acts (founder, 17 Nov 2026): what this move sets off
          // runs as the person who approved it; the agent stays the proposer.
          approvedBy: userId,
          // The pause's hold, as filed (W4): it belongs to the status asked
          // for, so only the last step carries it.
          hold:
            last && inner.hold && typeof inner.hold === "object"
              ? (inner.hold as Hold)
              : null,
          // The move's time, as filed.
          occurredAt:
            typeof inner.occurredAt === "string" ? inner.occurredAt : null,
          // Moved for the app whose key filed it (0310), not the approver's.
          appId: proposal.appId ?? null,
          // A move a reaction proposed (D3) keeps why it was proposed.
          cause: readFiledCause(inner.cause),
        });

      // Each step from the one before, starting where the thing stands (or,
      // when nothing moved, the belief it was filed with: strict as ever).
      let from = plan.from;
      let moved = 0;
      for (const [i, step] of plan.steps.entries()) {
        const result = await replay(from, step, i === plan.steps.length - 1);
        if (result.status === "conflict") {
          throw new TRPCError({
            code: "CONFLICT",
            message: `${landedSoFar(moved, from)}Stale: the status moved meanwhile (expected "${result.expectedFrom ?? "none"}", now "${result.actual ?? "none"}"). Nothing ${moved ? "more " : ""}was changed.`,
          });
        }
        if (result.status === "refused" || result.status === "denied") {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `${landedSoFar(moved, from)}${result.reason} Nothing ${moved ? "more " : ""}was changed.`,
          });
        }
        if (result.status === "proposed") {
          // Unreachable: an approved replay skips governance.
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "An approved status move was proposed again.",
          });
        }
        if (result.status === "moved") moved += 1;
        from = step;
      }

      // What the approval REALLY moved (from where it stood, to the last step
      // taken): Undo moves back over exactly this (`revert.ts`), never over
      // the belief it was filed with nor a step "Stop at" left untaken.
      const appliedMove =
        moved > 0
          ? JSON.stringify({
              [APPLIED_MOVE_KEY]: { from: plan.from, to: from },
            })
          : null;
      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
          ...(appliedMove
            ? {
                data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || ${appliedMove}::jsonb`,
              }
            : {}),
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
      return {
        success: true,
        primaryId: entityId,
        effect: {
          applied: "verified",
          // One row per step the CAS wrote (a path writes the row per step).
          rows: moved,
          ids: moved > 0 ? [entityId] : [],
          subject: "entities",
        },
      };
    },
  });
}

/** Why an approval can no longer apply, and what the person can do. */
const STALE_REASON: Readonly<Record<ForwardRefusal, string>> = {
  moved_back: "it moved back since.",
  other_branch: "it left this path since.",
  at_or_past_target: "it is already at or past the status asked for.",
  not_declared:
    "its lifecycle declares no step forward to the status asked for.",
};

function staleError(
  filedFrom: string | null,
  current: string | null,
  reason: ForwardRefusal
): TRPCError {
  return new TRPCError({
    code: "CONFLICT",
    message: `Stale: the status moved meanwhile (expected "${filedFrom ?? "none"}", now "${current ?? "none"}"): ${STALE_REASON[reason]} Nothing was changed. Reject it, or ask for it again.`,
  });
}

/** A path stopped part-way: what already landed, said first. */
function landedSoFar(moved: number, at: string | null): string {
  return moved > 0 ? `Moved to "${at ?? "none"}", then stopped. ` : "";
}

/** The `cause` a reaction filed with its proposed move, or null. */
function readFiledCause(raw: unknown): TransitionCause | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (
    typeof c.transitionId !== "string" ||
    typeof c.chainId !== "string" ||
    typeof c.depth !== "number"
  ) {
    return null;
  }
  return {
    ...(typeof c.reactionId === "string" ? { reactionId: c.reactionId } : {}),
    transitionId: c.transitionId,
    chainId: c.chainId,
    depth: c.depth,
  };
}
