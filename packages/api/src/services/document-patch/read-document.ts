/**
 * The agent-facing READ of a document — what an agent needs to make a guarded
 * edit through `applyDocumentPatch`:
 *   - `revision` — pass it back as `baseRevision`;
 *   - `sections[]` — each top-level section's id, owner and heading, so an agent
 *     can `upsert_section` its own and knows which ones are a person's;
 *   - `diagnostics[]` — what will not render (the stored stamp when it describes
 *     this revision, else checked now); `null` + `diagnosticsError` when the
 *     check could not run;
 *   - `format` — `raw` (the stored markdown) or `readable` (every embed replaced
 *     by its markdown fallback: what relay, exports and other agents read; an
 *     HTML page's visible text).
 */

import { WIDGET_BY_KEY, fallbackFor } from "@synap-core/types/renderables";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import {
  parseSections,
  sectionOwner,
  type SectionOwner,
} from "../session-document/sections.js";
import { readableMarkdown as coreReadableMarkdown } from "@synap-core/markdown-core/readable";
import type { Embed } from "@synap-core/markdown-core/embeds";
import type { LensScope } from "@synap-core/types/lens";
import { isTextMediaType } from "@synap/database";
import {
  diagnoseForDocument,
  readStoredDiagnostics,
  storedRunTimeDiagnostics,
  type DiagnosticsOutcome,
} from "./apply-document-patch.js";
import { htmlReadableText } from "./html-blocks.js";
import {
  servedRevision,
  type DocumentAtResolution,
} from "./document-at.js";

export const DOCUMENT_READ_FORMATS = ["raw", "readable"] as const;

/**
 * The longest document a read parses as markdown, in characters. The largest
 * markdown document on the founder's pod was 175 KB (3 Nov 2026).
 */
export const MARKDOWN_READ_MAX_CHARS = 1_000_000;

/**
 * Whether a read may parse this document as markdown (its diagnostics, its
 * readable form, its sections): a `markdown` or `text` document whose type is
 * text (or unset), up to {@link MARKDOWN_READ_MAX_CHARS}. A stored file (a
 * video, an audio, an image, a PDF) and anything longer are never parsed: the
 * parse runs on the request thread, and on 3 Nov 2026 reading a 126 MB video
 * parsed its bytes as markdown for 60-110 s per read, so the pod answered
 * nothing else and its health check restarted it.
 */
export function readsAsMarkdown(
  doc: { type: string; mimeType?: string | null },
  content: string
): boolean {
  if (content.length > MARKDOWN_READ_MAX_CHARS) return false;
  if (doc.type !== "markdown" && doc.type !== "text") return false;
  const mime = doc.mimeType?.trim().toLowerCase() ?? "";
  return mime === "" || mime.startsWith("text/");
}

/**
 * Why a read left a document's content out: its stored bytes are not text.
 * Never an empty document: `content` is "" and this says it was left out.
 */
export const CONTENT_OMITTED_BINARY = "binary" as const;

/**
 * Whether a content read leaves this document's stored bytes in storage,
 * decided from the ROW before any download: a stored body whose media type
 * is not text (`isTextMediaType`: a video, an audio, an image, a zip, a
 * font), or a `file` with no media type. On 3 Nov 2026 every read of a stored
 * video (46-126 MB) downloaded it whole and decoded it as UTF-8.
 *
 * PDF and DOCX are still read (base64): the IS `get_document` tool extracts
 * their text from that body, and it is their only text door. An external
 * reference (no `storageKey`) and an inline body are never downloaded here.
 * The bytes stay reachable through the file door (`fileUrlPath`).
 */
export function readOmitsStoredBody(doc: {
  type: string;
  mimeType?: string | null;
  storageKey?: string | null;
}): boolean {
  if (!doc.storageKey) return false;
  if (doc.type === "pdf" || doc.type === "docx") return false;
  const mime = doc.mimeType?.trim().toLowerCase() ?? "";
  // A `file` is what an upload of a non-text type becomes, so a `file` with
  // no stated type is bytes too; any other type with none is a text body.
  if (mime === "") return doc.type === "file";
  return !isTextMediaType(mime);
}

