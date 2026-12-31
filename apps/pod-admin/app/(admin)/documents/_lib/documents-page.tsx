"use client";

/**
 * Data › Documents (founder, 17 Dec 2026, plan v4): every document the
 * person can read, in one list. This screen renders ONE list of documents
 * so the reader can find a document and open it.
 *
 * Collection template on the wide column Views and Building blocks use
 * (founder, 20 Dec 2026: one frame for the four collection pages): the
 * header, ONE row of controls (search, the Space and Type chips, the one
 * filled act "New document"), then a flat list (no card in a card, no second
 * heading under the H1) and "Load more" (an infinite list, page-grammar §1). Each row, or card, is
 * ONE door to the document's page (`/open/document/<id>`).
 *
 * Grid or list (founder, 18 Dec 2026): the person's ONE gallery / list
 * choice, the very switch and preference Display's lists use
 * (`useDisplayLayout`, `DisplayLayoutSwitch`: `uiPreferences.viewModes`
 * context `display`, so the choice follows the person); it sits in the
 * row, between the filters and the primary. A card shows the title,
 * the type's mark and word, the space (a door to it) and when it changed. The read is
 * `documents.list`, the person's own floor (the documents of their spaces
 * and their own), never a pod-wide admin read, so a member opens it too
 * (founder, 17 Dec 2026, plan v4 D5); the Space chip lists the spaces they
 * belong to (`workspaces.list`), the same floor.
 *
 * "New document" writes through the existing door (`documents.create`: a
 * text document named "Untitled document", since the door requires a
 * title; in the chosen space when one is chosen) and opens it. It is drawn
 * only where the person may write: outside every space, or a space where
 * their role writes (`canCreateDocumentIn`). No "HTML page" or "From a
 * template" yet: a blank HTML page has nothing to edit it here, and document
 * templates do not exist yet. HTML pages are the Pages preset of this same
 * component (`preset="pages"`, `/pages`).
 *
 * States: loading (a change of filters starts a new list, never showing the
 * old filters' rows), FAILED (Retry, never an empty list), partial (a
 * failed refresh keeps the rows read last time, with Retry), more failed
 * ("Load more" failed: the rows stay, with Retry), no match (Clear
 * filters), empty (an invitation to write the first one; no look is drawn
 * by default).
 *
 * The Pages list is also a section of Interfaces (`PagesSection`): the same
 * list, capped, as rows, with its heading and a door to `/pages`.
 */

