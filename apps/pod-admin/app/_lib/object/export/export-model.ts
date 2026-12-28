/**
 * The Download section of a document's Share popover, as state (no React, no
 * reads): which items it offers, which are off and WHY (an item is never off
 * without its reason), and what a pod PDF's answer shows.
 * `download-section.tsx` draws it inside `../share/share-menu.tsx`.
 *
 *   PDF        ONE item (founder, 11 Dec 2026): runs `pdf.from_document` on
 *              the pod when the pod makes PDFs and the person may keep the
 *              file with the document (a PDF kept with it, not a download);
 *              otherwise it opens the print view, where the browser can save
 *              a PDF, and its description says why (off, down, a reader who
 *              may not add to the space, a check that failed). Off while the
 *              pod is still being asked or a PDF is being made.
 *   Markdown   the document's readable Markdown (`documents.get`, format
 *              `readable`: every embed as its fallback), saved as a `.md`
 *              file named from the title; a text document only.
 *   Print      opens the print view (`printHref`); needs nothing on the pod.
 *
 * A text document only: for any other body (a web page runs in a sandboxed
 * frame, which cannot print; a stored file has no text) no item applies, so
 * none is offered and one line says why (`unavailable`), never three
 * disabled items. The same line while the document is read or when that
 * read failed.
 */
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import type { ExportCopyKey } from "./copy";

type Out = inferRouterOutputs<AppRouter>["documents"];

/** The answer of `documents.exportPdf`, as the server types it. */
export type PdfExportAnswer = Out["exportPdf"];

/** The PDF verbs' refusal codes, as the server types its answer. */
export type PdfRefusalCode = NonNullable<
  Extract<PdfExportAnswer, { status: "failed" }>["code"]
>;

/**
 * Would the PDF be kept for this person (`documents.exportStatus`)?
 * `read_only`: they read the document but may not add to the space it is
 * kept in; `unread`: that read failed. Undefined until read.
 */
export type PdfKeepRead = Out["exportStatus"]["keep"] | undefined;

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

export type DownloadItemKey = "pdf" | "markdown" | "print";

export interface DownloadItem {
  key: DownloadItemKey;
  label: ExportCopyKey;
  /** What it does, or why it is off or goes another way: always one. */
  description: ExportCopyKey;
  disabled: boolean;
}

export interface DownloadState {
  /** Empty while `unavailable` says why no copy can be made. */
  items: DownloadItem[];
  /** Why no copy of this document can be made here; null when one can. */
  unavailable: ExportCopyKey | null;
  /** Where choosing PDF goes: the pod's PDF, or the print view. */
  pdfRoute: "pod" | "print";
  running: boolean;
}

/** What a document's body is, for a copy: text, a web page, or neither. */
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

/** Why no copy of the document itself can be made, or null when it can. */
function bodyReason(doc: ExportDocumentRead): ExportCopyKey | null {
  if (doc.state === "loading") return "export.loading";
  if (doc.state === "failed") return "export.unread";
  const body = exportableBody(doc);
  if (body === "page") return "export.page";
  if (body === "other") return "export.notText";
  return null;
}

/** Why the pod does not make this PDF: the browser saves it instead. */
const ENGINE_REASON: Readonly<
  Record<Exclude<PdfEngineRead, "ok" | "checking">, ExportCopyKey>
> = {
  off: "download.pdf.off",
  down: "download.pdf.down",
  unread: "download.pdf.unchecked",
};

/** What only a text document offers beside the PDF. */
const TEXT_ITEMS: DownloadItem[] = [
  {
    key: "markdown",
    label: "download.markdown",
    description: "download.markdown.desc",
    disabled: false,
  },
  {
    key: "print",
    label: "download.print",
    description: "download.print.desc",
    disabled: false,
  },
];

/** Why a made page has no PDF here: a frame cannot print it instead. */
export function madePageReason(
  engine: PdfEngineRead,
  keep: PdfKeepRead
): ExportCopyKey | null {
  if (keep === "read_only") return "download.page.readOnly";
  if (engine === "off") return "download.page.off";
  return engine === "down" || engine === "unread" || keep === "unread"
    ? "download.page.down"
    : null;
}

