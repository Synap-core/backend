/**
 * TEMPLATE DOCUMENTS — the documents a workspace template carries
 * (`definition.documents[]`, plan 9ad4b2fc §5 lane 12, P4: a pinned set of
 * documents hosts a space package), installed through the SAME layer-1 path as
 * the template's views:
 *
 *   - `createWorkspaceFromDefinition` creates them after the views and seed
 *     data, then resolves every sidebar item `{kind:"document", documentSlug}`
 *     to its `documentId` in the same pass that resolves `viewName → viewId`;
 *   - `reconcileWorkspaceFromDefinition` (template update, compose overlay)
 *     creates the ones the space does not have yet and resolves an overlay's
 *     sidebar items the same way.
 *
 * One installer, two callers: neither door creates a template document any
 * other way.
 *
 * IDENTITY. A template document is identified in its space by its `slug`,
 * stamped on `documents.metadata.templateDocument.slug` at creation (a title the
 * person renames stays the same document). Lookups read every row of the space
 * with that stamp, DELETED ONES INCLUDED: a re-install never recreates a
 * document the person deleted. A body is never rewritten here: a template's
 * page that nobody changed follows the template (below), and a person's own
 * is kept. A sidebar item resolves only to a LIVE document.
 *
 * ITS BODY FOLLOWS THE TEMPLATE while nobody changed it (gap 5, plan
 * df4792f8): the reconcile weighs a live one under `templateItemKey.body`
 * with the rule every given value follows (`follow`). The print the record
 * keeps is `documentBodyPrint`, of the body as this installer stores it.
 * While the stored body is still the one the template gave, an accepted
 * update writes the template's new one (`writeTemplateDocumentBody`, through
 * the content door: the former body stays a version, under its author); a
 * body a person changed is kept, and the template's is offered.
 *
 * THE ONE CREATE DOOR. Bodies are written by `createDocumentWithContent`
 * (`claim-document-revision.ts`, tripwire `document-content-one-door`), with
 * system provenance (the template wrote it, like seed entities), owned by the
 * installing user, in the space. An HTML page (`type: "html"`, founder,
 * 29 Dec 2026: a template's Home may be a page it ships) goes through the HTML
 * page door (`createHtmlPage`: size cap, its declared `reads` checked and
 * stored on `metadata.reads`), which then calls the same create door.
 *
 * SCOPE. A template cannot name ids, so its scope is a hint: `space` stores
 * `{kind:"workspace", workspaceId: <this space>}`, `pod` stores `{kind:"pod"}`.
 * Neither names an object the installer could not read: the install door has
 * already checked the installer may write this space.
 *
 * NOT HERE: a refresher binding (`refresh_automation_id`). Binding one grants
 * the automation's runs the right to rewrite the document's AI sections
 * without review (decision D4), and template automations only exist after
 * layer 2; it is its own slice.
 */
import { and, eq, inArray, sql as drizzleSql } from "drizzle-orm";
import { storage } from "@synap/storage";
import type { LensScope } from "@synap-core/types/lens";
import type {
  WorkspaceDocumentInput,
  WorkspaceDocumentScopeHint,
} from "@synap-core/types/workspaces/definition";
import { documents } from "../schema/documents.js";
import type { EventRepository } from "../repositories/event-repository.js";
import { DocumentRepository } from "../repositories/document-repository.js";
import {
  claimDocumentRevision,
  createDocumentWithContent,
  namedDocumentBody,
} from "./claim-document-revision.js";
import { checkHtmlPage, createHtmlPage, updateHtmlPage } from "./html-page.js";
import { stableStringify } from "./stable-stringify.js";
import { templateTextPrint } from "./template-given.js";

/** The `documents.metadata` key that stamps a template document's identity. */
export const TEMPLATE_DOCUMENT_METADATA_KEY = "templateDocument";

/** The stored scope for a template's scope hint; `null` when it names none. */
export function templateDocumentScope(
  hint: WorkspaceDocumentScopeHint | undefined,
  workspaceId: string
): LensScope | null {
  if (hint === "space") return { kind: "workspace", workspaceId };
  if (hint === "pod") return { kind: "pod" };
  return null;
}

/** A space's template documents by slug: `live` false = the person deleted it. */
export type TemplateDocumentsBySlug = Map<
  string,
  { id: string; live: boolean }
>;