import { addToast, Button } from "@heroui/react";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import {
  resolveDocumentFormatLabel,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { formatRelative, readableError } from "../../../../lib/format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { navHref } from "../../../../lib/console-nav";
import { trpc } from "../../../../lib/trpc";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import {
  FilterChip,
  ListCard,
  ListToolbar,
  PageHeader,
} from "../../components/list-page";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { PageShell } from "../../components/page-header";
import { SectionHead } from "../../components/section-head";
import { en as hubEn, fr as hubFr } from "../../components/section-hub-copy";
import { GALLERY_GRID, GalleryCard } from "../../components/gallery-card";
import { DisplayLayoutSwitch } from "../../display/_lib/display-toolbar";
import { FOCUS_OUTLINE } from "../../display/_lib/focus";
import { useDisplayLayout } from "../../display/_lib/use-display-layout";
import {
  CardPreview,
  TypeGlyph,
  typeMark,
} from "../../components/card-preview";
import { CATALOGS } from "./copy";
import {
  DOCUMENT_TYPE_FILTERS,
  SPACE_PARAM,
  TYPE_PARAM,
  canCreateDocumentIn,
  distinctById,
  documentSpaceWord,
  documentsFiltersFrom,
  documentsListState,
  documentsPageQuery,
  hasDocumentsFilters,
  nextDocumentsCursor,
  type DocumentTypeFilter,
  type DocumentsFilters,
  type DocumentsPreset,
  type SpacesRead,
} from "./documents-model";
import { ResourceRowError } from "../../components/resource-row";

/**
 * The list's columns (Pages has no Type: every row is a page). Whole class
 * names, so Tailwind sees them.
 */
const listColumns = (isPages: boolean) =>
  isPages
    ? "grid-cols-[auto_2fr_1fr_7rem]"
    : "grid-cols-[auto_2fr_1fr_7rem_7rem]";
const rowColumns = (isPages: boolean) =>
  isPages
    ? "sm:grid-cols-[auto_2fr_1fr_7rem]"
    : "sm:grid-cols-[auto_2fr_1fr_7rem_7rem]";

/** The Data page's line for Documents is this page's description: one sentence. */
const HUB = { en: hubEn, fr: hubFr };

type DocumentRow = {
  id: string;
  title: string | null;
  type: string;
  workspaceId: string | null;
  updatedAt: Date | string;
};

/**
 * The ONE collection, two presets (founder, 19-20 Dec 2026): `documents`
 * lists text and files, `pages` lists HTML pages. The preset fixes the
 * formats the read asks for, the page's own words, whether the Type chip is
 * drawn (a Pages list has one format) and whether the act "New document" is
 * offered (nothing here can edit a blank web page: an empty Pages list
 * invites the person to ask their AI).
 */
export function DocumentsPage({
  preset = "documents",
}: {
  preset?: DocumentsPreset;
}) {
  return <DocumentsCollection preset={preset} />;
}

/** How many pages the Interfaces section draws before "Show all pages". */
export const PAGES_SECTION_CAP = 8;

export function PagesSection() {
  return <DocumentsCollection preset="pages" cap={PAGES_SECTION_CAP} />;
}

function DocumentsCollection({
  preset,
  cap,
}: {
  preset: DocumentsPreset;
  /** Set = a section of another page: the first `cap` rows, no page frame. */
  cap?: number;
}) {
  const section = cap !== undefined;
  const isPages = preset === "pages";
  const t = useT(CATALOGS);
  const hub = useT(HUB);
  const locale = useConsoleLocale();
  const router = useRouter();
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const searchBox = useDebouncedQuery();
  const chosenLayout = useDisplayLayout().layout;
  const layout = section ? "list" : chosenLayout;
  const filters: DocumentsFilters = {
    search: searchBox.query,
    ...documentsFiltersFrom(params),
    // Pages has one format: a stale `?type=` narrows nothing there.
    ...(isPages ? { type: null } : {}),
  };
  const filtered = hasDocumentsFilters(filters);

  // One list per set of filters: no placeholder, so a new filter never
  // draws the old filter's rows as its own (loading, then its answer).
  const list = trpc.documents.list.useInfiniteQuery(
    documentsPageQuery(filters, preset),
    {
      getNextPageParam: nextDocumentsCursor,
      staleTime: 15_000,
      retry: false,
    }
  );
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  useEffect(() => {
    if (list.error) redirectToLoginIfUnauthorized(list.error);
  }, [list.error]);

  const create = trpc.documents.create.useMutation({
    onSuccess: (res) => {
      router.push(
        openIn({ kind: "object", objectKind: "document", id: res.document.id })
          .href
      );
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: t("new.failed"),
        description: readableError(err.message),
        color: "danger",
      });
    },
  });
  const newDocument = () =>
    create.mutate({
      // `documents.create` requires a title; the row says the same words.
      title: words.untitled,
      type: "markdown",
      ...(filters.space ? { workspaceId: filters.space } : {}),
    });

  const pages = list.data?.pages ?? [];
  // Each row once, even if two pages ever answered the same one.
  const read = distinctById(pages.flatMap((p) => p.documents) as DocumentRow[]);
  const rows = section ? read.slice(0, cap) : read;
  const total = pages[0]?.pagination.total ?? null;
  const state = documentsListState({
    isError: list.isError,
    hasData: list.data !== undefined,
    nextPageFailed: list.isFetchNextPageError,
    rowCount: rows.length,
    filtered,
  });
  const spacesRead: SpacesRead = spaces.isError
    ? { state: "failed" }
    : spaces.data
      ? {
          state: "ready",
          names: new Map(spaces.data.map((s) => [s.id, s.name])),
          roles: new Map(spaces.data.map((s) => [s.id, s.role ?? null])),
        }
      : { state: "loading" };
  // New document only where it can write: never a button that fails.
  const canCreate = !isPages && canCreateDocumentIn(filters.space, spacesRead);
  const why = readableError(list.error?.message);
  const spaceWord = (workspaceId: string | null) =>
    documentSpaceWord(workspaceId, spacesRead, {
      noSpace: t("row.noSpace"),
      unknown: t("row.spaceUnknown"),
      failed: t("row.spaceFailed"),
    });

  // A preset's own words, key by key (never a find-and-replace on the other's).
  const words = {
    search: isPages ? t("pages.search.label") : t("search.label"),
    untitled: isPages ? t("pages.row.untitled") : t("row.untitled"),
    failed: isPages ? t("pages.list.failed") : t("list.failed"),
    partial: isPages ? t("pages.list.partial") : t("list.partial"),
    moreFailed: isPages ? t("pages.list.moreFailed") : t("list.moreFailed"),
    noMatch: isPages ? t("pages.list.noMatch") : t("list.noMatch"),
    empty: isPages ? t("pages.list.empty") : t("list.empty"),
    failedWhy: (why: string) =>
      isPages
        ? t("pages.list.failedWhy", { why })
        : t("list.failedWhy", { why }),
  };

  const clearFilters = () => {
    searchBox.setInput("");
    replaceParams((p) => {
      p.delete(SPACE_PARAM);
      p.delete(TYPE_PARAM);
    });
  };

  const title = isPages
    ? t("pages.title")
    : resolveObjectNounPlural("document", locale);
  const quiet = (label: string, onPress: () => void, disabled = false) => (
    <Button
      size="sm"
      variant="light"
      radius="md"
      className="h-7 min-w-0 px-2 font-medium underline decoration-foreground/30 underline-offset-2"
      isDisabled={disabled}
      onPress={onPress}
    >
      {label}
    </Button>
  );

  const body = (
    <>
      <ListToolbar
        className="mb-4"
        wrap
        search={
          <ListSearch
            value={searchBox.input}
            onChange={searchBox.setInput}
            label={words.search}
            className=""
          />
        }
        filters={
          <>
            {spaces.isError ? (
              // A failed read is said, with its way back: never an empty
              // list of spaces.
              <Button
                size="sm"
                variant="flat"
                radius="md"
                className="h-8 shrink-0"
                aria-label={`${t("filter.space.failed")}: ${t("filter.space.retry")}`}
                onPress={() => void spaces.refetch()}
              >
                {t("filter.space.failed")} · {t("filter.space.retry")}
              </Button>
            ) : spaces.data ? (
              <FilterChip
                label={t("filter.space")}
                allLabel={t("filter.space.all")}
                param={SPACE_PARAM}
                value={filters.space}
                showCount={false}
                options={spaces.data.map((s) => ({
                  id: s.id,
                  label: s.name,
                }))}
              />
            ) : null}
            {!isPages && (
              <FilterChip<DocumentTypeFilter>
                label={t("filter.type")}
                allLabel={t("filter.type.all")}
                param={TYPE_PARAM}
                value={filters.type}
                showCount={false}
                options={DOCUMENT_TYPE_FILTERS.map((type) => ({
                  id: type,
                  // Text is the format we write and read; File is "any
                  // other": a PDF, a Word document, a source file.
                  label: resolveDocumentFormatLabel(
                    type === "text" ? "markdown" : "other",
                    locale
                  ),
                }))}
              />
            )}
          </>
        }
        tabs={section ? undefined : <DisplayLayoutSwitch />}
        primary={
          canCreate && (
            <Button
              color="primary"
              size="sm"
              radius="md"
              startContent={<Plus className="h-3.5 w-3.5" aria-hidden />}
              isLoading={create.isPending}
              onPress={newDocument}
            >
              {t("new.label")}
            </Button>
          )
        }
      />

      <ListCard
        variant="flat"
        hideTitle
        title={title}
        count={total}
        loading={state === "loading"}
        isError={state === "failed"}
        onRetry={() => void list.refetch()}
        errorMessage={why ? words.failedWhy(why) : words.failed}
        rowCount={rows.length}
        emptyMessage={
          <span className="flex flex-col items-center gap-2">
            <span>{filtered ? words.noMatch : words.empty}</span>
            {filtered
              ? quiet(t("list.clear"), clearFilters)
              : canCreate &&
                quiet(t("list.emptyAct"), newDocument, create.isPending)}
          </span>
        }
        skeletonRows={6}
        footer={
          state === "partial" || state === "moreFailed" ? (
            <div className="px-3 pt-3">
              <ResourceRowError
                compact
                message={state === "partial" ? words.partial : words.moreFailed}
                onRetry={() =>
                  state === "partial"
                    ? void list.refetch()
                    : void list.fetchNextPage()
                }
              />
            </div>
          ) : undefined
        }
        pagination={
          section
            ? undefined
            : {
                kind: "more",
                hasNext: !!list.hasNextPage && state !== "moreFailed",
                isFetchingNext: list.isFetchingNextPage,
                onLoadMore: () => void list.fetchNextPage(),
              }
        }
      >
        {layout === "gallery" ? (
          <ul className={GALLERY_GRID} aria-label={title}>
            {rows.map((row) => {
              const type = resolveDocumentFormatLabel(row.type, locale);
              const mark = typeMark(
                "document",
                row.type,
                isPages ? t("pages.type") : type
              );
              const space = spaceWord(row.workspaceId);
              const changed = t("row.changed", {
                when: formatRelative(row.updatedAt),
              });
              // The space is a door only when it is a space the person can
              // name; otherwise it is the plain word, never a dead link.
              const spaceName =
                row.workspaceId && spacesRead.state === "ready"
                  ? spacesRead.names.get(row.workspaceId)
                  : undefined;
              return (
                <li key={row.id} className="contents">
                  <GalleryCard
                    href={
                      openIn({
                        kind: "object",
                        objectKind: "document",
                        id: row.id,
                      }).href
                    }
                    Icon={mark.Icon}
                    color={mark.color}
                    title={row.title?.trim() || words.untitled}
                    chip={isPages ? undefined : type}
                    preview={<CardPreview mark={mark} />}
                    foot={spaceName ? changed : [space, changed].join(" · ")}
                    actions={
                      row.workspaceId && spaceName ? (
                        <Link
                          href={
                            openIn({
                              kind: "object",
                              objectKind: "workspace",
                              id: row.workspaceId,
                            }).href
                          }
                          prefetch={false}
                          className={`block max-w-[10rem] truncate rounded-md bg-foreground/[0.06] px-2 py-0.5 type-label text-foreground/75 hover:bg-foreground/10 ${FOCUS_OUTLINE}`}
                        >
                          {spaceName}
                        </Link>
                      ) : undefined
                    }
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <>
            <div
              aria-hidden
              className={`hidden ${listColumns(isPages)} gap-x-3 border-b border-foreground/[0.06] px-3 pb-2 pt-1 type-label font-medium uppercase tracking-wider text-foreground/65 sm:grid`}
            >
              <span className="w-6" />
              <span>{t("col.title")}</span>
              <span>{t("col.space")}</span>
              {!isPages && <span>{t("col.type")}</span>}
              <span>{t("col.changed")}</span>
            </div>
            <ul className="flex flex-col" aria-label={title}>
              {rows.map((row) => {
                const where = spaceWord(row.workspaceId);
                const type = resolveDocumentFormatLabel(row.type, locale);
                const changed = formatRelative(row.updatedAt);
                const mark = typeMark(
                  "document",
                  row.type,
                  isPages ? t("pages.type") : type
                );
                return (
                  <li key={row.id}>
                    <Link
                      href={
                        openIn({
                          kind: "object",
                          objectKind: "document",
                          id: row.id,
                        }).href
                      }
                      className={`grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-0.5 rounded-md px-3 py-2 hover:bg-content2/30 ${rowColumns(isPages)} ${FOCUS_OUTLINE}`}
                    >
                      <TypeGlyph Icon={mark.Icon} color={mark.color} />
                      <span className="truncate type-meta text-foreground">
                        {row.title?.trim() || (
                          <span className="italic text-foreground/65">
                            {words.untitled}
                          </span>
                        )}
                      </span>
                      {/* Phone: one quiet line under the title. */}
                      <span className="col-start-2 truncate type-label text-foreground/65 sm:hidden">
                        {[
                          where,
                          isPages ? null : type,
                          t("row.changed", { when: changed }),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      <span className="hidden truncate type-meta text-foreground/65 sm:block">
                        {where}
                      </span>
                      {!isPages && (
                        <span className="hidden truncate type-meta text-foreground/65 sm:block">
                          {type}
                        </span>
                      )}
                      <span className="hidden truncate type-meta text-foreground/65 sm:block">
                        {changed}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </ListCard>
    </>
  );

  if (section) {
    return (
      <section className="flex flex-col gap-3">
        <SectionHead
          title={title}
          fact={total}
          door={
            total
              ? {
                  href: filters.space
                    ? `${navHref("pages")}?${SPACE_PARAM}=${filters.space}`
                    : navHref("pages"),
                  label: t("pages.showAll"),
                }
              : undefined
          }
        />
        <div>{body}</div>
      </section>
    );
  }
  return (
    <PageShell width="wide">
      <PageHeader
        title={title}
        description={isPages ? t("pages.description") : hub("page.documents")}
      />
      {body}
    </PageShell>
  );
}
