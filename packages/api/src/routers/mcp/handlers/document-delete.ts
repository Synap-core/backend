/**
 * MCP door for an agent's document DELETE ask — `synap_delete_document`
 * (plan 76ca8582, founder decisions D1-D9). A thin door over the ONE service
 * (`requestDocumentDelete`): the pod's gate files a `document/delete`
 * proposal, ALWAYS for an agent (the destructive floor, and `forcePropose`).
 * Its approval runs the soft delete as the approving person
 * (`executors/document.ts`): the document is hidden, kept for 30 days, and
 * the person can undo it. This door only FILES: there is no approve tool.
 *
 * A refusal is an answer the agent acts on: `status: "refused"` with the
 * code and the sentence (another object's body, a live publication, a
 * Library item, a document the key's person may not edit), never a throw.
 */

import { TRPCError } from "@trpc/server";
import {
  DocumentDeleteRefusedError,
  requestDocumentDelete,
} from "../../../services/document-delete/delete-document.js";
import { fullUuidError, toolError } from "../tool-errors.js";
import {
  ok,
  readReasoning,
  requireScope,
  type McpHandlerMap,
} from "./shared.js";

export const documentDeleteHandlers = {
  synap_delete_document: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const documentId = args.documentId.trim();
    const badId = fullUuidError(toolName, "documentId", documentId);
    if (badId) return badId;
    const reasoning = readReasoning(args);
    try {
      const filed = await requestDocumentDelete({
        userId,
        agentUserId: agentUserId ?? null,
        documentId,
        ...(reasoning ? { reasoning } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      return ok({
        ...filed,
        landed:
          filed.status === "proposed"
            ? "Nothing is deleted yet. If the person approves, the document is hidden (soft delete, kept for 30 days) and they can undo it from the proposal."
            : "The document is hidden (soft delete); it can be restored for 30 days.",
      });
    } catch (err) {
      if (err instanceof DocumentDeleteRefusedError) {
        return ok({ status: "refused", code: err.code, error: err.message });
      }
      if (err instanceof TRPCError && err.code === "NOT_FOUND") {
        return toolError(
          `Document not found: ${documentId}. It is already deleted, not visible to this key, or belongs to another pod. ` +
            `Retrying this id will fail the same way. Check it with synap_get_document; if a delete may already be pending, look in synap_list_proposals.`
        );
      }
      if (err instanceof TRPCError && err.code === "FORBIDDEN") {
        return ok({ status: "refused", code: err.code, error: err.message });
      }
      throw err;
    }
  },
} satisfies McpHandlerMap;
