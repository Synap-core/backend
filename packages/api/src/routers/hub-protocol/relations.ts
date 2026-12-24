/**
 * Hub Protocol - Relations Router
 *
 * Exposes entity relationship management to Intelligence Hub agents.
 * Relations connect entities with typed links (assigned_to, depends_on, etc.)
 *
 * Governance:
 *   - listRelations:   auto-approved (read)
 *   - createRelation:  generates proposal (semantic graph change)
 *   - deleteRelation:  generates proposal (irreversible structural change)
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { relationsRouter as regularRelationsRouter } from "../relations.js";
import { RELATIONS_LIST_MAX_SOURCE_IDS } from "../list-door-limits.js";
import { actingAgentUserId, createHubProtocolCallerContext } from "./utils.js";
import { readReleasedEdgeViews } from "../../services/links/edge-view-read.js";
import { assertMayActAs } from "./guard.js";

/** `getRelated` takes no offset: a silently ignored one would repeat page 1. */
function rejectEntityOffset(offset: number): void {
  if (offset > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "offset pages the workspace-wide list; drop entityId to use it",
    });
  }
}

/**
 * `includeReleased` (round 2): one entity's links let go, beside its live
 * neighbours. Live stays the default; the history is asked for.
 */
const INCLUDE_RELEASED = z
  .boolean()
  .default(false)
  .describe(
    "With entityId: also its released and voided links (`released`), each with state, reason, releasedAt, releasedBy and replacedBy."
  );

function rejectReleasedWithoutEntity(input: {
  entityId?: string;
  includeReleased: boolean;
}): void {
  if (input.includeReleased && !input.entityId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "includeReleased reads one entity's history: pass entityId",
    });
  }
}

/** `sourceIds` / `targetIds` narrow the edge list; one entity's neighbours already are one. */
function rejectEntitySourceIds(ids: string[] | undefined): void {
  if (ids) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "sourceIds and targetIds narrow the edge list; drop entityId to use them (or drop them to read one entity's neighbours)",
    });
  }
}

