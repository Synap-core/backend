/**
 * Hub Protocol - Automations Router
 *
 * Thin wrapper around the regular automations router.
 * Called by Intelligence Service via API key auth.
 */

import { z } from "zod";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { automationsRouter as regularAutomationsRouter } from "../automations.js";
import { actingAgentUserId, createHubProtocolCallerContext } from "./utils.js";
import { assertMayActAs } from "./guard.js";

export const hubAutomationsRouter = router({
  /**
   * Create automation (draft)
   * Requires: hub-protocol.write scope
   */
  createAutomation: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        agentUserId: z.string().uuid().optional(),
        workspaceId: z.string().uuid().nullable().optional(),
        sourceMessageId: z.string().optional(),
        name: z.string().min(1).max(200),
        description: z.string().optional(),
        triggerType: z.enum(["event", "cron", "webhook", "manual"]),
        triggerConfig: z.record(z.string(), z.unknown()).default({}),
        flowDefinition: z.object({
          nodes: z.array(z.record(z.string(), z.unknown())),
          edges: z.array(z.record(z.string(), z.unknown())),
        }),
        status: z.enum(["draft", "active", "paused", "error"]).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        state: z.record(z.string(), z.unknown()).optional(),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null,
        input.sourceMessageId,
        undefined,
        agentUserId
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);

      return caller.create({
        workspaceId: input.workspaceId ?? null,
        name: input.name,
        description: input.description,
        triggerType: input.triggerType,
        triggerConfig: input.triggerConfig,
        flowDefinition: input.flowDefinition,
        status: input.status,
        metadata: input.metadata,
        state: input.state,
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        agentUserId,
        source: agentUserId ? "agent" : "intelligence",
      });
    }),

  /**
   * List automations for a workspace
   * Requires: hub-protocol.read scope
   */
  listAutomations: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        status: z.enum(["draft", "active", "paused", "error"]).optional(),
        limit: z.number().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);

      return caller.list({
        workspaceId: input.workspaceId ?? null,
        status: input.status,
        limit: input.limit,
        offset: input.offset,
      });
    }),

  /**
   * Get single automation
   * Requires: hub-protocol.read scope
   */
  getAutomation: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        id: z.string().uuid(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);

      return caller.get({
        id: input.id,
        workspaceId: input.workspaceId ?? null,
      });
    }),

  /**
   * Dry-run an automation (stored `id`, or an unsaved `definition`): what it
   * would do, per step, on its latest matching events. Writes nothing.
   * Requires: hub-protocol.read scope
   */
  dryRunAutomation: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        agentUserId: z.string().uuid().optional(),
        workspaceId: z.string().uuid().nullable().optional(),
        id: z.string().uuid().optional(),
        definition: z
          .object({
            workspaceId: z.string().uuid().nullable().optional(),
            name: z.string().min(1).max(200).optional(),
            triggerType: z.enum(["event", "cron", "webhook", "manual"]),
            triggerConfig: z.record(z.string(), z.unknown()).default({}),
            flowDefinition: z.object({
              nodes: z.array(z.record(z.string(), z.unknown())),
              edges: z.array(z.record(z.string(), z.unknown())),
            }),
            metadata: z.record(z.string(), z.unknown()).optional(),
            state: z.record(z.string(), z.unknown()).optional(),
          })
          .optional(),
        eventCount: z.number().int().min(1).max(20).optional(),
        windowDays: z.number().int().min(1).max(90).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null,
        undefined,
        undefined,
        agentUserId
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);
      return caller.dryRun({
        ...(input.id ? { id: input.id } : {}),
        ...(input.definition
          ? {
              definition: {
                ...input.definition,
                name: input.definition.name ?? "Draft automation",
              },
            }
          : {}),
        ...(input.eventCount ? { eventCount: input.eventCount } : {}),
        ...(input.windowDays ? { windowDays: input.windowDays } : {}),
        workspaceId: input.workspaceId ?? null,
      });
    }),

  /**
   * Update automation (e.g., AI modifying a draft)
   * Requires: hub-protocol.write scope
   */
  updateAutomation: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        id: z.string().uuid(),
        name: z.string().min(1).max(200).optional(),
        description: z.string().optional(),
        triggerType: z.enum(["event", "cron", "webhook", "manual"]).optional(),
        triggerConfig: z.record(z.string(), z.unknown()).optional(),
        flowDefinition: z
          .object({
            nodes: z.array(z.record(z.string(), z.unknown())),
            edges: z.array(z.record(z.string(), z.unknown())),
            // Kept, not stripped: an edit sends the WHOLE flow back, and the
            // executor reads `precondition` (automations.update accepts it).
            precondition: z.string().optional(),
          })
          .optional(),
        status: z.enum(["draft", "active", "paused", "error"]).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        state: z.record(z.string(), z.unknown()).optional(),
        /** WHY — shown to the reviewer when an agent's edit is proposed. */
        reasoning: z.string().max(2000).optional(),
        expectedVersion: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null,
        undefined,
        undefined,
        await actingAgentUserId(ctx)
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);
      return caller.update({
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        ...(input.expectedVersion !== undefined
          ? { expectedVersion: input.expectedVersion }
          : {}),
        id: input.id,
        workspaceId: input.workspaceId ?? null,
        name: input.name,
        description: input.description,
        triggerType: input.triggerType,
        triggerConfig: input.triggerConfig,
        flowDefinition: input.flowDefinition,
        status: input.status,
        metadata: input.metadata,
        state: input.state,
      });
    }),

  /**
   * Activate automation
   * Requires: hub-protocol.write scope
   */
  activateAutomation: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        id: z.string().uuid(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null,
        undefined,
        undefined,
        await actingAgentUserId(ctx)
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);
      return caller.activate({
        id: input.id,
        workspaceId: input.workspaceId ?? null,
      });
    }),

  /**
   * Pause automation
   * Requires: hub-protocol.write scope
   */
  pauseAutomation: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        id: z.string().uuid(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null,
        undefined,
        undefined,
        await actingAgentUserId(ctx)
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);
      return caller.pause({
        id: input.id,
        workspaceId: input.workspaceId ?? null,
      });
    }),

  /**
   * Delete automation
   * Requires: hub-protocol.write scope
   */
  deleteAutomation: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        id: z.string().uuid(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null,
        undefined,
        undefined,
        await actingAgentUserId(ctx)
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);
      return caller.delete({
        id: input.id,
        workspaceId: input.workspaceId ?? null,
      });
    }),

  /**
   * Trigger automation manually (from IS or UI via IS)
   * Requires: hub-protocol.write scope
   */
  triggerAutomation: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().max(2000).optional(),
        workspaceId: z.string().uuid().nullable().optional(),
        id: z.string().uuid(),
        payload: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null,
        undefined,
        undefined,
        agentUserId
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);
      return caller.trigger({
        id: input.id,
        workspaceId: input.workspaceId ?? null,
        payload: input.payload,
        agentUserId,
        reasoning: input.reasoning,
      });
    }),

  /**
   * List runs for an automation
   * Requires: hub-protocol.read scope
   */
  listRuns: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        automationId: z.string().uuid(),
        limit: z.number().min(1).max(100).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);
      return caller.listRuns({
        workspaceId: input.workspaceId ?? null,
        automationId: input.automationId,
        limit: input.limit,
      });
    }),

  /**
   * Get run details with step runs
   * Requires: hub-protocol.read scope
   */
  getRun: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        runId: z.string().uuid(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null
      );
      const caller = regularAutomationsRouter.createCaller(callerContext);
      return caller.getRun({
        runId: input.runId,
        workspaceId: input.workspaceId ?? null,
      });
    }),
});