export function downloadState(input: {
  document: ExportDocumentRead;
  /** A page made from a document: the pod's PDF is the one copy it offers. */
  madePage?: boolean;
  engine: PdfEngineRead;
  running: boolean;
  /** Absent until read (the engine's own state says "checking" meanwhile). */
  keep?: PdfKeepRead;
}): DownloadState {
  const page =
    input.madePage === true && exportableBody(input.document) === "page";
  const body = page
    ? madePageReason(input.engine, input.keep)
    : bodyReason(input.document);
  // The browser instead of the pod, and why: a reader who may not add to the
  // space first (true whatever the engine says), then the engine, then a
  // keep check that failed.
  const pdfPrint: ExportCopyKey | null =
    input.keep === "read_only"
      ? "download.pdf.readOnly"
      : input.engine !== "ok" && input.engine !== "checking"
        ? ENGINE_REASON[input.engine]
        : input.keep === "unread"
          ? "download.pdf.keepUnchecked"
          : null;
  // Off: a PDF being made, or the pod not yet asked (a press now would pick
  // a way out before the answer).
  const pdfOff: ExportCopyKey | null = input.running
    ? "download.pdf.running"
    : input.engine === "checking" && !pdfPrint
      ? "download.pdf.checking"
      : null;
  const pdfRoute = pdfPrint ? "print" : "pod";
  if (body) {
    return { running: input.running, pdfRoute, unavailable: body, items: [] };
  }
  return {
    running: input.running,
    pdfRoute,
    unavailable: null,
    items: [
      {
        key: "pdf",
        label: "download.pdf",
        description:
          pdfOff ??
          pdfPrint ??
          (page ? "download.page.pod" : "download.pdf.pod"),
        disabled: pdfOff !== null,
      },
      ...(page ? [] : TEXT_ITEMS),
    ],
  };
}

/**
 * Windows refuses these as a file's name, whatever follows the first dot
 * (`CON.txt` and `con.notes.md` are the device too).
 */
const RESERVED_FILE_STEM = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * A downloaded file's name from the document's title: no character a file
 * system refuses (`/ \ : * ? " < > |`, control characters), no leading dot
 * (a hidden file), no trailing dot or space (Windows drops them), at most 100
 * characters (code points: an emoji or an accent is never cut in half), never
 * a name Windows reserves; `fallback` when nothing is left.
 */
export function copyFileName(
  title: string | null | undefined,
  extension: string,
  fallback: string
): string {
  const clean = (s: string) => {
    const base = s
      .normalize("NFC")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[. ]+/, "");
    const cut = Array.from(base)
      .slice(0, 100)
      .join("")
      .replace(/(?<![. ])[. ]+$/, "")
      .trim();
    const stem = cut.split(".")[0] ?? "";
    // The device name is the stem: change the stem, not the end.
    return RESERVED_FILE_STEM.test(stem.trim())
      ? `${stem.trim()} (1)${cut.slice(stem.length)}`
      : cut;
  };
  return `${clean(title ?? "") || clean(fallback) || "document"}.${extension}`;
}

/** The print view of a document: its reader with the print stylesheet. */
export function printHref(documentId: string): string {
  return `/open/document/${encodeURIComponent(documentId)}?print=1`;
}

/** What the page shows after the pod's PDF: a mark that opens, or a failure's words. */
export type PdfExportReceipt =
  | { kind: "ready"; fileEntityId: string; title: string }
  | { kind: "sent"; proposalId: string | null }
  | { kind: "failed"; words: ExportCopyKey; detail: string };

/**
 * The words for each refusal code: a complete table (a code the server adds
 * stops the typecheck here). A code with no words of its own (the engine
 * refused the text, a result too large, or a stored file's codes, which a
 * document's export does not meet) says the generic words; the server's
 * sentence rides as the detail.
 */
const FAILURE_WORDS: Readonly<Record<PdfRefusalCode, ExportCopyKey>> = {
  PDF_ENGINE_OFF: "export.failed.engineOff",
  PDF_ENGINE_DOWN: "export.failed.engineDown",
  PDF_ENGINE_TIMEOUT: "export.failed.timeout",
  PDF_RESULT_NOT_KEPT: "export.failed.notKept",
  DOCUMENT_NOT_READABLE: "export.failed.notReadable",
  NOT_A_TEXT_DOCUMENT: "export.failed.notText",
  PDF_ENGINE_REFUSED: "export.failed.other",
  PDF_ENGINE_BAD_OUTPUT: "export.failed.other",
  RESULT_TOO_LARGE: "export.failed.other",
  FILE_NOT_FOUND: "export.failed.other",
  FILE_NOT_READABLE: "export.failed.other",
  FILE_NO_BYTES: "export.failed.other",
  FILE_TOO_LARGE: "export.failed.other",
  STORAGE_UNREADABLE: "export.failed.other",
  NOT_A_PDF: "export.failed.other",
  UNSUPPORTED_TYPE: "export.failed.other",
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
        words: answer.code ? FAILURE_WORDS[answer.code] : "export.failed.other",
        detail: answer.detail,
      };
  }
}