/** Every template document of the space, deleted ones included (see IDENTITY). */
export async function templateDocumentsOfSpace(
  dbConn: any,
  workspaceId: string
): Promise<TemplateDocumentsBySlug> {
  const rows: Array<{
    id: string;
    slug: string | null;
    deletedAt: Date | null;
  }> = await dbConn
    .select({
      id: documents.id,
      slug: drizzleSql<
        string | null
      >`${documents.metadata} -> ${TEMPLATE_DOCUMENT_METADATA_KEY} ->> 'slug'`,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        drizzleSql`${documents.metadata} -> ${TEMPLATE_DOCUMENT_METADATA_KEY} ->> 'slug' IS NOT NULL`
      )
    );
  const out: TemplateDocumentsBySlug = new Map();
  for (const r of rows) {
    if (!r.slug) continue;
    const live = r.deletedAt === null;
    const seen = out.get(r.slug);
    // Two rows with one slug cannot come from this installer; if a hand-made
    // one exists, a live row wins so the sidebar still opens something.
    if (!seen || (!seen.live && live)) out.set(r.slug, { id: r.id, live });
  }
  return out;
}

export interface InstallTemplateDocumentsReport {
  /** Slugs created by this run (or that a dry run WOULD create). */
  added: string[];
  /** Slugs the space already has (live, or deleted by the person): untouched. */
  skipped: string[];
  /** Live document id per slug, after this run — what sidebar items resolve to. */
  idBySlug: Record<string, string>;
}

/**
 * Create the template documents the space does not have yet. Idempotent: a
 * second run with the same definition creates nothing (also the create door's
 * resume: a crash after some documents leaves them found by slug next time).
 */
export async function installTemplateDocuments(opts: {
  dbConn: any;
  eventRepo: EventRepository;
  workspaceId: string;
  userId: string;
  documents: readonly WorkspaceDocumentInput[] | undefined;
  /**
   * The sidebar items the caller resolves with `idBySlug` (and the Home, a
   * `kind:"document"` primary surface). With no document and no
   * `kind:"document"` item there is nothing to install or resolve, and the
   * space is not read (every template without documents).
   */
  sidebarItems?: ReadonlyArray<{ kind?: string }>;
  dryRun?: boolean;
}): Promise<InstallTemplateDocumentsReport> {
  const report: InstallTemplateDocumentsReport = {
    added: [],
    skipped: [],
    idBySlug: {},
  };
  if (
    !opts.documents?.length &&
    !opts.sidebarItems?.some((item) => item?.kind === "document")
  ) {
    return report;
  }
  const existing = await templateDocumentsOfSpace(
    opts.dbConn,
    opts.workspaceId
  );
  for (const [slug, row] of existing) {
    if (row.live) report.idBySlug[slug] = row.id;
  }
  for (const doc of opts.documents ?? []) {
    if (!doc?.slug) continue;
    if (existing.has(doc.slug)) {
      report.skipped.push(doc.slug);
      continue;
    }
    // A slug declared twice is refused before any write (`collectCrossRefErrors`);
    // a door that skipped that check still gets one document per slug.
    if (report.added.includes(doc.slug)) continue;
    report.added.push(doc.slug);
    if (opts.dryRun) continue;
    const common = {
      ownerUserId: opts.userId,
      workspaceId: opts.workspaceId,
      title: doc.title,
      content: doc.content ?? "",
      metadata: { [TEMPLATE_DOCUMENT_METADATA_KEY]: { slug: doc.slug } },
      scope: templateDocumentScope(doc.scope, opts.workspaceId),
      provenance: {
        createdByKind: "system" as const,
        createdByUserId: opts.userId,
      },
    };
    const created =
      doc.type === "html"
        ? await createHtmlPage(opts.dbConn, opts.eventRepo, {
            ...common,
            reads: doc.reads,
          })
        : await createDocumentWithContent(opts.dbConn, opts.eventRepo, {
            ...common,
            type: "markdown",
            mimeType: "text/markdown",
          });
    report.idBySlug[doc.slug] = created.id;
  }
  return report;
}

/**
 * A sidebar item with its `documentId` filled from `documentSlug`, when the
 * space has that document live. Any other item, or an unresolved one, is
 * returned as it is (the slug kept, like an unresolved `viewName`).
 */
export function resolveDocumentSidebarItem<
  T extends { kind?: string; documentSlug?: string; documentId?: string },
