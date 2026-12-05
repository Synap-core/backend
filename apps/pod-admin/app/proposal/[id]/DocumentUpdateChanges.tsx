"use client";

/**
 * "What changes" for a document update, drawn as what the document IS.
 *
 * A Markdown document's edit is drawn on the WHOLE document as the viewer
 * reads it now, each region the request changes marked where it happens and
 * the unchanged stretches folded (wave 7, design fe9803a4 §2.3; the placing
 * rules are in `place-regions.ts`). A region whose text changed since the
 * request was made is marked so and drawn on its own. When the live document
 * cannot be read, only the regions are shown (`fallback`, the existing
 * `DocumentChanges`), with one line saying why: a refusal ("you can't open
 * it") and a failed read ("couldn't be read", Try again) are different facts.
 *
 * When the document is an HTML PAGE, a struck-through source reads as garble
 * (and a Markdown sectioner cuts a page mid-stylesheet), so the reviewer is
 * shown the pages:
 *
 *   Result        the new page, rendered
 *   Before | After both pages, rendered side by side
 *   Lines         the source, line by line, from the two WHOLE pages
 *
 * Every page goes through `HtmlPagePreview`, the door a proposal's pages use
 * everywhere in pod admin (its Page / Source toggle and Full size included). It
 * answers NO pod reads: a page nobody has approved yet may draw, but never
 * reads the viewer's pod, and that is a property of the door, not a flag set
 * here. The rules about which pages are whole and known are in
 * `document-update-model.ts`.
 */

import { useMemo, useState, type ReactNode } from "react";
import { Button, Tab, Tabs } from "@heroui/react";
import { AlertTriangle } from "lucide-react";
import { trpc } from "../../../lib/trpc";
import { isUuid } from "../../../lib/format";
import { HtmlPagePreview } from "../../_lib/object/content/html-preview";
import { TextDiff } from "../../_lib/object/content/document-changes";
import type { DocumentChange } from "../../_lib/object/content/document-changes-model";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { proposalPageT } from "./copy";
import { isApplied } from "@synap-core/types/proposals/readings";
import { liveDocument, placeRegions } from "./place-regions";
import {
  htmlPages,
  htmlReadings,
  htmlReplaceCandidate,
  htmlUnchanged,
  type HtmlPages,
  type HtmlReading,
} from "./document-update-model";

export function DocumentUpdateChanges({
  payload,
  envelope,
  documentId,
  workspaceId,
  status,
  actionable,
  regions,
  fallback,
}: {
  /** The request's own data (`p.request.data ?? p.data`): the op lives here. */
  payload: unknown;
  /** The stored envelope (`p.data`): approval stamps the applied edit on it. */
  envelope: unknown;
  documentId: string | null | undefined;
  workspaceId: string | null;
  status: string;
  /** Still the reader's call: a region that drifted is said so. */
  actionable: boolean;
  /** The regions the request changes (`documentChanges`). */
  regions: readonly DocumentChange[];
  /** The regions alone, for when the whole document cannot be drawn. */
  fallback: ReactNode;
}) {
  const t = proposalPageT();
  const candidate = htmlReplaceCandidate(payload);
  const id = documentId && isUuid(documentId) ? documentId : null;
  // The live document, on the viewer's own floor: the page an HTML
  // replacement is drawn against, the whole text a Markdown edit is placed in.
  const query = trpc.documents.get.useQuery(
    { documentId: id ?? "", format: "raw" },
    { enabled: id !== null, retry: false }
  );
  useReauthOnUnauthorized(query.error);

  if (!id) return <>{fallback}</>;
  const live = liveDocument(query);
  if (live.kind === "loading") {
    return (
      <p
        role="status"
        aria-busy="true"
        className="text-[12.5px] text-foreground/65"
      >
        {candidate ? t("html.loading") : t("doc.loading")}
      </p>
    );
  }
  // A failed read is not "no page" and not "nothing changed": say which it
  // is, and keep the change readable.
  if (live.kind !== "ready") {
    return (
      <div data-live-document={live.kind} className="flex flex-col gap-3">
        <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-foreground/65">
          {live.kind === "hidden"
            ? t("doc.hidden")
            : candidate
              ? t("html.unreadable")
              : t("doc.unreadable")}
          {live.kind === "error" && (
            <Button
              size="sm"
              variant="light"
              className="h-7 px-2 text-[12.5px]"
              onPress={() => void query.refetch()}
            >
              {t("read.retry")}
            </Button>
          )}
        </p>
        {fallback}
      </div>
    );
  }
  if (live.type === "html") {
    // A patch on a page (not a whole replacement) keeps its text reading.
    if (!candidate) return <>{fallback}</>;
    const pages = htmlPages({
      status,
      candidate,
      envelope,
      liveContent: live.content,
    });
    return <HtmlPagesPanel pages={pages} workspaceId={workspaceId} />;
  }
  return (
    <InlineDocument
      live={live.content}
      regions={regions}
      applied={isApplied(status)}
      actionable={actionable}
    />
  );
}

