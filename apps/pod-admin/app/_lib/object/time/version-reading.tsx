"use client";

/**
 * A past version of a document on its own page (versions plan b24e4f1a,
 * Track 2 slice 4), named by the page's address (`version-address.ts`):
 *
 *   ?at=<ref>               that version, READ-ONLY, under one bar that says
 *                           so ("You are reading release 2, not the latest")
 *                           with Back to working copy; the editor is never
 *                           mounted and nothing offers an edit. A draft also
 *                           offers Make release (the pod decides who may).
 *                           Older than the document's release, the bar also
 *                           says so and opens that release.
 *   ?compare=<ref>[&at=…]   what changed between two versions (the working
 *                           copy when `at` is absent): the counts first, the
 *                           changes on demand, drawn by the ONE text diff the
 *                           proposed changes use (`TextDiff`).
 *
 * Every read is `documents.getAt`: a non-latest read carries no edit
 * `revision`, so nothing here can write over newer work. A ref that names no
 * version of this document is said, never shown as the working copy.
 */

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Button } from "@heroui/react";
import { ArrowLeft, GitCompare } from "lucide-react";
import { formatDateTime } from "@synap-core/types/value-format";
import type { TFunction } from "@synap-core/types/i18n";
import { trpc } from "../../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { DocumentContentSection } from "../content/content-block";
import { TextDiff } from "../content/document-changes";
import {
  lineCounts,
  lineDiff,
  textChanges,
} from "../content/document-changes-model";
import { documentContent, documentFormat } from "../content/document-model";
import { TIME_CATALOGS, type en } from "./copy";
import { MakeRelease } from "./make-release";
import { useDocumentVersions } from "./use-document-versions";
import { readingOn } from "./versions-model";
import { WORKING_COPY, type VersionAddress } from "./version-address";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { readableError } from "../../../../lib/format";

type T = TFunction<typeof en>;

/** The slice of a `documents.getAt` answer this reads. */
interface AtAnswer {
  document: {
    id: string;
    type: string;
    mimeType: string | null;
    workspaceId: string | null;
  };
  content: string;
  contentOmitted?: "binary";
  at: {
    isLatest: boolean;
    versionId: string | null;
    createdAt: Date | string | null;
    release: { number: number; label: string | null } | null;
  };
}

interface AtQuery {
  data: unknown;
  error: { message?: string; data?: { code?: string } | null } | null;
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => unknown;
}

/** Focus the page's `<main>` (made focusable for this one move). */
function focusPage() {
  requestAnimationFrame(() => {
    const main = document.querySelector<HTMLElement>("main");
    if (!main) return;
    if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
    main.focus();
  });
}

/** A side of a read or a compare, in words ("release 2", "the working copy"). */
export function versionName(
  at: AtAnswer["at"] | null,
  t: T,
  locale: ReturnType<typeof useConsoleLocale>
): string {
  if (!at || at.isLatest) return t("name.working");
  if (at.release)
    return at.release.label
      ? t("name.releaseLabel", {
          n: at.release.number,
          label: at.release.label,
        })
      : t("name.release", { n: at.release.number });
  return t("name.draft", {
    when: formatDateTime(at.createdAt ?? "", Date.now(), { locale }),
  });
}

/** The bar's sentence: what is read, and that it is not the latest. */
function readingSentence(
  at: AtAnswer["at"],
  t: T,
  locale: ReturnType<typeof useConsoleLocale>
): string {
  if (at.release)
    return at.release.label
      ? t("reading.releaseLabel", {
          n: at.release.number,
          label: at.release.label,
        })
      : t("reading.release", { n: at.release.number });
  return t("reading.draft", {
    when: formatDateTime(at.createdAt ?? "", Date.now(), { locale }),
  });
}

function BarShell({
  children,
  barRef,
}: {
  children: ReactNode;
  barRef?: Ref<HTMLDivElement>;
}) {
  const t = useT(TIME_CATALOGS);
  return (
    <div
      ref={barRef}
      tabIndex={-1}
      role="region"
      aria-label={t("reading.label")}
      data-version-bar=""
      className="mb-4 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-foreground/[0.1] bg-foreground/[0.03] px-3 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
    >
      {children}
    </div>
  );
}

function BackButton({ go, t }: { go: (a: VersionAddress) => void; t: T }) {
  return (
    <Button
      size="sm"
      color="primary"
      radius="full"
      data-version-back=""
      startContent={<ArrowLeft aria-hidden className="h-3.5 w-3.5" />}
      onPress={() => {
        go(WORKING_COPY);
        focusPage();
      }}
    >
      {t("reading.back")}
    </Button>
  );
}

