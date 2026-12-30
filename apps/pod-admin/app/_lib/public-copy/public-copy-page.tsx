"use client";

/**
 * The PUBLIC COPY page (`/d/<token>`): ONE published copy, read-only, so a
 * stranger holding the link can read it. No session, no console chrome, no
 * pod read but the copy's own public read (`public-copy-model.ts`); the root
 * layout mounts no tRPC client here (`lib/public-copy.ts`).
 *
 * The text is drawn by the console's one markdown renderer (`ContentBody` →
 * `markdown-view`), with NO embed host: nothing in it asks the pod. The pod
 * serves a markdown body in its readable form (every embed already replaced
 * by its author's fallback, ids redacted), so there is nothing to look up.
 * A web page runs in its sandboxed frame (`published-page-frame.tsx`), from
 * what the pod took when it was published. A file (a PDF) has no text to
 * draw: the page says what it is.
 *
 * A web page fills the window under one slim bar: it brings its own title and
 * layout, and a frame inside a card would scroll within a page that scrolls.
 *
 * States, one at a time: opening (a skeleton the shape of the text), the
 * copy, a missing copy (every kind of miss: ONE state, the pod's one 404),
 * public pages switched off, and a failed read with Try again.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { podUrl } from "../../../lib/pod-address";
import { SynapLockup } from "../brand/synap-mark";
import { ContentBody } from "../object/content/content-block";
import {
  CONTENT_PARSE_LIMIT,
  prepareContent,
} from "../object/content/markdown-model";
import { publicCopyT, type PublicCopyKey } from "./copy";
import { PublishedPageFrame } from "./published-page-frame";
import {
  publishedDay,
  readPublicCopy,
  type PublicCopy,
  type PublicCopyRead,
  type PublicFileType,
} from "./public-copy-model";

/** The page as drawn from one read: no fetch, no state. */
export function PublicCopyView({
  read,
  onRetry,
}: {
  read: PublicCopyRead;
  onRetry: () => void;
}) {
  const t = publicCopyT(ambientCatalogLocale());
  if (
    read.state === "ready" &&
    read.copy.body?.page &&
    read.copy.properties.length === 0
  ) {
    return <PageCopy copy={read.copy} page={read.copy.body.page} />;
  }
  return (
    <div className="min-h-dvh">
      <header className="flex h-12 items-center border-b border-foreground/[0.06] px-4">
        <SynapLockup />
      </header>
      <main
        className={`mx-auto flex w-full ${
          read.state === "ready" && read.copy.body?.page
            ? "max-w-5xl"
            : "max-w-[72ch]"
        } flex-col gap-4 px-4 py-8 sm:py-12`}
        data-public-copy={read.state}
      >
        {read.state === "loading" && (
          <div
            role="status"
            aria-busy="true"
            aria-label={t("page.loading")}
            className="flex flex-col gap-3"
          >
            <div className="h-6 w-2/3 rounded bg-foreground/[0.07] shimmer-pulse" />
            <div className="h-3 w-1/3 rounded bg-foreground/[0.07] shimmer-pulse" />
            <div className="mt-4 h-3 w-full rounded bg-foreground/[0.07] shimmer-pulse" />
            <div className="h-3 w-11/12 rounded bg-foreground/[0.07] shimmer-pulse" />
            <div className="h-3 w-4/5 rounded bg-foreground/[0.07] shimmer-pulse" />
          </div>
        )}
        {read.state === "ready" && <CopyArticle copy={read.copy} />}
        {read.state === "missing" && (
          <Notice
            title={t("page.missing.title")}
            body={t("page.missing.body")}
          />
        )}
        {read.state === "closed" && (
          <Notice title={t("page.closed.title")} body={t("page.closed.body")} />
        )}
        {read.state === "failed" && (
          <Notice
            alert
            title={t("page.failed.title")}
            body={t("page.failed.body")}
          >
            <Button
              size="sm"
              variant="bordered"
              radius="md"
              onPress={onRetry}
              className="self-start"
            >
              {t("page.retry")}
            </Button>
          </Notice>
        )}
      </main>
    </div>
  );
}

/**
 * One state's heading and line. Only a failure is an alert (announced at
 * once); a missing copy or switched-off pages are the page's answer, read in
 * order.
 */
