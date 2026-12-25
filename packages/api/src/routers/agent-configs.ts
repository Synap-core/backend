/**
 * Agent Configs Router
 *
 * Centralised CRUD for per-user agent configuration overrides.
 * Moved here from the Intelligence Hub's local storage so any
 * intelligence service can read user preferences via Hub Protocol.
 *
 * agent_type is a free-form string defined by each intelligence service.
 */

import { z } from "zod";
import {
  router,
  workspaceProcedure,
  podProcedure,
  podAdminProcedure,
} from "../trpc.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  and,
  inArray,
  ANY_AGENT_TYPE,
  clearAgentChoiceModel,
  clearModelOverride,
  listModelOverrides,
  setModelOverride,
  personOfOwner,
} from "@synap/database";
import { agentConfigs, users, workspaces } from "@synap/database/schema";
import { requireUserId } from "../utils/user-scoped.js";
import { requireAdminRole } from "../utils/workspace-role.js";
import { listEnabledModels } from "../services/chat-turns/enabled-models.js";

/** A space or a person whose AI runs on a chosen model. */
const ModelOverrideTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("space"), workspaceId: z.string().uuid() }),
  z.object({ kind: z.literal("person"), userId: z.string().min(1) }),
]);

const AgentConfigInputSchema = z.object({
  promptAppend: z.string().nullable().optional(),
  extraToolIds: z.array(z.string()).optional(),
  disabledToolIds: z.array(z.string()).optional(),
  maxStepsOverride: z.number().int().positive().nullable().optional(),
  modelOverride: z.string().nullable().optional(),
});

