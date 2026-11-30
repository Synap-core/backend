/**
 * `synap_configure_site` and `synap_get_site`: the agent's door to a project's site (founder, 29 Nov 2026: the AI can add
 * a site; the person sees and launches it in pod admin).
 *
 * ONE DOOR, no twin. Both tools call the service the Hub REST doors (`POST /shares/sites`, `GET /shares/sites`) and
 * tRPC call: `configureSite` and `siteStatus` (`services/sharing/site-service.ts`). Nothing here decides who may do
 * what:
 *   - an AGENT's configure is ONE proposal (`share.create` is ADMIN-floored: `checkPermissionOrPropose`), and a
 *     person's approval replays it (`share-executors.ts`, `op: "configure_site"`);
 *   - the write creates or replaces a DRAFT. It never mints the site's public token and never puts anything on the
 *     public web: going live is a signed-in person's act (`publishSite`, `assertHumanSession`), in pod admin.
 *
 * The actor carries `keyType` as the REST door does: a bare API key with no agent behind it is refused by
 * `attributedShareCaller`, a person's own app token is the person.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { TRPCError } from "@trpc/server";
import { withReviewUrl } from "../../hub-protocol/proposal-response.js";
import { fullUuidError, toolError } from "../tool-errors.js";
import {
  ok,
  readReasoning,
  requireScope,
  type McpHandlerMap,
  type McpToolContext,
} from "./shared.js";

/** The share actor an MCP call is: the person, the agent acting for them, and the key's type. */
function shareActorOf(ctx: McpToolContext) {
  const { args } = ctx;
  return {
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
    keyType: ctx.keyType ?? null,
    source: "mcp",
    ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
  };
}

/** A refusal the service words (a TRPCError) is a recoverable tool error naming it; anything else is not ours to hide. */
function asToolError(toolName: string, err: unknown): CallToolResult {
  if (err instanceof TRPCError) {
    return toolError(`Tool '${toolName}': ${err.message}`);
  }
  throw err;
}

function uuidArg(
  ctx: McpToolContext,
  field: string
): { ok: true; value: string } | { ok: false; error: CallToolResult } {
  const raw = ctx.args[field];
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    return {
      ok: false,
      error: toolError(`Tool '${ctx.toolName}': ${field} is required.`),
    };
  }
  const bad = fullUuidError(ctx.toolName, field, value);
  if (bad) return { ok: false, error: bad };
  return { ok: true, value };
}

export const siteHandlers: McpHandlerMap = {
  /**
   * Create a project's site or replace its configuration (what it shows). A draft: it is not on the public web until
   * the person goes live from pod admin. An agent's call is one proposal the person approves.
   */
  synap_configure_site: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const { toolName, args, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const project = uuidArg(ctx, "projectId");
    if (!project.ok) return project.error;
    let homeWorkspaceId: string | null = null;
    if (args.homeWorkspaceId !== undefined && args.homeWorkspaceId !== null) {
      const home = uuidArg(ctx, "homeWorkspaceId");
      if (!home.ok) return home.error;
      homeWorkspaceId = home.value;
    }
    if (
      typeof args.config !== "object" ||
      args.config === null ||
      Array.isArray(args.config)
    ) {
      return toolError(
        `Tool '${toolName}': config is required: {"version": 1, "collections": {"<kind>": {}}}.`
      );
    }
    try {
      const { configureSite } =
        await import("../../../services/sharing/site-service.js");
      const result = await configureSite(shareActorOf(ctx), {
        projectId: project.value,
        homeWorkspaceId,
        config: args.config,
      });
      return ok(withReviewUrl(result));
    } catch (err) {
      return asToolError(toolName, err);
    }
  },

  /**
   * A project's site as its owner sees it: state, whether it is live, what it shows, the members per collection.
   * Never a token or its hash. `null` when the project has no site.
   */
  synap_get_site: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const { toolName, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const project = uuidArg(ctx, "projectId");
    if (!project.ok) return project.error;
    try {
      const { siteStatus } =
        await import("../../../services/sharing/site-service.js");
      const status = await siteStatus(shareActorOf(ctx), {
        projectId: project.value,
      });
      return ok(
        status ?? {
          site: null,
          message:
            "This project has no site yet: synap_configure_site files one (a draft the person launches in pod admin).",
        }
      );
    } catch (err) {
      return asToolError(toolName, err);
    }
  },
};
