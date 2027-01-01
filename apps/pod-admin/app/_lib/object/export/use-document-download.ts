"use client";

/**
 * Share › Download, as state: a document's PDF, Markdown and Print (founder,
 * 11 Dec 2026), drawn by `../share/download-step.tsx` and Share's list.
 *
 *   PDF             ONE item. The pod's PDF (`documents.exportPdf` →
 *                   `pdf.from_document`: a governed file kept WITH the
 *                   document, readable by whoever reads it; nothing lands on
 *                   this computer, and its line says so) when the pod makes
 *                   PDFs and this person may keep it there
 *                   (`documents.exportStatus` for this document, read when
 *                   Share opens); else the print view, where the browser can
 *                   save a PDF, and its line says why. While it runs the Share
 *                   button says so; the answer is a toast ("PDF ready: …",
 *                   "Sent for review"; a failure in words), seen and heard
 *                   whether Share is open or not, and a mark on its row that
 *                   opens the file or the review.
 *   Markdown (.md)  the readable Markdown of the document (`documents.get`,
 *                   format `readable`: the same rule as the agent read, every
 *                   embed as its fallback), read fresh at the press (the live
 *                   editor may have changed it since), saved as a file on
 *                   this computer with a name made from the title. A body the
 *                   pod will not make readable (too large) is saved as its
 *                   stored Markdown. Nothing is written.
 *   Print           the print view (`printHref`), in a new tab. Nothing is
 *                   written.
 *
 * A web page offers the pod's PDF alone. A body that is not text (a stored
 * file) offers no item, and one line says why, as while the document is read
 * or when that read failed. State shaping lives in `export-model.ts`.
 *
 * Held ONCE per page, outside every popover (`WithShare`): a popover that
 * closes unmounts its content, never the run. A reload forgets the mark (the
 * PDF itself is on the pod, linked to the document).
 */

import { useState } from "react";
import { addToast } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import type { PageSettings } from "../content/made-page";
import { exportT } from "./copy";
import {
  copyFileName,
  downloadState,
  pdfExportReceipt,
  printHref,
  type DownloadItemKey,
  type DownloadState,
  type ExportDocumentRead,
  type PdfEngineRead,
  type PdfExportReceipt,
} from "./export-model";
import { personError } from "../../person-error";

/** What a run came to, in the words its toast says; a failure has its own. */
export function downloadOutcomeWords(
  t: ReturnType<typeof exportT>,
  out: PdfExportReceipt
): string {
  switch (out.kind) {
    case "ready":
      return t("export.done.live", { title: out.title });
    case "sent":
      return t("export.sent");
    case "failed":
      return t(out.words);
  }
}

/** The document as a copy needs it: the same read as its page (cached). */
function useCopyDocument(documentId: string): ExportDocumentRead {
  const query = trpc.documents.get.useQuery(
    { documentId, format: "raw" },
    { retry: false }
  );
  if (query.isLoading) return { state: "loading" };
  if (query.error || !query.data) return { state: "failed" };
  const data = query.data as {
    document: { type: string; mimeType?: string | null };
    contentOmitted?: string;
  };
  return {
    state: "read",
    type: data.document.type,
    mimeType: data.document.mimeType ?? null,
    omitted: Boolean(data.contentOmitted),
  };
}

/** Save text as a file on this computer (a Blob, never a pod write). */
export function saveTextFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Long after the click handed the bytes to the browser (a revoke in the
  // same tick has cancelled downloads in some browsers).
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The reads, the runs and what they came to. */
export interface DocumentDownload {
  state: DownloadState;
  receipt: PdfExportReceipt | null;
  /** Share opened: the pod is asked whether it makes the PDF. */
  onOpen: () => void;
  onAction: (key: DownloadItemKey) => void;
  /** Make the pod's PDF, a page's on the paper chosen for it. */
  makePdf: (paper?: PageSettings) => void;
}

/**
 * The state for `documentId`. Hold it ONCE per page,
 * outside every popover (`WithShare`): its run and its mark outlive a
 * popover that closes.
 */
export function useDocumentDownload(
  documentId: string,
  { webPage = false }: { webPage?: boolean } = {}
): DocumentDownload {
  const t = exportT();
  const utils = trpc.useUtils();
  const doc = useCopyDocument(documentId);
  // The engine is asked only once the popover opens (a probe per page view
  // would cost every reader a round trip to the engine).
  const [opened, setOpened] = useState(false);
  const status = trpc.documents.exportStatus.useQuery(
    { documentId },
    { enabled: opened, retry: false, staleTime: 60_000 }
  );
  const engine: PdfEngineRead = status.error
    ? "unread"
    : status.data
      ? status.data.pdfEngine
      : "checking";
  const exportPdf = trpc.documents.exportPdf.useMutation();
  // Kept with the document it is of (`usePublicCopy`, the same reason).
  const [made, setMade] = useState<{
    documentId: string;
    receipt: PdfExportReceipt;
  } | null>(null);
  const receipt = made?.documentId === documentId ? made.receipt : null;
  const state = downloadState({
    document: doc,
    webPage,
    engine,
    running: exportPdf.isPending,
    keep: status.data?.keep,
  });

  const runPod = async (paper?: PageSettings) => {
    setMade(null);
    try {
      const out = pdfExportReceipt(
        await exportPdf.mutateAsync({
          documentId,
          // Every paper choice is one of a list, never on or off.
          ...(paper ? { paper: paper as Record<string, string> } : {}),
        })
      );
      if (out.kind !== "failed") setMade({ documentId, receipt: out });
      // Seen and heard wherever the person is: the popover may be closed.
      addToast({
        title: downloadOutcomeWords(t, out),
        ...(out.kind === "failed" && out.detail
          ? { description: out.detail }
          : {}),
        color:
          out.kind === "failed"
            ? "danger"
            : out.kind === "ready"
              ? "success"
              : "default",
      });
    } catch (err) {
      addToast({
        title: t("export.failed.other"),
        description: personError(err),
        color: "danger",
      });
    }
  };

  const saveMarkdown = async () => {
    // Fresh at the press: the live editor may have changed it since.
    const read = (format: "readable" | "raw") =>
      utils.documents.get.fetch({ documentId, format }, { staleTime: 0 });
    try {
      // A body the pod will not make readable (over its size bound) is
      // still Markdown as stored: saved as it is, embeds as directives.
      const answer = await read("readable").catch(() => read("raw"));
      saveTextFile(
        copyFileName(answer.document.title, "md", t("print.untitled")),
        answer.content,
        "text/markdown;charset=utf-8"
      );
    } catch (err) {
      addToast({
        title: t("download.markdown.failed"),
        description: personError(err),
        color: "danger",
      });
    }
  };

  const openPrint = () =>
    window.open(printHref(documentId), "_blank", "noopener");

  return {
    state,
    receipt,
    onOpen: () => setOpened(true),
    makePdf: (paper) => void runPod(paper),
    onAction: (key) => {
      if (key === "pdf") {
        if (state.pdfRoute === "pod") void runPod();
        else openPrint();
      }
      if (key === "markdown") void saveMarkdown();
      if (key === "print") openPrint();
    },
  };
}
