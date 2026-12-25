/**
 * Relation Definitions Router - Workspace-scoped relation type API
 *
 * Manages custom relation type definitions (e.g., "works_at", "manages").
 */

import { z } from "zod";
import { router, workspaceProcedure, podProcedure } from "../trpc.js";
import {
  getDb,
  RelationDefRepository,
  dedupeDefsForLens,
  asc,
} from "@synap/database";
import { relationDefs } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { auditLog } from "../utils/audit-log.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../utils/permission-check.js";
import { scopedDb, AccessContext } from "../access/index.js";
import { randomUUID } from "crypto";

const logger = createLogger({ module: "relation-defs-router" });

export const relationDefsRouter = router({
  /**
   * List all relation definitions for the current workspace
   */
  // Workspace is a LENS here: an active workspace → that workspace's defs +
  // pod-wide base defs; no workspace (pod-wide/agent caller) → the full floor
  // (all member workspaces' defs + base defs), matching relations.listTypes
  // exactly — both read relationDefs and MUST agree. `?? undefined` = full
  // floor. Scoping is the registered `workspace` rule (substrate:
  // includeGlobalsInLens), applied centrally by scopedDb.
  list: podProcedure.query(async ({ ctx }) => {
    const defs = await scopedDb(
      AccessContext.from(ctx).withLens(ctx.workspaceId ?? undefined)
    ).findMany<typeof relationDefs.$inferSelect>(relationDefs, {
      orderBy: [asc(relationDefs.slug)],
    });
    // Under an ACTIVE lens, a slug resolves to exactly one def — the workspace
    // row if there is one, else the pod-wide base row (RelationDefRepository
    // .getBySlug). Project the same precedence so a picker never shows
    // "Relates To" twice once the base layer is seeded. Only in-lens: with no
    // workspace the result spans several workspaces, where two rows sharing a
    // slug are genuinely distinct and must both survive.
    return {
      relationDefs: ctx.workspaceId ? dedupeDefsForLens(defs) : defs,
    };
  }),

  /**
   * Create a custom relation definition
   */
  create: workspaceProcedure
    .input(
      z.object({
        /** Reserved by a request: its approval makes the type it named. */
        id: z.string().uuid().optional(),
        slug: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[a-z][a-z0-9_]*$/),
        displayName: z.string().min(1).max(100),
        description: z.string().optional(),
        uiHints: z.record(z.string(), z.unknown()).optional(),
        isDirectional: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const repo = new RelationDefRepository(db);
      const relationDefId = input.id ?? randomUUID();
      const correlationId = randomUUID();

      const requestedEvent = await auditLog({
        subjectType: "relation_def",
        action: "create",
        phase: "requested",
        subjectId: relationDefId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        correlationId,
        data: input,
      });
      const permission = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        subjectType: "relation_def",
        action: "create",
        source: "user",
        correlationId,
        requestedEventId: requestedEvent?.id,
        data: { ...input, id: relationDefId },
      });
      if ("denied" in permission && permission.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: permission.reason });
      }
      if ("proposalId" in permission) {
        return {
          relationDef: null,
          status: "proposed" as const,
          proposalId: permission.proposalId,
          message: proposedMessageFor(
            permission.proposalType,
            "Relationship type creation proposed for review"
          ),
        };
      }

      const def = await repo.create({
        id: relationDefId,
        slug: input.slug,
        displayName: input.displayName,
        description: input.description,
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        uiHints: input.uiHints,
        isDirectional: input.isDirectional,
      });

      await auditLog({
        subjectType: "relation_def",
        action: "create",
        phase: "completed",
        subjectId: def.id,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        correlationId,
        data: { slug: def.slug, displayName: def.displayName },
      });

      logger.info(
        { id: def.id, slug: def.slug, userId: ctx.userId },
        "Relation definition created"
      );

      return { relationDef: def, status: "created" as const };
    }),

  /**
   * Update an existing relation definition
   */
  update: workspaceProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        displayName: z.string().min(1).max(100).optional(),
        description: z.string().optional(),
        uiHints: z.record(z.string(), z.unknown()).optional(),
        isDirectional: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const repo = new RelationDefRepository(db);

      const def = await repo.update(input.id, ctx.workspaceId, {
        displayName: input.displayName,
        description: input.description,
        uiHints: input.uiHints,
        isDirectional: input.isDirectional,
      });

      auditLog({
        subjectType: "relation_def",
        action: "update",
        phase: "completed",
        subjectId: def.id,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        data: { slug: def.slug, displayName: def.displayName },
      });

      logger.info(
        { id: def.id, slug: def.slug, userId: ctx.userId },
        "Relation definition updated"
      );

      return { relationDef: def };
    }),

  /**
   * Delete a relation definition (owner/admin only)
   */
  delete: workspaceProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      if (!["owner", "admin"].includes(ctx.workspaceRole)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only workspace owners/admins can delete relation definitions",
        });
      }

      const db = await getDb();
      const repo = new RelationDefRepository(db);
      // Workspace floor: a workspace admin may delete their OWN workspace's
      // def, never a pod-wide base def (visible under the lens, but shared by
      // every workspace on the pod) and never another workspace's.
      await repo.delete(input.id, ctx.workspaceId);

      auditLog({
        subjectType: "relation_def",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        data: { id: input.id },
      });

      logger.info(
        { id: input.id, userId: ctx.userId },
        "Relation definition deleted"
      );

      return { success: true };
    }),
});
