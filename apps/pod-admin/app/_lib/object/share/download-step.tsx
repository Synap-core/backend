"use client";

/**
 * Share › Download: a page's PDF, made from its row on the list; a document's
 * three copies (PDF, Markdown, Print), one step past it. State and runs are
 * `useDocumentDownload`. A stored file is downloaded as it is, by the link its
 * own page gives.
 */

import { Button, Spinner } from "@heroui/react";
import { Check, Download, FileText, Printer } from "lucide-react";
import Link from "next/link";
import { navHref } from "../../../../lib/console-nav";
import { mediaT } from "../../media/copy";
import { imageDraw, type StoredMediaRef } from "../../media/stored-media-model";
import { useStoredMedia } from "../../media/use-stored-media";
import { objectPage } from "../content/markdown-model";
import { exportT } from "../export/copy";
import type { PdfExportReceipt } from "../export/export-model";
import type { DocumentDownload } from "../export/use-document-download";
import { StepRow, StillRow } from "./step-parts";

/** The PDF being made, or ready to open; null: it is to be made. */
function PdfRun({
  download,
  seen,
  line,
}: {
  download: DocumentDownload;
  /** The PDF that was already here when Share closed: not offered again. */
  seen: PdfExportReceipt | null;
  line?: string;
}) {
  const t = exportT();
  const { state, receipt } = download;
  if (state.running) {
    return (
      <div
        className="flex min-h-12 items-center gap-3 px-2 py-1.5"
        role="status"
        data-share-still="pdf"
      >
        <span className="grid h-8 w-8 shrink-0 place-items-center">
          <Spinner size="sm" color="current" aria-hidden />
        </span>
        <span className="type-body text-foreground">{t("share.running")}</span>
      </div>
    );
  }
  if (!receipt || receipt.kind === "failed" || receipt === seen) return null;
  const ready = receipt.kind === "ready";
  return (
    <StillRow
      row="pdf"
      icon={Check}
      live={ready}
      title={t(ready ? "export.done" : "export.sent")}
      line={line}
      beside={
        <Button
          as={Link}
          href={
            ready
              ? (objectPage("entity", receipt.fileEntityId) ?? "#")
              : navHref(
                  "review",
                  receipt.proposalId ? { focus: receipt.proposalId } : undefined
                )
          }
          size="sm"
          variant="flat"
          radius="md"
          aria-label={
            ready
              ? t("export.done.aria", { title: receipt.title })
              : t("export.sent.aria")
          }
        >
          {t("share.open")}
        </Button>
      }
    />
  );
}

const inRun = (download: DocumentDownload, seen: PdfExportReceipt | null) =>
  download.state.running ||
  (download.receipt !== null &&
    download.receipt.kind !== "failed" &&
    download.receipt !== seen);

/** A page's PDF: being made, ready to open, or why there is none. */
export function PdfRow({
  download,
  seen,
  line,
  onMake,
}: {
  download: DocumentDownload;
  seen: PdfExportReceipt | null;
  /** How the PDF differs from the page on screen, when it does. */
  line?: string;
  onMake: () => void;
}) {
  const t = exportT();
  const { state } = download;
  if (inRun(download, seen))
    return <PdfRun download={download} seen={seen} line={line} />;
  const pdf = state.items.find((i) => i.key === "pdf");
  const why = state.unavailable ?? (pdf?.disabled ? pdf.description : null);
  if (why) {
    return (
      <StillRow
        row="pdf"
        icon={Download}
        title={t("share.pdf")}
        // Still being asked: the row is there, and says nothing yet.
        line={why === "download.pdf.checking" ? undefined : t(why)}
      />
    );
  }
  return (
    <StepRow
      row="pdf"
      icon={Download}
      title={t("share.pdf")}
      line={line}
      leads={false}
      onPress={onMake}
    />
  );
}

/** A document's copies: the way to their step, or why there is none. */
export function DownloadRow({
  download,
  seen,
  onOpen,
}: {
  download: DocumentDownload;
  seen: PdfExportReceipt | null;
  onOpen: () => void;
}) {
  const t = exportT();
  const { state, receipt } = download;
  const row = {
    row: "download",
    icon: Download,
    title: t("share.download.title"),
  };
  // Its body is no text, for anybody: there is nothing to offer or explain.
  if (
    state.unavailable === ("never" as never) ||
    state.unavailable === "export.page"
  )
    return null;
  if (state.unavailable)
    return <StillRow {...row} line={t(state.unavailable)} />;
  return (
    <StepRow
      {...row}
      line={
        state.running
          ? t("share.running")
          : inRun(download, seen)
            ? t(receipt?.kind === "sent" ? "export.sent" : "export.done")
            : undefined
      }
      onPress={onOpen}
    />
  );
}

/** A stored file, by the link its page signs; nothing until there is one. */
export function FileRow({ file }: { file: StoredMediaRef }) {
  const sign = useStoredMedia(file);
  const draw = imageDraw(file, sign, { podConfigured: sign.podConfigured });
  const href =
    draw.state === "failed"
      ? draw.downloadHref
      : "src" in draw
        ? draw.src
        : draw.state === "file"
          ? draw.href
          : null;
  return href ? (
    <StepRow
      row="download"
      icon={Download}
      title={mediaT()("download")}
      leads={false}
      href={href}
    />
  ) : null;
}

const ICONS = { pdf: Download, markdown: FileText, print: Printer } as const;

export function DownloadStep({
  download,
  seen,
}: {
  download: DocumentDownload;
  seen: PdfExportReceipt | null;
}) {
  const t = exportT();
  return (
    <div className="-mx-2 flex flex-col">
      {download.state.items.map((item) => {
        if (item.key === "pdf" && inRun(download, seen))
          return <PdfRun key="pdf" download={download} seen={seen} />;
        const text = {
          row: item.key,
          icon: ICONS[item.key],
          title: t(item.label),
          line: t(item.description),
        };
        return item.disabled ? (
          <StillRow key={item.key} {...text} />
        ) : (
          <StepRow
            key={item.key}
            {...text}
            wraps
            leads={false}
            onPress={() => download.onAction(item.key)}
          />
        );
      })}
    </div>
  );
}