/**
 * Whether a read may check this document as a stored HTML page (`documents.type
 * = "html"`), up to the same {@link MARKDOWN_READ_MAX_CHARS}. A page is never
 * parsed as markdown: its checks are the frame's (`diagnoseHtmlPage`: its
 * markup's network loads, and its size), so the author reads why a page whose
 * code is on a CDN does not run. A stored file holding HTML (`type = "file"`) is
 * a file, not a page.
 */
export function readsAsPage(
  doc: { type: string; mimeType?: string | null },
  content: string
): boolean {
  return doc.type === "html" && content.length <= MARKDOWN_READ_MAX_CHARS;
}

/** The diagnostics of a document a read does not parse: not checked, and why. */
export function unparsedDiagnostics(
  doc: { type: string; mimeType?: string | null },
  content: string
): DiagnosticsOutcome {
  return {
    items: null,
    error:
      content.length > MARKDOWN_READ_MAX_CHARS
        ? `Not checked: the document is longer than ${MARKDOWN_READ_MAX_CHARS} characters.`
        : `Not checked: a ${doc.mimeType?.trim() || doc.type} document is not markdown.`,
  };
}
export type DocumentReadFormat = (typeof DOCUMENT_READ_FORMATS)[number];

export interface DocumentSectionSummary {
  id: string;
  owner: SectionOwner;
  title: string | null;
  author: string | null;
}

