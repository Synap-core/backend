/**
 * Intelligence Router
 *
 * Commands (Raycast-style), runs (audit), effective service (manifest),
 * and proxy procedures for intelligence service management APIs
 * (agents, tools, memory, skills, executions, proposals).
 */

import { presenceInput } from "../utils/presence-input.js";
import { z } from "zod";
import {
  router,
  workspaceProcedure,
  podProcedure,
  podAdminProcedure,
  requireFreshAuthentication,
  assertPodAdmin,
} from "../trpc.js";
import type { Context } from "../context.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  and,
  desc,
  or,
  drizzleSql,
  encryptServiceKey,
} from "@synap/database";
import {
  intelligenceCommands,
  commandRuns,
  channels,
  entities,
  ChannelType,
  ChannelStatus,
  intelligenceServices,
  mcpServers,
  compactedStates,
  agents,
  podSettings,
  getDefaultPodIntelligenceDefaults,
  type NewIntelligenceCommand,
} from "@synap/database/schema";
import { workspaces } from "@synap/database/schema";
import { randomUUID } from "crypto";
import { createLogger } from "@synap-core/core";
import {
  parseCommandTemplate,
  validateArgumentValues,
  type SelectionContext,
} from "../utils/command-template.js";
import { authoringMisses } from "../utils/template-diagnostics.js";
import { checkEmbeddingModelChoice } from "../services/retrieval/embedding-model-choice.js";
import { resolveIntelligenceService } from "../utils/intelligence-routing.js";
import { requireWriteRole } from "../utils/workspace-role.js";
import { requireUserId } from "../utils/user-scoped.js";
import { publicServiceRow } from "../utils/intelligence-service-projection.js";
import {
  assertSafeServiceUrl,
  fetchIntelligenceService,
  SERVICE_URL_FETCH,
} from "../utils/intelligence-service-url.js";
import type { SafePublicFetchInit } from "@synap/shared-utils";
import { safePublicFetch, isBlockedOutboundError } from "@synap/shared-utils";
import { scopedDb, accessFor } from "../access/index.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import {
  ensureAgentThread,
  getAgentIdBySlug,
} from "../utils/personal-channel.js";
import { channelsRouter, invalidateMcpCache } from "./channels.js";

// ── Shared proxy response types ───────────────────────────────────────────

export interface ToolLog {
  id?: string;
  toolName?: string;
  tool_name?: string;
  durationMs?: number;
  error?: string;
  input?: Record<string, unknown>;
  output?: unknown;
}

export interface ExecutionRecord {
  id: string;
  agentType?: string;
  status?: string;
  durationMs?: number;
  createdAt?: string;
  completedAt?: string;
  messageCount?: number;
  [key: string]: unknown;
}

export interface ExecutionStats {
  totalRuns?: number;
  successRate?: number;
  avgDurationMs?: number;
  toolCallCount?: number;
  [key: string]: unknown;
}

// ── Intelligence Service Proxy Helpers ─────────────────────────────────────

/** Fetch from the intelligence service Hub API (e.g. /api/hub/memory) */
async function hubProxyFetch(
  endpoint: string,
  serviceUrl: string,
  apiKey: string,
  options: Pick<SafePublicFetchInit, "method" | "body"> = {}
): Promise<Response> {
  const url = `${serviceUrl}/api/hub${endpoint}`;
  const res = await fetchIntelligenceService(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Intelligence service error (${res.status}): ${text}`,
    });
  }
  return res;
}

/** Fetch from the intelligence service management API (e.g. /api/executions) */
async function apiProxyFetch(
  endpoint: string,
  serviceUrl: string,
  apiKey: string,
  options: Pick<SafePublicFetchInit, "method" | "body"> = {}
): Promise<Response> {
  const url = `${serviceUrl}/api${endpoint}`;
  const res = await fetchIntelligenceService(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Intelligence service error (${res.status}): ${text}`,
    });
  }
  return res;
}

/** Resolve the intelligence service endpoint + API key for the current workspace */
async function getServiceEndpoint(
  userId: string,
  workspaceId: string
): Promise<{ endpoint: string; apiKey: string }> {
  const resolved = await resolveIntelligenceService({
    userId,
    workspaceId,
    capability: "chat",
  });
  return { endpoint: resolved.endpoint, apiKey: resolved.serviceApiKey };
}

const logger = createLogger({ module: "intelligence-router" });

/** Default (proprietary) Synap Intelligence service manifest — used when no custom service is configured. */
const DEFAULT_SERVICE_MANIFEST = {
  name: "Synap Intelligence",
  version: "1.0",
  capabilities: [
    "chat",
    "analysis",
    "commands",
    "proposals",
    "threads",
  ] as string[],
};

export const selectionContextSchema = z.object({
  type: z.enum(["entities", "viewRows", "documents", "text"]),
  entityIds: z.array(z.string().uuid()).optional(),
  viewId: z.string().uuid().optional(),
  rowEntityIds: z.array(z.string().uuid()).optional(),
  documentIds: z.array(z.string().uuid()).optional(),
  text: z.string().optional(),
});

/**
 * The WRITE floor of a shared AI command (audit F9). The scoped load above it
 * is the READ floor: every member, viewers included, sees a
 * `sharedScope: 'workspace'` command. Rewriting its prompt or widening its
 * tools changes what the next teammate's run executes, so it takes its creator
 * or an editor+ of the command's workspace (the gate `tools.update` uses, on
 * the LOADED row).
 */
async function assertCommandWrite(
  userId: string | null | undefined,
  cmd: { workspaceId: string | null; createdBy: string | null }
): Promise<void> {
  if (userId && cmd.createdBy === userId) return;
  await assertWorkspaceWrite(db, userId, {
    workspaceId: cmd.workspaceId,
    ownerId: cmd.createdBy,
  });
}

/** Why an untrusted framed view's `run_command` is refused (frame contract 39). */
export const UNTRUSTED_VIEW_RUN_COMMAND =
  "This view is not trusted to run a command for you: run it from the command's own page.";

