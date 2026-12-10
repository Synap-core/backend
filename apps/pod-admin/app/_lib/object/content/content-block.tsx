"use client";

/**
 * Content on an object page, read-only: a titled section holding a body drawn
 * by the one renderer (`markdown-view`, loaded on demand), and — when only
 * part of it is drawn — the way to the rest in the app.
 */

import dynamic from "next/dynamic";
import { useMemo, type ReactNode } from "react";
import { SectionCard } from "../../../(admin)/components/section-card";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import type { DocumentContent } from "./document-model";
import { EmbedHostContext, type EmbedHost } from "./embed-context";
import { HtmlPageBody, HtmlPageSection } from "./html-frame";
import type { FitSize } from "./fit-height";
import { useCellInstance } from "./use-cell-instance";
import { useEmbedAsk } from "./use-embed-ask";
import { useEmbedCell } from "./use-embed-cell";
import { useEmbedEntity } from "./use-embed-entity";
import { useObjectRef } from "./use-object-ref";
import {
  EXTERNAL_REL,
  contentMeasureClass,
  type ContentMeasure,
  type PreparedContent,
} from "./markdown-model";

function ContentSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading content…"
      className="flex max-w-[65ch] flex-col gap-2"
    >
      <div className="h-3 w-full rounded bg-foreground/[0.07] shimmer-pulse" />
      <div className="h-3 w-11/12 rounded bg-foreground/[0.07] shimmer-pulse" />
      <div className="h-3 w-2/3 rounded bg-foreground/[0.07] shimmer-pulse" />
    </div>
  );
}

const MarkdownView = dynamic(() => import("./markdown-view"), {
  loading: () => <ContentSkeleton />,
});

/** A body as the console draws it. Plain text keeps its line breaks. */
export function ContentBody({
  prepared,
  measure = "reading",
}: {
  prepared: PreparedContent;
  measure?: ContentMeasure;
}) {
  switch (prepared.format) {
    case "markdown":
      return <MarkdownView source={prepared.text} measure={measure} />;
    case "text":
      return (
        <p
          className={`${contentMeasureClass(measure)} whitespace-pre-wrap break-words text-[14px] leading-relaxed text-foreground/90`}
        >
          {prepared.text}
        </p>
      );
    case "code":
    case "source":
      return (
        <pre className="max-h-[32rem] overflow-auto rounded-lg bg-foreground/[0.05] px-3 py-2.5 font-mono text-[12.5px] leading-relaxed text-foreground/90">
          <code>{prepared.text}</code>
        </pre>
      );
  }
}

/** "Showing about 40% of this" + the app link, under a cut body. */
function TruncatedNote({
  shownPercent,
  openInApp,
}: {
  shownPercent: number;
  openInApp?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-foreground/[0.06] pt-2">
      <p className="text-[12.5px] text-foreground/65">
        Showing about {shownPercent}% of this. Open in app for the rest.
      </p>
      {openInApp}
    </div>
  );
}

/**
 * One titled section of content. `openInApp` is the object's own app link,
 * shown when the body is cut. With no `title` the body stands bare: it IS the
 * page's body (the `/open` document page, whose bar names it).
 */
export function ContentBlock({
  title,
  prepared,
  openInApp,
  measure,
}: {
  title?: string;
  prepared: PreparedContent;
  openInApp?: ReactNode;
  measure?: ContentMeasure;
}) {
  // Embeds read a record, a cell or a cell instance, and references look up
  // what an id names, on the viewer's own floor; embeds offer the object's
  // own "Open in app" (`embed-view`).
  const host = useMemo<EmbedHost>(
    () => ({
      useEntity: useEmbedEntity,
      useCell: useEmbedCell,
      useCellInstance,
      useAsk: useEmbedAsk,
      useObjectRef,
      openInApp,
    }),
    [openInApp]
  );
  const body = (
    <>
      <EmbedHostContext.Provider value={host}>
        <ContentBody prepared={prepared} measure={measure} />
      </EmbedHostContext.Provider>
      {prepared.truncated && (
        <TruncatedNote
          shownPercent={prepared.shownPercent}
          openInApp={openInApp}
        />
      )}
    </>
  );
  if (title === undefined) {
    return <div className="flex flex-col gap-3">{body}</div>;
  }
  return (
    <SectionCard variant="flat" title={title}>
      {body}
    </SectionCard>
  );
}

/** How a document page shows its body: read (the default) or its stored source. */
export type DocumentMode = "read" | "source";

/**
 * The stored source a document page can switch to, or null when reading it
 * IS its source (plain text, code) or there is none to show (empty, a file,
 * a link, a failed read): then the page offers no switch.
 */
export function documentSource(
  content: DocumentContent | null
): PreparedContent | null {
  if (content?.kind === "page") return content.source;
  if (content?.kind === "content" && content.prepared.format === "markdown") {
    return { ...content.prepared, format: "source" };
  }
  return null;
}

