"use client";

/**
 * Data › Documents (founder, 17 Dec 2026, plan v4): every document the
 * person can read, in one list. This screen renders ONE list of documents
 * so the reader can find a document and open it.
 *
 * Collection template on a column: the header, ONE sticky row (search, the
 * Space and Type chips, the one filled act "New document"), then the rows.
 * Each row is ONE door to the document's page (`/open/document/<id>`). The
 * read is `documents.list`, the person's own floor (the documents of their
 * spaces and their own), never a pod-wide admin read; the Space chip lists
 * the spaces they belong to (`workspaces.list`), the same floor.
 *
 * "New document" writes through the existing door (`documents.create`, an
 * untitled text document, in the chosen space when one is chosen) and opens
 * it. No "Web page" or "From a template" yet: a blank web page has nothing
 * to edit it here, and document templates do not exist yet.
 *
 * States: loading, FAILED (Retry, never an empty list), partial (a failed
 * refresh keeps the rows read last time, with Retry), no match (Clear
 * filters), empty (an invitation to write the first one; no look is drawn
 * by default).
 */

import { addToast, Button } from "@heroui/react";
import { keepPreviousData } from "@tanstack/react-query";
import { FileText, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { formatRelative, readableError } from "../../../../lib/format";
import {
  useConsoleLocale,
  useT,
} from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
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
import { FOCUS_OUTLINE } from "../../display/_lib/focus";
import { CATALOGS } from "./copy";
import {
  DOCUMENT_TYPE_FILTERS,
  DOCUMENTS_LIMIT,
  SPACE_PARAM,
  TYPE_PARAM,
  documentSpaceWord,
  documentTypeKey,
  documentsFiltersFrom,
  documentsListInput,
  documentsListState,
  hasDocumentsFilters,
  type DocumentTypeFilter,
  type DocumentsFilters,
  type SpacesRead,
} from "./documents-model";

type DocumentRow = {
  id: string;
  title: string | null;
  type: string;
  workspaceId: string | null;
  updatedAt: Date | string;
};

export function DocumentsPage() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const searchBox = useDebouncedQuery();
  const fromLink = documentsFiltersFrom(params);
  const filters: DocumentsFilters = { search: searchBox.query, ...fromLink };
  const filtered = hasDocumentsFilters(filters);

  // A new search or filter starts the list over.
  const [offset, setOffset] = useState(0);
  const filterKey = JSON.stringify(filters);
  const [readFor, setReadFor] = useState(filterKey);
  if (readFor !== filterKey) {
    setReadFor(filterKey);
    setOffset(0);
  }

  const list = trpc.documents.list.useQuery(
    documentsListInput(filters, offset),
    { placeholderData: keepPreviousData, staleTime: 15_000, retry: false }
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
      title: t("new.untitled"),
      type: "markdown",
      ...(filters.space ? { workspaceId: filters.space } : {}),
    });

  const rows = (list.data?.documents ?? []) as DocumentRow[];
  const total = list.data?.pagination.total ?? null;
  const state = documentsListState({
    isLoading: list.isLoading,
    isError: list.isError,
    hasData: list.data !== undefined,
    rowCount: rows.length,
    filtered,
  });
  const spacesRead: SpacesRead = spaces.isError
    ? { state: "failed" }
    : spaces.data
      ? {
          state: "ready",
          names: new Map(spaces.data.map((s) => [s.id, s.name])),
        }
      : { state: "loading" };
  const spaceWord = (workspaceId: string | null) =>
    documentSpaceWord(workspaceId, spacesRead, {
      podWide: t("row.podWide"),
      unknown: t("row.spaceUnknown"),
      failed: t("row.spaceFailed"),
    });

  const clearFilters = () => {
    searchBox.setInput("");
    replaceParams((p) => {
      p.delete(SPACE_PARAM);
      p.delete(TYPE_PARAM);
    });
  };

  const title = resolveObjectNounPlural("document", locale);
  const doorClass = `rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`;

  return (
    <PageShell>
      <PageHeader title={title} description={t("description")} />

      <ListToolbar
        className="sticky top-0 z-10 -mx-1 mb-4 bg-background px-1 py-2"
        search={
          <ListSearch
            value={searchBox.input}
            onChange={searchBox.setInput}
            label={t("search.label")}
            className=""
          />
        }
        filters={
          <>
            <FilterChip
              label={t("filter.space")}
              allLabel={t("filter.space.all")}
              param={SPACE_PARAM}
              value={filters.space}
              showCount={false}
              options={(spaces.data ?? []).map((s) => ({
                id: s.id,
                label: s.name,
              }))}
            />
            <FilterChip<DocumentTypeFilter>
              label={t("filter.type")}
              allLabel={t("filter.type.all")}
              param={TYPE_PARAM}
              value={filters.type}
              showCount={false}
              options={DOCUMENT_TYPE_FILTERS.map((type) => ({
                id: type,
                label: t(documentTypeKey(type)),
              }))}
            />
          </>
        }
        primary={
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
        }
      />

      <ListCard
        title={title}
        count={total}
        loading={state === "loading"}
        isError={state === "failed"}
        onRetry={() => void list.refetch()}
        errorMessage={t("list.failed")}
        rowCount={rows.length}
        emptyMessage={
          filtered ? (
            <span className="flex flex-col items-center gap-2">
              <span>{t("list.noMatch")}</span>
              <button
                type="button"
                className={doorClass}
                onClick={clearFilters}
              >
                {t("list.clear")}
              </button>
            </span>
          ) : (
            <span className="flex flex-col items-center gap-2">
              <span>{t("list.empty")}</span>
              <button
                type="button"
                className={doorClass}
                onClick={newDocument}
                disabled={create.isPending}
              >
                {t("list.emptyAct")}
              </button>
            </span>
          )
        }
        skeletonRows={6}
        footer={
          state === "partial" ? (
            <p
              role="status"
              className="flex flex-wrap items-center gap-2 px-3 pt-3 text-[11.5px] text-foreground/65"
            >
              <span>{t("list.partial")}</span>
              <button
                type="button"
                className={doorClass}
                onClick={() => void list.refetch()}
              >
                {t("list.retry")}
              </button>
            </p>
          ) : undefined
        }
        pagination={{
          kind: "offset",
          offset,
          limit: DOCUMENTS_LIMIT,
          total: total ?? 0,
          onOffsetChange: setOffset,
        }}
      >
        <div
          aria-hidden
          className="hidden grid-cols-[auto_2fr_1fr_7rem_7rem] gap-x-3 border-b border-foreground/[0.06] px-3 pb-2 pt-1 text-[10.5px] font-medium uppercase tracking-wider text-foreground/65 sm:grid"
        >
          <span className="w-3.5" />
          <span>{t("col.title")}</span>
          <span>{t("col.space")}</span>
          <span>{t("col.type")}</span>
          <span>{t("col.changed")}</span>
        </div>
        <ul className="flex flex-col" aria-label={title}>
          {rows.map((row) => {
            const where = spaceWord(row.workspaceId);
            const type = t(documentTypeKey(row.type));
            const changed = formatRelative(row.updatedAt);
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
                  className={`grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-0.5 rounded-md px-3 py-2 hover:bg-content2/30 sm:grid-cols-[auto_2fr_1fr_7rem_7rem] ${FOCUS_OUTLINE}`}
                >
                  <FileText
                    className="h-3.5 w-3.5 shrink-0 text-foreground/35"
                    aria-hidden
                  />
                  <span className="truncate text-[12.5px] text-foreground">
                    {row.title?.trim() || (
                      <span className="italic text-foreground/65">
                        {t("row.untitled")}
                      </span>
                    )}
                  </span>
                  {/* Phone: one quiet line under the title. */}
                  <span className="col-start-2 truncate text-[11px] text-foreground/65 sm:hidden">
                    {[where, type, t("row.changed", { when: changed })]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <span className="hidden truncate text-[11.5px] text-foreground/65 sm:block">
                    {where}
                  </span>
                  <span className="hidden truncate text-[11.5px] text-foreground/65 sm:block">
                    {type}
                  </span>
                  <span className="hidden truncate text-[11.5px] text-foreground/65 sm:block">
                    {changed}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </ListCard>
    </PageShell>
  );
}