/** A read that did not answer: missing (no such version) or failed (Try again). */
function VersionUnread({
  query,
  go,
  t,
}: {
  query: AtQuery;
  go: (a: VersionAddress) => void;
  t: T;
}) {
  const missing = query.error?.data?.code === "NOT_FOUND";
  const said =
    query.error?.data?.code === "BAD_REQUEST"
      ? readableError(query.error.message)
      : undefined;
  return (
    <BarShell>
      <div
        data-version-failed={missing ? "missing" : "failed"}
        className="min-w-0 flex-1"
      >
        {missing ? (
          <p role="alert" className="type-caption text-foreground">
            {t("reading.missing")}
          </p>
        ) : (
          <ResourceRowError
            message={t("reading.failed")}
            hint={
              said ? (
                <span className="block type-meta text-foreground/70">
                  {said}
                </span>
              ) : null
            }
            retrying={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        )}
      </div>
      <BackButton go={go} t={t} />
    </BarShell>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div
      data-version-reading="loading"
      aria-busy="true"
      aria-label={label}
      className="flex flex-col gap-2"
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-3 w-4/5 rounded bg-foreground/[0.06] motion-safe:animate-pulse"
        />
      ))}
    </div>
  );
}

export function VersionReading({
  documentId,
  address,
  go,
  canRelease,
  title,
  viewerId,
}: {
  documentId: string;
  address: VersionAddress;
  go: (next: VersionAddress) => void;
  /** The person may edit the document: Make release is offered on a draft. */
  canRelease: boolean;
  /** The document's name (a running page's accessible name). */
  title: string;
  viewerId: string | null;
}) {
  if (address.compare !== null)
    return (
      <VersionCompare
        documentId={documentId}
        address={address}
        compare={address.compare}
        go={go}
      />
    );
  return (
    <VersionRead
      documentId={documentId}
      at={address.at ?? "latest"}
      go={go}
      canRelease={canRelease}
      title={title}
      viewerId={viewerId}
    />
  );
}

