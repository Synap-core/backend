/**
 * The approval half of the whiteboard place door (`placeOnBoard`,
 * services/whiteboards/place-on-board.ts). Each executor replays the SAME core
 * the door runs when governance grants the write, as the APPROVER:
 *
 *  - `whiteboard/place`: `applyPlacement` with the proposal's placement key
 *    (so the shape ids are the ones the proposal announced) and no pending
 *    mark (the person approved it); `placedBy` names the agent, the person and
 *    the proposal.
 *  - `whiteboard/update_shapes` / `whiteboard/delete_shapes`:
 *    `applyShapeChanges`. A shape that is gone since the proposal refuses the
 *    approval (nothing half-applied); the proposal stays pending.
 *    Each shape is an item the reviewer may leave out (`proposals.rejectItem`,
 *    ref = the shape id, `proposalItemRefs`): the left-out shapes are taken
 *    out BEFORE the one write, so the kept ones still land atomically (a
 *    stale shape left out no longer refuses the rest). With a shape left
 *    out, each shape's outcome is recorded (`data.outcomes[ref]`: `applied`
 *    or `skipped_by_reviewer`, the item pack's model). Every shape left out:
 *    nothing is written, the request is approved with no effect (as an
 *    update pack whose items were all rejected).
 *
 * Floor: the approver's own `edit` on the board's room
 * (`resolveBoardForApprover`). Replays are idempotent (records replace
 * themselves by id), and the proposal flips to APPROVED only after the write
 * landed.
 */

import { TRPCError } from "@trpc/server";
import { db, eq, and, proposals, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import {
  isItemRejected,
  type StoredItemOutcome,
} from "@synap-core/types/proposals/item-pack";
import {
  BoardResourceRefSchema,
  BoardPlacementOptionsSchema,
  BoardShapeUpdateSchema,
} from "@synap-core/types/whiteboard";
import {
  registerProposalExecutor,
  type ProposalExecutorArgs,
  type ProposalRow,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";
import {
  BoardPlaceError,
  applyPlacement,
  applyShapeChanges,
  boardPlaceErrorToTrpc,
  placementKeyFor,
  predictedShapeIds,
  resolveBoardForApprover,
  writeLanded,
} from "../../../services/whiteboards/place-on-board.js";
import type { ResolvedBoard } from "../../../services/whiteboards/read-board-scene.js";
import { recordItemOutcomes } from "../../../services/proposals/item-pack.js";

type Row = ProposalRow;

function innerData(proposal: Row): Record<string, unknown> {
  return ((proposal.data as Record<string, unknown>)?.data ?? {}) as Record<
    string,
    unknown
  >;
}

function bad(message: string): TRPCError {
  return new TRPCError({ code: "BAD_REQUEST", message });
}

function viewIdOf(data: Record<string, unknown>): string {
  const viewId = data.viewId;
  if (typeof viewId !== "string" || !viewId) {
    throw bad("Whiteboard proposal is missing its board (viewId).");
  }
  return viewId;
}

/** Who placed it: the person it was for, the agent, the proposal. */
function placedByOf(proposal: Row, approverUserId: string) {
  return {
    userId: proposal.subjectUserId ?? approverUserId,
    ...(proposal.agentUserId ? { agentUserId: proposal.agentUserId } : {}),
    proposalId: proposal.id,
  };
}

async function markApproved(
  proposalId: string,
  userId: string
): Promise<boolean> {
  const [claimed] = await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: { reviewedBy: userId, reviewedAt: new Date(), updatedAt: new Date() },
    where: and(
      eq(proposals.id, proposalId),
      eq(proposals.status, ProposalStatus.PENDING)
    ),
  }).returning({ id: proposals.id });
  return Boolean(claimed);
}

/**
 * A board change's shapes, split by the reviewer's per-shape decisions
 * (`data.dispositions[shapeId]`). `outcomes` is set only when a shape was
 * left out: a change approved whole records nothing more than before.
 */
export function splitLeftOut<T>(
  proposal: Pick<Row, "data">,
  items: readonly T[],
  shapeIdOf: (item: T) => string
): {
  kept: T[];
  outcomes: Record<string, StoredItemOutcome> | null;
} {
  const kept = items.filter(
    (item) => !isItemRejected(proposal.data, shapeIdOf(item))
  );
  if (kept.length === items.length) return { kept, outcomes: null };
  const at = new Date().toISOString();
  const outcomes: Record<string, StoredItemOutcome> = {};
  for (const item of items) {
    const ref = shapeIdOf(item);
    outcomes[ref] = {
      outcome: isItemRejected(proposal.data, ref)
        ? "skipped_by_reviewer"
        : "applied",
      at,
    };
  }
  return { kept, outcomes };
}

/** Every shape was left out: approved, nothing written (the update pack's answer). */
const EVERY_SHAPE_LEFT_OUT = {
  applied: "none" as const,
  reason: "Every shape was left out by the reviewer.",
};

/**
 * The tail every whiteboard executor shares. Claim FIRST, write second is not
 * possible here (a failed write must leave the proposal pending), so: write,
 * then flip to APPROVED only when it landed. A write whose answer was lost
 * (`timeout`) is reconciled against the board (`landed`): when it is there,
 * the approval completes; else the proposal stays pending and a retry is safe.
 * `outcomes` (a shape left out) is recorded once the write landed, before
 * the flip.
 */
