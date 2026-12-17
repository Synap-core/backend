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
 *    ref = the shape id): the shapes are read ONE way, `boardChangeItemsOf`,
 *    the reading `proposalItemRefs` gives the doors, so a shape approval
 *    writes is a shape the reviewer could leave out. The left-out shapes are
 *    taken out BEFORE the one write, so the kept ones still land atomically
 *    (a stale shape left out no longer refuses the rest), and they are read
 *    from the row HELD for the approval (`approveBoardChange`), never from
 *    the row as the approval loaded it. With a shape left out, each shape's
 *    outcome is recorded (`data.outcomes[ref]`: `applied` or
 *    `skipped_by_reviewer`, the item pack's model). Every shape left out:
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
  boardChangeItemsOf,
  type BoardChangeItems,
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
  userId: string,
  database: typeof db = db
): Promise<boolean> {
  const [claimed] = await transitionProposal(database, {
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
 * (`data.dispositions[shapeId]` of the row `data`). `outcomes` is set only
 * when a shape was left out: a change approved whole records nothing more
 * than before.
 */
function splitLeftOut<T>(
  data: unknown,
  items: readonly T[],
  shapeIdOf: (item: T) => string
): {
  kept: T[];
  outcomes: Record<string, StoredItemOutcome> | null;
} {
  const kept = items.filter((item) => !isItemRejected(data, shapeIdOf(item)));
  if (kept.length === items.length) return { kept, outcomes: null };
  const at = new Date().toISOString();
  const outcomes: Record<string, StoredItemOutcome> = {};
  for (const item of items) {
    const ref = shapeIdOf(item);
    outcomes[ref] = {
      outcome: isItemRejected(data, ref) ? "skipped_by_reviewer" : "applied",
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
 * Run a board write. A write whose answer was lost (`timeout`) is reconciled
 * against the board (`landed`): when it is there, the approval goes on; else
 * it throws, the proposal stays pending and a retry is safe.
 */
async function writeOrReconcile(
  work: () => Promise<unknown>,
  landed?: (board: ResolvedBoard) => Promise<boolean>,
  board?: () => ResolvedBoard | undefined
): Promise<void> {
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
    if (!reconciled) throw asTrpc(err);
  }
}

function asTrpc(err: unknown): unknown {
  return err instanceof BoardPlaceError ? boardPlaceErrorToTrpc(err) : err;
}

/** The approval landed: tell the agent and the review surfaces. */
function announceApproved({
  proposal,
  userId,
  input,
  deps,
}: ProposalExecutorArgs): void {
  reportApproved(deps, proposal, input.proposalId);
  deps.emitProposalReviewed(
    input.proposalId,
    proposal.workspaceId,
    "approved",
    userId
  );
}

/**
 * The tail of a placement. Claim FIRST, write second is not possible here (a
 * failed write must leave the proposal pending), so: write, then flip to
 * APPROVED only when it landed (`writeOrReconcile`).
 */
async function finish(
  args: ProposalExecutorArgs,
  work: () => Promise<unknown>,
  {
    landed,
    board,
  }: {
    landed?: (board: ResolvedBoard) => Promise<boolean>;
    board?: () => ResolvedBoard | undefined;
  } = {}
) {
  await writeOrReconcile(work, landed, board);
  if (!(await markApproved(args.input.proposalId, args.userId))) {
    return { success: true, alreadyApproved: true };
  }
  announceApproved(args);
  return { success: true };
}

/**
 * The approval of a board change, its shapes items the reviewer may leave
 * out. The proposal's row is HELD (`SELECT ... FOR UPDATE`) from the read of
 * the reviewer's decisions to the flip to APPROVED, around the one board
 * write:
 *  - the shapes left out are those of the row as it is NOW, not as the
 *    approval loaded it (a `rejectItem` that landed in between counts);
 *  - a per-item door (`rejectItem` / `restoreItem`: one UPDATE, pending
 *    only) that comes while the board is written waits for this approval,
 *    then finds the proposal decided and is refused. Without the hold, a
 *    shape left out mid-approval was written anyway while its disposition
 *    said it was left out.
 * Every write of the row inside goes through `tx` (another connection's
 * write of it would wait on this very hold). A write that fails rolls back:
 * the proposal stays pending. The approver's floor is read first: it reads
 * no decision.
 */
async function approveBoardChange<T>(
  args: ProposalExecutorArgs,
  viewId: string,
  items: readonly T[],
  shapeIdOf: (item: T) => string,
  write: (board: ResolvedBoard, kept: T[]) => Promise<unknown>,
  landed?: (board: ResolvedBoard, kept: T[]) => Promise<boolean>
) {
  const { userId, input } = args;
  // The approver's floor holds even when nothing is written.
  const board = await resolveBoardForApprover(viewId, userId).catch((err) => {
    throw asTrpc(err);
  });
  const decided = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as typeof db;
    const [row] = await tx
      .select({ status: proposals.status, data: proposals.data })
      .from(proposals)
      .where(eq(proposals.id, input.proposalId))
      .for("update");
    if (row?.status !== ProposalStatus.PENDING) {
      return { status: row?.status ?? null } as const;
    }
    const { kept, outcomes } = splitLeftOut(row.data, items, shapeIdOf);
    if (kept.length > 0) {
      await writeOrReconcile(
        () => write(board, kept),
        landed ? (b) => landed(b, kept) : undefined,
        () => board
      );
    }
    if (outcomes) {
      await recordItemOutcomes(input.proposalId, outcomes, tx);
    }
    const flipped = await markApproved(input.proposalId, userId, tx);
    return { flipped, nothingKept: kept.length === 0 } as const;
  });
  if ("status" in decided) {
    if (decided.status === ProposalStatus.APPROVED) {
      return { success: true, alreadyApproved: true };
    }
    throw new TRPCError({
      code: "CONFLICT",
      message: `This proposal was decided while it was being approved (${decided.status ?? "gone"}): nothing was written.`,
    });
  }
  if (!decided.flipped) return { success: true, alreadyApproved: true };
  announceApproved(args);
  return decided.nothingKept
    ? { success: true, effect: EVERY_SHAPE_LEFT_OUT }
    : { success: true };
}

/**
 * Refuse a board change approval cannot apply whole: no shape, or an entry
 * `boardChangeItemsOf` cannot read (never a part of it applied).
 */
function assertApplicable(items: BoardChangeItems, missing: string): void {
  if (items.unreadable > 0) {
    throw bad(
      `Whiteboard proposal holds ${items.unreadable} shape ${items.unreadable === 1 ? "entry" : "entries"} it cannot read: nothing was written.`
    );
  }
  const count =
    items.action === "update_shapes"
      ? items.update.length
      : items.remove.length;
  if (count === 0) throw bad(missing);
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
      const items = boardChangeItemsOf("update_shapes", data);
      assertApplicable(
        items,
        "Whiteboard change proposal is missing its shape changes."
      );
      return approveBoardChange(
        args,
        viewId,
        items.update,
        (u) => u.shapeId,
        (board, kept) =>
          applyShapeChanges({
            board,
            update: kept,
            actor: placedByOf(proposal, userId),
          })
      );
    },
  });

  registerProposalExecutor({
    key: "whiteboard/delete_shapes",
    async execute(args) {
      const { proposal, userId } = args;
      const data = innerData(proposal);
      const viewId = viewIdOf(data);
      const items = boardChangeItemsOf("delete_shapes", data);
      assertApplicable(
        items,
        "Whiteboard removal proposal is missing its shape ids."
      );
      return approveBoardChange(
        args,
        viewId,
        items.remove,
        (id) => id,
        (board, kept) =>
          applyShapeChanges({
            board,
            remove: kept,
            actor: placedByOf(proposal, userId),
          }),
        (board, kept) => writeLanded(board, { absent: kept })
      );
    },
  });
}
