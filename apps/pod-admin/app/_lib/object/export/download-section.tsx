"use client";

/**
 * "Download a copy": the second section of a document's Share popover
 * (`../share/share-menu.tsx`, founder, 11 Dec 2026). It was the header's
 * Export menu (#1668, #1852); its items now sit here, under one name.
 *
 *   PDF             ONE item. The pod's PDF (`documents.exportPdf` →
 *                   `pdf.from_document`: a governed file, readable by whoever
 *                   reads the document, linked to it) when the pod makes PDFs
 *                   and this person may keep it there (`documents.exportStatus`
 *                   for this document, read when the popover opens); else the
 *                   print view, where the browser saves it, and its line says
 *                   why. While it runs the trigger says so; the answer is a
 *                   mark in this section that opens the file ("PDF ready") or
 *                   the review ("Sent for review"), whose names start with what
 *                   it shows, also said in a polite live region (the Share
 *                   menu holds it, outside the popover, so it is heard when
 *                   the popover is closed); a failure is said in words, in a
 *                   toast.
 *   Markdown (.md)  the readable Markdown of the document (`documents.get`,
 *                   format `readable`: the same rule as the agent read, every
 *                   embed as its fallback), saved as a file on this computer
 *                   with a name made from the title. Nothing is written.
 *   Print           the print view (`printHref`), in a new tab. Nothing is
 *                   written.
 *
 * An item that is off says why in its own line; a disabled item cannot take
 * focus (React Aria), so the list is also described by the reasons of the
 * items that are off. Keyboard: arrows move in the list, Enter chooses (React
 * Aria, through HeroUI's Listbox). State shaping lives in `export-model.ts`.
 *
 * The mark lives in the page's state: a reload forgets it (the PDF itself is
 * on the pod, linked to the document). Keeping it is a follow-up that needs
 * a decision on where an export's receipt is read from.
 */

import { useId, useState } from "react";
import Link from "next/link";
import { Listbox, ListboxItem, addToast } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { objectPage } from "../content/markdown-model";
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

/** The section as drawn, from its state: no reads. */
export function DownloadSection({
  state,
  receipt,
  onAction,
}: {
  state: DownloadState;
  receipt: PdfExportReceipt | null;
  onAction: (key: DownloadItemKey) => void;
}) {
  const t = exportT();
  const headingId = useId();
  const reasonsId = useId();
  const off = state.items.filter((i) => i.disabled);
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2"
      data-download-section=""
    >
      <h2 id={headingId} className="text-[13px] font-medium text-foreground">
        {t("share.download.title")}
      </h2>
      {receipt?.kind === "ready" && (
        <Link
          href={objectPage("entity", receipt.fileEntityId) ?? "#"}
          aria-label={t("export.done.aria", { title: receipt.title })}
          className="self-start rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <StatusPill kind="healthy" label={t("export.done")} />
        </Link>
      )}
      {receipt?.kind === "sent" && (
        <Link
          href={navHref(
            "review",
            receipt.proposalId ? { focus: receipt.proposalId } : undefined
          )}
          aria-label={t("export.sent.aria")}
          className="self-start rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <StatusPill kind="unknown" label={t("export.sent")} />
        </Link>
      )}
      {off.length > 0 && (
        <span id={reasonsId} className="sr-only">
          {off
            .map((i) =>
              t("download.offReason", {
                item: t(i.label),
                reason: t(i.description),
              })
            )
            .join(" ")}
        </span>
      )}
      <Listbox
        aria-labelledby={headingId}
        aria-describedby={off.length > 0 ? reasonsId : undefined}
        variant="flat"
        disabledKeys={off.map((i) => i.key)}
        onAction={(key) => onAction(String(key) as DownloadItemKey)}
        className="p-0"
      >
        {state.items.map((item) => (
          <ListboxItem
            key={item.key}
            description={t(item.description)}
            textValue={t(item.label)}
            data-download-item={item.key}
            data-disabled={item.disabled ? "" : undefined}
          >
            {t(item.label)}
          </ListboxItem>
        ))}
      </Listbox>
    </section>
  );
}

/**
 * What a run came to, in the words the live region says. A failure says
 * nothing here: its toast is announced by HeroUI's own toast region, and two
 * announcements of one failure would be read twice.
 */
export function downloadAnnouncement(
  t: ReturnType<typeof exportT>,
  out: PdfExportReceipt
): string {
  switch (out.kind) {
    case "ready":
      return t("export.done.live", { title: out.title });
    case "sent":
      return t("export.sent");
    case "failed":
      return "";
  }
}

/** The document as the section needs it: the same read as its page (cached). */
function useCopyDocument(documentId: string): ExportDocumentRead {
  const query = trpc.documents.get.useQuery(
    { documentId, format: "raw" },
    { retry: false }
  );
  if (query.isLoading) return { state: "loading" };
  if (query.error || !query.data) return { state: "failed" };
  const data = query.data as {
    document: { type: string; mimeType?: string | null; title?: string | null };
    contentOmitted?: string;
  };
  return {
    state: "read",
    type: data.document.type,
    mimeType: data.document.mimeType ?? null,
    omitted: Boolean(data.contentOmitted),
    title: data.document.title ?? null,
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
  // After the click has handed the bytes to the browser.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** The Download section's reads, its runs and what they came to. */
export interface DocumentDownload {
  state: DownloadState;
  receipt: PdfExportReceipt | null;
  /** What the last run came to, said once to a screen reader. */
  announcement: string;
  /** The popover opened: the pod is asked whether it makes the PDF. */
  onOpen: () => void;
  onAction: (key: DownloadItemKey) => void;
}

export function useDocumentDownload(documentId: string): DocumentDownload {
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
  const [receipt, setReceipt] = useState<PdfExportReceipt | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const state = downloadState({
    document: doc,
    engine,
    running: exportPdf.isPending,
    keep: status.data?.keep,
  });

  const runPod = async () => {
    setReceipt(null);
    setAnnouncement("");
    try {
      const out = pdfExportReceipt(await exportPdf.mutateAsync({ documentId }));
      setReceipt(out.kind === "failed" ? null : out);
      setAnnouncement(downloadAnnouncement(t, out));
      if (out.kind === "failed") {
        addToast({
          title: t(out.words),
          ...(out.detail ? { description: out.detail } : {}),
          color: "danger",
        });
      }
    } catch (err) {
      addToast({
        title: t("export.failed.other"),
        ...(err instanceof Error && err.message
          ? { description: err.message }
          : {}),
        color: "danger",
      });
    }
  };

  const saveMarkdown = async () => {
    try {
      const read = await utils.documents.get.fetch({
        documentId,
        format: "readable",
      });
      const title =
        read.document.title ?? (doc.state === "read" ? doc.title : null);
      saveTextFile(
        copyFileName(title, "md", t("print.untitled")),
        read.content,
        "text/markdown;charset=utf-8"
      );
    } catch (err) {
      addToast({
        title: t("download.markdown.failed"),
        ...(err instanceof Error && err.message
          ? { description: err.message }
          : {}),
        color: "danger",
      });
    }
  };

  const openPrint = () =>
    window.open(printHref(documentId), "_blank", "noopener");

  return {
    state,
    receipt,
    announcement,
    onOpen: () => setOpened(true),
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
