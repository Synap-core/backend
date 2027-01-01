/**
 * A `documents.get` answer (`raw`, or `readable`) → what the console draws.
 *
 * The read is ALWAYS the viewer's own floor. A document the viewer cannot
 * read (NOT_FOUND, FORBIDDEN) is `hidden`: the page keeps its title card and
 * shows no content — never a fallback to an admin door, which would show a
 * pod admin what the pod itself would not.
 */

import {
  CELL_FRAME_MAX_BYTES,
  htmlByteLength,
} from "@synap-core/types/cell-bridge";
import { EMBED_DIRECTIVES } from "@synap-core/markdown-core/embeds";
import { scanContainers } from "@synap-core/markdown-core/scan";
import type { TrpcErrorLike } from "../load-failure";
import {
  contentHref,
  prepareContent,
  type ContentFormat,
  type PreparedContent,
} from "./markdown-model";

/** The slice of the `documents.get` answer this reads. */
export interface DocumentReadAnswer {
  document: {
    /** The document's id: what a running page is anchored to (its context, its brand). */
    id?: string | null;
    type?: string | null;
    storageKey?: string | null;
    storageUrl?: string | null;
    /** The stored file's type (`documents.mime_type`). */
    mimeType?: string | null;
    /** The space it lives in: the lens a running page reads through. */
    workspaceId?: string | null;
    /** A living document's stored `LensScope` (0387): what its cells read through. */
    scope?: unknown;
    /** The automation bound to refresh its AI sections (0387). */
    refreshAutomationId?: string | null;
  };
  content: string;
  /**
   * `binary`: the pod left the stored bytes out because they are not text
   * (`content` is "" by omission, never an empty document).
   */
  contentOmitted?: "binary";
}

/**
 * The embeds that make a page live. A `synap-ask` is not one: its card is live
 * and answerable right here, so it never sends the page to the app.
 */
const REFERENCE_EMBEDS: ReadonlySet<string> = new Set(
  (EMBED_DIRECTIVES as readonly string[]).filter((name) => name !== "synap-ask")
);

/**
 * A LIVING document: a page whose parts move without anyone editing it — it
 * embeds a live object (a cell, a view, a record: markdown-core's
 * `EMBED_DIRECTIVES`), reads through a stored scope, or is rewritten by a
 * bound refresher (0387). Where no renderer bundle draws those parts live,
 * the console draws a copy of them (a snapshot, a door) (Generative UI plan
 * 9ad4b2fc, founder Q8, 3 Nov 2026). A plain note, a file or a stored HTML
 * page (which RUNS here) is not living: it reads in place, as before.
 */
export function isLivingDocument(answer: DocumentReadAnswer): boolean {
  const { document, content } = answer;
  if (documentFormat(document.type, document.mimeType) !== "markdown") {
    return false;
  }
  if (document.scope != null || document.refreshAutomationId) return true;
  return scanContainers(content).containers.some((c) =>
    REFERENCE_EMBEDS.has(c.name)
  );
}

export type DocumentContent =
  /** Not visible to this viewer, or gone. */
  | { kind: "hidden" }
  /** Needs a sign-in; the page sends the reader there. */
  | { kind: "signin" }
  /**
   * A pdf, a docx, or an uploaded file whose bytes are not text (an image):
   * no readable form. `mimeType` lets a page draw an image through the media
   * door (`documentFileMedia`).
   */
  | { kind: "file"; mimeType?: string | null }
  /** A reference to an address outside the pod. */
  | { kind: "link"; href: string | null; label: string }
  | { kind: "empty" }
  | {
      kind: "content";
      prepared: PreparedContent;
      /** The document it is the body of (its images are read for it). */
      documentId?: string | null;
    }
  /**
   * A stored HTML page: run in the isolated frame (`html-frame`), with its
   * escaped source one toggle away. `tooLarge` past the 2 MB the console
   * runs (`CELL_FRAME_MAX_BYTES`): source only, and the page says why.
   */
  | {
      kind: "page";
      html: string;
      bytes: number;
      tooLarge: boolean;
      /** The page's space — the lens its reads are stamped with. */
      workspaceId: string | null;
      /** The document it is: the page's anchor (its context and brand). */
      documentId: string | null;
      source: PreparedContent;
    }
  | { kind: "error" };

/** A stored type whose bytes read as text (markdown, CSV, JSON, code). */
function isTextMime(mime: string): boolean {
  const type = mime.split(";")[0]!.trim().toLowerCase();
  return (
    type.startsWith("text/") ||
    /^application\/(json|markdown|xml|yaml|x-yaml|javascript|x-sh)$/.test(
      type
    ) ||
    /\+(json|xml)$/.test(type)
  );
}

/**
 * How a document type's body is drawn, or null for a file with no text form.
 * An uploaded `file` whose stored type is not text (a PNG, a zip) is never
 * decoded and drawn as markdown: the pod hands its bytes back as UTF-8.
 */
export function documentFormat(
  type: string | null | undefined,
  mimeType?: string | null
): ContentFormat | null {
  if (type === "file" && mimeType && !isTextMime(mimeType)) return null;
  switch (type) {
    case "pdf":
    case "docx":
      return null;
    case "text":
      return "text";
    case "code":
      return "code";
    // Its SOURCE form. A document page runs it instead, in the isolated
    // frame (`documentContent` → `page`): never inlined into the console's
    // own DOM, which has no sanitizer.
    case "html":
      return "source";
    default:
      return "markdown";
  }
}

/**
 * An HTML page's media type. A stored page is content that RUNS (in the
 * isolated frame, `html-frame`), never a file to download, whatever door
 * stored it: a `document` of type `html`, or an uploaded `file` whose type is
 * `text/html` (an agent's HTML view kept as a file).
 */
export function isHtmlPageMime(mime: string | null | undefined): boolean {
  return /^(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i.test(
    mime?.trim() ?? ""
  );
}

export function documentContent(
  error: TrpcErrorLike,
  answer: DocumentReadAnswer | undefined
): DocumentContent {
  if (error) {
    switch (error.data?.code) {
      case "NOT_FOUND":
      case "FORBIDDEN":
        return { kind: "hidden" };
      case "UNAUTHORIZED":
        return { kind: "signin" };
      // The readable door refuses a binary body.
      case "BAD_REQUEST":
        return { kind: "file" };
      default:
        return { kind: "error" };
    }
  }
  if (!answer) return { kind: "error" };
  const { document, content } = answer;
  const format = documentFormat(document.type, document.mimeType);
  if (format === null || answer.contentOmitted)
    return { kind: "file", mimeType: document.mimeType ?? null };
  if (!document.storageKey && document.storageUrl) {
    const target = contentHref(content);
    return {
      kind: "link",
      href: target.kind === "external" ? target.href : null,
      label: content.trim(),
    };
  }
  if (!content.trim()) return { kind: "empty" };
  if (
    document.type === "html" ||
    (document.type === "file" && isHtmlPageMime(document.mimeType))
  ) {
    const bytes = htmlByteLength(content);
    return {
      kind: "page",
      html: content,
      bytes,
      tooLarge: bytes > CELL_FRAME_MAX_BYTES,
      workspaceId: document.workspaceId ?? null,
      documentId: document.id ?? null,
      source: prepareContent(content, format),
    };
  }
  return {
    kind: "content",
    prepared: prepareContent(content, format),
    documentId: document.id ?? null,
  };
}
