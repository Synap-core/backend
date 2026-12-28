/**
 * Hub Protocol - Documents Router
 *
 * Thin wrapper around regular API endpoints.
 * Uses API key authentication but calls regular API internally
 * to ensure all operations go through the same infrastructure.
 */

import { z } from "zod";
import { decodeHtmlEntities } from "@synap-core/types/text";
import type { CellBridgeDeclaredReads } from "@synap-core/types/cell-bridge";
import { assertHtmlPage } from "../../services/document-patch/html-page-check.js";
import { placeHtmlPage } from "../../services/cells/create-cell-instance.js";
import { randomUUID } from "crypto";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { TRPCError } from "@trpc/server";
import { documentsRouter as regularDocumentsRouter } from "../documents.js";
import { readableFileEntityIdForDocument } from "../../utils/stored-file-access.js";
import {
  actingAgentUserId,
  ambientSessionOf,
  createHubProtocolCallerContext,
} from "./utils.js";
import {
  db,
  normalizeDocumentType,
  DocumentRepository,
  createDocumentWithContent,
  createHtmlPage,
  namedDocumentBody,
  documents,
  eq,
  type CreateDocumentInput,
  holdsAskDefinition,
  assertNoUnfiledAskDefinition,
} from "@synap/database";
import { auditLog } from "../../utils/audit-log.js";
import { createDocumentOwingFact } from "../../services/entity-body/create-document-fact.js";
import {
  checkPermissionOrPropose,
  type PermissionCheckOpts,
} from "../../utils/permission-check.js";
import { assertQuestionMayBeFiled } from "../../services/document-patch/ask-governance.js";
import { resolveWriteIdempotencyKey } from "../../utils/write-door-idempotency.js";

import {
  recordSessionArtifact,
  sessionSlotClaimWarning,
} from "../../services/focus-sessions/record-session-artifact.js";
import { stampAutoApprovedCreate } from "../../services/proposals/stamp-materialized.js";
import {
  readSessionDocument,
  upsertSessionDocumentSection,
} from "../../services/session-document/upsert-section.js";
import {
  applyDocumentPatch,
  loadPatchDocument,
  type DiagnosticsOutcome,
} from "../../services/document-patch/apply-document-patch.js";
import { DocumentPatchOpsSchema } from "../../services/document-patch/patch-ops.js";
import { materializeAskDefinitions } from "../../services/document-patch/materialize-asks.js";
import { stampDocumentAskAnchors } from "../../services/focus-sessions/slot-anchor.js";
import { askNudgeFor } from "../../services/document-patch/ask-nudge.js";
import {
  documentHomeFor,
  onceApproved,
} from "../../services/document-home/document-home.js";
import {
  podDocumentScopeFloor,
  resolveDocumentScopeFields,
} from "../../services/document-scope/document-scope.js";
import {
  DOCUMENT_READ_FORMATS,
  type DocumentReadFormat,
  currentDiagnostics,
  projectAgentDocument,
  projectAgentDocumentAt,
  readsAsMarkdown,
  readsAsPage,
  unparsedDiagnostics,
} from "../../services/document-patch/read-document.js";
import { DOCUMENT_AT_MAX_LENGTH } from "../../services/document-patch/document-at.js";
import { readDocumentAt } from "../../services/document-patch/read-document-at.js";

/**
 * The agent read AT a state (`at`): the same projection as the plain read,
 * on the same read floor (`readDocumentAt` → `loadReadableDocument`, the
 * floor `documents.get` applies). A past state is served as it was stored:
 * its diagnostics are not checked (they describe what renders NOW), and a
 * binary past state names no file door (that door signs the current bytes).
 */
