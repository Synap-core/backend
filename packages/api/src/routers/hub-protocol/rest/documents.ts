/**
 * Hub Protocol REST — documents
 */

import { sessionOfWrite } from "../_middleware/session.js";
import { z } from "@hono/zod-openapi";

import { ErrorSchema } from "./_codecs/_openapi.js";
import {
  CreateDocumentProposalRequestSchema,
  CreateDocumentRequestSchema,
  GetDocumentQuerySchema,
  PatchDocumentRequestSchema,
  WireDocumentSchema,
} from "./_codecs/document.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  errCode,
  getCaller,
  hasScope,
  httpStatusForTrpcError,
  logger,
  resolveActorId,
  resolveActingContext,
  type HubHono,
  requireUuidParam,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import { refusalBody } from "./_presence.js";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { attachCreatedDocument } from "../attach-created-document.js";
import { preflightAttachToEntity } from "../../../services/entity-body/body-replace-guard.js";
import {
  bodyPlacementFor,
  withPlacementWarning,
} from "../../../services/entity-body/body-placement.js";
import { documentHomeFor } from "../../../services/document-home/document-home.js";
import {
  findDocumentSiblings,
  withSimilarWarning,
} from "../../../services/document-siblings/find-siblings.js";
import type { Context } from "hono";
import type { HubVariables } from "./_shared.js";

/**
 * Who read a document, for the one log line of each Hub document read: the
 * calling key's id, the acting agent when there is one, the person whose
 * floor the read used and the client's `user-agent`. Never the key secret,
 * the content or another query value (3 Nov 2026: videos were read
 * repeatedly and nobody could tell which client read them).
 */
function documentReaderFields(c: Context<{ Variables: HubVariables }>) {
  return {
    apiKeyId: c.get("apiKeyId") ?? null,
    agentUserId: c.get("agentUserId") ?? null,
    userId: c.get("userId") ?? null,
    userAgent: c.req.header("user-agent") ?? null,
  };
}

const UpdateDocumentBodySchema = z.object({
  userId: z.string(),
  /**
   * Accepted by the schema ONLY so it can be refused: this route edits
   * content and never renames. A `title` returns 400 instead of being
   * silently dropped.
   */
  title: z.string().optional(),
  content: z.string().optional(),
  /** The revision you read (GET /documents/{id} → `revision`). */
  baseRevision: z.number().int().min(0).optional(),
  allowRemovingEmbeds: z.boolean().optional(),
  agentUserId: z.string().optional(),
  sourceMessageId: z.string().optional(),
  sessionId: z.string().optional(),
});

