/**
 * Documents Router
 * Handles document upload, retrieval, updates, and collaborative sessions
 *
 * Architecture: Synchronous CRUD
 * - All operations are direct DB + storage calls
 * - A write's fact is owed in its own transaction (`oweEvent`) and delivered
 *   after the commit (`dispatchOwed`): search indexing, webhooks, automations
 */

import { z } from "zod";
import {
  DocumentDeleteRefusedError,
  requestDocumentDelete,
} from "../services/document-delete/delete-document.js";
import { restoreDocument } from "../services/document-delete/restore-document.js";
import {
  podProcedure,
  protectedProcedure,
  router,
  workspaceProcedure,
} from "../trpc.js";
import { TRPCError } from "@trpc/server";
import { escapeLikePattern } from "../utils/like-pattern.js";
import { isUuid } from "@synap-core/types/property-render";
import { storage } from "@synap/storage";
import {
  db,
  eq,
  and,
  or,
  desc,
  ilike,
  isNotNull,
  isNull,
  documents,
  documentReadColumns,
  documentVersionPreReleaseColumns,
  documentVersions,
  documentSessions,
  normalizeDocumentType,
  readDocumentVersionContent,
  claimDocumentRevision,
  readTextBeforeSave,
  type TextBeforeSave,
  createDocumentWithContent,
  createHtmlPage,
  isHtmlPageBody,
  resolveWorkspacePlacement,
  filedDocumentWhere,
  inArray,
  drizzleSql,
} from "@synap/database";
import { assertHtmlPage } from "../services/document-patch/html-page-check.js";
import { isAgentCaller } from "../services/library/agent-door.js";
import { checkpointDraftBase } from "../services/document-patch/draft-merge.js";
import {
  PAGE_BASE_MESSAGE,
  isNewerRelease,
  isSourceChanged,
  makePageFromDocument,
  PageEditedError,
  PageNotFoundError,
  pageVariables,
  readMadeFrom,
} from "../services/make-page/make-page.js";
import { madePagesOf } from "../services/make-page/made-pages.js";
import { isPdfRecipe, parseRecipe } from "@synap-core/markdown-core/made-page";
import { takeOverEditedSections } from "../services/document-patch/take-over-edited-sections.js";

import { readPagePicture } from "../services/pages/page-preview-read.js";
import { DOCUMENT_IMAGE_SRC_MAX_CHARS } from "@synap-core/types/cell-bridge";
import { readDocumentImage } from "../services/surfaces/document-image.js";
import { requireUserId } from "../utils/user-scoped.js";
import { documentExportProcedures } from "./document-export.js";
import { documentSlidesProcedures } from "./document-slides.js";
import { documentVersionsRouter } from "./document-versions.js";
import { resolveActorNames } from "../utils/resolve-actor-names.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import {
  canEditDocument,
  isReleasedOnlyReader,
  type DocumentRow,
  loadEditableDocument,
  loadReadableDocument,
} from "../utils/document-edit-access.js";
import { AccessContext, scopedDb } from "../access/index.js";
import { doorMeta } from "../access/door-rule.js";
import { homeOfMadeFrom, rosterReadFor } from "../access/session-visibility.js";
import {
  readDocumentOwner,
  type DocumentOwner,
} from "../services/document-owner/document-owner.js";
import { canShareDocument } from "../services/sharing/can-share-document.js";
import { recordSessionArtifact } from "../services/focus-sessions/record-session-artifact.js";
import { accessScopeWhere } from "../utils/project-scope.js";
import { paginatedInput, buildPaginatedResponse } from "../utils/pagination.js";
import { randomUUID } from "crypto";
import { auditLog } from "../utils/audit-log.js";
import {
  DOCUMENT_READ_FORMATS,
  CONTENT_OMITTED_BINARY,
  readableMarkdown,
  readsAsMarkdown,
} from "../services/document-patch/read-document.js";
import { readNewestWords } from "../services/make-page/newest-words.js";
import {
  assertGuestMayReadVersion,
  newestOpenable,
  readCurrentDocumentBody,
  readDocumentAt,
} from "../services/document-patch/read-document-at.js";
import {
  DOCUMENT_AT_MAX_LENGTH,
  servedRevision,
} from "../services/document-patch/document-at.js";
import { dispatchOwed, getBoss, oweEvent } from "@synap/events";
import { createDocumentOwingFact } from "../services/entity-body/create-document-fact.js";
import {
  podDocumentScopeFloor,
  resolveDocumentScopeFields,
} from "../services/document-scope/document-scope.js";

// ============================================================================
// SCHEMAS
// ============================================================================

const DocumentTypeSchema = z.enum([
  "text",
  "markdown",
  "code",
  "html",
  "pdf",
  "docx",
]);

/**
 * `documents.get`'s owner and share right. Optional in the answer's TYPE only
 * (additive for dependents); the door always fills both.
 */
interface DocumentSharing {
  owner?: DocumentOwner | null;
  canShare?: boolean;
}

function mimeTypeForDocType(type: string): string {
  const map: Record<string, string> = {
    markdown: "text/markdown",
    // html is not here: a page is written only by the HTML page door
    // (`createHtmlPage`), which sets its type and mime type itself.
    code: "text/plain",
    text: "text/plain",
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };
  return map[type] ?? "text/plain";
}

const UploadDocumentSchema = z.object({
  type: DocumentTypeSchema,
  content: z.string(),
  title: z.string().optional(),
  language: z.string().optional(),
  mimeType: z.string().optional(),
  /** Optional: when omitted, uses X-Workspace-Id header (workspaceLink). */
  workspaceId: z.string().uuid().optional(),
  /**
   * An html page's DECLARED reads (`CellBridgeDeclaredReads`), checked by the
   * HTML page door against the frame-read ceiling and stored on
   * `metadata.reads`, as the Hub `createDocument` door does. Only an html
   * page takes it. Absent = it declares none: stored `[]`, so the frame read
   * door refuses every read it makes.
   */
  reads: z.unknown().optional(),
});

