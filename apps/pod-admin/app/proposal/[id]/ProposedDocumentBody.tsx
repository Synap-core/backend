"use client";

/**
 * The document a "Create document" request would make, drawn AS the document
 * (wave 7, design fe9803a4 §2.3): no "Content" label over a box, the page's
 * own body inside the proposed frame. Its first blocks are drawn as markdown,
 * then "Read the whole document", which opens the full body in place (the
 * document does not exist yet, so there is nowhere else to read it). The rules
 * live in `documentReading` (`proposal-record-model.ts`); this only draws them.
 *
 * `LandedDocument`: once the create applied, the document as it is NOW (a
 * live read, on the viewer's floor), else what was approved with one line
 * saying why.
 */

import { useState } from "react";
import { Button } from "@heroui/react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { trpc } from "../../../lib/trpc";
import { ContentBody } from "../../_lib/object/content/content-block";
import { HtmlPagePreview } from "../../_lib/object/content/html-preview";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { proposalPageT } from "./copy";
import { liveDocument } from "./place-regions";
import { documentReading } from "./proposal-record-model";

/** A whole HTML document: only a doctype or `<html>` opening counts. */
const HTML_PAGE = /^\uFEFF?\s*<(?:!doctype\s+html|html[\s>])/i;

export function ProposedDocumentBody({
  content,
  html,
  defaultOpen = false,
}: {
  content: string;
  /** The document's own type says it is a page (a live read knows it). */
  html?: boolean;
  /** Start with the whole document open (the reader asked, or a test). */
  defaultOpen?: boolean;
}) {
  const t = proposalPageT();
  const [open, setOpen] = useState(defaultOpen);
  // A whole HTML document (a report an agent made) is drawn as the page, not
  // as markdown. Markdown may open with an inline tag, so only a doctype or
  // <html> opening counts when the type is not known. It reads nothing from
  // the pod (`HtmlPagePreview`).
  if (html ?? HTML_PAGE.test(content)) {
    return (
      <div data-proposed-document="" className="flex min-w-0 flex-col gap-2">
        <HtmlPagePreview html={content} title={t("doc.preview")} />
      </div>
    );
  }
  const { preview, full, hasMore } = documentReading(content);
  const shown = open ? full : preview;
  return (
    <div data-proposed-document="" className="flex min-w-0 flex-col gap-2">
      <div
        data-proposed-document-body={open ? "whole" : "preview"}
        className="min-w-0"
      >
        <ContentBody prepared={shown} />
        {open && full.truncated && (
          <p className="mt-2 text-[12.5px] text-foreground/65">
            {t("doc.truncated", { percent: full.shownPercent })}
          </p>
        )}
        {!open && hasMore && (
          <p aria-hidden className="mt-1 text-[13px] text-foreground/45">
            …
          </p>
        )}
      </div>
      {hasMore && (
        <Button
          size="sm"
          variant="light"
          aria-expanded={open}
          className="self-start px-1 text-[12.5px] text-foreground/65"
          endContent={
            open ? (
              <ChevronUp aria-hidden size={14} />
            ) : (
              <ChevronDown aria-hidden size={14} />
            )
          }
          onPress={() => setOpen((v) => !v)}
        >
          {open ? t("doc.showLess") : t("doc.readWhole")}
        </Button>
      )}
    </div>
  );
}

/**
 * An applied create: the document as it is now. A refusal and a failed read
 * are said (the second with Try again), and what was approved is drawn in its
 * place: never a blank where the document was.
 */
export function LandedDocument({
  documentId,
  approved,
}: {
  documentId: string;
  /** The body the request carried: what was approved. */
  approved: string;
}) {
  const t = proposalPageT();
  const query = trpc.documents.get.useQuery(
    { documentId, format: "raw" },
    { retry: false }
  );
  useReauthOnUnauthorized(query.error);
  const live = liveDocument(query);
  if (live.kind === "loading") {
    return (
      <p
        role="status"
        aria-busy="true"
        className="text-[12.5px] text-foreground/65"
      >
        {t("doc.loading")}
      </p>
    );
  }
  if (live.kind === "ready") {
    return (
      <div data-landed-document="live">
        <ProposedDocumentBody
          content={live.content}
          html={live.type === "html" ? true : undefined}
        />
      </div>
    );
  }
  return (
    <div data-landed-document={live.kind} className="flex flex-col gap-3">
      <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-foreground/65">
        {live.kind === "hidden"
          ? t("doc.landedHidden")
          : t("doc.landedUnreadable")}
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
      <ProposedDocumentBody content={approved} />
    </div>
  );
}