export const hubRelationsRouter = router({
  /**
   * List relations for an entity (or all relations in a workspace)
   * Requires: hub-protocol.read scope
   */
  listRelations: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        entityId: z.string().uuid().optional(),
        type: z.string().optional(),
        /** Only the edges whose source is one of these (not with `entityId`). */
        sourceIds: z
          .array(z.string().uuid())
          .min(1)
          .max(RELATIONS_LIST_MAX_SOURCE_IDS)
          .optional(),
        /** Only the edges whose target is one of these (not with `entityId`). */
        targetIds: z
          .array(z.string().uuid())
          .min(1)
          .max(RELATIONS_LIST_MAX_SOURCE_IDS)
          .optional(),
        limit: z.number().min(1).max(200).default(100),
        /** Pages the workspace-wide list; an `entityId` read has no offset. */
        offset: z.number().int().min(0).default(0),
        includeReleased: INCLUDE_RELEASED,
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      rejectReleasedWithoutEntity(input);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId
      );
      const caller = regularRelationsRouter.createCaller(callerContext);

      if (input.entityId) {
        rejectEntityOffset(input.offset);
        rejectEntitySourceIds(input.sourceIds ?? input.targetIds);
        // getRelated returns related entities for a specific entity
        const result = await caller.getRelated({
          entityId: input.entityId,
          type: input.type,
          direction: "both",
          limit: input.limit,
        });
        if (!input.includeReleased) return result;
        return {
          ...result,
          released: await readReleasedEdgeViews({
            userId: input.userId,
            id: input.entityId,
            workspaceId: input.workspaceId,
            limit: input.limit,
          }),
        };
      }

      // List all relations in workspace
      const result = await caller.list({
        type: input.type,
        ...(input.sourceIds ? { sourceIds: input.sourceIds } : {}),
        ...(input.targetIds ? { targetIds: input.targetIds } : {}),
        limit: input.limit,
        offset: input.offset,
      });
      return result;
    }),

  /**
   * List relations at the USER FLOOR — no workspace lens.
   * Requires: hub-protocol.read scope
   *
   * Pod-wide read: with NO workspaceId, the regular relations router's access
   * seam (a NULL-lens `list`, or the userId-scoped `getRelated` for an entity)
   * returns every relation the caller can see — all their workspaces + pod-wide
   * globals. The workspace-required `listRelations` above is unchanged; this is
   * the omitted-lens variant the REST door calls (the tRPC one keeps its 400).
   */
  listRelationsPodWide: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        entityId: z.string().uuid().optional(),
        type: z.string().optional(),
        /** Only the edges whose source is one of these (not with `entityId`). */
        sourceIds: z
          .array(z.string().uuid())
          .min(1)
          .max(RELATIONS_LIST_MAX_SOURCE_IDS)
          .optional(),
        /** Only the edges whose target is one of these (not with `entityId`). */
        targetIds: z
          .array(z.string().uuid())
          .min(1)
          .max(RELATIONS_LIST_MAX_SOURCE_IDS)
          .optional(),
        limit: z.number().min(1).max(200).default(100),
        /** Pages the workspace-wide list; an `entityId` read has no offset. */
        offset: z.number().int().min(0).default(0),
        includeReleased: INCLUDE_RELEASED,
      })
    )
    .query(async ({ input, ctx }) => {
      rejectReleasedWithoutEntity(input);
      // NULL workspace lens → the regular `list` applies the user floor (every
      // workspace the caller belongs to + pod-wide globals) through the access
      // seam; `getRelated` is userId-scoped, so it is pod-wide by construction.
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        null
      );
      const caller = regularRelationsRouter.createCaller(callerContext);

      if (input.entityId) {
        rejectEntityOffset(input.offset);
        rejectEntitySourceIds(input.sourceIds ?? input.targetIds);
        const result = await caller.getRelated({
          entityId: input.entityId,
          type: input.type,
          direction: "both",
          limit: input.limit,
        });
        if (!input.includeReleased) return result;
        // No lens: every space the caller can see (never `null`, globals only).
        return {
          ...result,
          released: await readReleasedEdgeViews({
            userId: input.userId,
            id: input.entityId,
            limit: input.limit,
          }),
        };
      }

      return caller.list({
        type: input.type,
        ...(input.sourceIds ? { sourceIds: input.sourceIds } : {}),
        ...(input.targetIds ? { targetIds: input.targetIds } : {}),
        limit: input.limit,
        offset: input.offset,
      });
    }),

  /**
   * Create a relation between two entities
   * Requires: hub-protocol.write scope
   * Governance: generates a proposal (relation mutations are semantic; user should approve)
   */
  createRelation: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        // Optional: when omitted, relations.create DERIVES the workspace from the
        // two endpoints (rung 4 — relational gravity) instead of demanding one.
        // A bound service key's confinement is applied by the caller (REST door /
        // MCP adapter) BEFORE this, so an absent value here means "derive", never
        // "escape the clamp".
        workspaceId: z.string().uuid().optional(),
        sourceEntityId: z.string().uuid(),
        targetEntityId: z.string().uuid(),
        /** Relation type slug, e.g. "depends_on", "assigned_to", "references" */
        type: z.string().min(1),
        metadata: z.record(z.string(), z.any()).optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        // The input declared `agentUserId` but never forwarded it, so an
        // agent-created relation authenticated as the operator and skipped the
        // governance membrane. relations.create now reads ctx.agentUserId.
        // (`reasoning` is still declared with no channel — relations.create has
        // no reasoning input and drops metadata before the gate.)
        await actingAgentUserId(ctx, input.agentUserId)
      );
      const caller = regularRelationsRouter.createCaller(callerContext);

      // relations.create already calls checkPermissionOrPropose internally
      // (which reads ctx.sessionId, so the link proposal groups under the run)
      const result = await caller.create({
        sourceEntityId: input.sourceEntityId,
        targetEntityId: input.targetEntityId,
        type: input.type,
        workspaceId: input.workspaceId,
        metadata: input.metadata,
      });

      return result;
    }),

  /**
   * Delete a relation
   * Requires: hub-protocol.write scope
   * Governance: generates a proposal (structural change)
   */
  deleteRelation: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().optional(),
        relationId: z.string().uuid(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId,
        ctx.sourceMessageId ?? undefined,
        undefined,
        await actingAgentUserId(ctx, input.agentUserId)
      );
      const caller = regularRelationsRouter.createCaller(callerContext);

      // relations.delete already calls checkPermissionOrPropose internally
      const result = await caller.delete({
        id: input.relationId,
        workspaceId: input.workspaceId,
      });

      return result;
    }),
});