async function readAgentDocumentAt(
  userId: string,
  input: { documentId: string; format: DocumentReadFormat; at: string }
) {
  const read = await readDocumentAt(userId, input.documentId, input.at);
  const { document: doc, content: raw } = read;
  const omitted = read.omitted
    ? {
        fileUrlPath: read.at.isLatest
          ? await readableFileEntityIdForDocument(userId, doc).then(
              (entityId) => (entityId ? `/api/hub/files/${entityId}/url` : null)
            )
          : null,
      }
    : undefined;
  const diagnostics: DiagnosticsOutcome = !read.at.isLatest
    ? {
        items: null,
        error: "Not checked: a past version is read as it was stored.",
      }
    : readsAsMarkdown(doc, raw) || readsAsPage(doc, raw)
      ? await currentDiagnostics({
          documentId: doc.id,
          workspaceId: doc.workspaceId ?? null,
          type: doc.type,
          metadata: doc.metadata,
          revision: doc.contentRevision,
          content: raw,
          readerUserId: userId,
        })
      : unparsedDiagnostics(doc, raw);
  return projectAgentDocumentAt(
    doc,
    raw,
    input.format,
    diagnostics,
    omitted,
    read.at
  );
}

export const documentsRouter = router({
  /**
   * Create a new document (B4)
   * Requires: hub-protocol.write scope
   *
   * AI governance: always goes through checkPermissionOrPropose.
   * If not whitelisted (default): creates a pending proposal with content stored
   * in JSONB — no MinIO write until the user approves.
   * If auto-approved: writes to MinIO and DB immediately.
   */
  createDocument: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        /**
         * The space the caller NAMED; null = kept without one on purpose.
         * Absent = where an AI's document goes by itself (`document-home.ts`).
         */
        workspaceId: z.string().uuid().nullable().optional(),
        /** The caller's focus: used only when neither it nor the session says. */
        focusWorkspaceId: z.string().uuid().optional(),
        title: z.string().min(1),
        content: z.string().default(""),
        type: z
          .enum(["text", "markdown", "code", "html", "pdf", "docx"])
          .default("markdown"),
        // Optional external URL reference: when set, the document is a pointer
        // to an external resource (storageUrl = url, storageKey = NULL,
        // metadata.external = true) — no bytes are stored and no version
        // snapshot is taken. `content` is ignored for external references.
        // https-only: a stored URL may later render as a clickable link, so
        // reject javascript:/data:/file: schemes (same guard as discord.ts,
        // sync.ts, and shell.openExternal).
        url: z
          .string()
          .url()
          .refine((u) => u.startsWith("https://"), "url must be https")
          .optional(),
        reasoning: z.string().optional(),
        // agentUserId: the per-human agent user acting on behalf of userId.
        agentUserId: z.string().uuid().optional(),
        // Optional caller idempotency key. Absent → derived from the document's
        // stable content; stamped on the proposal + document. A retry itself is
        // held by the write wrapper.
        idempotencyKey: z.string().optional(),
        /**
         * The declared session-output slot this document fulfils, exactly as
         * declared on `focus_sessions.expectedOutputs[].label`. Forwarded to
         * `recordSessionArtifact` — see `session-outputs.ts` for how it joins.
         * Never guessed when absent; governance's claim resolver still handles
         * name matches on the proposal path.
         */
        expectedLabel: z.string().optional(),
        /**
         * The id this door handed the agent when its write was held (a
         * held-writes pack or a join). The replay passes it back so the
         * document lands under the id the agent already reported; same
         * contract as `entities.create.proposedEntityId`.
         */
        proposedDocumentId: z.string().uuid().optional(),
        /**
         * The living document's `LensScope` (0387, contract 3): pod,
         * workspace (+ projectId), project, track or session. Floored on
         * what the principal can read (`resolveDocumentScope`).
         */
        scope: z.record(z.string(), z.unknown()).nullable().optional(),
        /** The automation bound to refresh it (0387, decision D4). */
        refreshAutomationId: z.string().uuid().nullable().optional(),
        /**
         * An html page's DECLARED reads (`CellBridgeDeclaredReads`): a subset
         * of `CELL_BRIDGE_READ_OPS`, stored in `metadata.reads` and enforced
         * by the frame read door (`surfaces.frameRead`). Only a
         * `type: "html"` page takes it. Absent = it declares none: stored
         * `[]`, so the frame read door refuses every read it makes.
         */
        reads: z.unknown().optional(),
        /**
         * Place the page as an html-embed CELL too (the cell routes,
         * `POST /cell-instances/html`): the cell only points at this page.
         * Auto-applied: placed at once (`cellInstanceId` on the receipt).
         * Proposed: carried by the proposal and placed on its approval, under
         * a cell id THIS door reserves. Only a `type: "html"` page in a space
         * takes it, and only the caller's own html page of that space is
         * placed (`placeHtmlPage`).
         */
        placeAs: z
          .object({
            kind: z.literal("html-embed-cell"),
            /**
             * IGNORED (kept so earlier callers still parse): the server
             * reserves the cell id itself, as `POST /cell-instances` does. A
             * caller-chosen id could name an existing cell and learn from the
             * reply that it exists (review of backend#1357).
             */
            cellId: z.string().uuid().optional(),
            name: z.string().optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // A page IS its content: with a `url` it would be stored as a reference
      // document with no bytes, which no host can run.
      if (input.type === "html" && input.url) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            'A `type: "html"` page is not taken with `url`: send the page itself as `content`, or drop `type` to keep a reference to the url.',
        });
      }
      // An html page through the HTML page door's checks (size cap, declared
      // reads inside the ceiling), refused before anything is filed; its
      // warnings (what will not run) ride on the receipt.
      if (input.reads !== undefined && input.reads !== null) {
        if (input.type !== "html") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              '`reads` declares what an html page reads: only a `type: "html"` document takes it.',
          });
        }
      }
      const page =
        input.type === "html"
          ? assertHtmlPage({ content: input.content, reads: input.reads })
          : null;
      const declaredReads: CellBridgeDeclaredReads | undefined =
        page?.reads ?? undefined;
      if (input.placeAs && (input.type !== "html" || !input.workspaceId)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            'Only a `type: "html"` page in a space is placed as a cell (`placeAs`).',
        });
      }
      // Decode an agent's XML-escaped title once, at the one door both MCP
      // (synap_create_document) and Hub REST call through — see
      // `entities/create.ts` for the full rationale.
      const decodedTitle = decodeHtmlEntities(input.title);
      if (decodedTitle !== input.title) input.title = decodedTitle;
      // ONE TITLE (founder 2026-10-19): a body opening with a heading equal
      // to the name is stored without it. Applied BEFORE the gate, so the
      // content a person reviews is the content that lands; the create door
      // applies the same rule again (a no-op by then).
      if (!input.url) {
        input.content = namedDocumentBody({
          title: input.title,
          type: input.type,
          content: input.content,
        }).content;
      }
      const userId = ctx.userId!;
      const actingAgent = await actingAgentUserId(ctx, input.agentUserId);
      const agentUserId = actingAgent ?? userId;
      const home = await documentHomeFor({
        userId,
        agentUserId: actingAgent,
        named: input.workspaceId,
        sessionId: ctx.sessionId,
        focus: input.focusWorkspaceId,
      });
      input.workspaceId = home.workspaceId;
      // The page placed as a cell (`placeAs`), once the page exists: under an
      // id reserved HERE (a caller's `cellId` is ignored), or the cell that
      // already places this page. `placeHtmlPage` refuses any page but the
      // caller's own html page of this space (a replayed `proposedDocumentId`
      // may name a page of another space).
      const placeAs = input.placeAs
        ? {
            kind: input.placeAs.kind,
            cellId: randomUUID(),
            ...(input.placeAs.name !== undefined
              ? { name: input.placeAs.name }
              : {}),
          }
        : undefined;
      const placeCell = async (
        pageId: string
      ): Promise<{ cellInstanceId?: string }> =>
        placeAs && input.workspaceId
          ? {
              cellInstanceId: (
                await placeHtmlPage({
                  id: placeAs.cellId,
                  documentId: pageId,
                  workspaceId: input.workspaceId,
                  userId,
                  name: placeAs.name,
                  agentUserId: actingAgent ?? null,
                })
              ).id,
            }
          : {};
      // A caller-named id that already names a row: the caller's own live
      // document ⇒ this create already landed (a replay run twice): return
      // it; any other row ⇒ not ours to reuse: mint a fresh id.
      let documentId = input.proposedDocumentId ?? randomUUID();
      if (input.proposedDocumentId) {
        const [taken] = await db
          .select({
            id: documents.id,
            userId: documents.userId,
            deletedAt: documents.deletedAt,
          })
          .from(documents)
          .where(eq(documents.id, input.proposedDocumentId))
          .limit(1);
        if (taken) {
          if (taken.userId === userId && !taken.deletedAt) {
            return {
              id: taken.id,
              documentId: taken.id,
              status: "created" as const,
              ackState: "duplicate-ignored" as const,
              priorDocumentId: taken.id,
              ...(await placeCell(taken.id)),
            };
          }
          documentId = randomUUID();
        }
      }
      const correlationId = randomUUID();
      // Scope + refresher: read and floored (as the principal) BEFORE the
      // gate, so a proposal never carries a scope its author could not read.
      const scoped = await resolveDocumentScopeFields(
        input,
        podDocumentScopeFloor(userId)
      );

      // A client retry is held by the write wrapper (`guarded-write.ts`,
      // write_receipts); this door looks up no prior row. The key is still
      // derived: it is stamped into the proposal + document (the proposal SSOT
      // hash-dedups identical agent proposals on it).
      const idempotencyKey = resolveWriteIdempotencyKey(
        input.idempotencyKey,
        "create_document",
        {
          userId,
          workspaceId: input.workspaceId ?? null,
          title: input.title,
          type: input.type,
          content: input.content,
          url: input.url ?? null,
        }
      );
      // The markdown a question can live in (no url, markdown type): ONE place.
      // A question there is filed for an agent (below, once governance's dry
      // run passes); anyone else who cannot file one (an unattributed key) is
      // refused HERE, before anything is recorded or proposed; a person's
      // write keeps its bytes (`ask-definition-guard.ts`).
      const askText =
        !input.url &&
        normalizeDocumentType(input.type, "markdown") === "markdown" &&
        input.content
          ? input.content
          : null;
      if (askText !== null && !actingAgent) {
        assertNoUnfiledAskDefinition([askText], null, "write", "document");
      }
      const requestedEvent = await auditLog({
        subjectType: "document",
        action: "create",
        phase: "requested",
        subjectId: documentId,
        userId: agentUserId,
        workspaceId: input.workspaceId ?? undefined,
        correlationId,
        source: actingAgent ? "intelligence" : "api",
        data: {
          title: input.title,
          type: input.type,
          workspaceId: input.workspaceId ?? null,
          userId,
        },
      });

      // Governance check — AI agent creating a document requires proposal by default
      const gateOpts = {
        userId: agentUserId,
        agentUserId,
        workspaceId: input.workspaceId ?? undefined,
        subjectType: "document",
        action: "create",
        source: "intelligence",
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        sourceMessageId: ctx.sourceMessageId ?? undefined,
        sessionId: ctx.sessionId ?? undefined,
        // The slot this document fulfils — the claim the approval stamps by,
        // the same label the artifact below records.
        expectedLabel: input.expectedLabel,
        data: {
          id: documentId,
          title: input.title,
          type: input.type,
          // Content stored inline — written to MinIO only when approved.
          // For an external URL reference, `url` is carried instead.
          content: input.content,
          url: input.url ?? null,
          workspaceId: input.workspaceId ?? null,
          userId,
          // Stamped so an approved proposal's document carries the same key (kept
          // stable across retries → the SSOT agent hash-dedup collapses replays).
          idempotencyKey,
          // The living document's scope / refresher, as read above; the
          // approval re-reads them through the floor.
          ...scoped,
          // The page's declared reads: the approval stores them in metadata.
          ...(declaredReads ? { reads: declaredReads } : {}),
          // The page placed as an html-embed cell on approval (the cell
          // routes): the reserved cell id and who placed it.
          ...(placeAs
            ? {
                placeAs: {
                  ...placeAs,
                  ...(actingAgent ? { agentUserId: actingAgent } : {}),
                },
              }
            : {}),
        },
      } satisfies PermissionCheckOpts;
      // A question DEFINITION in an agent's markdown (`:::synap-ask` + `ask`)
      // becomes a real question on the author's verified session and the body
      // (stored, or carried by the proposal) holds the reference form
      // (`materialize-asks.ts`). Filed only once a dry run of governance (and
      // the agent's proposal cap) does not refuse the write; a replay that
      // already landed returned above and files nothing.
      if (askText !== null && actingAgent && holdsAskDefinition([askText])) {
        await assertQuestionMayBeFiled(gateOpts, actingAgent);
        const materialized = await materializeAskDefinitions([askText], {
          userId,
          agentUserId: actingAgent,
          sessionId: ambientSessionOf(ctx),
          namedSessionId: ctx.sessionId ?? null,
        });
        if (materialized.changed) {
          input.content = materialized.texts[0]!;
          gateOpts.data.content = input.content;
        }
        if (materialized.filed) {
          // `documentId` is chosen above, before the row exists, so the card
          // can link back to the passage from the start.
          await stampDocumentAskAnchors({
            documentId,
            markdown: input.content!,
            ...materialized.filed,
          });
        }
      }
      const perm = await checkPermissionOrPropose(gateOpts);

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }

      // A slot claim naming no output of the session is kept — the document is
      // created either way — and SAID on the receipt, never silent (228ebe4b).
      const slotClaimWarning = await sessionSlotClaimWarning(
        ctx.sessionId,
        input.expectedLabel
      );
      // A stored page that loads code or assets from the network, or is
      // larger than a host runs, is SAID on the receipt, the moment it is
      // written (the frame policy names no remote origin, so readers' hosts
      // would not run it): the same sentence `synap_get_document` returns in
      // `diagnostics`.
      const pageWarnings = page && !input.url ? page.warnings : [];
      const warnings = [
        ...(slotClaimWarning ? [slotClaimWarning] : []),
        ...pageWarnings,
      ];
      // A question for the person written as prose, with no ask block in the
      // document: one advisory line, never a refusal (`ask-nudge.ts`).
      const nudge =
        actingAgent &&
        !input.url &&
        normalizeDocumentType(input.type, "markdown") === "markdown"
          ? askNudgeFor([input.content ?? ""])
          : null;
      const waitsForSpace =
        "proposalId" in perm && home.fromSession
          ? " It waits for a yes: that space's rules decide what an AI may write there. With `workspaceId: null` it is kept for the person alone, under the pod's own rules."
          : "";
      const receiptWarnings = {
        ...(home.said
          ? {
              storedIn: `${"proposalId" in perm ? onceApproved(home.said) : home.said}${waitsForSpace}`,
            }
          : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
        ...(nudge ? { nudge } : {}),
      };

      if ("proposalId" in perm) {
        // Not auto-approved: content is stored in proposal JSONB.
        // MinIO upload happens in proposals.approve when the user accepts.
        // `deduped` = the proposal SSOT returned an existing identical proposal
        // (an idempotent replay), so report duplicate-ignored, not a fresh propose.
        const { proposedMessageFor } =
          await import("../../utils/permission-check.js");
        return {
          id: documentId,
          documentId,
          status: "proposed" as const,
          proposalType: perm.proposalType,
          ackState: perm.deduped
            ? ("duplicate-ignored" as const)
            : ("proposed" as const),
          proposalId: perm.proposalId,
          summary: perm.summary,
          reasoning: perm.reasoning,
          reviewPath: perm.reviewPath,
          reviewUrl: perm.reviewUrl,
          message: proposedMessageFor(
            perm.proposalType,
            "Document creation proposed, awaiting approval"
          ),
          // KEPT on today's held-writes pack: replayed once it is approved.
          ...(perm.deferred
            ? { deferred: true as const, ref: perm.deferredRef }
            : {}),
          ...receiptWarnings,
        };
      }

      // External URL reference: no bytes to store. Create the documents row
      // pointing at the external URL (storageKey NULL, metadata.external) and
      // skip the MinIO upload + version snapshot entirely. Link via
      // entities.documentId like any document (caller's responsibility).
      if (input.url) {
        const externalUrl = input.url;
        // External reference: storageKey NULL, no bytes, no version snapshot.
        // Routed through the ONE document door (DocumentRepository.create) instead
        // of a raw insert. NOTE: create() emits `document.create.completed` itself
        // (source "api"), so the manual auditLog(completed, source:"intelligence")
        // is dropped to avoid a double completed event; agent authorship is now
        // carried on the row's provenance columns. The fact (search indexing,
        // webhooks) is owed in the create's transaction.
        const created = await createDocumentOwingFact(
          db,
          {
            userId,
            agentUserId: actingAgent,
            workspaceId: input.workspaceId ?? null,
            sessionId: ctx.sessionId ?? null,
          },
          (tx, events) =>
            new DocumentRepository(tx, events).create(
              {
                id: documentId,
                title: input.title,
                type: normalizeDocumentType(
                  input.type,
                  "markdown"
                ) as CreateDocumentInput["type"],
                storageUrl: externalUrl,
                storageKey: null,
                size: 0,
                mimeType: null,
                metadata: { external: true, idempotencyKey },
                ...scoped,
                userId,
                workspaceId: input.workspaceId ?? null,
                createdByKind: "ai_agent",
                createdByUserId: userId,
                agentUserId: actingAgent,
                correlationId,
              },
              userId
            ),
          (doc) => doc.id
        );

        // OUTPUT LEDGER — see `record-session-artifact.ts`. Until this, a
        // document created inside a session was attributed to nothing:
        // `documents` has no sessionId column and `links` has no `document`
        // endpoint type, so the session that asked for it could not see it.
        await recordSessionArtifact({
          sessionId: ctx.sessionId,
          workspaceId: input.workspaceId,
          userId,
          kind: "document",
          refId: created.id,
          title: created.title,
          agentUserId: actingAgent,
          expectedLabel: input.expectedLabel,
        });
        // Undo record — the created id, read off the row (see the helper).
        await stampAutoApprovedCreate({
          receiptId:
            "granted" in perm ? perm.autoApprovedProposalId : undefined,
          record: { documentIds: [created.id] },
          door: "hub.documents.create (external url)",
        });

        return {
          id: created.id,
          documentId: created.id,
          status: "created" as const,
          ackState: "applied" as const,
          ...receiptWarnings,
        };
      }

      // Auto-approved (matches workspace autoApproveFor whitelist): the ONE
      // create door writes the body (fresh key), the row and the v1 checkpoint
      // (authored `ai` — provenance), and emits `document.create.completed`, so
      // no manual auditLog(completed). The fact is owed in its transaction.
      // An html page: the HTML page door (`createHtmlPage`: checked again,
      // stored as `html` / `text/html`, its reads on `metadata.reads`).
      const createInput = {
        id: documentId,
        ownerUserId: userId,
        workspaceId: input.workspaceId ?? null,
        title: input.title,
        content: input.content || "",
        ...scoped,
        provenance: {
          createdByKind: "ai_agent" as const,
          createdByUserId: userId,
          agentUserId: actingAgent,
          correlationId,
        },
      };
      const created = await createDocumentOwingFact(
        db,
        {
          userId,
          agentUserId: actingAgent,
          workspaceId: input.workspaceId ?? null,
          sessionId: ctx.sessionId ?? null,
        },
        (tx, events) =>
          page
            ? createHtmlPage(tx, events, {
                ...createInput,
                metadata: { idempotencyKey },
                reads: declaredReads,
              })
            : createDocumentWithContent(tx, events, {
                ...createInput,
                type: normalizeDocumentType(input.type, "markdown"),
                mimeType: "text/markdown",
                metadata: { idempotencyKey },
              }),
        (doc) => doc.id
      );
      const placedCell = await placeCell(created.id);

      // OUTPUT LEDGER — same reason as the external-reference path above.
      await recordSessionArtifact({
        sessionId: ctx.sessionId,
        workspaceId: input.workspaceId,
        userId,
        kind: "document",
        refId: created.id,
        title: created.title,
        agentUserId: actingAgent,
        expectedLabel: input.expectedLabel,
      });
      // Undo record for the auto-approved create: the id of the row written,
      // never the receipt's pre-minted `targetId` (see the helper).
      await stampAutoApprovedCreate({
        receiptId: "granted" in perm ? perm.autoApprovedProposalId : undefined,
        record: {
          documentIds: [created.id],
          ...(placedCell.cellInstanceId
            ? { cellIds: [placedCell.cellInstanceId] }
            : {}),
        },
        door: "hub.documents.create",
      });

      return {
        id: created.id,
        documentId: created.id,
        status: "created" as const,
        ackState: "applied" as const,
        ...placedCell,
        ...receiptWarnings,
      };
    }),

  /**
   * Get a document for an agent: its content (`format: raw` = the stored
   * markdown, `readable` = embeds replaced by their fallback), the `revision`
   * a guarded edit passes back as `baseRevision`, its top-level `sections`
   * (id, owner, heading) and `diagnostics` (what will not render).
   * Requires: hub-protocol.read scope. Access: `documents.get` (the read floor).
   */
  getDocument: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        documentId: z.string().uuid(),
        userId: z.string(),
        format: z.enum(DOCUMENT_READ_FORMATS).default("raw"),
        /**
         * Which state to read (`document-at.ts`): `latest` (default), `released`,
         * a release number, a version id or a release label. Only `latest`
         * carries `revision`; the answer's `at` says which ref resolved.
         * Absent, the answer is exactly the one this door always gave.
         */
        at: z.string().trim().max(DOCUMENT_AT_MAX_LENGTH).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      if (input.at !== undefined) {
        return {
          document: await readAgentDocumentAt(ctx.userId!, {
            documentId: input.documentId,
            format: input.format,
            at: input.at,
          }),
        };
      }
      const callerContext = await createHubProtocolCallerContext(
        ctx.userId!,
        ctx.scopes || []
      );
      const caller = regularDocumentsRouter.createCaller(callerContext);

      const result = await caller.get({
        documentId: input.documentId,
      });
      const doc = result.document;
      const raw = result.content ?? "";
      // A binary body was left in storage (`readOmitsStoredBody`): name the
      // Hub file door that signs it, through a file entity this caller reads.
      const omitted =
        "contentOmitted" in result && result.contentOmitted
          ? {
              fileUrlPath: await readableFileEntityIdForDocument(
                ctx.userId!,
                doc
              ).then((entityId) =>
                entityId ? `/api/hub/files/${entityId}/url` : null
              ),
            }
          : undefined;
      // A file or an oversized document is never parsed on this thread:
      // reading a 126 MB video froze the pod (3 Nov 2026). A stored HTML page
      // gets its page check only (`readsAsPage`: the frame policy, no parse).
      const diagnostics =
        readsAsMarkdown(doc, raw) || readsAsPage(doc, raw)
          ? await currentDiagnostics({
              documentId: doc.id,
              workspaceId: doc.workspaceId ?? null,
              type: doc.type,
              metadata: doc.metadata,
              revision: doc.contentRevision,
              content: raw,
              readerUserId: ctx.userId!,
            })
          : unparsedDiagnostics(doc, raw);

      return {
        document: projectAgentDocument(
          doc,
          raw,
          input.format,
          diagnostics,
          omitted
        ),
      };
    }),

  /**
   * Edit a document with ops — THE agent document edit door
   * (`services/document-patch/apply-document-patch.ts`). Applies, or files a
   * proposal, per governance; refuses stale bases, ambiguous `replace_text`,
   * agent changes to a person's section, and embed removal without
   * `allowRemovingEmbeds`. Requires: hub-protocol.write scope.
   */
  patchDocument: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        documentId: z.string().uuid(),
        agentUserId: z.string().uuid().optional(),
        baseRevision: z.number().int().min(0).optional(),
        ops: DocumentPatchOpsSchema,
        allowRemovingEmbeds: z.boolean().optional(),
        reasoning: z.string().max(2_000).optional(),
        sourceMessageId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) =>
      applyDocumentPatch({
        userId: ctx.userId!,
        // The authenticated agent key's identity when the body names none.
        agentUserId: (await actingAgentUserId(ctx, input.agentUserId)) ?? null,
        documentId: input.documentId,
        ...(input.baseRevision !== undefined
          ? { baseRevision: input.baseRevision }
          : {}),
        ops: input.ops,
        allowRemovingEmbeds: input.allowRemovingEmbeds,
        reasoning: input.reasoning,
        sourceMessageId:
          input.sourceMessageId ?? ctx.sourceMessageId ?? undefined,
        provenanceSessionId: ctx.sessionId ?? null,
        ambientSessionId: ambientSessionOf(ctx),
      })
    ),

  /**
   * Full-replacement edit — an ALIAS onto `patchDocument` with one
   * `replace_all` op (the shape REST `PATCH /documents/:id`,
   * `POST /documents/proposals`, MCP `synap_update_entity.content` and the IS
   * `update_document` content form send). Governed like every patch: an agent's
   * full replacement is always a proposal, and it may not change a person's
   * section or drop an embed. Without `baseRevision` the revision is pinned
   * HERE, at filing, so approval still refuses over a later human save.
   */
  createDocumentProposal: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        documentId: z.string().uuid(),
        userId: z.string(),
        agentUserId: z.string().uuid().optional(),
        sourceMessageId: z.string().uuid().optional(),
        proposedContent: z.string(),
        baseRevision: z.number().int().min(0).optional(),
        allowRemovingEmbeds: z.boolean().optional(),
        reasoning: z.string().max(2_000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const userId = ctx.userId!;
      const baseRevision =
        input.baseRevision ??
        (await loadPatchDocument(input.documentId)).contentRevision;
      return applyDocumentPatch({
        userId,
        agentUserId: (await actingAgentUserId(ctx, input.agentUserId)) ?? null,
        documentId: input.documentId,
        baseRevision,
        ops: [{ op: "replace_all", content: input.proposedContent }],
        allowRemovingEmbeds: input.allowRemovingEmbeds,
        reasoning: input.reasoning,
        sourceMessageId:
          input.sourceMessageId ?? ctx.sourceMessageId ?? undefined,
        provenanceSessionId: ctx.sessionId ?? null,
        ambientSessionId: ambientSessionOf(ctx),
      });
    }),

  /**
   * The session's designated document: id, current version (the `baseVersion`
   * a section write must pass), content, and each section's owner + stamps.
   */
  getSessionDocument: scopedProcedure(["hub-protocol.read"])
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ input, ctx }) =>
      readSessionDocument({ sessionId: input.sessionId, userId: ctx.userId! })
    ),

  /**
   * Write ONE section of the session's document (see
   * `services/session-document/upsert-section.ts`). Applies, or files a
   * proposal, per governance; refuses human-owned sections and stale bases.
   */
  upsertSessionSection: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        sessionId: z.string().uuid(),
        agentUserId: z.string().uuid().optional(),
        sectionId: z.string().min(1).max(64),
        title: z.string().min(1).max(200),
        body: z.string().max(100_000),
        baseVersion: z.number().int().min(1).nullable(),
        baseRevision: z.number().int().min(0).optional(),
        reasoning: z.string().max(2_000).optional(),
        sourceMessageId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) =>
      upsertSessionDocumentSection({
        userId: ctx.userId!,
        // The authenticated agent key's identity when the body names none — a
        // body-only agent id is how agent writes previously ran as the human.
        agentUserId: (await actingAgentUserId(ctx, input.agentUserId)) ?? null,
        sessionId: input.sessionId,
        ambientSessionId: ambientSessionOf(ctx),
        sectionId: input.sectionId,
        title: input.title,
        body: input.body,
        baseVersion: input.baseVersion,
        ...(input.baseRevision !== undefined
          ? { baseRevision: input.baseRevision }
          : {}),
        reasoning: input.reasoning,
        sourceMessageId:
          input.sourceMessageId ?? ctx.sourceMessageId ?? undefined,
      })
    ),
});