async function finish(
  { proposal, userId, input, deps }: ProposalExecutorArgs,
  work: () => Promise<unknown>,
  {
    landed,
    board,
    outcomes = null,
    nothingKept = false,
  }: {
    landed?: (board: ResolvedBoard) => Promise<boolean>;
    board?: () => ResolvedBoard | undefined;
    outcomes?: Record<string, StoredItemOutcome> | null;
    /** Every shape was left out: no write ran. */
    nothingKept?: boolean;
  } = {}
) {
  try {
    await work();
  } catch (err) {
    const b = board?.();
    const reconciled =
      err instanceof BoardPlaceError &&
      err.reason === "timeout" &&
      landed !== undefined &&
      b !== undefined &&
      (await landed(b));
    if (!reconciled) {
      throw err instanceof BoardPlaceError ? boardPlaceErrorToTrpc(err) : err;
    }
  }
  if (outcomes) await recordItemOutcomes(input.proposalId, outcomes);
  if (!(await markApproved(input.proposalId, userId))) {
    return { success: true, alreadyApproved: true };
  }
  reportApproved(deps, proposal, input.proposalId);
  deps.emitProposalReviewed(
    input.proposalId,
    proposal.workspaceId,
    "approved",
    userId
  );
  return nothingKept
    ? { success: true, effect: EVERY_SHAPE_LEFT_OUT }
    : { success: true };
}

/** Register the whiteboard/* approve executors. */
export function registerWhiteboardExecutors(): void {
  registerProposalExecutor({
    key: "whiteboard/place",
    async execute(args) {
      const { proposal, userId } = args;
      const data = innerData(proposal);
      const viewId = viewIdOf(data);
      const resources = BoardResourceRefSchema.array().safeParse(
        data.resources
      );
      const options = BoardPlacementOptionsSchema.optional().safeParse(
        data.options
      );
      if (
        !resources.success ||
        resources.data.length === 0 ||
        !options.success
      ) {
        throw bad("Whiteboard placement proposal is missing its resources.");
      }
      // A proposal filed before the door fixed its key has none: the proposal
      // itself fixes the ids then (a retry of this approval replaces).
      const placementKey =
        typeof data.placementKey === "string"
          ? data.placementKey
          : placementKeyFor({
              viewId,
              actorId: proposal.agentUserId ?? proposal.subjectUserId ?? userId,
              idempotencyKey: `proposal:${proposal.id}`,
              resources: resources.data,
              options: options.data,
            });
      let board: ResolvedBoard | undefined;
      return finish(
        args,
        async () => {
          board = await resolveBoardForApprover(viewId, userId);
          await applyPlacement({
            board,
            userId: proposal.subjectUserId ?? userId,
            agentUserId: proposal.agentUserId ?? null,
            resources: resources.data,
            options: options.data,
            placementKey,
            placedBy: placedByOf(proposal, userId),
            pending: false,
          });
        },
        {
          landed: (b) =>
            writeLanded(b, {
              present: predictedShapeIds(placementKey, resources.data),
            }),
          board: () => board,
        }
      );
    },
  });

  registerProposalExecutor({
    key: "whiteboard/update_shapes",
    async execute(args) {
      const { proposal, userId } = args;
      const data = innerData(proposal);
      const viewId = viewIdOf(data);
      const update = BoardShapeUpdateSchema.array().safeParse(data.update);
      if (!update.success || update.data.length === 0) {
        throw bad("Whiteboard change proposal is missing its shape changes.");
      }
      const { kept, outcomes } = splitLeftOut(
        proposal,
        update.data,
        (u) => u.shapeId
      );
      return finish(
        args,
        async () => {
          // The approver's floor holds even when nothing is written.
          const board = await resolveBoardForApprover(viewId, userId);
          if (kept.length === 0) return;
          await applyShapeChanges({
            board,
            update: kept,
            actor: placedByOf(proposal, userId),
          });
        },
        { outcomes, nothingKept: kept.length === 0 }
      );
    },
  });

  registerProposalExecutor({
    key: "whiteboard/delete_shapes",
    async execute(args) {
      const { proposal, userId } = args;
      const data = innerData(proposal);
      const viewId = viewIdOf(data);
      const shapeIds = Array.isArray(data.shapeIds)
        ? data.shapeIds.filter(
            (id): id is string =>
              typeof id === "string" && id.startsWith("shape:")
          )
        : [];
      if (shapeIds.length === 0) {
        throw bad("Whiteboard removal proposal is missing its shape ids.");
      }
      const { kept, outcomes } = splitLeftOut(proposal, shapeIds, (id) => id);
      let board: ResolvedBoard | undefined;
      return finish(
        args,
        async () => {
          // The approver's floor holds even when nothing is written.
          board = await resolveBoardForApprover(viewId, userId);
          if (kept.length === 0) return;
          await applyShapeChanges({
            board,
            remove: kept,
            actor: placedByOf(proposal, userId),
          });
        },
        {
          landed: (b) => writeLanded(b, { absent: kept }),
          board: () => board,
          outcomes,
          nothingKept: kept.length === 0,
        }
      );
    },
  });
}