/** Every top-level section, in order. A document with no sections has none. */
export function listDocumentSections(
  markdown: string
): DocumentSectionSummary[] {
  const lines = markdown.split("\n");
  return parseSections(markdown).sections.map((s) => {
    const heading = lines
      .slice(s.startLine + 1, s.endLine)
      .find((l) => /^#{1,6}\s/.test(l));
    return {
      id: s.id,
      owner: sectionOwner(s),
      title: heading ? heading.replace(/^#{1,6}\s+/, "").trim() : null,
      author: s.attributes.author ?? null,
    };
  });
}

/**
 * How the pod names an embed that carries no authored fallback in the readable
 * form: the catalog's fallback template for a cell, else the embed's noun. The
 * walk itself is markdown-core's `readableMarkdown` (the one rule).
 */
export function readableEmbedLabel(embed: Embed): string {
  const key = embed.ref.cellKey ?? embed.ref["data-cell-key"];
  const def = key ? WIDGET_BY_KEY[key] : undefined;
  return def ? fallbackFor(def, embed.props) : resolveObjectNoun(embed.kind);
}

/** The pod's readable form of a stored document (agent read + user export). */
export function readableMarkdown(markdown: string): string {
  return coreReadableMarkdown(markdown, readableEmbedLabel);
}

/**
 * Diagnostics for the document at `revision`: the stored stamp if current
 * (this revision, this checker), else checked now as the reader, keeping a
 * stale same-revision stamp's run-time items, which no re-check can derive.
 * Nothing is stored here: re-stamping is the owner's (the reactor's).
 */
export async function currentDiagnostics(args: {
  documentId: string;
  workspaceId: string | null;
  /** `documents.type`: an `html` page is checked as a page, never from a stamp. */
  type?: string | null;
  metadata: unknown;
  revision: number;
  content: string;
  readerUserId: string;
}): Promise<DiagnosticsOutcome> {
  // A page's check is pure and cheap, and no stamp was ever judged as a page
  // (the reactor stamps markdown only), so it is always checked now.
  if (args.type === "html") {
    return diagnoseForDocument(
      args.content,
      { id: args.documentId, workspaceId: args.workspaceId, type: "html" },
      args.readerUserId
    );
  }
  const stored = readStoredDiagnostics(args.metadata, args.revision);
  if (stored) return { items: stored };
  const checked = await diagnoseForDocument(
    args.content,
    { id: args.documentId, workspaceId: args.workspaceId },
    args.readerUserId
  );
  if (!checked.items) return checked;
  return {
    items: [
      ...checked.items,
      ...storedRunTimeDiagnostics(args.metadata, args.revision),
    ],
  };
}

/** The stored row fields the agent projection reads. */
export interface AgentDocumentRow {
  id: string;
  title: string;
  type: string;
  /** The stored file's media type, when it is one (`readsAsMarkdown`). */
  mimeType?: string | null;
  language: string | null;
  workspaceId: string | null;
  contentRevision: number;
  currentVersion: number;
  /** The living document's `LensScope` (0387), or null. */
  scope: LensScope | null;
  /** The automation bound to refresh it (0387, D4), or null. */
  refreshAutomationId: string | null;
  updatedAt: Date | string;
  createdAt: Date | string;
}

/**
 * THE agent-facing document projection (hub `getDocument` → MCP
 * `synap_get_document`, REST GET, IS `get_document`). It used to project away
 * the version and the workspace, so no agent could make a guarded edit; every
 * field an edit needs is here, and the test pins that it arrives.
 */
export function projectAgentDocument(
  doc: AgentDocumentRow,
  raw: string,
  format: DocumentReadFormat,
  diagnostics: DiagnosticsOutcome,
  /**
   * Set when the read left the stored bytes out (`readOmitsStoredBody`):
   * the projection says so and names the file door, `null` when the caller
   * can reach no file entity holding it.
   */
  omitted?: { fileUrlPath: string | null }
) {
  const parsed = readsAsMarkdown(doc, raw);
  return {
    id: doc.id,
    title: doc.title,
    type: doc.type,
    language: doc.language,
    workspaceId: doc.workspaceId,
    scope: doc.scope ?? null,
    refreshAutomationId: doc.refreshAutomationId ?? null,
    format,
    // A file or an oversized document is never parsed (`readsAsMarkdown`):
    // its content comes back as stored, with no sections. An HTML page reads
    // as the text it shows, within the same size bound.
    content:
      format !== "readable"
        ? raw
        : parsed
          ? readableMarkdown(raw)
          : doc.type === "html" && raw.length <= MARKDOWN_READ_MAX_CHARS
            ? htmlReadableText(raw)
            : raw,
    revision: doc.contentRevision,
    version: doc.currentVersion,
    sections: parsed ? listDocumentSections(raw) : [],
    diagnostics: diagnostics.items,
    ...(diagnostics.error ? { diagnosticsError: diagnostics.error } : {}),
    ...(omitted
      ? {
          contentOmitted: CONTENT_OMITTED_BINARY,
          fileUrlPath: omitted.fileUrlPath,
        }
      : {}),
    updatedAt: doc.updatedAt,
    createdAt: doc.createdAt,
  };
}

/**
 * The agent projection of a read AT a state (`at`, `read-document-at.ts`):
 * {@link projectAgentDocument}'s answer plus which ref resolved (`at`), the
 * version row served (`versionId`) and `isLatest`. A read of anything but
 * `latest` carries NO `revision` ({@link servedRevision}): an agent cannot
 * pass a past state's revision back as `baseRevision` and write it over newer
 * work.
 */
export function projectAgentDocumentAt(
  doc: AgentDocumentRow,
  raw: string,
  format: DocumentReadFormat,
  diagnostics: DiagnosticsOutcome,
  omitted: { fileUrlPath: string | null } | undefined,
  at: DocumentAtResolution
) {
  const { revision, version, ...rest } = projectAgentDocument(
    doc,
    raw,
    format,
    diagnostics,
    omitted
  );
  return {
    ...rest,
    ...servedRevision(at, revision),
    // A past state names its own version row; `latest` keeps the document's.
    version: at.isLatest ? version : at.version,
    versionId: at.versionId,
    isLatest: at.isLatest,
    at,
  };
}
