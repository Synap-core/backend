/**
 * MCP door for an agent's document RELEASE ask — `synap_propose_release`
 * (versions plan b24e4f1a: an agent proposes a release, only a person
 * promotes). The one service (`proposeDocumentRelease`) files the
 * `document/release` proposal; its approval runs the person's promote core.
 * This door only FILES: there is no approve tool, and the person's
 * `documents.versions.promote` refuses an agent.
 *
 * A refusal (a version already released, another document's version, a
 * document the key's person may not edit) is an answer the agent acts on:
 * `status: "refused"` with the core's code and sentence, never a throw.
 */

import { TRPCError } from "@trpc/server";
import { DocumentReleaseError } from "../../../services/document-versions/promote-release.js";
import { listDocumentVersions } from "../../../services/document-versions/list-versions.js";
import { proposeDocumentRelease } from "../../../services/document-versions/propose-release.js";
import { fullUuidError } from "../tool-errors.js";
import {
  ok,
  readReasoning,
  requireScope,
  type McpHandlerMap,
} from "./shared.js";

export const documentReleaseHandlers = {
  // The ONE list service pod-admin's history panel reads
  // (`documents.versions.list`): the same rows, the same read floor, no
  // second reader.
  synap_list_document_versions: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const documentId = args.documentId.trim();
    const badDocument = fullUuidError(toolName, "documentId", documentId);
    if (badDocument) return badDocument;
    const cursor = args.cursor?.trim() || null;
    if (cursor) {
      const badCursor = fullUuidError(toolName, "cursor", cursor);
      if (badCursor) return badCursor;
    }
    try {
      return ok(
        await listDocumentVersions({
          documentId,
          userId,
          kind: args.kind ?? "all",
          cursor,
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        })
      );
    } catch (err) {
      // The read floor's refusal: a document this key's person cannot read.
      if (
        err instanceof TRPCError &&
        (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")
      ) {
        return ok({ status: "refused", code: err.code, error: err.message });
      }
      throw err;
    }
  },
  synap_propose_release: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const documentId = args.documentId.trim();
    const badDocument = fullUuidError(toolName, "documentId", documentId);
    if (badDocument) return badDocument;
    // A blank version id reads as not given: the last saved version.
    const versionId = args.versionId?.trim() || null;
    if (versionId) {
      const badVersion = fullUuidError(toolName, "versionId", versionId);
      if (badVersion) return badVersion;
    }
    const reasoning = readReasoning(args);
    try {
      const filed = await proposeDocumentRelease({
        userId,
        agentUserId: agentUserId ?? null,
        documentId,
        versionId,
        label: args.label ?? null,
        ...(reasoning ? { reasoning } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      return ok({
        ...filed,
        message:
          "Release requested. The person approves or refuses it on the document's page; approving gives it the next release number.",
      });
    } catch (err) {
      if (err instanceof DocumentReleaseError) {
        return ok({ status: "refused", code: err.code, error: err.message });
      }
      // The edit floor's refusal: a document the key's person cannot edit.
      if (
        err instanceof TRPCError &&
        (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")
      ) {
        return ok({ status: "refused", code: err.code, error: err.message });
      }
      throw err;
    }
  },
} satisfies McpHandlerMap;