const UpdateDocumentSchema = z.object({
  documentId: z.string(),
  delta: z
    .array(
      z.object({
        content: z.string(),
      })
    )
    .optional(),
  /**
   * The `content_revision` the editor last loaded or saved. Present ⇒ the save
   * is refused (CONFLICT) when anything else wrote the document since — an
   * approved AI edit, a restore, another editor. Absent ⇒ unchecked.
   */
  baseRevision: z.number().int().positive().optional(),
  /**
   * The realtime room's leader writing the room's content back as markdown
   * (D-collab). Marks the room's Yjs cache as current for the new revision.
   */
  collab: z.boolean().optional(),
  message: z.string().optional(),
  title: z.string().optional(),
  /**
   * The living document's `LensScope` (0387, contract 3), or null to clear
   * it. Read and floored by `resolveDocumentScope`. Absent = unchanged.
   */
  scope: z.unknown().optional(),
  /**
   * The automation bound to refresh it (0387, decision D4), or null to
   * unbind. Absent = unchanged.
   */
  refreshAutomationId: z.string().uuid().nullable().optional(),
});

const CreateDocumentSchema = z.object({
  /**
   * Absent (the command bar's "new document", frame contract 76): the create
   * door names it, as it does for an upload (`namedDocumentBody`: "Untitled").
   */
  title: z.string().min(1).optional(),
  content: z.string().default(""),
  type: DocumentTypeSchema.default("markdown"),
  /** Optional: when omitted, uses X-Workspace-Id header (workspaceLink). */
  workspaceId: z.string().uuid().optional(),
  /**
   * The declared session-output slot this document fulfils, exactly as declared
   * on `focus_sessions.expectedOutputs[].label`. Forwarded to
   * `recordSessionArtifact` below, never guessed when absent.
   *
   * DOOR PARITY with the Hub twin (`hub-protocol/documents.ts createDocument`),
   * which has carried it since the Output-Loop W5 wave. Until now the HUMAN
   * door could not claim a slot at all: a person working in a session and
   * writing the document they were asked for produced an object the session
   * could not join to the deliverable — the exact gap `expectedLabel` exists to
   * close, left open on the door people actually use.
   */
  expectedLabel: z.string().min(1).max(500).optional(),
  /**
   * "Duplicate as new document" (D-branch: no branches, forks keep lineage).
   * The source must be a document the caller can READ; its revision at the
   * moment of the copy is read here, never taken from the client. Stored on
   * `metadata.duplicatedFrom = { documentId, revision }`.
   */
  duplicatedFrom: z.object({ documentId: z.string().uuid() }).optional(),
  /** The living document's `LensScope` (0387, contract 3). */
  scope: z.unknown().optional(),
  /** The automation bound to refresh it (0387, decision D4). */
  refreshAutomationId: z.string().uuid().nullable().optional(),
  /**
   * An html page's DECLARED reads, as `UploadDocumentSchema.reads`: checked
   * by the HTML page door, stored on `metadata.reads`; absent = `[]`.
   */
  reads: z.unknown().optional(),
  /**
   * The FRAMED VIEW asking (frame contract 76: the command bar makes a
   * document, `create_document`), as pod admin's frame host stamps it: an
   * IDENTITY, never a trust claim. Its trust is resolved from the pod's own
   * rows (`resolveViewTrust`); an untrusted view writes nothing.
   */
  viewContext: z
    .object({
      viewId: z.string().uuid().optional(),
      typeKey: z.string().max(200).optional(),
    })
    .optional(),
});

/** Why an untrusted framed view's `create_document` is refused (frame contract 76). */
export const UNTRUSTED_VIEW_CREATE_DOCUMENT =
  "This view is not trusted to make a document for you: make it from Documents.";

// ============================================================================
// ROUTER
// ============================================================================

// ── `documents.list`: the caller's own documents ────────────────────────────
//
// The one list of documents a person can read (their floor,
// `accessScopeWhere`; filed documents only, `filedDocumentWhere`). Pod admin
// › Data › Documents reads it with its filters; Home's page picker and the
// chat's mentions read it with none, and get the same answer as before the
// filters existed (`total` stays the page's row count, `pagination.total`
// is added only for `withTotal`).
//
// An infinite list (`useInfiniteQuery`) pages by KEYSET: its `cursor` is the
// last row it drew, `<updatedAt as ISO, milliseconds>|<id>`, and the next
// page is the rows after it in the list's order (`updatedAt` to the
// millisecond, then `id`, both descending). A document edited between two
// pages moves to the top: it is never listed twice and never pushes an
// unchanged row out (an offset would repeat one). It shows on the next
// first page. The count runs on a FIRST page only (no `cursor`), so it is
// read once per change of filters, never per page.
const DOCUMENTS_CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\|([0-9a-f-]{36})$/i;

export const documentsListInput = paginatedInput.extend({
  type: DocumentTypeSchema.optional(),
  /**
   * Any of these types (a list that shows "everything but html": Documents
   * and Pages are two presets of one list). Narrows the floor like `type`;
   * given with `type`, a document must satisfy both.
   */
  types: z.array(DocumentTypeSchema).min(1).max(6).optional(),
  /** Words in the document's title (wildcards matched as typed). */
  search: z.string().trim().max(200).optional(),
  /** One space the caller can read; omitted = every document they can read. */
  workspaceId: z.string().uuid().optional(),
  /** Count every match (`pagination.total`) on a first page: one more read, no rows. */
  withTotal: z.boolean().optional(),
  /** An infinite list's next page: the last row drawn, `<updatedAt ISO>|<id>`. */
  cursor: z
    .string()
    .regex(DOCUMENTS_CURSOR)
    .refine((c) => {
      const [at, id] = c.split("|");
      return !Number.isNaN(Date.parse(at ?? "")) && isUuid(id);
    }, "cursor: not a row of this list")
    .optional(),
});

/**
 * `reads` declares what an html page reads: a document that is not a page is
 * refused with it (the Hub `createDocument` door's sentence), never stored
 * with a declaration nothing enforces. Null (no page) otherwise.
 */
function refuseReadsOnNonPage(reads: unknown): null {
  if (reads !== undefined && reads !== null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        '`reads` declares what an html page reads: only a `type: "html"` document takes it.',
    });
  }
  return null;
}

/** The line over a followed page, with whether the caller's press would be accepted. */
const withMayPress = (
  ctx: { agentUserId?: string | null; keyType?: string | null },
  userId: string,
  page: DocumentRow
) =>
  readNewestWords(
    userId,
    page,
    async () =>
      !isAgentCaller({ agentUserId: ctx.agentUserId, keyType: ctx.keyType }) &&
      (await canEditDocument(userId, page)).allowed
  );