/** A document's stored source, escaped, with the way to the rest when cut. */
export function DocumentSourceBody({
  prepared,
  openInApp,
}: {
  prepared: PreparedContent;
  openInApp?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3" data-document-source="">
      <ContentBody prepared={prepared} />
      {prepared.truncated && (
        <TruncatedNote
          shownPercent={prepared.shownPercent}
          openInApp={openInApp}
        />
      )}
    </div>
  );
}

/**
 * A document's body in a section, every state worded: loading, nothing
 * visible, a file only the app opens, an outside link, empty, failed (with
 * its retry, when the page can ask again). `hidden` says so in one line —
 * the page around it is the title card. A stored HTML page RUNS, in its
 * isolated frame (`html-frame`), its source a toggle away.
 *
 * With no `title` the body stands BARE: it is the document's own page
 * (`/open/document`, founder 4 Dec 2026). No section, no "Content" row, no
 * Full size or Page / Source in it: a stored page runs full size, filling
 * the window under the page's bar, and the page's bar holds the Read ·
 * Source switch (`onShowSource` is how a page that cannot run asks for it).
 */
export function DocumentContentSection({
  title,
  content,
  openInApp,
  measure,
  onRetry,
  onShowSource,
  frameTitle,
  fit,
}: {
  /** The section's title; omit for the bare body of the document's own page. */
  title?: string;
  /** Bare only: the running page's accessible name (the document's title). */
  frameTitle?: string;
  /** `null` while it loads. */
  content: DocumentContent | null;
  openInApp?: ReactNode;
  measure?: ContentMeasure;
  /** Read it again — offered in the failed state. */
  onRetry?: () => void;
  /** Bare only: show the source (the page's switch), from a page that cannot run. */
  onShowSource?: () => void;
  /** Titled only: a page's frame takes its page's height (`HtmlFrame`'s `fit`). */
  fit?: boolean | FitSize;
}) {
  if (content?.kind === "page" && title === undefined) {
    return (
      <HtmlPageBody
        view="page"
        fill
        html={content.html}
        bytes={content.bytes}
        tooLarge={content.tooLarge}
        workspaceId={content.workspaceId}
        title={frameTitle ?? ""}
        onShowSource={onShowSource}
        anchor={
          content.documentId
            ? { kind: "document", id: content.documentId }
            : null
        }
        // The stored page IS the document it is anchored to: its reads go to
        // the frame read door as that page.
        surface={
          content.documentId
            ? { kind: "document", id: content.documentId }
            : null
        }
      />
    );
  }
  if (content?.kind === "page" && title !== undefined) {
    return (
      <HtmlPageSection
        title={title}
        html={content.html}
        bytes={content.bytes}
        tooLarge={content.tooLarge}
        workspaceId={content.workspaceId}
        fit={fit}
        anchor={
          content.documentId
            ? { kind: "document", id: content.documentId }
            : null
        }
        source={content.source}
        sourceBody={(prepared) => (
          <ContentBody prepared={prepared} measure={measure} />
        )}
        footer={(view) =>
          view === "source" && content.source.truncated ? (
            <TruncatedNote
              shownPercent={content.source.shownPercent}
              openInApp={openInApp}
            />
          ) : null
        }
      />
    );
  }
  if (content?.kind === "content") {
    return (
      <ContentBlock
        title={title}
        prepared={content.prepared}
        openInApp={openInApp}
        measure={measure}
      />
    );
  }
  const state =
    content === null ? (
      <ContentSkeleton />
    ) : content.kind === "error" && onRetry ? (
      <ResourceRowError
        message="The content couldn’t be loaded."
        onRetry={onRetry}
      />
    ) : (
      <ContentNote content={content} />
    );
  if (title === undefined) return state;
  return (
    <SectionCard variant="flat" title={title}>
      {state}
    </SectionCard>
  );
}

function ContentNote({ content }: { content: DocumentContent }) {
  const note = (text: string) => (
    <p className="text-[12.5px] text-foreground/65">{text}</p>
  );
  switch (content.kind) {
    case "hidden":
      return note("This isn’t visible to you.");
    case "signin":
      return note("Signing you in…");
    case "file":
      return note("This is a file the Synap app opens.");
    case "empty":
      return note("Nothing written here yet.");
    case "error":
      return note("The content couldn’t be loaded. Try again.");
    case "link":
      return content.href ? (
        <p className="text-[13px] text-foreground/85">
          Points to{" "}
          <a
            href={content.href}
            target="_blank"
            rel={EXTERNAL_REL}
            className="break-all text-primary underline decoration-primary/40 underline-offset-2 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {content.label}
          </a>
        </p>
      ) : (
        note("This points to an address outside the pod.")
      );
    case "content":
    case "page":
      return null;
  }
}