/**
 * The whole document with the request's changes in it. Applied, the document
 * as it is now with what landed marked; a region that no longer reads as it
 * did after it landed is not redrawn (the document is shown as it is).
 */
export function InlineDocument({
  live,
  regions,
  applied,
  actionable,
}: {
  live: string;
  regions: readonly DocumentChange[];
  applied: boolean;
  actionable: boolean;
}) {
  const t = proposalPageT();
  const placed = useMemo(
    () => placeRegions({ live, regions, anchor: applied ? "after" : "before" }),
    [live, regions, applied]
  );
  const drift = actionable && placed.drifted.length > 0;
  return (
    <div data-document-inline="" className="flex min-w-0 flex-col gap-4">
      {drift && (
        <p
          data-drift-mark=""
          className="flex items-center gap-1.5 text-[12.5px] font-medium text-warning"
        >
          <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
          {t("frame.drift")}
        </p>
      )}
      <TextDiff change={placed.whole} />
      {!applied &&
        placed.drifted.map((region) => (
          <div
            key={region.key}
            data-region-drift={region.key}
            className="flex min-w-0 flex-col gap-2"
          >
            {actionable && (
              <p className="flex items-center gap-1.5 text-[12.5px] text-warning">
                <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
                {t("doc.driftedRegion")}
              </p>
            )}
            <TextDiff change={region} title={region.title} />
          </div>
        ))}
      {!applied &&
        placed.apart.map((region) => (
          <TextDiff key={region.key} change={region} title={region.title} />
        ))}
    </div>
  );
}

/**
 * The pages, drawn. `defaultReading` is where it opens (the way `TextDiff`
 * takes one): a link or a test can open straight on the side-by-side.
 */
export function HtmlPagesPanel({
  pages,
  workspaceId,
  defaultReading = "result",
}: {
  pages: HtmlPages;
  workspaceId: string | null;
  defaultReading?: HtmlReading;
}) {
  const t = proposalPageT();
  const readings = htmlReadings(pages);
  const [picked, setPicked] = useState<HtmlReading>(defaultReading);
  const reading = readings.includes(picked) ? picked : "result";
  const before = pages.before;

  const label: Record<HtmlReading, string> = {
    result: t("html.reading.result"),
    side: t("html.reading.side"),
    lines: t("html.reading.lines"),
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-html-update="">
      {readings.length > 1 && (
        <Tabs
          size="sm"
          aria-label={t("html.reading.label")}
          selectedKey={reading}
          onSelectionChange={(key) => setPicked(key as HtmlReading)}
          classNames={{
            tabList: "w-fit bg-foreground/[0.04] rounded-lg",
            tab: "text-[12px]",
          }}
        >
          {readings.map((r) => (
            <Tab key={r} title={label[r]} />
          ))}
        </Tabs>
      )}
      {before === null && (
        <p className="text-[12.5px] text-foreground/65">{t("html.noBefore")}</p>
      )}
      {htmlUnchanged(pages) && (
        <p className="text-[12.5px] text-foreground/65">
          {t("html.unchanged")}
        </p>
      )}
      {reading === "result" && (
        <HtmlPagePreview
          html={pages.after}
          workspaceId={workspaceId}
          title={t("html.after")}
        />
      )}
      {reading === "side" && before !== null && (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
          <PageColumn name={t("html.before")}>
            <HtmlPagePreview
              html={before}
              workspaceId={workspaceId}
              title={t("html.before")}
            />
          </PageColumn>
          <PageColumn name={t("html.after")}>
            <HtmlPagePreview
              html={pages.after}
              workspaceId={workspaceId}
              title={t("html.after")}
            />
          </PageColumn>
        </div>
      )}
      {reading === "lines" && before !== null && (
        <TextDiff change={{ before, after: pages.after, lines: [] }} code />
      )}
    </div>
  );
}

function PageColumn({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h4 className="text-[12.5px] font-medium text-foreground/70">{name}</h4>
      {children}
    </section>
  );
}