export function registerDocumentsRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/documents",
    tags: ["Documents"],
    summary: "Create a document",
    request: {
      body: CreateDocumentRequestSchema,
    },
    responses: {
      200: { description: "Created document", schema: WireDocumentSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/documents/{documentId}",
    tags: ["Documents"],
    summary: "Fetch a document",
    request: {
      params: z.object({ documentId: z.string() }),
      query: GetDocumentQuerySchema,
    },
    responses: {
      200: { description: "Document", schema: WireDocumentSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: {
        description:
          "Not found. An `at` read that finds no such state says why in `code`: NO_RELEASE, RELEASE_NOT_FOUND or VERSION_NOT_FOUND",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/documents/proposals",
    tags: ["Documents", "Proposals"],
    summary: "Replace a document's content (alias of the patch door)",
    description:
      "A full replacement — one `replace_all` op through the document patch door (see POST /documents/{documentId}/patch). Governed: an agent's full replacement is always a proposal, and it may not change a person's section or drop an embed.",
    request: {
      body: CreateDocumentProposalRequestSchema,
    },
    responses: {
      200: {
        description: "Created proposal",
        schema: z
          .object({
            id: z.string(),
            status: z.string().optional(),
          })
          .passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * POST /documents (create document – B4)
   */
  app.post("/documents", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = (await c.req.json()) as {
      userId: string;
      workspaceId?: string | null;
      title: string;
      content?: string;
      type?: "text" | "markdown" | "code" | "html" | "pdf" | "docx";
      reasoning?: string;
      agentUserId?: string;
      sourceMessageId?: string;
      sessionId?: string;
      expectedLabel?: string;
      /** External https reference: creates a pointer document, no bytes. */
      url?: string;
      /** Attach the created document as this entity's body (governed). */
      entityId?: string;
      /** Replace the entity's existing body on purpose (otherwise 409). */
      replaceBody?: boolean;
      idempotencyKey?: string;
      /** The living document's `LensScope` (0387), or null. */
      scope?: Record<string, unknown> | null;
      /** The automation bound to refresh it (0387, D4), or null. */
      refreshAutomationId?: string | null;
      /** An html page's declared reads (checked by the document door). */
      reads?: unknown;
    };
    try {
      const acting = await resolveActingContext(c, {
        userId: body.userId,
        ...(typeof body.workspaceId === "string"
          ? { workspaceId: body.workspaceId }
          : {}),
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      // Item 3 Part 3: positively pin a bound service key to its workspace.
      const workspaceId = getConfinedWorkspace(c, acting.workspaceId) ?? null;
      // Body wins, else the authenticated key's agent — an agent key that does
      // not echo its own id must not resolve as the human.
      const resolvedAgentUserId =
        body.agentUserId ?? (c.get("agentUserId") as string | undefined);
      const actorResolution = await resolveActorId(
        resolvedAgentUserId,
        acting.userId
      );
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      // resolveActorId kept for its validation side-effect; return value unused.
      const sessionId = (await sessionOfWrite(c, body.sessionId)) ?? null;
      const caller = await getCaller(c, {
        workspaceId,
        userId: acting.userId,
        sourceMessageId: body.sourceMessageId,
        sessionId,
      });
      // Refuse an attach that would replace a body BEFORE the document exists,
      // and file the body where its entity lives (a part follows its whole).
      const placement = body.entityId
        ? bodyPlacementFor(
            await preflightAttachToEntity({
              entityId: body.entityId,
              userId: acting.userId,
              replaceBody: body.replaceBody === true,
            }),
            workspaceId,
            {
              keyType: c.get("keyType") as string | undefined,
              keyWorkspaceId: c.get("keyWorkspaceId") as
                string | null | undefined,
            }
          )
        : undefined;
      // Named = in the body, or the key is bound to it. The request's ambient
      // space is a focus: the space of the work comes first.
      const keyBound = !!c.get("keyWorkspaceId");
      const named =
        typeof body.workspaceId === "string" || keyBound
          ? workspaceId
          : body.workspaceId === null
            ? null
            : undefined;
      const placedIn = placement ? placement.workspaceId : named;
      // A new version of a document the person has: SAID on the receipt, never
      // refused (the MCP doors refuse). The callers of this route run
      // unattended, and nobody would answer a refusal. Looked up before the
      // create, which would find itself.
      const type = body.type ?? "markdown";
      const siblings =
        body.title && !body.url && (type === "markdown" || type === "text")
          ? await findDocumentSiblings({
              userId: acting.userId,
              agentUserId: resolvedAgentUserId,
              title: body.title,
              sessionId,
              forAnObject: !!body.entityId,
              space: async () =>
                (
                  await documentHomeFor({
                    userId: acting.userId,
                    agentUserId: resolvedAgentUserId,
                    named: placedIn,
                    sessionId,
                    focus: workspaceId,
                  })
                ).workspaceId,
            })
          : { same: [], similar: [] };
      const created = await caller.documents.createDocument({
        userId: acting.userId,
        workspaceId: placedIn,
        ...(workspaceId ? { focusWorkspaceId: workspaceId } : {}),
        title: body.title,
        content: body.content ?? "",
        type,
        reasoning: body.reasoning,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(body.expectedLabel ? { expectedLabel: body.expectedLabel } : {}),
        ...(body.url ? { url: body.url } : {}),
        ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
        ...(body.scope !== undefined ? { scope: body.scope } : {}),
        ...(body.refreshAutomationId !== undefined
          ? { refreshAutomationId: body.refreshAutomationId }
          : {}),
        ...(body.reads !== undefined ? { reads: body.reads } : {}),
      });
      // A retry answered with the first document is not its own sibling.
      const result = withSimilarWarning(
        created,
        [...siblings.same, ...siblings.similar].filter(
          (d) => d.id !== created.id
        )
      );
      if (!body.entityId) return jsonGoverned(c, result);
      return jsonGoverned(
        c,
        withPlacementWarning(
          await attachCreatedDocument({
            created: result,
            entityId: body.entityId,
            replaceBody: body.replaceBody === true,
            userId: acting.userId,
            scopes: c.get("scopes") as string[],
            // The confined, acting-resolved workspace — not the raw body id.
            workspaceId,
            sessionId,
            sourceMessageId: body.sourceMessageId ?? null,
            ...(resolvedAgentUserId
              ? { agentUserId: resolvedAgentUserId }
              : {}),
            keyType: c.get("keyType") as string | undefined,
            keyWorkspaceId: c.get("keyWorkspaceId") as
              string | null | undefined,
            reasoning: "Attach document created via Hub REST POST /documents",
          }),
          placement
        )
      );
    } catch (err) {
      // Item 3 Part 3: a bound service key targeting another workspace throws
      // FORBIDDEN — surface 403, not a blanket 500. Duck-typed on `.code`.
      if ((err as { code?: unknown })?.code === "FORBIDDEN")
        return c.json(
          { error: err instanceof Error ? err.message : "Forbidden" },
          403
        );
      logger.error({ err }, "createDocument failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /documents/:documentId
   */
  app.get("/documents/:documentId", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const documentId = requireUuidParam(c, "documentId");
    if (documentId instanceof Response) return documentId;
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);
    try {
      // A single-document fetch resolves visibility from the user floor —
      // verified below against the document's OWN workspace. No lens is threaded
      // in: documents.get ignores ctx.workspaceId, so the previous "first
      // accessible workspace" pick was dead and misleading.
      // Access is `documents.get`'s read floor (owner, workspace member,
      // project member). A second workspace-only check here would deny a
      // project member the floor admits.
      const format = c.req.query("format");
      if (format !== undefined && format !== "raw" && format !== "readable") {
        return c.json({ error: "format must be raw or readable" }, 400);
      }
      // Which state to read (`latest`, `released`, a release number, a
      // version id, a release label): only `latest` carries `revision`.
      const at = c.req.query("at");
      const caller = await getCaller(c, { userId });
      const result = await caller.documents.getDocument({
        documentId,
        userId,
        ...(format ? { format } : {}),
        ...(at !== undefined ? { at } : {}),
      });
      logger.info(
        {
          documentId,
          type: result.document.type,
          contentOmitted: result.document.contentOmitted ?? null,
          ...documentReaderFields(c),
        },
        "hub document read"
      );
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error(
        { err, documentId, ...documentReaderFields(c) },
        "getDocument failed"
      );
      // A typed miss of an `at` read (NO_RELEASE, RELEASE_NOT_FOUND, ...)
      // carries its `code`; any other error answers as it did.
      return c.json(refusalBody(err), httpStatusForTrpcError(err));
    }
  });

  // ── GET /documents/:documentId/raw ───────────────────────────────────────
  // Must come before PATCH to avoid Hono treating "raw" as the documentId.
  registerOpenApi(app, {
    method: "get",
    path: "/documents/{documentId}/raw",
    tags: ["Documents"],
    summary: "Serve raw document content",
    description:
      "Returns the document's raw bytes with the correct Content-Type (text/html, text/markdown, application/pdf, etc.). " +
      "Useful for iframes, CLI downloads, and external consumers. Requires hub-protocol.read scope. " +
      "Pass userId as a query param.",
    request: {
      params: z.object({ documentId: z.string() }),
      query: z.object({ userId: z.string() }),
    },
    responses: {
      200: { description: "Raw document bytes", schema: z.string() },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      409: {
        description:
          "The stored bytes are not text (a video, an audio, an image): `fileUrlPath` names the file door that signs them",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.get("/documents/:documentId/raw", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const documentId = requireUuidParam(c, "documentId");
    if (documentId instanceof Response) return documentId;
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);

    try {
      const caller = await getCaller(c, { userId });
      const result = await caller.documents.getDocument({ documentId, userId });
      if (!result) return c.json({ error: "Document not found" }, 404);
      logger.info(
        {
          documentId,
          type: result.document.type,
          contentOmitted: result.document.contentOmitted ?? null,
          raw: true,
          ...documentReaderFields(c),
        },
        "hub document read"
      );
      // A body whose bytes are not text is never served from here (it was
      // never downloaded): 409, naming the file door that signs the bytes.
      if (result.document.contentOmitted) {
        return c.json(
          {
            error:
              "This document's stored bytes are not text. Fetch them through its file door (`fileUrlPath`).",
            code: "CONTENT_OMITTED_BINARY",
            contentOmitted: result.document.contentOmitted,
            fileUrlPath: result.document.fileUrlPath ?? null,
          },
          409
        );
      }

      const mimeType = "text/plain";
      const filename = (result.document?.title ?? documentId)
        .replace(/[^a-z0-9_\-. ]/gi, "_")
        .slice(0, 80);

      return new Response(result.document.content ?? "", {
        headers: {
          "Content-Type": mimeType,
          "Content-Disposition": `inline; filename="${filename}"`,
          "X-Frame-Options": "SAMEORIGIN",
          "Cache-Control": "private, max-age=60",
        },
      });
    } catch (err) {
      logger.error(
        { err, documentId, ...documentReaderFields(c) },
        "rawDocument failed"
      );
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── PATCH /documents/:documentId ─────────────────────────────────────────
  registerOpenApi(app, {
    method: "patch",
    path: "/documents/{documentId}",
    tags: ["Documents"],
    summary: "Replace a document's content (alias of the patch door)",
    description:
      "Replaces a document's content with `content` — one `replace_all` op through the document patch door (prefer POST /documents/{documentId}/patch for section or text edits). Governed: an agent's full replacement is always a proposal for the document's editors; a person's is applied. It may not change a person's section or drop an embed (`allowRemovingEmbeds`). Pass `baseRevision` (GET → `revision`); without it the revision at filing is pinned. `content` is required; a `title` is refused with 400 (this route never renames: send a `set_title` op to POST /documents/{documentId}/patch).",
    request: {
      params: z.object({ documentId: z.string() }),
      body: UpdateDocumentBodySchema,
    },
    responses: {
      200: { description: "Updated document", schema: WireDocumentSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * PATCH /documents/:documentId — full replacement, an ALIAS onto the patch
   * door (hub `createDocumentProposal` → `applyDocumentPatch` with one
   * `replace_all` op). An agent's `replace_all` is forced to a proposal, so an
   * agent's full replacement is always reviewed (targeted ops on
   * `POST .../patch` follow the person's rules); the accepted version carries
   * the drafting agent as author.
   */
  app.patch("/documents/:documentId", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const documentId = requireUuidParam(c, "documentId");
    if (documentId instanceof Response) return documentId;
    const body = UpdateDocumentBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return c.json({ error: body.error.message }, 400);
    }
    const {
      userId,
      title,
      content,
      agentUserId: bodyAgentUserId,
      sourceMessageId,
    } = body.data;
    // Refused, never dropped: an edit that silently loses half its request
    // reads as a success it is not.
    if (title !== undefined) {
      return c.json(
        {
          error:
            'PATCH /documents/:documentId replaces content only and cannot rename a document. Remove `title`; to rename the document, send the op `{op: "set_title", title}` to POST /documents/:documentId/patch.',
        },
        400
      );
    }

    try {
      const acting = await resolveActingContext(c, { userId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId = bodyAgentUserId ?? ctxAgentUserId;
      // Document ownership check in tRPC uses the caller's userId — pass the human.
      const actorResolution = await resolveActorId(
        resolvedAgentUserId,
        acting.userId
      );
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);

      if (content === undefined) {
        return c.json({ error: "`content` is required." }, 400);
      }

      const sessionId = (await sessionOfWrite(c, body.data.sessionId)) ?? null;
      const caller = await getCaller(c, {
        userId: acting.userId,
        sourceMessageId,
        sessionId,
      });
      const result = await caller.documents.createDocumentProposal({
        documentId,
        userId: acting.userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(sourceMessageId ? { sourceMessageId } : {}),
        proposedContent: content,
        ...(body.data.baseRevision !== undefined
          ? { baseRevision: body.data.baseRevision }
          : {}),
        ...(body.data.allowRemovingEmbeds !== undefined
          ? { allowRemovingEmbeds: body.data.allowRemovingEmbeds }
          : {}),
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err, documentId }, "updateDocument failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /documents/proposals — full replacement, an ALIAS onto the patch door
   * (same as PATCH). Legacy `changes` / `originalContent` / `proposalType` are
   * no longer read: the diff a reviewer sees is computed server-side.
   */
  app.post("/documents/proposals", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const parsed = CreateDocumentProposalRequestSchema.safeParse(
      await c.req.json()
    );
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const body = parsed.data;
    try {
      const acting = await resolveActingContext(c, { userId: body.userId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId = body.agentUserId ?? ctxAgentUserId;
      const actorResolution = await resolveActorId(
        resolvedAgentUserId,
        acting.userId
      );
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      const sessionId = (await sessionOfWrite(c, body.sessionId)) ?? null;
      const caller = await getCaller(c, {
        userId: acting.userId,
        sourceMessageId: body.sourceMessageId,
        sessionId,
      });
      const result = await caller.documents.createDocumentProposal({
        documentId: body.documentId,
        userId: acting.userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(body.sourceMessageId
          ? { sourceMessageId: body.sourceMessageId }
          : {}),
        proposedContent: body.proposedContent,
        ...(body.baseRevision !== undefined
          ? { baseRevision: body.baseRevision }
          : {}),
        ...(body.allowRemovingEmbeds !== undefined
          ? { allowRemovingEmbeds: body.allowRemovingEmbeds }
          : {}),
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "createDocumentProposal failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /documents/:documentId/patch ─────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/documents/{documentId}/patch",
    tags: ["Documents"],
    summary: "Edit a document with ops",
    description:
      "THE document edit door. Ops, applied in order: `upsert_section {id,title,body}` (one `::::synap-section` block by id), `replace_text {old,new}` (`old` must match EXACTLY once — otherwise 400 with the count), `append {body}`, `replace_all {content}` (needs `baseRevision`), `set_title {title}` (renames the document; its content is left as it is). Pass `baseRevision` from GET /documents/{id} (`revision`); a document that moved answers 409. Refused (403): an agent changing a person's section (replace_all included); removing an embed without `allowRemovingEmbeds: true`. Governed: applies or files a proposal (202); an agent's replace_all is always a proposal. The response carries `preview` (per section, before/after) and `diagnostics` (advisory: what will not render — never a refusal; `null` + `diagnosticsError` when the check could not run).",
    request: {
      params: z.object({ documentId: z.string() }),
      body: PatchDocumentRequestSchema,
    },
    responses: {
      200: {
        description: "Applied (or proposed — 202)",
        schema: z.object({ status: z.string() }).passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      409: { description: "The document moved", schema: ErrorSchema },
      412: { description: "Sections cannot be located", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/documents/:documentId/patch", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const documentId = requireUuidParam(c, "documentId");
    if (documentId instanceof Response) return documentId;
    const parsed = PatchDocumentRequestSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const body = parsed.data;
    try {
      const acting = await resolveActingContext(c, { userId: body.userId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const resolvedAgentUserId =
        body.agentUserId ?? (c.get("agentUserId") as string | undefined);
      const actorResolution = await resolveActorId(
        resolvedAgentUserId,
        acting.userId
      );
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      const sessionId = (await sessionOfWrite(c, body.sessionId)) ?? null;
      const caller = await getCaller(c, {
        userId: acting.userId,
        sourceMessageId: body.sourceMessageId,
        sessionId,
      });
      const result = await caller.documents.patchDocument({
        documentId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(body.baseRevision !== undefined
          ? { baseRevision: body.baseRevision }
          : {}),
        ops: body.ops,
        ...(body.allowRemovingEmbeds !== undefined
          ? { allowRemovingEmbeds: body.allowRemovingEmbeds }
          : {}),
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
        ...(body.sourceMessageId
          ? { sourceMessageId: body.sourceMessageId }
          : {}),
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err, documentId }, "patchDocument failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /focus-sessions/:sessionId/document — the session's designated
   * document, its current version and each section's owner + stamps.
   */
  app.get("/focus-sessions/:sessionId/document", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const sessionId = requireUuidParam(c, "sessionId");
    if (sessionId instanceof Response) return sessionId;
    try {
      const caller = await getCaller(c);
      return c.json(await caller.documents.getSessionDocument({ sessionId }));
    } catch (err) {
      logger.error({ err, sessionId }, "getSessionDocument failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * PUT /focus-sessions/:sessionId/document/sections/:sectionId — write ONE
   * section. The "own session" signal is ONLY the verified `X-Session-Id`
   * header (`c.get("sessionId")`), never a body field.
   */
  app.put(
    "/focus-sessions/:sessionId/document/sections/:sectionId",
    async (c) => {
      if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
        return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
      }
      const sessionId = requireUuidParam(c, "sessionId");
      if (sessionId instanceof Response) return sessionId;
      const sectionId = c.req.param("sectionId");
      const body = UpsertSessionSectionBodySchema.safeParse(await c.req.json());
      if (!body.success) {
        return c.json({ error: body.error.message }, 400);
      }
      try {
        const acting = await resolveActingContext(c, {
          userId: body.data.userId,
        });
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);
        const agentUserId =
          body.data.agentUserId ?? (c.get("agentUserId") as string | undefined);
        const actorResolution = await resolveActorId(
          agentUserId,
          acting.userId
        );
        if ("error" in actorResolution)
          return c.json({ error: actorResolution.error }, 400);

        const caller = await getCaller(c, {
          sourceMessageId: body.data.sourceMessageId,
          sessionId: (c.get("sessionId") as string | undefined) ?? null,
        });
        const result = await caller.documents.upsertSessionSection({
          sessionId,
          sectionId,
          ...(agentUserId ? { agentUserId } : {}),
          title: body.data.title,
          body: body.data.body,
          baseVersion: body.data.baseVersion,
          ...(body.data.baseRevision !== undefined
            ? { baseRevision: body.data.baseRevision }
            : {}),
          reasoning: body.data.reasoning,
          sourceMessageId: body.data.sourceMessageId,
        });
        return jsonGoverned(c, result);
      } catch (err) {
        logger.error(
          { err, sessionId, sectionId },
          "upsertSessionSection failed"
        );
        // A stale base version and an unlocatable section are the writer's
        // cue to re-read, so they get their own statuses instead of a 500.
        const code = errCode(err);
        const status =
          code === "CONFLICT"
            ? 409
            : code === "PRECONDITION_FAILED"
              ? 412
              : httpStatusForTrpcError(err);
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          status
        );
      }
    }
  );
}

const UpsertSessionSectionBodySchema = z.object({
  userId: z.string().optional(),
  agentUserId: z.string().optional(),
  title: z.string(),
  body: z.string(),
  baseVersion: z.number().int().min(1).nullable(),
  /** The content revision read (GET …/document → `revision`); preferred over baseVersion. */
  baseRevision: z.number().int().min(0).optional(),
  reasoning: z.string().optional(),
  sourceMessageId: z.string().optional(),
});