export const intelligenceRouter = router({
  /** List commands for workspace */
  listCommands: podProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(100).default(50),
      })
    )
    .query(async ({ ctx, input }) => {
      // Workspace lens: focused → that workspace's commands only (== prior
      // eq(ws)). No workspace → the caller's FULL floor
      // (`workspacelessFloor: "user"`): every command they can see across their
      // workspaces, plus pod-wide ones and their own `sharedScope='user'`
      // privates. Globals-only was right when a workspace was always active;
      // with pod-altitude boot it renders the command palette near-empty until
      // the user enters a Space. Narrowing removed, floor unchanged.
      const list = await scopedDb(
        accessFor(ctx, { workspacelessFloor: "user" })
      ).findMany<typeof intelligenceCommands.$inferSelect>(
        intelligenceCommands,
        {
          orderBy: desc(intelligenceCommands.updatedAt),
          limit: input.limit,
        }
      );
      return { commands: list };
    }),

  /** Get one command by id; verify workspace access */
  getCommand: workspaceProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      // Floor through the sharedScope-aware visibility rule: a workspace-scoped
      // command must be in the active workspace; a user-scoped (private) command
      // is visible only to its creator — so a teammate can't read another user's
      // private command by id.
      // Plain `accessFor` (globals-only workspaceless default) on purpose:
      // workspaceProcedure guarantees `ctx.workspaceId`, so the default never
      // fires — and widening a load-for-authz is the mirror-image bug.
      const cmd = await scopedDb(accessFor(ctx)).findFirst<
        typeof intelligenceCommands.$inferSelect
      >(intelligenceCommands, {
        where: eq(intelligenceCommands.id, input.id),
      });
      if (!cmd) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Command not found",
        });
      }
      return cmd;
    }),

  /** Create command; compile template to derived_inputs */
  createCommand: workspaceProcedure
    .input(
      z.object({
        title: z.string().min(1),
        promptTemplate: z.string().min(1),
        inputOverrides: z.record(z.string(), z.any()).optional(),
        allowedTools: z.array(z.string()).optional(),
        allowedEntityTypes: z.array(z.string()).optional(),
        maxEntitiesCreatedPerRun: z.number().int().positive().optional(),
        canCreateViews: z.boolean().optional(),
        outputMode: z.enum(["text", "proposal", "view"]).optional(),
        permissionsProfile: z.enum(["read_only", "propose_writes"]).optional(),
        sharedScope: z.enum(["workspace", "user"]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      // One's own command needs a seat; one for the whole space, a role that writes.
      if (input.sharedScope !== "user") requireWriteRole(ctx.workspaceRole);
      const { derivedInputs } = parseCommandTemplate(input.promptTemplate);
      const insertResult = await db
        .insert(intelligenceCommands)
        .values({
          workspaceId: ctx.workspaceId!,
          createdBy: userId,
          title: input.title,
          promptTemplate: input.promptTemplate,
          compiledTemplateAst: null,
          derivedInputs,
          inputOverrides: input.inputOverrides ?? undefined,
          allowedTools: input.allowedTools ?? undefined,
          allowedEntityTypes: input.allowedEntityTypes ?? undefined,
          maxEntitiesCreatedPerRun: input.maxEntitiesCreatedPerRun ?? undefined,
          canCreateViews: input.canCreateViews ?? false,
          outputMode: input.outputMode ?? "text",
          permissionsProfile: input.permissionsProfile ?? "propose_writes",
          sharedScope: input.sharedScope ?? "workspace",
        } as NewIntelligenceCommand)
        .returning();
      const [row] = insertResult;
      if (!row) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return row;
    }),

  /** Update command; recompile template if promptTemplate changed */
  updateCommand: workspaceProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        title: z.string().min(1).optional(),
        promptTemplate: z.string().min(1).optional(),
        inputOverrides: z.record(z.string(), z.any()).optional(),
        allowedTools: z.array(z.string()).optional(),
        allowedEntityTypes: z.array(z.string()).optional(),
        maxEntitiesCreatedPerRun: z
          .number()
          .int()
          .positive()
          .optional()
          .nullable(),
        canCreateViews: z.boolean().optional(),
        outputMode: z.enum(["text", "proposal", "view"]).optional(),
        permissionsProfile: z.enum(["read_only", "propose_writes"]).optional(),
        sharedScope: z.enum(["workspace", "user"]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Load-for-authz through the sharedScope-aware rule so a user cannot mutate
      // another user's private (sharedScope='user') command.
      // Plain `accessFor`: workspaceProcedure guarantees `ctx.workspaceId`, and
      // a write-authz load must never take the wider workspaceless floor.
      const cmd = await scopedDb(accessFor(ctx)).findFirst<
        typeof intelligenceCommands.$inferSelect
      >(intelligenceCommands, {
        where: eq(intelligenceCommands.id, input.id),
      });
      if (!cmd) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Command not found",
        });
      }
      await assertCommandWrite(ctx.userId, cmd);
      // Whoever wrote it too: what the whole space runs asks for a role that
      // writes today.
      if ((input.sharedScope ?? cmd.sharedScope) === "workspace")
        requireWriteRole(ctx.workspaceRole);
      const updates: Record<string, unknown> = {
        updatedAt: new Date(),
        ...(input.title !== undefined && { title: input.title }),
        ...(input.inputOverrides !== undefined && {
          inputOverrides: input.inputOverrides,
        }),
        ...(input.allowedTools !== undefined && {
          allowedTools: input.allowedTools,
        }),
        ...(input.allowedEntityTypes !== undefined && {
          allowedEntityTypes: input.allowedEntityTypes,
        }),
        ...(input.maxEntitiesCreatedPerRun !== undefined && {
          maxEntitiesCreatedPerRun: input.maxEntitiesCreatedPerRun,
        }),
        ...(input.canCreateViews !== undefined && {
          canCreateViews: input.canCreateViews,
        }),
        ...(input.outputMode !== undefined && { outputMode: input.outputMode }),
        ...(input.permissionsProfile !== undefined && {
          permissionsProfile: input.permissionsProfile,
        }),
        ...(input.sharedScope !== undefined && {
          sharedScope: input.sharedScope,
        }),
      };
      if (input.promptTemplate !== undefined) {
        const { derivedInputs } = parseCommandTemplate(input.promptTemplate);
        updates.promptTemplate = input.promptTemplate;
        updates.derivedInputs = derivedInputs;
      }
      const updateResult = await db
        .update(intelligenceCommands)
        .set(updates)
        .where(eq(intelligenceCommands.id, input.id))
        .returning();
      const [updated] = updateResult;
      if (!updated) throw new TRPCError({ code: "NOT_FOUND" });
      return updated;
    }),

  /** Delete command */
  deleteCommand: workspaceProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // Load-for-authz through the sharedScope-aware rule so a user cannot delete
      // another user's private (sharedScope='user') command.
      // Plain `accessFor`: workspaceProcedure guarantees `ctx.workspaceId`, and
      // a delete-authz load must never take the wider workspaceless floor.
      const cmd = await scopedDb(accessFor(ctx)).findFirst<
        typeof intelligenceCommands.$inferSelect
      >(intelligenceCommands, {
        where: eq(intelligenceCommands.id, input.id),
      });
      if (!cmd) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Command not found",
        });
      }
      await assertCommandWrite(ctx.userId, cmd);
      await db
        .delete(intelligenceCommands)
        .where(eq(intelligenceCommands.id, input.id));
      return { success: true };
    }),

  /** Run command: create thread + run, then call chat.sendMessage for streaming */
  runCommand: workspaceProcedure
    .input(
      z.object({
        commandId: z.string().uuid(),
        argumentValues: z.record(z.string(), z.string()).default({}),
        selectionContext: selectionContextSchema.optional(),
        currentUrl: z.string().optional(),
        /**
         * The FRAMED VIEW asking (frame contract 39: a command bar drawn by a
         * renderer cell runs a command, `run_command`), as pod admin's frame
         * host stamps it: an IDENTITY, never a trust claim. A run starts an
         * AI turn as the person at once and has no review to wait in, so only
         * a view the pod proves trusted (`resolveViewTrust`) runs one; an
         * untrusted view is refused before anything is written.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().max(200).optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const workspaceId = ctx.workspaceId!;

      if (input.viewContext) {
        const { resolveViewTrust } =
          await import("../services/view-trust-service.js");
        const trust = await resolveViewTrust(
          input.viewContext,
          userId,
          workspaceId
        );
        if (!trust.trusted) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: UNTRUSTED_VIEW_RUN_COMMAND,
          });
        }
      }

      // Load-for-authz through the sharedScope-aware rule: a teammate cannot run
      // another user's private (sharedScope='user') command by id.
      // Plain `accessFor`: workspaceProcedure guarantees `ctx.workspaceId`, and
      // a run-authz load must never take the wider workspaceless floor.
      const cmd = await scopedDb(accessFor(ctx)).findFirst<
        typeof intelligenceCommands.$inferSelect
      >(intelligenceCommands, {
        where: eq(intelligenceCommands.id, input.commandId),
      });
      if (!cmd) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Command not found",
        });
      }

      const parsedTemplate = parseCommandTemplate(cmd.promptTemplate);
      const missing = validateArgumentValues(
        cmd.derivedInputs ?? [],
        input.argumentValues
      );
      if (missing) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Missing argument values: ${missing.join(", ")}`,
        });
      }

      // The entities the prompt names are read AS THE CALLER, through the
      // access layer: the person's floor AND the request's grant (an app's
      // key, `runWithGrant`, reads only what its grant reads; Hub
      // `POST /commands/:id/run`). An id the caller may not read resolves
      // exactly like a missing one (a static ref keeps its authored name, the
      // context ref stays empty and is logged as a miss below): never a title
      // past the grant, and never a tell that the row exists.
      const readEntity = (id: string) =>
        scopedDb(accessFor(ctx)).findFirst<{
          title: string | null;
          type: string;
        }>(entities, {
          where: and(
            eq(entities.id, id),
            eq(entities.workspaceId, workspaceId)
          ),
          columns: { title: true, type: true },
        });

      // Resolve static entity refs (@{entity:ID:name})
      const resolvedEntities: Record<string, string> = {};
      for (const ref of parsedTemplate.staticRefs) {
        const entity = await readEntity(ref.entityId);
        resolvedEntities[ref.entityId] = entity
          ? `${entity.title ?? entity.type} (${entity.type})`
          : ref.displayName;
      }

      // Resolve @{context:entity} — look up the first entity from selectionContext
      const hasEntityContext = parsedTemplate.contextRefs.some(
        (r) => r.contextType === "entity"
      );
      if (hasEntityContext && input.selectionContext?.entityIds?.[0]) {
        const ctxEntityId = input.selectionContext.entityIds[0];
        const ctxEntity = await readEntity(ctxEntityId);
        if (ctxEntity) {
          resolvedEntities["__context_entity"] =
            `${ctxEntity.title ?? ctxEntity.type} (${ctxEntity.type})`;
        }
      }

      const resolvedUrl = input.currentUrl;

      // Same substituted text as before — an unresolved reference still renders
      // as "" and flows depend on that. The only change is that the misses come
      // back instead of vanishing, so a renamed argument that silently empties
      // half a prompt leaves a trace with the command's id on it.
      const { text: compiledPrompt, misses } =
        parsedTemplate.substituteWithMisses(
          input.argumentValues,
          input.selectionContext as SelectionContext | undefined,
          resolvedEntities,
          resolvedUrl
        );
      const reportableMisses = authoringMisses(misses);
      if (reportableMisses.length > 0) {
        logger.warn(
          { commandId: cmd.id, workspaceId, misses: reportableMisses },
          "Command prompt template had references that resolved to nothing"
        );
      }

      // A thread answers only when an agent is assigned (sendMessage's
      // isAiChannel gate): without one the prompt is posted and no AI turn
      // starts. Same default agent as a run's channel (ensureRunChannel); a
      // pod whose AI has not synced yet has none, and the thread opens
      // agent-less, as there.
      const orchestratorId = await getAgentIdBySlug("orchestrator");

      const [thread] = await db
        .insert(channels)
        .values({
          userId,
          workspaceId,
          channelType: ChannelType.THREAD,
          status: ChannelStatus.ACTIVE,
          ...(orchestratorId ? { assignedAgentId: orchestratorId } : {}),
        })
        .returning();
      if (!thread) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const permissionsSnapshot = {
        allowedTools: cmd.allowedTools,
        allowedEntityTypes: cmd.allowedEntityTypes,
        maxEntitiesCreatedPerRun: cmd.maxEntitiesCreatedPerRun,
        canCreateViews: cmd.canCreateViews,
        permissionsProfile: cmd.permissionsProfile,
      };

      const [run] = await db
        .insert(commandRuns)
        .values({
          threadId: thread.id,
          commandId: cmd.id,
          workspaceId,
          userId,
          permissionsSnapshot,
          inputs: input.argumentValues,
          selectionContextSnapshot: input.selectionContext ?? undefined,
          status: "running",
        })
        .returning();
      if (!run) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      try {
        const chatCaller = channelsRouter.createCaller(
          ctx as unknown as Context
        );
        await chatCaller.sendMessage({
          channelId: thread.id,
          content: compiledPrompt,
          workspaceId,
        });

        await db
          .update(commandRuns)
          .set({
            status: "completed",
            completedAt: new Date(),
          })
          .where(eq(commandRuns.id, run.id));
      } catch (err) {
        await db
          .update(commandRuns)
          .set({
            status: "failed",
            completedAt: new Date(),
            errorMessage: err instanceof Error ? err.message : String(err),
          })
          .where(eq(commandRuns.id, run.id));
        throw err;
      }

      return { runId: run.id, threadId: thread.id };
    }),

  /** List the caller's own runs in the workspace */
  listRuns: workspaceProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(100).default(50),
        cursor: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const conditions = [
        eq(commandRuns.workspaceId, ctx.workspaceId!),
        eq(commandRuns.userId, ctx.userId!),
      ];
      const list = await db.query.commandRuns.findMany({
        where: and(...conditions),
        orderBy: desc(commandRuns.startedAt),
        limit: input.limit + 1,
      });
      const hasMore = list.length > input.limit;
      const runs = hasMore ? list.slice(0, input.limit) : list;
      const nextCursor = hasMore ? runs[runs.length - 1]?.id : undefined;
      return { runs, nextCursor, hasMore };
    }),

  /** Get one run: the caller's own, in this workspace */
  getRun: workspaceProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const run = await db.query.commandRuns.findFirst({
        where: eq(commandRuns.id, input.id),
      });
      if (
        !run ||
        run.workspaceId !== ctx.workspaceId ||
        run.userId !== ctx.userId
      ) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Run not found" });
      }
      return run;
    }),

  /** Effective intelligence service for workspace (manifest for UI) */
  getEffectiveService: workspaceProcedure
    .input(z.object({}))
    .query(async ({ ctx }) => {
      const resolved = await resolveIntelligenceService({
        userId: ctx.userId!,
        workspaceId: ctx.workspaceId!,
        capability: "chat",
      });

      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, ctx.workspaceId!),
      });
      const settings = workspace?.settings as
        { intelligenceServiceId?: string } | undefined;
      const serviceId = settings?.intelligenceServiceId;

      let manifest: {
        name: string;
        version?: string;
        capabilities: string[];
        endpoints?: string[];
        authType?: string;
      };

      if (serviceId) {
        const service = await db.query.intelligenceServices.findFirst({
          where: eq(intelligenceServices.serviceId, serviceId),
        });
        if (service) {
          manifest = {
            name: service.name,
            version: service.version ?? undefined,
            capabilities: (service.capabilities as string[]) ?? [],
            endpoints: (service.metadata as Record<string, unknown> | null)
              ?.endpoints as string[] | undefined,
            authType: (service.metadata as Record<string, unknown> | null)
              ?.authType as string | undefined,
          };
        } else {
          manifest = { name: serviceId, capabilities: [] };
        }
      } else {
        manifest =
          resolved.serviceId === "default"
            ? DEFAULT_SERVICE_MANIFEST
            : { name: resolved.serviceId, capabilities: [] };
      }

      const isDefaultService = resolved.serviceId === "default";
      const intelligenceConfigured = !isDefaultService;

      return {
        serviceId: resolved.serviceId,
        endpoint: resolved.endpoint,
        manifest,
        intelligenceConfigured,
      };
    }),

  // ── Specialisations Proxy ─────────────────────────────────────────────────

  /**
   * List specialisations from the connected intelligence service.
   * Proxies to hub GET /api/specialisations — gracefully returns [] if
   * the hub is unreachable (service not yet connected).
   * Used by the branch picker and Intelligence Studio Capabilities tab.
   */
  listSpecialisations: workspaceProcedure.query(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);
    try {
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const res = await apiProxyFetch("/specialisations", endpoint, apiKey);
      const data = (await res.json()) as { specialisations?: unknown[] };
      return {
        specialisations: Array.isArray(data.specialisations)
          ? data.specialisations
          : [],
      };
    } catch {
      return { specialisations: [] };
    }
  }),

  // ── Agent Definitions Proxy ───────────────────────────────────────────────

  /**
   * List agent definitions from the connected intelligence service.
   * Proxies to hub GET /api/agent-definitions — gracefully returns [] if
   * the hub is unreachable (service not yet connected).
   */
  agentDefinitions: workspaceProcedure.query(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);
    try {
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const res = await apiProxyFetch("/agent-definitions", endpoint, apiKey);
      const data = (await res.json()) as { agents?: unknown[] };
      return { agents: Array.isArray(data.agents) ? data.agents : [] };
    } catch {
      // Hub unreachable or no service configured — show empty state
      return { agents: [] };
    }
  }),

  /**
   * List all active agents registered in this pod.
   * Returns system agents + user-owned agents visible to the current user.
   * Used by the frontend to show the agent launcher in the channels sidebar.
   */
  listRegisteredAgents: workspaceProcedure.query(async ({ ctx }) => {
    const rows = await db.query.agents.findMany({
      where: and(
        eq(agents.active, true),
        or(
          eq(agents.ownerType, "system"),
          eq(agents.ownerType, "synap"),
          eq(agents.userId, ctx.userId ?? "")
        )
      ),
      columns: {
        id: true,
        slug: true,
        name: true,
        description: true,
        icon: true,
        capabilities: true,
        ownerType: true,
      },
      orderBy: [agents.slug],
    });
    return { agents: rows };
  }),

  /**
   * listAllAgents
   *
   * Returns the unified agent roster across all connected IS instances.
   * Primary IS manifest is fetched live; custom IS manifests come from the 1h DB cache.
   * Each entry includes the originating serviceId and serviceName so the UI can group
   * or label agents by their source IS.
   */
  listAllAgents: workspaceProcedure.query(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);
    const workspaceId = ctx.workspaceId!;

    type AgentEntry = {
      id: string;
      label: string;
      description?: string;
      isDefault: boolean;
      isInternal: boolean;
      toolCount: number;
      serviceId: string;
      serviceName: string;
      isSynapIS: boolean;
    };

    const seen = new Map<
      string,
      { displayName: string; isSynap: boolean; specialisations: AgentEntry[] }
    >();

    // 1. Primary IS (workspace-resolved): fetch live manifest
    try {
      const { serviceId, endpoint, serviceApiKey } =
        await resolveIntelligenceService({ userId, workspaceId });
      const isSynap = serviceId === "default";
      const res = await fetchIntelligenceService(`${endpoint}/api/manifest`, {
        headers: { Authorization: `Bearer ${serviceApiKey}` },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const manifest = (await res.json()) as {
          specialisations?: Array<{
            id: string;
            label: string;
            description?: string;
            isDefault?: boolean;
            isInternal?: boolean;
            toolCount?: number;
          }>;
          displayName?: string;
        };
        const name =
          manifest.displayName ?? (isSynap ? "Synap Agent" : serviceId);
        seen.set(serviceId, {
          displayName: name,
          isSynap,
          specialisations: (manifest.specialisations ?? []).map((s) => ({
            id: s.id,
            label: s.label,
            description: s.description,
            isDefault: s.isDefault ?? false,
            isInternal: s.isInternal ?? false,
            toolCount: s.toolCount ?? 0,
            serviceId,
            serviceName: name,
            isSynapIS: isSynap,
          })),
        });
      }
    } catch {
      // primary IS unreachable — continue with custom IS cached data
    }

    // 2. All registered custom IS: use cached manifests from DB (skip already-loaded)
    try {
      const customServices = await db.query.intelligenceServices.findMany({
        columns: { serviceId: true, name: true, metadata: true },
      });
      for (const svc of customServices) {
        if (seen.has(svc.serviceId)) continue;
        const meta = (svc.metadata ?? {}) as Record<string, unknown>;
        const manifest = meta.agentManifest as
          | {
              specialisations?: Array<{
                id: string;
                label: string;
                description?: string;
                isDefault?: boolean;
                isInternal?: boolean;
                toolCount?: number;
              }>;
            }
          | null
          | undefined;
        if (!manifest) continue;
        seen.set(svc.serviceId, {
          displayName: svc.name,
          isSynap: false,
          specialisations: (manifest.specialisations ?? []).map((s) => ({
            id: s.id,
            label: s.label,
            description: s.description,
            isDefault: s.isDefault ?? false,
            isInternal: s.isInternal ?? false,
            toolCount: s.toolCount ?? 0,
            serviceId: svc.serviceId,
            serviceName: svc.name,
            isSynapIS: false,
          })),
        });
      }
    } catch {
      // DB error — return whatever we fetched live
    }

    return { agents: [...seen.values()].flatMap((m) => m.specialisations) };
  }),

  // ── Memory Proxy ─────────────────────────────────────────────────────────

  /** List memory facts for current user */
  memoryFacts: workspaceProcedure
    .input(z.object({ limit: z.number().min(1).max(200).default(100) }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const params = new URLSearchParams({
        userId,
        limit: String(input.limit),
      });
      const res = await hubProxyFetch(`/memory?${params}`, endpoint, apiKey);
      const facts = await res.json();
      return { facts: Array.isArray(facts) ? facts : [] };
    }),

  /** Semantic search memory facts */
  searchMemory: workspaceProcedure
    .input(
      z.object({ query: z.string().min(1), limit: z.number().default(20) })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const res = await hubProxyFetch("/memory/search", endpoint, apiKey, {
        method: "POST",
        body: JSON.stringify({
          userId,
          query: input.query,
          limit: input.limit,
        }),
      });
      const facts = await res.json();
      return { facts: Array.isArray(facts) ? facts : [] };
    }),

  /** Create a memory fact */
  createMemoryFact: workspaceProcedure
    .input(
      z.object({
        fact: z.string().min(1),
        confidence: z.number().min(0).max(1).default(0.9),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const res = await hubProxyFetch("/memory", endpoint, apiKey, {
        method: "POST",
        body: JSON.stringify({
          userId,
          fact: input.fact,
          confidence: input.confidence,
        }),
      });
      const fact = await res.json();
      return { fact };
    }),

  /** Delete a memory fact */
  deleteMemoryFact: workspaceProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      await hubProxyFetch(
        `/memory/${encodeURIComponent(input.id)}`,
        endpoint,
        apiKey,
        {
          method: "DELETE",
        }
      );
      return { success: true };
    }),

  // ── Executions Proxy ─────────────────────────────────────────────────────

  /** Get execution stats (24h summary) */
  executionStats: workspaceProcedure
    .input(z.object({ since: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      try {
        const { endpoint, apiKey } = await getServiceEndpoint(
          userId,
          ctx.workspaceId!
        );
        const params = input.since
          ? `?since=${encodeURIComponent(input.since)}`
          : "";
        const res = await apiProxyFetch(
          `/executions/stats${params}`,
          endpoint,
          apiKey
        );
        const data = (await res.json()) as { stats: ExecutionStats };
        return { stats: data.stats };
      } catch {
        return { stats: {} as ExecutionStats };
      }
    }),

  /** List executions with filters */
  executions: workspaceProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(100).default(20),
        offset: z.number().default(0),
        agentType: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const params = new URLSearchParams({
        limit: String(input.limit),
        offset: String(input.offset),
        userId,
      });
      if (input.agentType) params.set("agentType", input.agentType);
      const res = await apiProxyFetch(
        `/executions?${params}`,
        endpoint,
        apiKey
      );
      const data = (await res.json()) as { executions: ExecutionRecord[] };
      return { executions: data.executions };
    }),

  /** Get execution detail with tool logs */
  executionDetail: workspaceProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const res = await apiProxyFetch(
        `/executions/${encodeURIComponent(input.id)}`,
        endpoint,
        apiKey
      );
      const data = (await res.json()) as {
        execution: ExecutionRecord;
        toolLogs: ToolLog[];
      };
      return data;
    }),

  // ── Proposals Proxy ──────────────────────────────────────────────────────

  /** List proposals with optional status filter */
  proposals: workspaceProcedure
    .input(
      z.object({
        status: z.enum(["pending", "approved", "denied"]).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const params = new URLSearchParams({ userId });
      if (input.status) params.set("status", input.status);
      const res = await hubProxyFetch(`/proposals?${params}`, endpoint, apiKey);
      const proposals = await res.json();
      return { proposals: Array.isArray(proposals) ? proposals : [] };
    }),

  /** Approve a proposal */
  approveProposal: workspaceProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      await hubProxyFetch(
        `/proposals/${encodeURIComponent(input.id)}`,
        endpoint,
        apiKey,
        {
          method: "PATCH",
          body: JSON.stringify({ status: "approved", userId }),
        }
      );
      return { success: true };
    }),

  /** Deny a proposal */
  denyProposal: workspaceProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      await hubProxyFetch(
        `/proposals/${encodeURIComponent(input.id)}`,
        endpoint,
        apiKey,
        {
          method: "PATCH",
          body: JSON.stringify({ status: "denied", userId }),
        }
      );
      return { success: true };
    }),

  // ── AI Channel Proxy ────────────────────────────────────────────────────

  // ── Service Management Relay ──────────────────────────────────────────────

  /**
   * Relay a management command to a registered intelligence service.
   *
   * Security model: tokens travel browser → backend (HTTPS + Kratos session)
   * → service (internal Docker network for cloud, direct HTTPS for self-hosted).
   * If the service is unreachable the command is stored as
   * `metadata.pendingConfig` and replayed on reconnect (stripped from every
   * read: `utils/intelligence-service-projection.ts`).
   *
   * Pod admin only, and the target is ONE registered service named exactly
   * (audit 2026-10-28, pod-routers F5). The pod authenticates the call with
   * that service's stored management token, so this is the pod operating a
   * pod-wide service, not a member's act. Before, any space member could
   * drive it, and a `LIKE '<id>-%'` prefix match (no producer of such ids
   * exists) reached other rows, wildcards included.
   */
  relayToService: workspaceProcedure
    .input(
      z.object({
        serviceId: z.string().min(1),
        command: z.enum([
          "configure_channel",
          "install_skill",
          "list_channels",
        ]),
        payload: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertPodAdmin(requireUserId(ctx.userId));
      const service = await db.query.intelligenceServices.findFirst({
        where: eq(intelligenceServices.serviceId, input.serviceId),
      });
      if (!service || !service.enabled) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Intelligence service '${input.serviceId}' not found or not enabled`,
        });
      }
      const meta = (service.metadata ?? {}) as Record<string, unknown>;
      const managementUrl = `${service.webhookUrl.replace(/\/$/, "")}/api/management`;
      try {
        const res = await fetchIntelligenceService(managementUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(typeof meta.managementToken === "string"
              ? { Authorization: `Bearer ${meta.managementToken}` }
              : {}),
          },
          body: JSON.stringify({
            command: input.command,
            payload: input.payload ?? {},
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => res.statusText);
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message: `Service relay error (${res.status}): ${text}`,
          });
        }
        const data = await res.json().catch(() => ({ ok: true }));
        return { success: true, pending: false, data };
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        // Service unreachable — store as pending config; apply on next connect
        const pendingConfig = (meta.pendingConfig ?? {}) as Record<
          string,
          unknown
        >;
        const cmdKey = `${input.command}_${Date.now()}`;
        pendingConfig[cmdKey] = {
          ...(input.payload ?? {}),
          _pendingAt: new Date().toISOString(),
        };
        await db
          .update(intelligenceServices)
          .set({ metadata: { ...meta, pendingConfig } })
          .where(eq(intelligenceServices.id, service.id));
        return {
          success: true,
          pending: true,
          message: "Configuration saved — will apply when service reconnects",
        };
      }
    }),

  /** Start an AI-to-AI channel conversation */
  startAIChannel: workspaceProcedure
    .input(
      z.object({
        topic: z.string().min(1).max(500),
        mode: z
          .enum(["debate", "collaborate", "critique"])
          .default("collaborate"),
        maxTurns: z.number().int().min(1).max(5).default(3),
        personaA: z
          .object({
            name: z.string().default("Perspective A"),
            agentType: z.string().optional(),
            systemPrompt: z.string().optional(),
          })
          .default({ name: "Perspective A" }),
        personaB: z
          .object({
            name: z.string().default("Perspective B"),
            agentType: z.string().optional(),
            systemPrompt: z.string().optional(),
          })
          .default({ name: "Perspective B" }),
        initialMessage: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { endpoint, apiKey } = await getServiceEndpoint(
        userId,
        ctx.workspaceId!
      );
      const res = await apiProxyFetch("/ai-channel", endpoint, apiKey, {
        method: "POST",
        body: JSON.stringify({ userId, ...input }),
      });
      return res.json();
    }),

  /**
   * getServiceCommands
   *
   * Returns previously stored Docker run commands for provisioned services.
   * Allows wizards to show the command on re-open without regenerating credentials.
   */
  getServiceCommands: workspaceProcedure.query(async ({ ctx }) => {
    const workspaceId = ctx.workspaceId!;
    const [ws] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    const commands = (ws?.settings as Record<string, unknown> | null)
      ?.serviceCommands as Record<string, string> | undefined;
    return { commands: commands ?? {} };
  }),

  /**
   * provisionMcpService
   *
   * Provision an MCP-only tool service (not a Hub Protocol agent).
   * Currently supports: "firecrawl" — web scraping and content extraction.
   *
   * It creates no agent user or Hub Protocol key; it just:
   *   1. Creates an mcpServers row so the Intelligence Hub can connect to it
   *   2. Returns the Docker run command for the user to run locally
   *
   * The npx firecrawl-mcp stdio transport reads FIRECRAWL_API_URL at startup,
   * which points to the local Firecrawl Docker container on port 3002.
   *
   * Idempotent: calling again when already provisioned returns alreadyProvisioned=true
   * and the same Docker command (no credentials to rotate — public container).
   */
  provisionMcpService: workspaceProcedure
    .input(z.object({ serviceType: z.enum(["firecrawl"]) }))
    .mutation(async ({ ctx, input }) => {
      const { serviceType } = input;
      const workspaceId = ctx.workspaceId!;

      // Only workspace owners and admins can provision MCP services
      if (ctx.workspaceRole !== "owner" && ctx.workspaceRole !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only workspace owners and admins can provision MCP services.",
        });
      }

      if (serviceType === "firecrawl") {
        // Check idempotency — slug="firecrawl" is the stable key
        const existing = await db.query.mcpServers.findFirst({
          where: and(
            eq(mcpServers.slug, "firecrawl"),
            eq(mcpServers.workspaceId, workspaceId)
          ),
        });

        if (!existing) {
          // Register the firecrawl-mcp stdio server config.
          // The Intelligence Hub spawns `npx firecrawl-mcp` on demand,
          // pointing it at the local Firecrawl container via FIRECRAWL_API_URL.
          await db.insert(mcpServers).values({
            workspaceId,
            slug: "firecrawl",
            name: "Firecrawl",
            description:
              "Web scraping and content extraction — turns any URL into LLM-ready markdown, JSON, or structured data.",
            transport: "stdio",
            command: "npx",
            args: ["-y", "firecrawl-mcp@latest"],
            env: { FIRECRAWL_API_URL: "http://localhost:3002" },
            approved: true, // auto-approved: user explicitly provisioned this service
          });
          // Bust the cache so the next message picks up the new server immediately
          invalidateMcpCache(workspaceId);
        }

        const shortId = workspaceId.slice(0, 8);
        const dockerRunCommand = [
          "docker run -d",
          `  --name synap-firecrawl-${shortId}`,
          "  -p 3002:3002",
          "  ghcr.io/mendableai/firecrawl:latest",
        ].join(" \\\n");

        // Persist docker command in workspace settings so wizard can show it after re-open
        if (!existing) {
          await db
            .update(workspaces)
            .set({
              settings: drizzleSql`jsonb_set(coalesce(settings, '{}'), '{serviceCommands,firecrawl}', ${JSON.stringify(dockerRunCommand)}::jsonb, true)`,
            })
            .where(eq(workspaces.id, workspaceId));
        }

        // Fire-and-forget warmup ping: warms the Hub's MCP connection pool and
        // catches config issues early. Non-critical — result is ignored.
        if (!existing) {
          void resolveIntelligenceService({ userId: ctx.userId!, workspaceId })
            .then(({ endpoint: hubUrl, serviceApiKey: hubApiKey }) => {
              fetchIntelligenceService(`${hubUrl}/api/mcp/ping`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "X-API-Key": hubApiKey,
                },
                body: JSON.stringify({
                  transport: "stdio",
                  command: "npx",
                  args: ["-y", "firecrawl-mcp@latest"],
                  env: { FIRECRAWL_API_URL: "http://localhost:3002" },
                }),
              }).catch(() => {
                // Hub may not be reachable — safe to ignore
              });
            })
            .catch(() => {});
        }

        return {
          alreadyProvisioned: !!existing,
          dockerRunCommand,
        };
      }

      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Unknown MCP service type: ${serviceType}`,
      });
    }),

  /**
   * getLatestMemoryState
   *
   * Returns the latest compacted memory state for the user's personal AI timeline.
   * Compacted states are written by any Hub Protocol service that implements the
   * session-scoped memory protocol (currently Synap Agent Hub).
   * Returns null if no state has been produced yet (new user or legacy service).
   */
  getLatestMemoryState: workspaceProcedure.query(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);

    const orchestratorId = await getAgentIdBySlug("orchestrator");
    if (!orchestratorId) return null;
    const personalChannel = await ensureAgentThread(userId, orchestratorId);

    const [state] = await db
      .select()
      .from(compactedStates)
      .where(eq(compactedStates.channelId, personalChannel.id))
      .orderBy(desc(compactedStates.version))
      .limit(1);

    if (!state) return null;

    return {
      id: state.id,
      version: state.version,
      compactionModel: state.compactionModel,
      createdAt: state.createdAt,
      blocks: {
        identity: state.identityBlock,
        userModel: state.userModelBlock,
        continuity: state.continuityBlock,
        activeGoals: state.activeGoalsBlock,
        entityContext: state.entityContextBlock,
      },
      metrics: {
        rawTokenCount: state.rawTokenCount,
        compressedTokenCount: state.compressedTokenCount,
        compressionRatio:
          state.rawTokenCount && state.compressedTokenCount
            ? Math.round(
                (1 - state.compressedTokenCount / state.rawTokenCount) * 100
              )
            : null,
      },
    };
  }),

  /**
   * getServiceManifest
   *
   * Returns the AgentManifest for the workspace's active IS.
   * For Synap IS (default): always fetches live from IS.
   * For custom IS: returns cached manifest from DB metadata, refreshes if stale (>1h).
   */
  getServiceManifest: workspaceProcedure.query(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);
    const workspaceId = ctx.workspaceId!;

    const { serviceId, endpoint, serviceApiKey } =
      await resolveIntelligenceService({
        userId,
        workspaceId,
      });

    const isSynapIS = serviceId === "default";

    // For custom IS: check metadata cache first (1h TTL)
    if (!isSynapIS) {
      const record = await db.query.intelligenceServices.findFirst({
        where: eq(intelligenceServices.serviceId, serviceId),
      });
      const meta = (record?.metadata ?? {}) as Record<string, unknown>;
      const cached = (meta.agentManifest as unknown) ?? null;
      const fetchedAt = meta.manifestFetchedAt as string | undefined;
      const isStale =
        !fetchedAt || Date.now() - new Date(fetchedAt).getTime() > 60 * 60_000;

      if (cached && !isStale) {
        return { manifest: cached, isSynapIS: false };
      }

      try {
        const res = await fetchIntelligenceService(`${endpoint}/api/manifest`, {
          headers: { Authorization: `Bearer ${serviceApiKey}` },
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const manifest = (await res.json()) as unknown;
          const newMeta = {
            ...meta,
            agentManifest: manifest,
            manifestFetchedAt: new Date().toISOString(),
          };
          await db
            .update(intelligenceServices)
            .set({ metadata: newMeta })
            .where(eq(intelligenceServices.serviceId, serviceId));
          return { manifest, isSynapIS: false };
        }
      } catch {
        // IS unreachable — return cached or null
      }
      return { manifest: cached, isSynapIS: false };
    }

    // Synap IS: always fetch live (no hardcoded manifest)
    try {
      const res = await fetchIntelligenceService(`${endpoint}/api/manifest`, {
        headers: { Authorization: `Bearer ${serviceApiKey}` },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const manifest = (await res.json()) as unknown;
        return { manifest, isSynapIS: true };
      }
    } catch {
      // IS not reachable
    }
    return { manifest: null, isSynapIS: true };
  }),

  /**
   * listSystemSkills
   *
   * Returns the list of system skills served by the active IS.
   */
  listSystemSkills: workspaceProcedure.query(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);
    try {
      const { endpoint, serviceApiKey } = await resolveIntelligenceService({
        userId,
        workspaceId: ctx.workspaceId,
      });
      const res = await fetchIntelligenceService(`${endpoint}/api/skills`, {
        headers: { Authorization: `Bearer ${serviceApiKey}` },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = (await res.json()) as { skills?: unknown[] };
        return {
          skills: Array.isArray(data.skills) ? data.skills : [],
          source: "live" as const,
        };
      }
    } catch {
      // IS unreachable
    }
    return { skills: [], source: "offline" as const };
  }),

  /**
   * testCustomServiceConnection
   *
   * Tests connectivity to a candidate custom IS before registering.
   * Pings /api/capabilities (required) and /api/manifest (optional).
   *
   * Pod admin only, like `registerCustomService` (the only reason to test is
   * to register, and only a pod admin may). It fetches a caller-chosen URL
   * from inside the pod and reflects what came back, so the URL passes the
   * SSRF guard first and every request goes through `safePublicFetch`
   * (no redirect is followed: the key rides in the header).
   */
  testCustomServiceConnection: workspaceProcedure
    .input(z.object({ hubUrl: z.string().url(), apiKey: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { hubUrl, apiKey } = input;

      await assertPodAdmin(ctx.userId);
      assertSafeServiceUrl(hubUrl, "hubUrl");

      let capabilities: string[] = [];
      let hasManifest = false;

      try {
        const capRes = await safePublicFetch(
          `${hubUrl}/api/capabilities`,
          {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(8000),
          },
          0,
          SERVICE_URL_FETCH
        );
        if (!capRes.ok) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Intelligence service returned ${capRes.status}. Check the URL and API key.`,
          });
        }
        const capData = (await capRes.json()) as { capabilities?: string[] };
        capabilities = Array.isArray(capData.capabilities)
          ? capData.capabilities
          : [];
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        if (isBlockedOutboundError(err)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Could not reach ${hubUrl}. Make sure the service is running and the URL is correct.`,
        });
      }

      try {
        const mfRes = await safePublicFetch(
          `${hubUrl}/api/manifest`,
          {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(5000),
          },
          0,
          SERVICE_URL_FETCH
        );
        hasManifest = mfRes.ok;
      } catch {
        // manifest is optional
      }

      return { ok: true, capabilities, hasManifest };
    }),

  /**
   * registerCustomService
   *
   * Registers a custom IS endpoint for the workspace.
   * Does NOT auto-activate — use setActiveService to make it active.
   *
   * Pod admin only, like every other door that writes an
   * `intelligence_services` row (`intelligence-registry.ts` says why). The
   * row is pod-wide, and its origin becomes an audience hub auth accepts
   * delegation tokens for: a space owner who could add one could route their
   * space to their own server and receive a token acting as every person who
   * chats there, with full Hub Protocol reach beyond that space. It sets a
   * credential, so it also takes the step-up.
   */
  registerCustomService: workspaceProcedure
    .input(presenceInput)
    .use(requireFreshAuthentication)
    .input(
      z.object({
        displayName: z.string().min(1).max(80),
        hubUrl: z.string().url(),
        apiKey: z.string().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { displayName, hubUrl, apiKey } = input;

      await assertPodAdmin(ctx.userId);
      // The stored URL is fetched downstream without a check: refuse it here.
      assertSafeServiceUrl(hubUrl, "hubUrl");

      // Fetch capabilities to verify connectivity
      let capabilities: string[] = [];
      try {
        const capRes = await safePublicFetch(
          `${hubUrl}/api/capabilities`,
          {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(8000),
          },
          0,
          SERVICE_URL_FETCH
        );
        if (!capRes.ok) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Service returned ${capRes.status}. Verify the URL and API key.`,
          });
        }
        const data = (await capRes.json()) as { capabilities?: string[] };
        capabilities = Array.isArray(data.capabilities)
          ? data.capabilities
          : [];
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        if (isBlockedOutboundError(err)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Could not reach the service. Make sure it is running.",
        });
      }

      // Try fetching manifest (soft-fail)
      let agentManifest: unknown = null;
      try {
        const mfRes = await safePublicFetch(
          `${hubUrl}/api/manifest`,
          {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(5000),
          },
          0,
          SERVICE_URL_FETCH
        );
        if (mfRes.ok) agentManifest = await mfRes.json();
      } catch {
        // optional
      }

      // Generate a stable service ID from display name
      const slug = displayName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      const serviceId = `custom-${slug}-${randomUUID().slice(0, 8)}`;
      const id = randomUUID();

      await db.insert(intelligenceServices).values({
        id,
        serviceId,
        name: displayName,
        webhookUrl: hubUrl,
        // Enveloped like every other writer of this column (AAD bound to the
        // row); the resolver reads it through `resolveServiceKey`.
        apiKey: encryptServiceKey(apiKey, {
          column: "intelligence_services.api_key",
          rowId: id,
        }),
        capabilities,
        metadata: agentManifest
          ? {
              agentManifest,
              manifestFetchedAt: new Date().toISOString(),
            }
          : {},
      });

      return { serviceId, id, displayName };
    }),

  /**
   * setActiveService
   *
   * Makes the given serviceId the active IS for the workspace.
   * Use "default" to switch back to Synap Agent.
   */
  setActiveService: workspaceProcedure
    .input(z.object({ serviceId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId!;

      if (ctx.workspaceRole !== "owner" && ctx.workspaceRole !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only workspace owners and admins can change the active AI service.",
        });
      }

      if (input.serviceId !== "default") {
        const record = await db.query.intelligenceServices.findFirst({
          where: eq(intelligenceServices.serviceId, input.serviceId),
        });
        if (!record) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Intelligence service not found.",
          });
        }
      }

      await db
        .update(workspaces)
        .set({
          settings: drizzleSql`jsonb_set(coalesce(settings, '{}'), '{intelligenceServiceId}', ${JSON.stringify(input.serviceId)}::jsonb, true)`,
        })
        .where(eq(workspaces.id, workspaceId));

      return { serviceId: input.serviceId };
    }),

  /**
   * listRegisteredServices
   *
   * Returns all IS records registered for the workspace.
   * apiKey and secret-shaped metadata (managementToken…) are never returned.
   */
  listRegisteredServices: workspaceProcedure.query(async () => {
    const records = await db.query.intelligenceServices.findMany({
      columns: {
        apiKey: false, // never expose
      },
    });
    return { services: records.map(publicServiceRow) };
  }),

  /**
   * extractEntity
   *
   * Uses the Intelligence Service to extract structured entity data from a web page.
   * Called by the browser Save button's AI extraction strategy.
   * Returns null on failure — callers fall back to the simple IPC strategy.
   */
  extractEntity: workspaceProcedure
    .input(
      z.object({
        url: z.string().url(),
        html: z.string().max(50_000),
        title: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { client } = await resolveIntelligenceService({
        userId,
        workspaceId: ctx.workspaceId,
        capability: "default",
      });
      const result = await client.structure({
        text: input.title || input.url,
        url: input.url,
        html: input.html,
      });
      if (!result?.entities?.length) return null;
      const e = result.entities[0];
      return {
        profileSlug: e.profileSlug,
        title: e.title,
        description: e.description,
        properties: e.properties ?? {},
        confidence: e.confidence,
      };
    }),

  /**
   * getPodDefaults
   *
   * Returns the pod-wide AI model defaults: the embedding model (run on the
   * pod's own provider that lists it, BYOK) and the preferred vision model.
   * null = the active IS chooses. Chat and reasoning defaults were dropped
   * (founder, 28 Nov 2026): an old row may still hold them; they are not
   * returned.
   *
   * Singleton-by-convention: reads the first row from pod_settings ordered by
   * created_at. If no row exists yet, returns the static default (all nulls).
   */
  getPodDefaults: podAdminProcedure.query(async () => {
    const [row] = await db
      .select({ settings: podSettings.settings })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1);
    const blob = (row?.settings ?? {}) as { intelligenceDefaults?: unknown };
    const stored =
      blob.intelligenceDefaults && typeof blob.intelligenceDefaults === "object"
        ? (blob.intelligenceDefaults as Record<string, unknown>)
        : {};
    const pick = (key: string): string | null =>
      typeof stored[key] === "string" ? (stored[key] as string) : null;
    const defaults: ReturnType<typeof getDefaultPodIntelligenceDefaults> = {
      ...getDefaultPodIntelligenceDefaults(),
      embeddingModelId: pick("embeddingModelId"),
      visionModelId: pick("visionModelId"),
    };
    return { defaults };
  }),

  /**
   * setPodDefaults
   *
   * Upserts the pod-wide intelligence defaults. Pass null to let the active
   * IS choose. Pod admins only.
   *
   * A PATCH over `intelligenceDefaults`: an omitted key keeps its stored
   * value, so saving one field never clears its siblings (the previous body
   * replaced the whole object).
   *
   * An embedding model is refused (BAD_REQUEST, a plain sentence) unless one
   * of the pod's enabled providers with a key lists it AND its vectors match
   * the stored ones (`services/retrieval/embedding-model-choice.ts`): a wrong
   * choice would break or silently scramble search.
   */
  setPodDefaults: podAdminProcedure
    .input(
      z.object({
        embeddingModelId: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .nullable()
          .optional(),
        visionModelId: z.string().nullable().optional(),
      })
    )
    .mutation(async ({ input }) => {
      if (typeof input.embeddingModelId === "string") {
        const problem = await checkEmbeddingModelChoice(
          input.embeddingModelId,
          db
        );
        if (problem) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: problem.message,
            cause: { reasonCode: problem.code },
          });
        }
      }

      const [existing] = await db
        .select({ id: podSettings.id })
        .from(podSettings)
        .orderBy(podSettings.createdAt)
        .limit(1);

      if (existing) {
        await db
          .update(podSettings)
          .set({
            // Merge INTO `intelligenceDefaults` (JSON.stringify drops the
            // omitted keys), never replace the whole object.
            settings: drizzleSql`jsonb_set(
              coalesce(${podSettings.settings}, '{}'::jsonb),
              '{intelligenceDefaults}',
              (CASE WHEN jsonb_typeof(${podSettings.settings}->'intelligenceDefaults') = 'object'
                THEN ${podSettings.settings}->'intelligenceDefaults'
                ELSE '{}'::jsonb END) || ${JSON.stringify(input)}::jsonb,
              true
            )`,
            updatedAt: new Date(),
          })
          .where(eq(podSettings.id, existing.id));
      } else {
        await db.insert(podSettings).values({
          settings: {
            intelligenceDefaults: {
              ...getDefaultPodIntelligenceDefaults(),
              ...input,
            },
          },
        });
      }
      return { defaults: input };
    }),

  /**
   * classifyCapture
   *
   * Classifies raw text/URL into a structured entity type using the IS.
   * Works for authenticated users — anonymous users use the IPC bridge instead.
   * Falls back gracefully — returns null if IS is unavailable.
   */
  classifyCapture: workspaceProcedure
    .input(
      z.object({
        text: z.string().min(1).max(4000),
        url: z.string().url().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { client } = await resolveIntelligenceService({
        userId,
        workspaceId: ctx.workspaceId,
        capability: "default",
      });
      const result = await client.structure({
        text: input.text,
        url: input.url,
      });
      if (!result?.entities?.length) return null;
      const e = result.entities[0];
      return {
        profileSlug: e.profileSlug,
        title: e.title,
        properties: e.properties ?? {},
        confidence: e.confidence,
        tokensUsed: 0,
      };
    }),
});
