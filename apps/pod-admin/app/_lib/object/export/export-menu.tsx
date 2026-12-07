"use client";

/**
 * A document's Export menu, in its page's header (founder, 7 Dec 2026): one
 * button that opens two ways out.
 *
 *   PDF on the pod        `documents.exportPdf` → `pdf.from_document`: a
 *                         governed PDF file, readable by whoever reads the
 *                         document, linked to it. Off WITH ITS REASON when
 *                         the engine is off or down (`documents.exportStatus`,
 *                         read when the menu opens), never silently. While it
 *                         runs the button says so; the answer is a mark that
 *                         opens the file ("PDF ready") or the review ("Sent
 *                         for review"); a failure is said in words.
 *   Print or save as PDF  the print view (`printHref`), in a new tab: the
 *                         reader with an A4 print stylesheet that opens the
 *                         browser's print dialog. Nothing is written.
 *
 * Its own small component, reading only the document's id, so the Share
 * popover (L3) can hold it as is. Keyboard: the button opens the menu (Enter,
 * Space, ArrowDown), arrows move, Esc closes and gives focus back (React Aria,
 * through HeroUI). State shaping lives in `export-model.ts`.
 */

import { useState } from "react";
import Link from "next/link";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  addToast,
} from "@heroui/react";
import { ChevronDown, Download } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { objectPage } from "../content/markdown-model";
import { exportT } from "./copy";
import {
  exportMenuState,
  pdfExportReceipt,
  printHref,
  type ExportDocumentRead,
  type ExportItemKey,
  type PdfEngineRead,
  type PdfExportReceipt,
  type ExportMenuState,
} from "./export-model";

/** The menu as drawn, from its state: no reads. */
export function ExportMenuView({
  state,
  receipt,
  onOpenChange,
  onAction,
}: {
  state: ExportMenuState;
  receipt: PdfExportReceipt | null;
  onOpenChange?: (open: boolean) => void;
  onAction: (key: ExportItemKey) => void;
}) {
  const t = exportT();
  const disabledKeys = state.items.filter((i) => i.disabled).map((i) => i.key);
  return (
    <div className="flex flex-wrap items-center gap-2" data-export-menu="">
      {receipt?.kind === "ready" && (
        <Link
          href={objectPage("entity", receipt.fileEntityId) ?? "#"}
          aria-label={t("export.done.aria", { title: receipt.title })}
          className="rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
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
          className="rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <StatusPill kind="unknown" label={t("export.sent")} />
        </Link>
      )}
      <Dropdown placement="bottom-end" onOpenChange={onOpenChange}>
        <DropdownTrigger>
          <Button
            size="sm"
            variant="bordered"
            aria-label={t("export.trigger.aria")}
            isLoading={state.running}
            startContent={
              state.running ? null : (
                <Download className="h-3.5 w-3.5" aria-hidden />
              )
            }
            endContent={<ChevronDown className="h-3.5 w-3.5" aria-hidden />}
          >
            {state.running ? t("export.trigger.running") : t("export.trigger")}
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("export.menu")}
          variant="flat"
          disabledKeys={disabledKeys}
          onAction={(key) => onAction(String(key) as ExportItemKey)}
          className="max-w-[min(92vw,360px)]"
        >
          {state.items.map((item) => (
            <DropdownItem
              key={item.key}
              description={t(item.description)}
              data-export-item={item.key}
              data-disabled={item.disabled ? "" : undefined}
            >
              {t(item.label)}
            </DropdownItem>
          ))}
        </DropdownMenu>
      </Dropdown>
    </div>
  );
}

/** The document as the export menu needs it: the same read as its page (cached). */
function useExportDocument(documentId: string): ExportDocumentRead {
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

export function ExportMenu({ documentId }: { documentId: string }) {
  const t = exportT();
  const document = useExportDocument(documentId);
  // The engine is asked only once the menu opens (a probe per page view
  // would cost every reader a round trip to the engine).
  const [opened, setOpened] = useState(false);
  const status = trpc.documents.exportStatus.useQuery(undefined, {
    enabled: opened,
    retry: false,
    staleTime: 60_000,
  });
  const engine: PdfEngineRead = status.error
    ? "unread"
    : status.data
      ? status.data.pdfEngine
      : "checking";
  const exportPdf = trpc.documents.exportPdf.useMutation();
  const [receipt, setReceipt] = useState<PdfExportReceipt | null>(null);
  const state = exportMenuState({
    document,
    engine,
    running: exportPdf.isPending,
  });

  const run = async () => {
    setReceipt(null);
    try {
      const out = pdfExportReceipt(await exportPdf.mutateAsync({ documentId }));
      setReceipt(out.kind === "failed" ? null : out);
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

  return (
    <ExportMenuView
      state={state}
      receipt={receipt}
      onOpenChange={(open) => {
        if (open) setOpened(true);
      }}
      onAction={(key) => {
        if (key === "pod") void run();
        if (key === "print") {
          window.open(printHref(documentId), "_blank", "noopener");
        }
      }}
    />
  );
}