export const agentConfigsRouter = router({
  /**
   * List all agent configs for the current user in this workspace.
   */
  list: workspaceProcedure.query(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);
    const configs = await db.query.agentConfigs.findMany({
      where: and(
        eq(agentConfigs.userId, userId),
        eq(agentConfigs.workspaceId, ctx.workspaceId!)
      ),
    });
    return { configs };
  }),

  /**
   * Get one agent config. Returns null config if not yet customised.
   */
  get: podProcedure
    .input(
      z.object({
        agentType: z.string(),
        // The config is keyed on (user, workspace, agentType). The workspace is
        // part of the KEY, not a visibility lens — so it may be passed
        // explicitly (single-object read) and only falls back to the active
        // lens for convenience. No hard workspaceProcedure precondition.
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const workspaceId = input.workspaceId ?? ctx.workspaceId;
      if (!workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "agentConfigs.get requires a workspace (pass workspaceId or set an active lens)",
        });
      }
      const config = await db.query.agentConfigs.findFirst({
        where: and(
          eq(agentConfigs.userId, userId),
          eq(agentConfigs.workspaceId, workspaceId),
          eq(agentConfigs.agentType, input.agentType)
        ),
      });
      return { config: config ?? null };
    }),

  /**
   * Create or update an agent config (upsert on userId + workspaceId + agentType).
   */
  upsert: workspaceProcedure
    .input(
      z.object({
        // `*` names the pod admin model overrides (utils/model-overrides.ts),
        // written only through their own doors below.
        agentType: z
          .string()
          .min(1)
          .refine((t) => t !== ANY_AGENT_TYPE, {
            message: "agentType '*' is reserved for model overrides",
          }),
        /** When set, creates the config for this agent user instead of the caller.
         *  The caller's own agent, or any agent for who manages the space. */
        targetUserId: z.string().optional(),
        ...AgentConfigInputSchema.shape,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const callerId = requireUserId(ctx.userId);
      const { agentType, targetUserId, ...fields } = input;

      let userId = callerId;
      if (targetUserId && targetUserId !== callerId) {
        const { users } = await import("@synap/database/schema");
        const target = await db.query.users.findFirst({
          where: and(eq(users.id, targetUserId), eq(users.userType, "agent")),
          columns: { id: true },
        });
        if (!target) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "targetUserId must be an existing agent user",
          });
        }
        // An agent's work is its person's; any other one is set up by who
        // manages the space.
        if ((await personOfOwner(db, targetUserId)) !== callerId)
          requireAdminRole(ctx.workspaceRole);
        userId = targetUserId;
      }

      const [config] = await db
        .insert(agentConfigs)
        .values({
          userId,
          workspaceId: ctx.workspaceId!,
          agentType,
          promptAppend: fields.promptAppend ?? null,
          extraToolIds: fields.extraToolIds ?? [],
          disabledToolIds: fields.disabledToolIds ?? [],
          maxStepsOverride: fields.maxStepsOverride ?? null,
          modelOverride: fields.modelOverride ?? null,
        })
        .onConflictDoUpdate({
          target: [
            agentConfigs.userId,
            agentConfigs.workspaceId,
            agentConfigs.agentType,
          ],
          set: {
            promptAppend:
              fields.promptAppend !== undefined
                ? fields.promptAppend
                : agentConfigs.promptAppend,
            extraToolIds: fields.extraToolIds ?? agentConfigs.extraToolIds,
            disabledToolIds:
              fields.disabledToolIds ?? agentConfigs.disabledToolIds,
            maxStepsOverride:
              fields.maxStepsOverride !== undefined
                ? fields.maxStepsOverride
                : agentConfigs.maxStepsOverride,
            modelOverride:
              fields.modelOverride !== undefined
                ? fields.modelOverride
                : agentConfigs.modelOverride,
            updatedAt: new Date(),
          },
        })
        .returning();

      return { config };
    }),

  /**
   * Delete an agent config, resetting the agent to its service defaults.
   */
  delete: workspaceProcedure
    .input(z.object({ agentType: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      const existing = await db.query.agentConfigs.findFirst({
        where: and(
          eq(agentConfigs.userId, userId),
          eq(agentConfigs.workspaceId, ctx.workspaceId!),
          eq(agentConfigs.agentType, input.agentType)
        ),
      });

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No config found for agent type: ${input.agentType}`,
        });
      }

      await db
        .delete(agentConfigs)
        .where(
          and(
            eq(agentConfigs.userId, userId),
            eq(agentConfigs.workspaceId, ctx.workspaceId!),
            eq(agentConfigs.agentType, input.agentType)
          )
        );

      return { success: true };
    }),

  // ── Model overrides (pod admin, Intelligence › Models › Overrides) ──────
  // Which model a space's AI, or one person's AI, runs on: person > space >
  // pod default, applied on every turn by `loadAgentTurnOverrides`. The
  // pod admin's own write (podAdminProcedure), like the providers it picks from.

  /** Every stored model override, with the names of the spaces and people. */
  modelOverrides: podAdminProcedure.query(async () => {
    const stored = await listModelOverrides();
    const wsIds = [
      ...new Set([
        ...stored.spaces.map((s) => s.workspaceId),
        ...stored.agentChoices.map((a) => a.workspaceId),
      ]),
    ];
    const userIds = [
      ...new Set([
        ...stored.people.map((p) => p.userId),
        ...stored.agentChoices.map((a) => a.userId),
      ]),
    ];
    const [wsRows, userRows] = await Promise.all([
      wsIds.length
        ? db
            .select({ id: workspaces.id, name: workspaces.name })
            .from(workspaces)
            .where(inArray(workspaces.id, wsIds))
        : Promise.resolve([]),
      userIds.length
        ? db
            .select({ id: users.id, name: users.name, email: users.email })
            .from(users)
            .where(inArray(users.id, userIds))
        : Promise.resolve([]),
    ]);
    const spaceName = new Map(wsRows.map((w) => [w.id, w.name]));
    const person = new Map(userRows.map((u) => [u.id, u]));
    const personName = (id: string) => {
      const u = person.get(id);
      return u ? u.name || u.email : null;
    };
    return {
      spaces: stored.spaces.map((s) => ({
        ...s,
        spaceName: spaceName.get(s.workspaceId) ?? null,
      })),
      people: stored.people.map((p) => ({
        ...p,
        personName: personName(p.userId),
        email: person.get(p.userId)?.email ?? null,
      })),
      agentChoices: stored.agentChoices.map((a) => ({
        ...a,
        personName: personName(a.userId),
        spaceName: spaceName.get(a.workspaceId) ?? null,
      })),
    };
  }),

  /** Set the model a space's AI, or one person's AI, runs on. */
  setModelOverride: podAdminProcedure
    .input(
      z.object({
        target: ModelOverrideTargetSchema,
        modelId: z.string().min(1),
      })
    )
    .mutation(async ({ input }) => {
      const enabled = await listEnabledModels();
      if (!enabled.some((m) => m.id === input.modelId)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This model is not offered by a provider that is on: choose one from the models apps can choose",
        });
      }
      const { target } = input;
      if (target.kind === "space") {
        const ws = await db.query.workspaces.findFirst({
          where: eq(workspaces.id, target.workspaceId),
          columns: { id: true },
        });
        if (!ws) {
          throw new TRPCError({ code: "NOT_FOUND", message: "No such space" });
        }
      } else {
        const u = await db.query.users.findFirst({
          where: eq(users.id, target.userId),
          columns: { id: true, userType: true },
        });
        if (!u || u.userType !== "human") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No such person on this pod",
          });
        }
      }
      await setModelOverride(target, input.modelId);
      return { target, modelId: input.modelId };
    }),

  /** Remove a space's or a person's model override (back to the next level). */
  clearModelOverride: podAdminProcedure
    .input(z.object({ target: ModelOverrideTargetSchema }))
    .mutation(async ({ input }) => {
      const removed = await clearModelOverride(input.target);
      if (removed === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No model override to remove",
        });
      }
      return { removed };
    }),

  /** Clear the model of an older per-agent choice, keeping its other settings. */
  clearAgentChoiceModel: podAdminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input }) => {
      const cleared = await clearAgentChoiceModel(input.id);
      if (cleared === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No such per-agent model choice",
        });
      }
      return { cleared };
    }),
});
