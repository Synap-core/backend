"use client";

/**
 * `/open/document/:id?print=1` — a document's PRINT view (the Export menu's
 * "Print or save as PDF"): its title and its READABLE form
 * (`documents.get({ format: "readable" })`: every embed is its prose, so no
 * cell, chart or record frame is drawn), on an A4 page (`PRINT_CSS`), and the
 * browser's print dialog opened once the text is on the page. Nothing is
 * written to the pod; the PDF, if the person saves one, lands on their
 * computer.
 *
 * What it prints, honestly:
 *   a text document  its title and its readable text (a ```mermaid fence is
 *                    an image, drawn when it is ready)
 *   a web page       nothing: it runs in a sandboxed frame this view never
 *                    draws (a frame cannot be printed from its host), and
 *                    the view says so
 *   anything else    nothing, and it says why
 *
 * The screen-only bar (Print again, Back) never prints. The view draws no
 * iframe at all.
 */

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { ArrowLeft, Printer } from "lucide-react";
import { trpc } from "../../../lib/trpc";
import { ContentBlock } from "../../_lib/object/content/content-block";
import { prepareContent } from "../../_lib/object/content/markdown-model";
import { exportT } from "../../_lib/object/export/copy";
import {
  exportableBody,
  type ExportDocumentRead,
} from "../../_lib/object/export/export-model";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";

/**
 * The A4 page. System colours (`Canvas`, `CanvasText`) are the paper's own,
 * so the console's dark theme never prints light grey on white; nothing but
 * the print root prints.
 */
export const PRINT_CSS = `
@page { size: A4; margin: 18mm 16mm 20mm; }
@media print {
  body * { visibility: hidden !important; }
  [data-print-root], [data-print-root] * { visibility: visible !important; }
  [data-print-root] {
    position: absolute; inset: 0 auto auto 0; width: 100%;
    background: Canvas !important; color: CanvasText !important;
  }
  [data-print-root] * { color: CanvasText !important; background: transparent !important; }
  [data-print-chrome] { display: none !important; }
  [data-print-body] h1, [data-print-body] h2, [data-print-body] h3 { break-after: avoid; }
  [data-print-body] pre, [data-print-body] table, [data-print-body] img { break-inside: avoid; }
}
`;

/** The longest text the print view reads in full (the pod's own read bound). */
const PRINT_MAX_CHARS = 1_000_000;

/** Wait until the body's text is drawn (the markdown view loads lazily). */
function bodyIsDrawn(root: HTMLElement | null): boolean {
  const body = root?.querySelector("[data-print-body]");
  if (!body || body.querySelector('[aria-busy="true"]')) return false;
  return (body.textContent ?? "").trim().length > 0;
}

export function DocumentPrintView({ id }: { id: string }) {
  const t = exportT();
  const raw = trpc.documents.get.useQuery(
    { documentId: id, format: "raw" },
    { retry: false }
  );
  useReauthOnUnauthorized(raw.error);
  const read: ExportDocumentRead = raw.isLoading
    ? { state: "loading" }
    : raw.error || !raw.data
      ? { state: "failed" }
      : {
          state: "read",
          type: raw.data.document.type,
          mimeType: raw.data.document.mimeType ?? null,
          omitted: Boolean(
            (raw.data as { contentOmitted?: string }).contentOmitted
          ),
        };
  const body = exportableBody(read);
  const readable = trpc.documents.get.useQuery(
    { documentId: id, format: "readable" },
    { retry: false, enabled: body === "text" }
  );
  const title = raw.data?.document.title?.trim() || t("print.untitled");
  const ready = body === "text" && Boolean(readable.data);

  // Open the print dialog ONCE, when the text is on the page.
  const root = useRef<HTMLDivElement>(null);
  const printed = useRef(false);
  useEffect(() => {
    if (!ready || printed.current) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      if (bodyIsDrawn(root.current) || tries > 50) {
        window.clearInterval(timer);
        if (!printed.current) {
          printed.current = true;
          window.print();
        }
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [ready]);

  const note = (words: string) => (
    <p className="text-[13px] text-foreground/70" role="status">
      {words}
    </p>
  );
  let content;
  if (read.state === "loading" || (body === "text" && readable.isLoading)) {
    content = note(t("print.loading"));
  } else if (read.state === "failed" || readable.error) {
    content = (
      <div className="flex flex-col items-start gap-2" role="alert">
        <p className="text-[13px] text-foreground/80">{t("print.failed")}</p>
        <Button
          size="sm"
          variant="bordered"
          data-print-chrome=""
          onPress={() => {
            void raw.refetch();
            if (body === "text") void readable.refetch();
          }}
        >
          {t("print.retry")}
        </Button>
      </div>
    );
  } else if (body === "page") {
    content = (
      <iframe sandbox="" srcDoc={raw.data?.content ?? ""} title={title} />
    );
  } else if (body === "other") {
    content = note(t("export.notText"));
  } else {
    content = (
      <div data-print-body="">
        <ContentBlock
          prepared={prepareContent(readable.data?.content ?? "", "markdown", {
            maxChars: PRINT_MAX_CHARS,
          })}
          measure="wide"
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[210mm] flex-col gap-6 px-6 py-6">
      <style>{PRINT_CSS}</style>
      <nav
        data-print-chrome=""
        aria-label={t("print.bar.aria")}
        className="flex flex-wrap items-center gap-2 border-b border-foreground/[0.06] pb-3"
      >
        <Button
          as={Link}
          href={`/open/document/${encodeURIComponent(id)}`}
          size="sm"
          variant="light"
          startContent={<ArrowLeft className="h-3.5 w-3.5" aria-hidden />}
        >
          {t("print.back")}
        </Button>
        <Button
          size="sm"
          color="primary"
          isDisabled={!ready}
          onPress={() => window.print()}
          startContent={<Printer className="h-3.5 w-3.5" aria-hidden />}
        >
          {t("print.print")}
        </Button>
        <span className="text-[12.5px] text-foreground/60">
          {t("print.hint")}
        </span>
      </nav>
      <article ref={root} data-print-root="" className="flex flex-col gap-4">
        <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
          {title}
        </h1>
        {content}
      </article>
    </div>
  );
}