>(item: T, idBySlug: Readonly<Record<string, string>>): T {
  if (item.kind !== "document" || item.documentId || !item.documentSlug) {
    return item;
  }
  const id = idBySlug[item.documentSlug];
  return id ? { ...item, documentId: id } : item;
}

/**
 * A body as the record keeps it (`templateItemKey.body`): the text, and for a
 * page its declared reads, since a page is what it shows AND what it reads.
 */
export function documentBodyPrint(body: {
  type: string;
  content: string;
  reads?: unknown;
}): string {
  return templateTextPrint(
    body.type === "html"
      ? `${body.content}\n${stableStringify(body.reads ?? [])}`
      : body.content
  );
}

/** The template's body as this installer stores it (`installTemplateDocuments`). */
export function templateDocumentBody(doc: WorkspaceDocumentInput): {
  type: "markdown" | "html";
  content: string;
  reads?: unknown;
} {
  if (doc.type === "html") {
    const checked = checkHtmlPage({
      content: doc.content ?? "",
      reads: doc.reads,
    });
    return {
      type: "html",
      content: doc.content ?? "",
      // As the page door stores them: checked, `[]` when it declares none.
      reads: checked.ok ? (checked.reads ?? []) : doc.reads,
    };
  }
  // A markdown body is stored under its one title (`namedDocumentBody`).
  const { content } = namedDocumentBody({
    title: doc.title,
    type: "markdown",
    content: doc.content ?? "",
  });
  return { type: "markdown", content };
}

/** A live template document's body as it is stored now, or why it was not read. */
export type StoredTemplateBody =
  { ok: true; print: string; revision: number } | { ok: false; error: string };

/**
 * The stored bodies of these documents, by id. A body that could not be read
 * says why: it is never read as empty, which would look like a change.
 */
export async function readTemplateDocumentBodies(
  dbConn: any,
  ids: readonly string[]
): Promise<Map<string, StoredTemplateBody>> {
  const out = new Map<string, StoredTemplateBody>();
  if (ids.length === 0) return out;
  const rows: Array<{
    id: string;
    type: string;
    storageKey: string | null;
    revision: number;
    metadata: Record<string, unknown> | null;
  }> = await dbConn
    .select({
      id: documents.id,
      type: documents.type,
      storageKey: documents.storageKey,
      revision: documents.contentRevision,
      metadata: documents.metadata,
    })
    .from(documents)
    .where(inArray(documents.id, [...ids]));
  for (const row of rows) {
    if (!row.storageKey) {
      out.set(row.id, { ok: false, error: "it has no stored body" });
      continue;
    }
    try {
      const content = (await storage.downloadBuffer(row.storageKey)).toString(
        "utf-8"
      );
      out.set(row.id, {
        ok: true,
        revision: row.revision,
        print: documentBodyPrint({
          type: row.type,
          content,
          reads: row.metadata?.reads,
        }),
      });
    } catch (err) {
      out.set(row.id, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out;
}

/**
 * Write the template's body over a template document nobody changed: through
 * the content door, as the pod (`system`), compare-and-set on the revision
 * the caller read (a person's save in between is a conflict, and wins). The
 * door keeps the former body as a version under its author: restoring it is
 * an ordinary write. A page takes the reads the template declares now.
 */
export async function writeTemplateDocumentBody(opts: {
  dbConn: any;
  eventRepo: EventRepository;
  documentId: string;
  baseRevision: number;
  userId: string;
  doc: WorkspaceDocumentInput;
}): Promise<void> {
  const body = templateDocumentBody(opts.doc);
  const writer = { authorKind: "system" as const, authorId: opts.userId };
  const checkpoint = { message: "Updated by its template" };
  const claimed = await opts.dbConn.transaction(async (tx: any) =>
    body.type === "html"
      ? updateHtmlPage(tx, {
          documentId: opts.documentId,
          baseRevision: opts.baseRevision,
          writer,
          content: body.content,
          reads: opts.doc.reads,
          checkpoint,
        })
      : claimDocumentRevision(tx, opts.documentId, opts.baseRevision, writer, {
          content: body.content,
          structure: null,
          checkpoint,
        })
  );
  // The fact open pages and the document workers hear, as any edit's.
  await new DocumentRepository(opts.dbConn, opts.eventRepo).update(
    opts.documentId,
    {},
    claimed.ownerUserId
  );
}
