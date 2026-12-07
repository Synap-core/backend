/**
 * A document's Export menu, as state (no React, no reads): which items it
 * offers, which are off and WHY (an item is never disabled without its
 * reason), and what a "PDF on the pod" answer shows. `export-menu.tsx`
 * draws it; the later Share popover (L3) reuses the same menu.
 *
 *   PDF on the pod        runs `pdf.from_document` on the pod's engine; off
 *                         while the engine is off, down, or not yet checked,
 *                         or while one runs; a text document only
 *   Print or save as PDF  opens the print view (`printHref`); needs nothing
 *                         on the pod; a text document only (a web page runs
 *                         in a sandboxed frame, which cannot print)
 */
import type { ExportCopyKey } from "./copy";

/** The pod's PDF engine as the page read it (`documents.exportStatus`). */
export type PdfEngineRead = "off" | "ok" | "down" | "checking" | "unread";

/** The document as the page read it (`documents.get`). */
export type ExportDocumentRead =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "read";
      type: string;
      mimeType?: string | null;
      /** `documents.get` left a binary body in storage (`contentOmitted`). */
      omitted?: boolean;
    };

export type ExportItemKey = "pod" | "print";

export interface ExportItem {
  key: ExportItemKey;
  label: ExportCopyKey;
  /** What it does, or why it is off: always one of the two. */
  description: ExportCopyKey;
  disabled: boolean;
}

export interface ExportMenuState {
  items: ExportItem[];
  running: boolean;
}

/** What a document's body is, for export: text, a web page, or neither. */
export function exportableBody(
  doc: ExportDocumentRead
): "text" | "page" | "other" | null {
  if (doc.state !== "read") return null;
  if (doc.type === "html") return "page";
  if (doc.omitted) return "other";
  if (doc.type !== "markdown" && doc.type !== "text") return "other";
  const mime = doc.mimeType?.trim().toLowerCase() ?? "";
  return mime === "" || mime.startsWith("text/") ? "text" : "other";
}

/** Why the document itself cannot be exported, or null when it can. */
function bodyReason(doc: ExportDocumentRead): ExportCopyKey | null {
  if (doc.state === "loading") return "export.loading";
  if (doc.state === "failed") return "export.unread";
  const body = exportableBody(doc);
  if (body === "page") return "export.page";
  if (body === "other") return "export.notText";
  return null;
}

const ENGINE_REASON: Record<Exclude<PdfEngineRead, "ok">, ExportCopyKey> = {
  off: "export.pod.off",
  down: "export.pod.down",
  checking: "export.pod.checking",
  unread: "export.pod.unchecked",
};

export function exportMenuState(input: {
  document: ExportDocumentRead;
  engine: PdfEngineRead;
  running: boolean;
}): ExportMenuState {
  const body = bodyReason(input.document);
  const podReason: ExportCopyKey | null =
    body ??
    (input.running
      ? "export.pod.running"
      : input.engine === "ok" || input.engine !== "ok"
        ? null
        : ENGINE_REASON[input.engine]);
  return {
    running: input.running,
    items: [
      {
        key: "pod",
        label: "export.pod",
        description: podReason ?? "export.pod.desc",
        disabled: podReason !== null,
      },
      {
        key: "print",
        label: "export.print",
        description: body ?? "export.print.desc",
        disabled: body !== null,
      },
    ],
  };
}

/** The print view of a document: its reader with the print stylesheet. */
export function printHref(documentId: string): string {
  return `/open/document/${encodeURIComponent(documentId)}?print=1`;
}

/** The answer of `documents.exportPdf`, as the page receives it. */
export type PdfExportAnswer =
  | { status: "created"; fileEntityId: string; title: string }
  | { status: "proposed"; proposalId: string | null; reviewUrl: string | null }
  | { status: "failed"; code: string | null; detail: string };

/** What the page shows after "PDF on the pod": a mark that opens, or a failure's words. */
export type PdfExportReceipt =
  | { kind: "ready"; fileEntityId: string; title: string }
  | { kind: "sent"; proposalId: string | null }
  | { kind: "failed"; words: ExportCopyKey; detail: string };

const FAILURE_WORDS: Readonly<Record<string, ExportCopyKey>> = {
  PDF_ENGINE_OFF: "export.failed.engineOff",
  PDF_ENGINE_DOWN: "export.failed.engineDown",
  PDF_ENGINE_TIMEOUT: "export.failed.timeout",
  DOCUMENT_NOT_READABLE: "export.failed.notReadable",
  NOT_A_TEXT_DOCUMENT: "export.failed.notText",
};

export function pdfExportReceipt(answer: PdfExportAnswer): PdfExportReceipt {
  switch (answer.status) {
    case "created":
      return {
        kind: "ready",
        fileEntityId: answer.fileEntityId,
        title: answer.title,
      };
    case "proposed":
      return { kind: "sent", proposalId: answer.proposalId };
    case "failed":
      return {
        kind: "failed",
        words:
          (answer.code && FAILURE_WORDS[answer.code]) || "export.failed.other",
        detail: answer.detail,
      };
  }
}
