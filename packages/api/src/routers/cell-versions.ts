/**
 * `cells.versions.*` — the cell version lifecycle (slice V3): list, get,
 * saveDraft, revise, sendForReview, approve. Transport only: every rule is in
 * `services/cells/cell-version-lifecycle.ts`, and who makes a version live in
 * `services/cells/cell-live-rule.ts` (an owner or admin of the cell's space,
 * a pod admin for a pod-wide cell; founder, 7 Dec 2026).
 *
 * A person's doors (Kratos session): an agent proposes a cell with
 * `synap_create_cell` and is refused here.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { CONTENT_KINDS } from "@synap/database/schema";
import { router, protectedProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import {
  CellVersionError,
  approveCellDraft,
  getCellVersion,
  listCellVersions,
  reviseCellVersion,
  saveCellDraft,
  sendCellDraftForReview,
} from "../services/cells/cell-version-lifecycle.js";
import { CellDefinitionError } from "../services/cells/define-cell.js";
import { NamespacedTypeKeyError } from "../services/cells/namespaced-type-key.js";

const CellRef = z.object({ cellId: z.string().uuid() });
const VersionRef = CellRef.extend({ version: z.number().int().positive() });
const Size = z.object({
  w: z.number().int().positive(),
  h: z.number().int().positive(),
});

/** What a draft may change: the fields `defineCell` takes from a person. */
const DraftChanges = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    icon: z.string().max(100).nullable().optional(),
    rendererSource: z.string().min(1).optional(),
    configSchema: z.record(z.string(), z.unknown()).optional(),
    defaultConfig: z.record(z.string(), z.unknown()).optional(),
    minSize: Size.nullable().optional(),
    contentKind: z.enum(CONTENT_KINDS).optional(),
    viewTypes: z.array(z.string().max(64)).max(32).nullable().optional(),
    // Checked against the ceiling by the service (`readDeclaredFrameIo`).
    reads: z.unknown().optional(),
    writes: z.unknown().optional(),
  })
  .strict();

/** A refusal of the lifecycle (or of the one writer under it) as a tRPC error. */
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CellVersionError) {
      throw new TRPCError({ code: err.code, message: err.message });
    }
    if (
      err instanceof CellDefinitionError ||
      err instanceof NamespacedTypeKeyError
    ) {
      throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
    }
    throw err;
  }
}

export const cellVersionsRouter = router({
  /** Every kept version of a cell, newest first, with where each stands. No source. */
  list: protectedProcedure.input(CellRef).query(({ ctx, input }) =>
    run(() =>
      listCellVersions({
        cellId: input.cellId,
        userId: requireUserId(ctx.userId),
      })
    )
  ),

  /** One kept version with its whole definition. */
  get: protectedProcedure.input(VersionRef).query(({ ctx, input }) =>
    run(() =>
      getCellVersion({
        cellId: input.cellId,
        version: input.version,
        userId: requireUserId(ctx.userId),
      })
    )
  ),

  /**
   * Keep a draft: `baseVersion` (default the live one) with `changes`. Not
   * live: the cell and its live pointer do not move.
   */
  saveDraft: protectedProcedure
    .input(
      CellRef.extend({
        baseVersion: z.number().int().positive().optional(),
        changes: DraftChanges,
      })
    )
    .mutation(({ ctx, input }) =>
      run(() =>
        saveCellDraft({
          cellId: input.cellId,
          userId: requireUserId(ctx.userId),
          agentUserId: ctx.agentUserId,
          keyWorkspaceId: ctx.keyWorkspaceId,
          baseVersion: input.baseVersion,
          changes: input.changes,
        })
      )
    ),

  /** A new draft copying a kept version (a way back, or the next change). */
  revise: protectedProcedure.input(VersionRef).mutation(({ ctx, input }) =>
    run(() =>
      reviseCellVersion({
        cellId: input.cellId,
        version: input.version,
        userId: requireUserId(ctx.userId),
        agentUserId: ctx.agentUserId,
        keyWorkspaceId: ctx.keyWorkspaceId,
      })
    )
  ),

  /** File a `cell/define` proposal naming the draft; an owner or admin approves it. */
  sendForReview: protectedProcedure
    .input(VersionRef.extend({ reasoning: z.string().max(4000).optional() }))
    .mutation(({ ctx, input }) =>
      run(() =>
        sendCellDraftForReview({
          cellId: input.cellId,
          version: input.version,
          userId: requireUserId(ctx.userId),
          agentUserId: ctx.agentUserId,
          keyWorkspaceId: ctx.keyWorkspaceId,
          reasoning: input.reasoning,
        })
      )
    ),

  /** Make a draft live: an owner or admin of the space (a pod admin for a pod-wide cell). */
  approve: protectedProcedure.input(VersionRef).mutation(({ ctx, input }) =>
    run(() =>
      approveCellDraft({
        cellId: input.cellId,
        version: input.version,
        userId: requireUserId(ctx.userId),
        agentUserId: ctx.agentUserId,
        keyWorkspaceId: ctx.keyWorkspaceId,
      })
    )
  ),
});
