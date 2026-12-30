"use client";

/**
 * The page as a PDF: chosen from its Share, never a type of its own (founder,
 * 29 Dec 2026). The page as it is stored, laid out for the paper chosen here
 * by the function the pod prints it with (`forPaper`), then made. Slides have
 * nothing to choose: a slide is its own sheet.
 */

import { useEffect, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { pageRunsScripts } from "@synap-core/types/documents";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import {
  DEFAULT_PAPER,
  PAGE_PAPER,
  StoredPagePreview,
  type PageSettings,
  type PageType,
} from "../object/content/made-page";
import { PERSONALIZE_CATALOGS } from "./copy";
import { Fields } from "./settings-fields";

export function PdfStep({
  pageId,
  type,
  slideSize,
  written = false,
  workspaceId,
  startsAs,
  onMake,
  onBack,
}: {
  pageId: string;
  type: PageType;
  /** Slides: the size they were made in. */
  slideSize?: string | boolean;
  /** A page written as it is: it may draw itself with scripts, a PDF cannot. */
  written?: boolean;
  workspaceId: string | null;
  /** The paper it was once laid out for; null for the usual one. */
  startsAs: PageSettings | null;
  /** `paper`: absent for slides. */
  onMake: (paper?: PageSettings) => void;
  onBack: () => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const [paper, setPaper] = useState<PageSettings>(startsAs ?? DEFAULT_PAPER);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  // What the pod prints: the page's release when it has one, else the page.
  const latest = trpc.documents.getAt.useQuery(
    { documentId: pageId },
    { retry: false }
  );
  const release = latest.data?.document.releasedVersionId ?? null;
  const released = trpc.documents.getAt.useQuery(
    { documentId: pageId, at: "released" },
    { retry: false, enabled: release !== null }
  );
  const page = release ? released : latest;
  const onPaper = type === "slides" ? undefined : paper;
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col" data-pdf-step="">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <h2
          ref={heading}
          tabIndex={-1}
          className="type-row-title font-medium text-foreground outline-none"
        >
          {t("pdf.title")}
        </h2>
        {page.isError ? (
          <ResourceRowError
            compact
            message={t("preview.failed")}
            onRetry={() => void page.refetch()}
          />
        ) : page.data ? (
          <StoredPagePreview
            pageId={pageId}
            workspaceId={workspaceId}
            type={type}
            title={page.data.document.title}
            html={page.data.content}
            paper={onPaper}
            slide={type === "slides" ? (slideSize ?? true) : undefined}
            label={t("pdf.preview")}
          />
        ) : (
          <div
            role="status"
            aria-label={t("preview.loading")}
            className="h-64 w-full shrink-0 animate-pulse rounded-xl bg-foreground/[0.04]"
          />
        )}
        <p className="type-meta text-foreground/65">
          {t(type === "slides" ? "pdf.slides" : "pdf.sheet")}
          {release && ` ${t("pdf.release")}`}
        </p>
        {written && page.data && pageRunsScripts(page.data.content) && (
          <p className="type-meta text-foreground/65" data-pdf-scripts="">
            {t("pdf.scripts")}
          </p>
        )}
        {onPaper && (
          <Fields
            fields={PAGE_PAPER}
            values={paper}
            onSet={(key, value) => setPaper({ ...paper, [key]: value })}
          />
        )}
      </div>
      {/* In reach, however far the rest scrolls. */}
      <div className="flex items-center justify-between gap-2 border-t border-foreground/[0.06] px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        <Button size="sm" variant="light" className="-ms-3" onPress={onBack}>
          {t("back")}
        </Button>
        <Button size="sm" color="primary" onPress={() => onMake(onPaper)}>
          {t("pdf.make")}
        </Button>
      </div>
    </div>
  );
}