function VersionRead({
  documentId,
  at,
  go,
  canRelease,
  title,
  viewerId,
}: {
  documentId: string;
  at: string;
  go: (next: VersionAddress) => void;
  canRelease: boolean;
  title: string;
  viewerId: string | null;
}) {
  const t = useT(TIME_CATALOGS);
  const locale = useConsoleLocale();
  const barRef = useRef<HTMLDivElement>(null);
  const query = trpc.documents.getAt.useQuery(
    { documentId, at, format: "raw" },
    { retry: false, staleTime: 60_000 }
  ) as unknown as AtQuery;
  const versions = useDocumentVersions(documentId, viewerId);
  const made = useCallback(() => {
    requestAnimationFrame(() => barRef.current?.focus());
  }, []);

  if (query.isLoading) return <Loading label={t("reading.loading")} />;
  if (query.error) return <VersionUnread query={query} go={go} t={t} />;
  const answer = query.data as AtAnswer;
  const isDraft = !answer.at.isLatest && !answer.at.release;
  const content = documentContent(null, answer);
  const model = versions.model;
  const newer = readingOn(model, answer.at.versionId ?? at)?.newer ?? null;

  return (
    <div data-version-reading="read" className="flex h-full min-h-0 flex-col">
      <BarShell barRef={barRef}>
        <p
          role="status"
          data-version-sentence=""
          className="min-w-0 flex-1 type-caption text-foreground"
        >
          {readingSentence(answer.at, t, locale)}{" "}
          <span className="whitespace-nowrap rounded-full border border-foreground/15 px-1.5 type-meta text-foreground/70">
            {t("reading.readOnly")}
          </span>
          {newer && (
            <span data-version-newer-said="" className="block">
              {t("newer.exists", { n: newer.number })}
            </span>
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          {newer && (
            <Button
              size="sm"
              variant="flat"
              radius="full"
              data-version-newer={newer.id}
              onPress={() => go({ at: newer.id, compare: null })}
            >
              {t("newer.open")}
            </Button>
          )}
          <Button
            size="sm"
            variant="flat"
            radius="full"
            data-version-compare=""
            startContent={<GitCompare aria-hidden className="h-3.5 w-3.5" />}
            onPress={() => go({ at: null, compare: answer.at.versionId ?? at })}
          >
            {t("reading.compare")}
          </Button>
          {isDraft &&
            canRelease &&
            answer.at.versionId &&
            model.status === "ok" && (
              <MakeRelease
                documentId={documentId}
                versionId={answer.at.versionId}
                nextNumber={model.nextReleaseNumber}
                source={{ kind: "draft" }}
                name={versionName(answer.at, t, locale)}
                t={t}
                onMade={made}
              />
            )}
          <BackButton go={go} t={t} />
        </div>
      </BarShell>
      <div className="min-h-0 flex-1">
        <DocumentContentSection
          content={content}
          measure="wide"
          frameTitle={title}
          onRetry={() => void query.refetch()}
        />
      </div>
    </div>
  );
}

function VersionCompare({
  documentId,
  address,
  compare,
  go,
}: {
  documentId: string;
  address: VersionAddress;
  compare: string;
  go: (next: VersionAddress) => void;
}) {
  const t = useT(TIME_CATALOGS);
  const locale = useConsoleLocale();
  const [open, setOpen] = useState(false);
  const one = trpc.documents.getAt.useQuery(
    { documentId, at: compare, format: "raw" },
    { retry: false, staleTime: 60_000 }
  ) as unknown as AtQuery;
  const two = trpc.documents.getAt.useQuery(
    { documentId, at: address.at ?? "latest", format: "raw" },
    { retry: false, staleTime: 60_000 }
  ) as unknown as AtQuery;
  const a = one.data as AtAnswer | undefined;
  const b = two.data as AtAnswer | undefined;

  // The older side is "before": the working copy is always the newer one.
  const sides = useMemo(() => {
    if (!a || !b) return null;
    const time = (x: AtAnswer) =>
      x.at.isLatest
        ? Number.POSITIVE_INFINITY
        : Date.parse(String(x.at.createdAt ?? "")) || 0;
    return time(a) <= time(b)
      ? { before: a, after: b }
      : { before: b, after: a };
  }, [a, b]);

  const diff = useMemo(() => {
    if (!sides) return null;
    const { before, after } = sides;
    const type = after.document.type;
    if (
      before.contentOmitted ||
      after.contentOmitted ||
      documentFormat(type, after.document.mimeType) === null
    )
      return { comparable: false as const };
    const lines = textChanges(before.content, after.content);
    const counts = lineCounts(lineDiff(before.content, after.content));
    return {
      comparable: true as const,
      code: type !== "markdown",
      change: { before: before.content, after: after.content, lines },
      counts,
      blocks: lines.filter((l) => l.op !== "same").length,
      same: counts.added === 0 && counts.removed === 0,
    };
  }, [sides]);

  if (one.isLoading || two.isLoading)
    return <Loading label={t("compare.loading")} />;
  if (one.error) return <VersionUnread query={one} go={go} t={t} />;
  if (two.error) return <VersionUnread query={two} go={go} t={t} />;
  if (!sides || !diff) return <Loading label={t("compare.loading")} />;

  const from = versionName(sides.before.at, t, locale);
  const to = versionName(sides.after.at, t, locale);
  return (
    <div data-version-reading="compare" className="flex flex-col">
      <BarShell>
        <p
          role="status"
          data-version-sentence=""
          className="min-w-0 flex-1 type-caption text-foreground"
        >
          {t("compare.title", { from, to })}{" "}
          <span className="whitespace-nowrap rounded-full border border-foreground/15 px-1.5 type-meta text-foreground/70">
            {t("reading.readOnly")}
          </span>
        </p>
        <BackButton go={go} t={t} />
      </BarShell>
      {!diff.comparable ? (
        <p data-compare="cannot" className="type-caption text-foreground/75">
          {t("compare.cannot")}
        </p>
      ) : diff.same ? (
        <p data-compare="same" className="type-caption text-foreground/75">
          {t("compare.same")}
        </p>
      ) : (
        <div data-compare="changes" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="type-caption text-foreground">
              {t("compare.lines", {
                added: diff.counts.added,
                removed: diff.counts.removed,
              })}
              {diff.code ? null : (
                <span className="text-foreground/70">
                  {" · "}
                  {t("compare.blocks", { n: diff.blocks })}
                </span>
              )}
            </p>
            <Button
              size="sm"
              variant="flat"
              radius="full"
              data-compare-toggle=""
              aria-expanded={open}
              onPress={() => setOpen((o) => !o)}
            >
              {open ? t("compare.hide") : t("compare.show")}
            </Button>
          </div>
          {open && <TextDiff change={diff.change} code={diff.code} />}
        </div>
      )}
    </div>
  );
}

export type { AtAnswer };
