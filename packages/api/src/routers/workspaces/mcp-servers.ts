/**
 * Workspaces router — MCP server configuration procedures. Extracted
 * verbatim from `workspaces.ts` during router-decomposition Wave 6 — no
 * logic changed. Composed back into `workspacesRouter` by the barrel so the
 * generated `workspaces:` type stays byte-identical.
 */

import { z } from "zod";
import { protectedProcedure } from "../../trpc.js";
import { db, eq, workspaces, drizzleSql } from "@synap/database";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import type {
  WorkspaceSettings,
  McpServerConfig,
} from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import {
  getWorkspaceRole,
  requireServerManager,
} from "../../utils/workspace-role.js";
import { keptEnv, maskedEnv } from "../../utils/mcp-server-view.js";

const storedServers = async (
  workspaceId: string
): Promise<McpServerConfig[]> => {
  const ws = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, workspaceId),
    columns: { settings: true },
  });
  return (ws?.settings as WorkspaceSettings | null)?.mcpServers ?? [];
};

export const mcpServersProcedures = {
  /**
   * Get workspace-level MCP server configurations.
   * These are user-added MCP servers applied to all AI requests in this workspace.
   */
  getMcpServers: protectedProcedure
    .input(z.object({ workspaceId: z.string() }))
    .query(async ({ input, ctx }): Promise<McpServerConfig[]> => {
      const role = await getWorkspaceRole(ctx.userId, input.workspaceId);
      if (!role) throw new TRPCError({ code: "FORBIDDEN" });
      const manages = isSpaceManageRole(role);
      return (await storedServers(input.workspaceId)).map((s) =>
        manages
          ? { ...s, ...(s.env ? { env: maskedEnv(s.env) } : {}) }
          : {
              id: s.id,
              name: s.name,
              transport: s.transport,
              enabled: s.enabled,
            }
      );
    }),

  /**
   * Update workspace-level MCP server configurations.
   * Replaces the entire mcpServers array. For who may manage the space.
   */
  updateMcpServers: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        servers: z.array(
          z.object({
            id: z.string().min(1),
            name: z.string().min(1),
            transport: z.enum(["stdio", "http"]),
            command: z.string().optional(),
            args: z.array(z.string()).optional(),
            url: z.string().url().optional(),
            env: z.record(z.string(), z.string()).optional(),
            enabled: z.boolean().optional().default(true),
          })
        ),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await requireServerManager(ctx.userId, input.workspaceId);
      // The values were never sent to the page: a save keeps the stored ones.
      const stored = new Map(
        (await storedServers(input.workspaceId)).map((s) => [s.id, s.env])
      );
      const servers = input.servers.map((s) => {
        const env = s.env ? keptEnv(s.env, stored.get(s.id)) : stored.get(s.id);
        return { ...s, ...(env ? { env } : {}) };
      });

      // Merge mcpServers into JSONB settings (preserves other settings fields)
      await db
        .update(workspaces)
        .set({
          settings: drizzleSql`settings || ${JSON.stringify({ mcpServers: servers })}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(workspaces.id, input.workspaceId));

      return { count: input.servers.length };
    }),
};
