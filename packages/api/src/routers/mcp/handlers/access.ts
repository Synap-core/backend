/**
 * MCP tool handler — `synap_request_access` (Access P3, founder decision 3 of
 * 29 Nov 2026): an agent whose key was refused asks the person to widen THAT
 * key. It files ONE request for the caller's own key (or merges into the one
 * already open, which a refusal may have filed already); the person allows
 * it with one approval in pod admin, and the same key gets it, no new key.
 *
 * It names no other key and writes no grant: only the caller's request row
 * (`fileAccessRequest`). So the grant fence classifies it as a write any
 * scoped key reaches (`MCP_WRITE_TOOL_DOORS`): a narrow key is exactly who
 * asks.
 */
import { getRequestApiKeyId } from "@synap/database";
import { fileAccessRequest } from "../../../services/access-requests/refusals.js";
import { toPodAdminOrigin } from "../../../utils/pod-admin-origin.js";
import { ok, requireScope, type McpHandlerMap } from "./shared.js";

/** The request's page in pod admin, or null when the pod has no public URL. */
function reviewUrlOf(id: string): string | null {
  const origin = process.env.PUBLIC_URL;
  if (!origin) return null;
  try {
    return `${toPodAdminOrigin(origin)}/access/requests/${encodeURIComponent(id)}`;
  } catch {
    return null;
  }
}

export const accessHandlers: McpHandlerMap = {
  synap_request_access: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const raw = ctx.args.permissions;
    const permissions = Array.isArray(raw)
      ? raw.filter((p): p is string => typeof p === "string").slice(0, 64)
      : [];
    if (permissions.length === 0)
      return ok({
        error:
          "permissions is required: the missing permissions the refusal named, e.g. ['agent.read'].",
      });
    const keyId = getRequestApiKeyId();
    if (!keyId)
      return ok({
        error:
          "Only a key can ask for its own access: call this through your agent key.",
      });
    const reason =
      typeof ctx.args.reason === "string" ? ctx.args.reason : undefined;
    const filed = await fileAccessRequest({
      keyId,
      permissions,
      filedBy: "agent",
      reason,
    });
    if (filed.status === "empty")
      return ok({
        status: "refused",
        error:
          "Nothing to ask for: name valid permissions in the grant grammar (never '*'), on a key that still works.",
      });
    if (filed.status === "held")
      return ok({
        status: "held",
        message:
          "Your key already holds these permissions. The refusal was about where (a space, a project), not what: the person changes that on the key's page.",
      });
    return ok({
      status: filed.status,
      requestId: filed.id,
      permissions: filed.permissions,
      reviewUrl: filed.id ? reviewUrlOf(filed.id) : null,
      message:
        "Filed. The person allows it with one approval and this same key gets it. Go on with other work meanwhile.",
    });
  },
};
