/**
 * `surfaces.frameRead` — THE frame read door, tRPC twin of Hub
 * `POST /frame/read` (`services/surfaces/frame-read.ts`). Merged into the
 * `surfaces` router (`root.ts`), kept in its own file so the Surfaces doors
 * grow apart.
 *
 * A host forwards each `window.synap.query(op, params)` of a frame here with
 * the surface the frame draws (`{kind:"cell", typeKey}`,
 * `{kind:"document", id}`, `{kind:"draft", draftId}` for the caller's own
 * unsaved draft, `{kind:"board", documentId}`, or `{kind:"proposal",
 * proposalId}` for a pending cell proposal run in review) and its lens (`workspaceId`, used for a cell or a draft; a
 * page reads in its own space). A proposal surface reads real data only when
 * the call carries `withMyData: true` (the viewer chose "Run with my data");
 * otherwise FORBIDDEN, `cause.reasonCode: "FRAME_READ_REVIEW_SAMPLE_ONLY"`.
 * The pod refuses a read the surface does not
 * declare (FORBIDDEN, `cause.reasonCode: "FRAME_READ_UNDECLARED"`), runs the
 * rest as the viewer, and logs every call. A query: it changes no pod data
 * (the log line is the door's own record).
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { router, protectedProcedure } from "../trpc.js";
import { frameRead, FrameReadError } from "../services/surfaces/frame-read.js";

export const frameReadInput = z.object({
  surface: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("cell"), typeKey: z.string().min(1).max(200) }),
    z.object({ kind: z.literal("document"), id: z.string().uuid() }),
    // A person's own unsaved draft (a preview): reads with their access.
    z.object({ kind: z.literal("draft"), draftId: z.string().uuid() }),
    // A pod app's board (`<SynapBoard>`): the whiteboard view on this
    // document, read as the caller, answering only the board's read set.
    z.object({ kind: z.literal("board"), documentId: z.string().uuid() }),
    // A cell someone proposed, run in review: only the reads its pending
    // `cell/define` proposal declares, as the caller, who may see it.
    z.object({ kind: z.literal("proposal"), proposalId: z.string().uuid() }),
  ]),
  op: z.string().min(1).max(64),
  params: z.record(z.string(), z.unknown()).optional(),
  /** The host's lens: the space the frame draws in (a cell's read runs there). */
  workspaceId: z.string().uuid().nullable().optional(),
  /**
   * The host's project lens (a cell or a draft on a project, frame contract
   * 7): a space op (`CELL_BRIDGE_PROJECT_SPACE_OPS`) reads in every space of
   * the project the caller reads, answered per space. A page ignores it.
   */
  projectId: z.string().uuid().nullable().optional(),
  /**
   * The host's PROJECT FILTER (frame contract 15): "this space, only what is
   * filed in this project". A CELL with a `workspaceId` only; distinct from
   * `projectId` (which runs a space op in every space of a project): giving
   * both is a 400. How each op answers is `CELL_BRIDGE_PROJECT_FILTER_OPS`.
   */
  projectFilter: z.string().uuid().nullable().optional(),
  /**
   * A proposal surface only: the viewer chose "Run with my data" after the
   * permissions card. Absent or false: the pod serves no real row to a review
   * frame (403, `cause.reasonCode: "FRAME_READ_REVIEW_SAMPLE_ONLY"`) and the
   * host answers from sample data. Other surfaces ignore it.
   */
  withMyData: z.boolean().optional(),
});

const TRPC_CODE = {
  400: "BAD_REQUEST",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  429: "TOO_MANY_REQUESTS",
} as const;

export const surfaceFrameReadRouter = router({
  frameRead: protectedProcedure
    .input(frameReadInput)
    .query(async ({ ctx, input }) => {
      try {
        return await frameRead(ctx, input);
      } catch (err) {
        if (err instanceof FrameReadError) {
          throw new TRPCError({
            code: TRPC_CODE[err.status],
            message: err.message,
            cause: { reasonCode: err.code },
          });
        }
        throw err;
      }
    }),
});