function Notice({
  title,
  body,
  alert = false,
  children,
}: {
  title: string;
  body: string;
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <section role={alert ? "alert" : undefined} className="flex flex-col gap-2">
      <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
        {title}
      </h1>
      <p className="type-row-title leading-relaxed text-foreground/70">
        {body}
      </p>
      {children}
    </section>
  );
}

/** A published web page, full window: the bar says whose, when and what it is. */
function PageCopy({ copy, page }: { copy: PublicCopy; page: string }) {
  const locale = ambientCatalogLocale();
  const t = publicCopyT(locale);
  const title = copy.title ?? t("page.untitled");
  const day = formatAbsoluteDate(publishedDay(copy.publishedOn), Date.now(), {
    locale,
  });
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-foreground/[0.06] px-4">
        <SynapLockup />
        <p className="type-meta text-foreground/65">
          {/* Seen, not only heard: a full-window page is its author's, not Synap's. */}
          {t("page.title")} ·{" "}
          <time dateTime={copy.publishedOn}>
            {t("page.publishedOn", { date: day })}
          </time>
          <span className="sr-only"> {t("page.readOnly")}</span>
        </p>
      </header>
      <main className="min-h-0 flex-1" data-public-copy="ready">
        <h1 className="sr-only">{title}</h1>
        <PublishedPageFrame page={page} title={title} fill />
      </main>
    </div>
  );
}

/** What a copy with nothing to draw is, in words. */
const FILE_WORDS = {
  pdf: "page.file.pdf",
  docx: "page.file.docx",
  whiteboard: "page.file.whiteboard",
} as const satisfies Record<PublicFileType, PublicCopyKey>;

function CopyBody({ copy, title }: { copy: PublicCopy; title: string }) {
  const { body, file } = copy;
  if (body?.format === "markdown" && body.content.trim()) {
    return (
      <ContentBody
        prepared={prepareContent(body.content, "markdown", {
          maxChars: CONTENT_PARSE_LIMIT,
        })}
      />
    );
  }
  if (body?.page) return <PublishedPageFrame page={body.page} title={title} />;
  const words: PublicCopyKey = file
    ? FILE_WORDS[file]
    : body?.format === "html"
      ? "page.notText"
      : "page.empty";
  return (
    <p className="type-row-title text-foreground/65" data-public-copy-empty="">
      {publicCopyT(ambientCatalogLocale())(words)}
    </p>
  );
}

function CopyArticle({ copy }: { copy: PublicCopy }) {
  const locale = ambientCatalogLocale();
  const t = publicCopyT(locale);
  const title = copy.title ?? t("page.untitled");
  const day = formatAbsoluteDate(publishedDay(copy.publishedOn), Date.now(), {
    locale,
  });
  return (
    <article className="flex flex-col gap-4">
      <header className="flex flex-col gap-1.5">
        <h1 className="font-heading type-display font-medium leading-tight tracking-tight text-foreground">
          {title}
        </h1>
        <p className="type-meta text-foreground/65">
          <time dateTime={copy.publishedOn}>
            {t("page.publishedOn", { date: day })}
          </time>
        </p>
        <p className="type-meta leading-relaxed text-foreground/65">
          {t("page.readOnly")}
        </p>
      </header>
      {copy.properties.length > 0 && (
        <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-4 gap-y-1.5 border-y border-foreground/[0.06] py-3 type-caption">
          {copy.properties.map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="text-foreground/65">{humanizeToken(key)}</dt>
              <dd className="min-w-0 break-words text-foreground">
                {String(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <CopyBody copy={copy} title={title} />
    </article>
  );
}

/** The page for one token: reads the copy once, again on Try again. */
export function PublicCopyPage({ token }: { token: string }) {
  const [read, setRead] = useState<PublicCopyRead>({ state: "loading" });
  const load = useCallback(() => {
    setRead({ state: "loading" });
    let live = true;
    let base: string;
    try {
      base = podUrl();
    } catch {
      // No pod address: the read cannot be made, which is a failure, never
      // a missing copy.
      setRead({ state: "failed" });
      return () => undefined;
    }
    void readPublicCopy((input, init) => fetch(input, init), base, token).then(
      (next) => {
        if (live) setRead(next);
      }
    );
    return () => {
      live = false;
    };
  }, [token]);
  useEffect(() => load(), [load]);
  return <PublicCopyView read={read} onRetry={() => void load()} />;
}