export const documentsRouter = router({
  /**
   * Create a new empty document.
   * Synchronous: inserts directly into DB + MinIO so the document ID is
   * immediately usable by the frontend (no event-pipeline race condition).
   */
  create: podProcedure
    .input(CreateDocumentSchema)
    .mutation(async ({ ctx, input: stamped }) => {
      const userId = requireUserId(ctx.userId);
      const { viewContext, ...input } = stamped;
      // An untrusted view writes nothing: refused BEFORE anything is stored
      // (the same check as `library.add` and `capture.submit`).
      if (viewContext) {
        const { resolveViewTrust } =
          await import("../services/view-trust-service.js");
        const trust = await resolveViewTrust(
          viewContext,
          userId,
          input.workspaceId ?? ctx.workspaceId ?? null
        );
        if (!trust.trusted) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: UNTRUSTED_VIEW_CREATE_DOCUMENT,
          });
        }
      }
      // Placement via the ONE door (no 400): an explicit input/header workspace
      // wins (rung 1); with no signal a document lands pod-wide — documents are
      // pod-wide-natured and the MinIO path keys on userId, not workspace.
      const placement = await resolveWorkspacePlacement(db, {
        userId,
        explicitWorkspaceId: input.workspaceId ?? ctx.workspaceId ?? undefined,
        ambientWorkspaceId: ctx.workspaceId ?? null,
      });
      const workspaceId = placement.workspaceId;
      // podProcedure dropped workspaceProcedure's membership gate — re-assert the
      // write on the RESOLVED workspace (editor+ for a workspace row; the owner
      // for a pod-wide row), never a request-supplied id.
      await assertWorkspaceWrite(db, userId, { workspaceId, ownerId: userId });
      // Lineage only to a document the caller may read (NOT_FOUND otherwise),
      // so a copy can never point at someone else's hidden document.
      const duplicatedFrom = input.duplicatedFrom
        ? await loadReadableDocument(
            userId,
            input.duplicatedFrom.documentId
          ).then((source) => ({
            documentId: source.id,
            revision: source.contentRevision,
          }))
        : null;
      const docType = normalizeDocumentType(input.type, "markdown");
      // Scope + refresher: read and floored BEFORE anything is written.
      const scoped = await resolveDocumentScopeFields(
        input,
        podDocumentScopeFloor(userId)
      );
      // The ONE create door: fresh-key upload + row + v1 checkpoint; an html
      // page through the HTML page door (its checks, refused before writing).
      const createInput = {
        ownerUserId: userId,
        workspaceId,
        // No name: the create door takes a markdown body's leading `# `, else
        // "Untitled" (as the upload door does).
        title: input.title ?? "",
        content: input.content || "",
        ...scoped,
        ...(duplicatedFrom ? { metadata: { duplicatedFrom } } : {}),
        provenance: { createdByKind: "human" as const },
      };
      const page =
        docType === "html"
          ? assertHtmlPage({ content: createInput.content, reads: input.reads })
          : refuseReadsOnNonPage(input.reads);
      // The document and its `document.create` fact commit together.
      const document = await createDocumentOwingFact(
        db,
        { userId, workspaceId, sessionId: ctx.sessionId ?? null },
        (tx, events) =>
          page
            ? createHtmlPage(tx, events, { ...createInput, reads: page.reads })
            : createDocumentWithContent(tx, events, {
                ...createInput,
                type: docType,
                mimeType: mimeTypeForDocType(docType),
              }),
        (doc) => doc.id
      );

      // OUTPUT LEDGER — the same writer the Hub twin and `entities.create` use.
      // `ctx.sessionId` is the VERIFIED header handle (`resolveHubSessionHeader`
      // rejects a session that is not the caller's), so this can only ever
      // attribute to the caller's own session; absent ⇒ the recorder no-ops on
      // its first line and nothing is written.
      await recordSessionArtifact({
        sessionId: ctx.sessionId,
        workspaceId,
        userId,
        kind: "document",
        refId: document.id,
        title: document.title,
        expectedLabel: input.expectedLabel,
      });

      return {
        status: "created",
        message: "Document created",
        document: {
          id: document.id,
          title: document.title,
        },
      };
    }),

  /**
   * Upload a new document.
   * Synchronous: inserts directly into DB + MinIO.
   */
  upload: podProcedure
    .input(UploadDocumentSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      // Placement via the ONE door (no 400): an explicit input/header workspace
      // wins (rung 1); with no signal an uploaded document lands pod-wide — the
      // MinIO path keys on userId, so nothing storage-related needs the workspace.
      const placement = await resolveWorkspacePlacement(db, {
        userId,
        explicitWorkspaceId: input.workspaceId ?? ctx.workspaceId ?? undefined,
        ambientWorkspaceId: ctx.workspaceId ?? null,
      });
      const workspaceId = placement.workspaceId;
      // podProcedure dropped workspaceProcedure's membership gate — re-assert the
      // write on the RESOLVED workspace, never a request-supplied id.
      await assertWorkspaceWrite(db, userId, { workspaceId, ownerId: userId });
      const docType = normalizeDocumentType(input.type, "markdown");
      // The ONE create door: fresh-key upload + row + v1 checkpoint; an html
      // page (by type or mime type) through the HTML page door.
      const mimeType = input.mimeType || "text/plain";
      const uploadInput = {
        ownerUserId: userId,
        workspaceId,
        // No name → the door takes a markdown body's leading `# `, else "Untitled".
        title: input.title ?? "",
        content: input.content,
        provenance: { createdByKind: "human" as const },
      };
      const isPage = isHtmlPageBody({ type: docType, mimeType });
      const page = isPage
        ? assertHtmlPage({ content: input.content, reads: input.reads })
        : refuseReadsOnNonPage(input.reads);
      const document = await createDocumentOwingFact(
        db,
        { userId, workspaceId, sessionId: ctx.sessionId ?? null },
        (tx, events) =>
          page
            ? createHtmlPage(tx, events, { ...uploadInput, reads: page.reads })
            : createDocumentWithContent(tx, events, {
                ...uploadInput,
                type: docType,
                language: input.language || undefined,
                mimeType,
              }),
        (doc) => doc.id
      );

      return {
        status: "created",
        message: "Document uploaded",
        documentId: document.id,
      };
    }),

  /**
   * MAKE A PAGE FROM A DOCUMENT: a plain template fill of the document's text
   * by a recipe (a type, a template, its settings), written through the ONE
   * html page door as a page that remembers its source (`metadata.madeFrom`).
   * Again for the same document, type and template = a NEW VERSION of that
   * page, the old one kept in its history. A person's write: it applies. An agent is
   * refused here (`isAgentCaller`): it writes pages through the Hub door,
   * where a write is a proposal.
   */
  makePage: podProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        type: z.string(),
        template: z.string(),
        /** A setting left out takes its default; an unknown one is refused. */
        settings: z
          .record(z.string(), z.union([z.string(), z.boolean()]))
          .optional(),
        /** The language of the words the template adds. */
        lang: z.enum(["en", "fr"]).default("en"),
        /**
         * Replace changes made to the page by hand since it was made. Without
         * it they answer CONFLICT and nothing is written.
         */
        replaceEdits: z.boolean().default(false),
        /** Renew this very page, whatever type and template it had. */
        pageId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // A person's door (the library's rule, `agent-door.ts`): an agent's page
      // is written through `create_document`, where a write is a proposal; it
      // never makes one here, so nothing it does skips governance.
      if (
        isAgentCaller({ agentUserId: ctx.agentUserId, keyType: ctx.keyType })
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "A person makes a page from a document. An agent writes a page with create_document, where the write is a proposal.",
        });
      }
      const userId = requireUserId(ctx.userId);
      // A tab opened while a PDF was a type means its PDF, and cannot say
      // which page that is: read as a page, it could renew another one.
      if (isPdfRecipe(input)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A PDF is now made from a page, on its Share. Reload to go on.",
        });
      }
      const parsed = parseRecipe(input);
      if (!parsed.ok) {
        throw new TRPCError({ code: "BAD_REQUEST", message: parsed.problem });
      }
      const readSource = async () => {
        // The version its maker may read, as `get` answers it: the release for
        // who reads releases only (none yet: NO_RELEASE), else the text as it is.
        const {
          document: source,
          at,
          ...body
        } = await readDocumentAt(userId, input.documentId, undefined);
        // What is written is the PAGE, which is its maker's (`ownerId`) and lands
        // where its document lives (`homeOfMadeFrom`): writing there is checked
        // on that space, never on a request-supplied id. Who may only read a
        // document in no space makes a page of their own.
        const home = await homeOfMadeFrom(source.id, source.workspaceId);
        await assertWorkspaceWrite(db, userId, {
          workspaceId: home,
          ownerId: userId,
        });
        if (body.omitted || !readsAsMarkdown(source, body.content)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `A ${source.type} document cannot be made into a page: only a text document can.`,
          });
        }
        // The very text the page is drawn from. A release is a version already;
        // a working text is kept as one only by who may edit the document: a
        // reader's page has no base, and leaves no trace in its history.
        const keeps =
          source.storageKey !== null &&
          at.versionId === null &&
          (await canEditDocument(userId, source)).allowed;
        const base = keeps
          ? await checkpointDraftBase(
              source,
              source.contentRevision,
              PAGE_BASE_MESSAGE[parsed.recipe.type][input.lang]
            )
          : at.versionId;
        return { source, home, body, base, working: at.versionId === null };
      };
      let read = await readSource();
      // Undefined: it was saved meanwhile. Read again; a document that never
      // rests still makes its page.
      for (let i = 0; i < 3 && read.base === undefined; i += 1)
        read = await readSource();
      const { source, home, body, base, working } = read;
      const result = await makePageFromDocument({
        userId,
        sessionId: ctx.sessionId ?? null,
        source: {
          id: source.id,
          title: source.title,
          workspaceId: home,
          ownOnly: home !== source.workspaceId,
          contentRevision: source.contentRevision,
          variables: await pageVariables(source),
        },
        baseVersionId: base ?? null,
        markdown: readableMarkdown(body.content),
        // The text as stored, for what the page remembers it shows: only when
        // the page is drawn from the working text, never from a release.
        ...(working
          ? { stored: { text: body.content, readable: readableMarkdown } }
          : {}),
        recipe: parsed.recipe,
        lang: input.lang,
        replaceEdits: input.replaceEdits,
        ...(input.pageId ? { pageId: input.pageId } : {}),
      }).catch((error: unknown) => {
        if (error instanceof PageEditedError)
          throw new TRPCError({ code: "CONFLICT", message: error.message });
        if (error instanceof PageNotFoundError)
          throw new TRPCError({ code: "NOT_FOUND", message: error.message });
        throw error;
      });
      return result;
    }),

  /**
   * The document's own facts a made page may show (`{{owner}}`, `{{date}}`),
   * as `makePage` reads them: the panel's preview draws with the same ones.
   */
  pageVariables: protectedProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .query(async ({ ctx, input }) =>
      pageVariables(
        await loadReadableDocument(requireUserId(ctx.userId), input.documentId)
      )
    ),

  /**
   * The pages made from this document that the caller may read, and which of
   * them anyone can open (`services/make-page/made-pages.ts`).
   */
  madePages: protectedProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        /** Which exist, and nothing of who can open them: one query. */
        names: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      await loadReadableDocument(userId, input.documentId);
      return madePagesOf(
        {
          userId,
          agentUserId: ctx.agentUserId ?? null,
          source: ctx.source ?? null,
          keyType: ctx.keyType ?? null,
        },
        input.documentId,
        { names: input.names }
      );
    }),

  /**
   * Where a made page came from: its source document (when the caller may
   * read it) and whether the source moved on since the page was made.
   * `madeFrom: null` = this page was not made from a document.
   */
  pageSource: protectedProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const page = await loadReadableDocument(userId, input.documentId);
      const madeFrom = readMadeFrom(page.metadata);
      if (!madeFrom) return { madeFrom: null };
      let source: { id: string; title: string; revision: number } | null = null;
      // Compared with what the reader can open: the working text, or for who
      // reads releases only, the newest release (its version number).
      let changed = false;
      try {
        const { document: row, release } = await newestOpenable(
          userId,
          madeFrom.documentId
        );
        if (release) {
          source = { id: row.id, title: row.title, revision: release.version };
          changed = await isNewerRelease(release.version, madeFrom.bases);
        } else {
          source = {
            id: row.id,
            title: row.title,
            revision: row.contentRevision,
          };
          changed = isSourceChanged(madeFrom.revision, row.contentRevision);
        }
      } catch (error) {
        // Only "you cannot read it / it is gone" reads as no source; any
        // other failure fails the read.
        if (!(error instanceof TRPCError && error.code === "NOT_FOUND")) {
          throw error;
        }
      }
      return {
        madeFrom: {
          documentId: madeFrom.documentId,
          revision: madeFrom.revision,
          recipe: madeFrom.recipe,
          lang: madeFrom.lang,
          /** The paper to offer first for its PDF; null for the usual one. */
          paper: madeFrom.paper ?? null,
        },
        source,
        /** Only the person whose page it is can make it again. */
        mine: page.userId === userId,
        changed,
        /**
         * How many texts changed in the document, for a page that follows it,
         * and whether THIS person may bring them in: the press's own checks
         * (no agent, and who edits the page).
         */
        newest: await withMayPress(ctx, userId, page),
      };
    }),

  /**
   * The picture of an html page, for the version the caller reads now
   * (`readPagePicture`): `ready`, `pending` (the pod is drawing it) or `none`
   * with why. The read floor is `get`'s.
   */
  picture: protectedProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        theme: z.enum(["light", "dark"]).default("dark"),
      })
    )
    .query(({ ctx, input }) =>
      readPagePicture({ ...input, userId: requireUserId(ctx.userId) })
    ),

  /**
   * One image of a markdown document, by the address its text holds
   * (`readDocumentImage`): a stored one on the caller's own rights, another
   * site's named, and fetched by the pod only when a person asks (`load`).
   */
  image: protectedProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "row", table: "documents", field: "documentId" },
      })
    )
    .input(
      z.object({
        src: z.string().min(1).max(DOCUMENT_IMAGE_SRC_MAX_CHARS),
        documentId: z.string().uuid().optional(),
        load: z.boolean().optional(),
      })
    )
    .query(({ ctx, input }) => readDocumentImage(ctx, input)),

  /**
   * Get document by ID
   */
  get: protectedProcedure
    .input(
      z.object({
        documentId: z.string(),
        /**
         * `raw` (default) = the stored body. `readable` = every embed replaced
         * by its markdown fallback (markdown-core `readableMarkdown`, the same
         * rule as the agent read) — what an export or another reader gets.
         * Binary bodies (pdf/docx) have no readable form and are refused.
         */
        format: z.enum(DOCUMENT_READ_FORMATS).default("raw"),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // The documents read floor (owner, workspace member, exposure) — the
      // same predicate the edit gate builds on, so a reader and an editor can
      // never disagree about which document they are looking at.
      const document = await loadReadableDocument(userId, input.documentId);

      // Read the body via the 3-state resolver (never non-null-asserts
      // `storageKey` — fixes B2, where an external-URL reference document
      // [storageKey NULL, storageUrl set] crashed here on `storageKey!`).
      //   - stored bytes → base64 for pdf/docx, else utf-8 (behavior-preserving)
      //   - external ref → the URL string (previously an unreadable crash)
      //   - inline       → the latest version's inline content
      //   - stored bytes that are not text (a video, an audio, an image) →
      //     never downloaded (`readOmitsStoredBody`): `content` is "" and
      //     `contentOmitted` says so, with the file door that signs them.
      // One reader with the `at` read (`readCurrentDocumentBody`).
      // A project guest reads the document as RELEASED, never its working
      // draft (no release: NO_RELEASE, as `getAt`).
      const current = (await isReleasedOnlyReader(userId, document))
        ? await readDocumentAt(userId, input.documentId, "released")
        : await readCurrentDocumentBody(document);
      const omitted = current.omitted;
      let content = current.content;

      // Edit rights by the document's own floor — the SAME gate every write
      // uses — so the surface never offers an edit the pod would refuse.
      // Only FORBIDDEN reads as false; a failed membership read fails the get.
      // `editReason` is the gate's own machine code (null iff `canEdit`), so
      // the surface can say WHY the document is read-only.
      // `owner`: the entity this document is the body of, by the one owner
      // rule, only when the reader may read that entity (else null, as for no
      // owner). `canShare`: the share doors' own gates, false for a viewer.
      // Both run beside the edit check; a failed read fails the get, never
      // reads as null or false.
      // Typed OPTIONAL on the wire so a dependent built against the earlier
      // answer (the app sample world's `satisfies` handlers) still compiles;
      // this door always sends both.
      const [{ allowed: canEdit, reason: editReason }, ownership] =
        await Promise.all([
          canEditDocument(userId, document),
          readDocumentOwner(userId, document.id).then(
            async (owner): Promise<DocumentSharing> => ({
              owner,
              canShare: await canShareDocument(userId, document.id, owner),
            })
          ),
        ]);

      if (input.format === "readable") {
        // One rule with the agent read (`readsAsMarkdown`): a stored file or
        // an oversized document is never parsed on the request thread.
        if (!readsAsMarkdown(document, content)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `A ${document.type} document has no readable markdown form.`,
          });
        }
        content = readableMarkdown(content);
      }

      // `document` carries no `workingState` (a base64 Yjs dump, often larger
      // than the body, that only the realtime room reads): the read never
      // loads it (`scopedDb` leaves it out; scoped-db-documents.test.ts).
      // Spread: the output type stays the row's plain shape in the generated
      // API types (the named `DocumentRow` alias would drag the whole drizzle
      // table type into them). The release pointer (0533) stays out of this
      // answer: dependents `satisfies` it (synap-app's sample world); releases
      // are read through `getAt`.
      const { releasedVersionId: _releasedVersionId, ...readable } = document;
      return {
        document: readable,
        content,
        canEdit,
        editReason,
        ...ownership,
        format: input.format,
        ...(omitted
          ? {
              contentOmitted: CONTENT_OMITTED_BINARY,
              // The person door that signs the stored bytes (file-upload.ts).
              fileUrlPath: `/api/files/documents/${document.id}/url`,
            }
          : {}),
      };
    }),

  /**
   * Read a document AT a state (versions plan b24e4f1a, Track 2 slice 2):
   * `latest` (default), `released`, a release number, a version id or a
   * release label (`read-document-at.ts` holds the grammar). `documents.get`
   * stays the editor's read; this one is the version read, so its answer can
   * carry the release fields `get` keeps out of its typed answer.
   *
   * Only a `latest` read carries `revision` (the edit token); any other read
   * leaves it out (`servedRevision`) and says `at.isLatest: false`, so nothing
   * edits from a past state. `at` says which ref resolved and which version
   * row was served. A miss is NOT_FOUND with `reasonCode` (NO_RELEASE,
   * RELEASE_NOT_FOUND, VERSION_NOT_FOUND).
   */
  getAt: protectedProcedure
    .input(
      z.object({
        documentId: z.string(),
        at: z.string().trim().max(DOCUMENT_AT_MAX_LENGTH).default("latest"),
        format: z.enum(DOCUMENT_READ_FORMATS).default("raw"),
      })
    )
    .query(async ({ ctx, input }) => {
      const read = await readDocumentAt(
        requireUserId(ctx.userId),
        input.documentId,
        input.at
      );
      const { document } = read;
      let content = read.content;
      if (input.format === "readable") {
        // The same rule as `get`: only a markdown body has a readable form.
        if (!readsAsMarkdown(document, content)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `A ${document.type} document has no readable markdown form.`,
          });
        }
        content = readableMarkdown(content);
      }
      return {
        // The document's identity, never its edit token (`revision` below).
        document: {
          id: document.id,
          title: document.title,
          type: document.type,
          mimeType: document.mimeType,
          language: document.language,
          workspaceId: document.workspaceId,
          currentVersion: document.currentVersion,
          releasedVersionId: document.releasedVersionId,
          createdAt: document.createdAt,
          updatedAt: document.updatedAt,
        },
        content,
        format: input.format,
        ...servedRevision(read.at, document.contentRevision),
        at: read.at,
        ...(read.omitted
          ? {
              contentOmitted: CONTENT_OMITTED_BINARY,
              // The file door signs the CURRENT bytes: it serves no past version.
              fileUrlPath: read.at.isLatest
                ? `/api/files/documents/${document.id}/url`
                : null,
            }
          : {}),
      };
    }),

  /**
   * Update document (Synchronous: Direct DB + Storage)
   */
  update: protectedProcedure
    .input(UpdateDocumentSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // 1. Edit rights follow the document's own floor (workspace editor+,
      //    or the owner of a pod-wide document).
      const document = await loadEditableDocument(userId, input.documentId);
      // Scope + refresher: read and floored before anything is written.
      const scoped = await resolveDocumentScopeFields(
        input,
        podDocumentScopeFloor(userId)
      );

      // 2. Content goes through the ONE content-write door: compare-and-set on
      //    the content revision, author-switch checkpoint, storage upload.
      let newContent: string | undefined;
      let tookOver: string[] = [];
      let textBefore: TextBeforeSave | undefined;
      if (input.delta) {
        newContent = input.delta[0]?.content || "";
        // Read before the transaction, which locks the row: its paragraphs'
        // names are carried over from it.
        textBefore = await readTextBeforeSave(document);
        // Editing makes it yours: a person's save takes over the AI sections
        // it changed, in the same write (`take-over-edited-sections.ts`).
        // The text before is read only when the new text holds an AI section.
        if (
          document.storageKey &&
          /synap-section[^\n]*\bowner="ai"/.test(newContent)
        ) {
          const before =
            textBefore?.content ??
            (await storage.downloadBuffer(document.storageKey)).toString(
              "utf-8"
            );
          const taken = takeOverEditedSections(before, newContent);
          newContent = taken.content;
          tookOver = taken.takenOver;
        }
      }

      // 3. Metadata (title). A same-author save cuts no checkpoint (the
      //    door above only cuts one on an author switch), so saves do not
      //    inflate the history rail.
      const updateFields: Record<string, unknown> = {
        updatedAt: new Date(),
      };
      if (input.title) {
        updateFields.title = input.title;
      }
      Object.assign(updateFields, scoped);

      // THE FACT (durable events E-gamma): the metadata, the content claim
      // and the owed `document.update.completed` commit together or not at
      // all (before, the fact followed fire-and-forget). Owed BEFORE the
      // claim, whose body upload is the transaction's last step, so a
      // refused owe never leaves a body uploaded under a rolled-back row.
      const factTitle = input.title || document.title;
      const { revision, owed } = await db.transaction(async (tx) => {
        await tx
          .update(documents)
          .set(updateFields)
          .where(eq(documents.id, input.documentId));
        const owedUpdate = await oweEvent(tx, {
          subjectType: "document",
          action: "update",
          subjectId: input.documentId,
          userId,
          workspaceId: document.workspaceId ?? null,
          // The session the write belongs to (the verified header).
          sessionId: ctx.sessionId ?? null,
          data: { id: input.documentId, title: factTitle },
          delivery: "full",
        });
        if (newContent === undefined) {
          return { revision: document.contentRevision, owed: owedUpdate };
        }
        const claimed = await claimDocumentRevision(
          tx,
          input.documentId,
          input.baseRevision,
          { authorKind: "user", authorId: userId },
          {
            content: newContent,
            textBefore,
            ...(input.collab ? { source: "collab-writeback" as const } : {}),
          }
        );
        return { revision: claimed.revision, owed: owedUpdate };
      });

      // 4. The fact's one `events` row: the audit row, under the owed id
      //    (the delivery adopts it), its payload as before.
      await auditLog({
        subjectType: "document",
        action: "update",
        phase: "completed",
        subjectId: input.documentId,
        userId,
        // The fact's space (the owe names it): the one row says the same.
        workspaceId: document.workspaceId ?? null,
        sessionId: ctx.sessionId ?? null,
        data: {
          id: input.documentId,
          title: factTitle,
          message: input.message,
          ...(tookOver.length > 0 ? { tookOver } : {}),
        },
        id: owed.id,
        timestamp: owed.at,
      });

      // 5. Deliver it (search indexing, webhooks, automations). A throw before
      //    this line leaves it owed: the outbox sweeper delivers it.
      await dispatchOwed(owed);

      // 6. Response — `revision` is the editor's next `baseRevision`.
      return { version: document.currentVersion, revision, success: true };
    }),

  /**
   * Delete a document: the governed SOFT delete (`document/delete`), the same
   * door as the agents' `synap_delete_document`. It applies at once for a
   * person who may decide on the document and whom the pod's rule lets, and is
   * a proposal otherwise. Nothing is removed: `restore` brings it back. A
   * refusal carries its code as `data.reasonCode`
   * (`DocumentDeleteRefusalCode`).
   */
  delete: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "documents", field: "documentId" },
      })
    )
    .input(z.object({ documentId: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await requestDocumentDelete({
          userId: requireUserId(ctx.userId),
          documentId: input.documentId,
          sessionId: ctx.sessionId ?? null,
        });
      } catch (err) {
        if (err instanceof DocumentDeleteRefusedError) {
          throw new TRPCError({
            code: "CONFLICT",
            message: err.message,
            cause: { reasonCode: err.code },
          });
        }
        throw err;
      }
    }),

  /** Bring a deleted document back, with its versions and releases. */
  restore: protectedProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .mutation(({ input, ctx }) =>
      restoreDocument({
        userId: requireUserId(ctx.userId),
        documentId: input.documentId,
        sessionId: ctx.sessionId ?? null,
      })
    ),

  // ============================================================================
  // VERSION MANAGEMENT (Same pattern as whiteboards)
  // ============================================================================

  /**
   * Save document version manually (Cmd+S)
   */
  saveVersion: protectedProcedure
    .input(
      z.object({
        documentId: z.string(),
        message: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const userId = requireUserId(ctx.userId);

      // Gate on edit rights BEFORE enqueuing — the worker trusts the payload
      // userId, so the check must happen here.
      await loadEditableDocument(userId, input.documentId);

      // Enqueue snapshot job via pg-boss
      await getBoss().send("document-snapshot", {
        documentId: input.documentId,
        message: input.message,
        userId,
      });

      return {
        status: "requested",
        message: "Version save requested",
      };
    }),

  /**
   * List document versions
   */
  listVersions: protectedProcedure
    .input(
      z.object({
        documentId: z.string(),
        limit: z.number().default(20),
      })
    )
    .query(async ({ input, ctx }) => {
      // Gate on the parent document's read floor BEFORE listing versions —
      // document_versions has no own user/workspace, so this is the only guard.
      const document = await loadReadableDocument(
        requireUserId(ctx.userId),
        input.documentId
      );

      // A project guest lists RELEASES at or before the current one only.
      const guestCeiling = (await isReleasedOnlyReader(
        requireUserId(ctx.userId),
        document
      ))
        ? document.releasedVersionId
          ? drizzleSql`${documentVersions.kind} = 'release' and ${documentVersions.releaseNumber} <= (
              select r.release_number from document_versions r
               where r.id = ${document.releasedVersionId}
                 and r.document_id = ${document.id} and r.kind = 'release')`
          : drizzleSql`false`
        : undefined;
      const versions = await db.query.documentVersions.findMany({
        where: and(
          eq(documentVersions.documentId, input.documentId),
          guestCeiling
        ),
        orderBy: desc(documentVersions.createdAt),
        limit: input.limit,
      });
      // The author's display name — an agent is rarely a workspace member, so
      // the rail cannot name it from the member list alone.
      const authorNames = await resolveActorNames(
        versions.map((v) => v.authorId)
      );

      return {
        versions: versions.map((v) => ({
          id: v.id,
          version: v.version,
          message: v.message,
          // Provenance: 'user' | 'ai' | 'system' (declared in the schema). The
          // version rail reads this to say who drafted a version.
          author: v.author,
          createdBy: v.authorId,
          authorName: authorNames.get(v.authorId) ?? null,
          createdAt: v.createdAt,
          size: v.size,
          mimeType: v.mimeType,
          checksum: v.checksum,
          hasStoredSnapshot: !!v.storageKey,
        })),
        latest: {
          currentVersion: document.currentVersion,
          lastSavedVersion: document.lastSavedVersion,
          revision: document.contentRevision,
        },
      };
    }),

  /**
   * Restore document to specific version
   */
  restoreVersion: protectedProcedure
    .input(
      z.object({
        documentId: z.string(),
        versionId: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const userId = requireUserId(ctx.userId);

      const version = await db.query.documentVersions.findFirst({
        where: eq(documentVersions.id, input.versionId),
      });

      if (!version) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Version not found",
        });
      }

      // Gate on edit rights BEFORE enqueuing — the worker overwrites the
      // document's content trusting the payload. Also confirm the version
      // actually belongs to the target document.
      await loadEditableDocument(userId, input.documentId);
      if (version.documentId !== input.documentId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Document not found",
        });
      }
      // A row the realtime server once wrote holds Yjs binary state, not text.
      // Restoring it would write base64 over the markdown body.
      if (version.content.startsWith("yjs:")) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This version holds realtime editor state, not the document text, so it cannot be restored. Pick another version.",
        });
      }

      // Enqueue restore job via pg-boss
      await getBoss().send("document-restore", {
        documentId: input.documentId,
        versionId: input.versionId,
        userId,
      });

      return {
        status: "requested",
        message: "Restore requested",
      };
    }),

  /**
   * Get version preview
   */
  getVersionPreview: protectedProcedure
    .input(
      z.object({
        versionId: z.string(),
      })
    )
    .query(async ({ input, ctx }) => {
      const version = await db.query.documentVersions.findFirst({
        where: eq(documentVersions.id, input.versionId),
        columns: documentVersionPreReleaseColumns,
      });

      if (!version) {
        throw new TRPCError({ code: "NOT_FOUND" });
      }

      // Verify the caller may read the parent document before returning
      // content (the version row carries no user/workspace of its own).
      const reader = requireUserId(ctx.userId);
      const document = await loadReadableDocument(reader, version.documentId);
      // A project guest previews RELEASED versions only (a draft answers as a
      // missing version).
      if (await isReleasedOnlyReader(reader, document)) {
        await assertGuestMayReadVersion(document, version.id);
      }

      const content = await readDocumentVersionContent(version);

      return {
        ...version,
        content,
      };
    }),

  /**
   * Start editing session
   *
   * Creates working version N+1 when realtime session starts (N+1 versioning pattern).
   * This ensures the saved version (N) stays immutable while edits go to working version (N+1).
   */
  startSession: protectedProcedure
    .input(z.object({ documentId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // An editing session is an editing act: the same edit-rights floor.
      await loadEditableDocument(userId, input.documentId);

      // Session tracking only — no version bump on start.
      // Versions are created when the editing session ends (room close)
      // or on explicit save (Cmd+S / auto-save cron).
      const channelId = randomUUID();

      const [session] = await db
        .insert(documentSessions)
        .values({
          documentId: input.documentId,
          userId,
          channelId,
          isActive: true,
          activeCollaborators: [{ type: "user", id: userId }],
        })
        .returning();

      return { sessionId: session.id, channelId };
    }),

  /**
   * End editing session
   *
   * Marks the session as inactive. The Yjs server handles version snapshot
   * creation when all users disconnect from the room (all-document-connections-closed).
   * This endpoint is for explicit session cleanup from the client.
   */
  endSession: protectedProcedure
    .input(z.object({ sessionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      const session = await db.query.documentSessions.findFirst({
        where: and(
          eq(documentSessions.id, input.sessionId),
          eq(documentSessions.userId, userId)
        ),
      });

      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Session not found",
        });
      }

      if (!session.isActive) {
        return { success: true, alreadyEnded: true };
      }

      await db
        .update(documentSessions)
        .set({
          isActive: false,
          endedAt: new Date(),
        })
        .where(eq(documentSessions.id, input.sessionId));

      return { success: true };
    }),

  /**
   * The documents the caller can read (their own floor), newest change
   * first. Filters narrow it (`documentsListInput`); `withTotal` adds how
   * many match in all (`pagination.total`). Called with none of them it
   * answers exactly as before (Home's page picker, the chat's mentions).
   */
  list: protectedProcedure
    .input(documentsListInput)
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // USER FLOOR (not eq(userId)): a document in a workspace the user belongs
      // to is visible even when owned by another member. accessScopeWhere is the
      // DATA-table resolver — it owner-gates NULL-workspace (pod-personal) rows,
      // so a personal doc never leaks pod-wide, while shared-workspace docs are
      // included. No lens here = the full floor; a workspace lens would narrow.
      const conditions = [
        accessScopeWhere({
          workspaceIdColumn: documents.workspaceId,
          entityIdColumn: documents.id,
          ownerColumn: documents.userId,
          userId,
          // Same floor as the registered `documents` rule: a document follows
          // its pod-shared entity, and a session's document its session.
          documentFollowsEntity: true,
          sessionRoster: rosterReadFor(ctx),
        }),
      ];
      // A deleted document is out of every list (recoverable 30 days: the
      // trash, never here).
      conditions.push(isNull(documents.deletedAt));
      // Only a FILED document: not staged intake, a Library item, a raw
      // capture, an entity's picture, or another row's body (an entity, a
      // whiteboard, a skill). One rule, `filedDocumentWhere`.
      conditions.push(filedDocumentWhere(documents));
      if (input.type) {
        conditions.push(eq(documents.type, input.type));
      }
      if (input.types) {
        conditions.push(inArray(documents.type, input.types));
      }
      // Pod admin › Data › Documents: words in the title, one space. Both
      // narrow the floor above, never widen it.
      if (input.search) {
        conditions.push(
          ilike(documents.title, `%${escapeLikePattern(input.search)}%`)
        );
      }
      if (input.workspaceId) {
        conditions.push(eq(documents.workspaceId, input.workspaceId));
      }
      const where = and(...conditions);
      // The list's order, to the millisecond a row carries to the client
      // (the cursor), then `id`: one total order, so keyset pages tile it.
      const changedAt = drizzleSql`date_trunc('milliseconds', ${documents.updatedAt})`;
      const after = input.cursor?.match(DOCUMENTS_CURSOR);
      const pageWhere = after
        ? and(
            where,
            drizzleSql`(${changedAt}, ${documents.id}) < (${after[1]}::timestamptz, ${after[2]}::uuid)`
          )
        : where;
      const page = { limit: input.limit, offset: after ? 0 : input.offset };

      // The page and, only when asked on a first page, its count run
      // together: the count reads no row (read-performance "count without
      // rows").
      const [docs, counted] = await Promise.all([
        db
          .select(documentReadColumns)
          .from(documents)
          .where(pageWhere)
          .orderBy(desc(changedAt), desc(documents.id))
          .limit(page.limit + 1)
          .offset(page.offset),
        input.withTotal && !after
          ? db
              .select({ count: drizzleSql<number>`count(*)::int` })
              .from(documents)
              .where(where)
          : Promise.resolve(null),
      ]);

      const { items, pagination } = buildPaginatedResponse(
        docs,
        page,
        counted ? Number(counted[0]?.count ?? 0) : undefined
      );

      return {
        // The release pointer (0533) stays out, as in `get`.
        documents: items.map(
          ({ releasedVersionId: _releasedVersionId, ...doc }) => doc
        ),
        total: items.length,
        pagination,
      };
    }),

  /**
   * List documents in the active workspace (any member).
   * When `markdownOnly` is true (default), returns markdown/text and titles ending in .md / .markdown, file-backed only.
   */
  listInWorkspace: workspaceProcedure
    .input(
      z.object({
        markdownOnly: z.boolean().default(true),
        limit: z.number().min(1).max(200).default(100),
      })
    )
    .query(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId;
      if (!workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Workspace ID required (X-Workspace-Id).",
        });
      }

      const base = and(
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
        isNotNull(documents.storageKey),
        filedDocumentWhere(documents)
      );

      const markdownish = or(
        eq(documents.type, "markdown"),
        eq(documents.type, "text"),
        ilike(documents.title, "%.md"),
        ilike(documents.title, "%.markdown")
      );

      const docs = await scopedDb(AccessContext.from(ctx)).findMany<
        Pick<
          typeof documents.$inferSelect,
          | "id"
          | "title"
          | "type"
          | "mimeType"
          | "updatedAt"
          | "createdAt"
          | "size"
          | "userId"
          | "scope"
          | "refreshAutomationId"
        >
      >(documents, {
        columns: {
          id: true,
          title: true,
          type: true,
          mimeType: true,
          updatedAt: true,
          createdAt: true,
          size: true,
          userId: true,
          scope: true,
          refreshAutomationId: true,
        },
        where: input.markdownOnly ? and(base, markdownish) : base,
        orderBy: [desc(documents.updatedAt)],
        limit: input.limit,
      });

      return { documents: docs, total: docs.length };
    }),

  /**
   * Read a document of the space, by the document rule; UTF-8 text / markdown only (no PDF/DOCX).
   */
  getInWorkspace: workspaceProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId;
      if (!workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Workspace ID required (X-Workspace-Id).",
        });
      }

      const document = await loadReadableDocument(
        requireUserId(ctx.userId),
        input.documentId
      );

      if (document.workspaceId !== workspaceId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Document not found in this workspace.",
        });
      }

      if (!document.storageKey) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This document has no file storage (e.g. whiteboard). Open it in Synap Browser.",
        });
      }

      if (document.type === "pdf" || document.type === "docx") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Admin preview does not support PDF or Word files.",
        });
      }

      const title = document.title ?? "";
      const allowedType =
        document.type === "markdown" ||
        document.type === "text" ||
        document.type === "code" ||
        /\.md$/i.test(title) ||
        /\.markdown$/i.test(title);

      if (!allowedType) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Admin preview supports markdown, plain text, and code files only.",
        });
      }

      const contentBuffer = await storage.downloadBuffer(document.storageKey);
      const content = contentBuffer.toString("utf-8");

      return {
        document: {
          id: document.id,
          title: document.title,
          type: document.type,
          language: document.language,
          mimeType: document.mimeType,
          updatedAt: document.updatedAt,
        },
        content,
      };
    }),

  // Export (a page's Export menu): the PDF engine's state and "PDF on the pod".
  ...documentExportProcedures,

  /** Slides and pages edited by hand: read, save (`document-slides.ts`). */
  ...documentSlidesProcedures,

  // Versions and releases (versions plan b24e4f1a): list, promote.
  versions: documentVersionsRouter,
});
