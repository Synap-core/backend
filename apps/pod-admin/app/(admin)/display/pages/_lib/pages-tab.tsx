"use client";

/**
 * Display › Pages: every HTML artifact of the pod and every document attached
 * to an object as its surface (`documents.adminListPages`, pod admin, every
 * space), with its type, space and how many objects carry it. Open lands on
 * `/open/document/:id`, where the page runs in its sandboxed frame.
 */

import { Button } from "@heroui/react";
import { keepPreviousData } from "@tanstack/react-query";
import { Building2, Globe } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { formatRelative } from "../../../../../lib/format";
import { openIn } from "../../../../../lib/open-in";
import { kindIcon } from "../../../../_lib/object/kind-icon";
import {
  FilterChip,
  ListCard,
  ListToolbar,
} from "../../../components/list-page";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../../components/list-search-box";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { ResourceRow } from "../../../components/resource-row";
import { StatusPill } from "../../../components/status-pill";
import { DisplayToolbarEnd } from "../../_lib/display-toolbar";
import { useDisplayLayout } from "../../_lib/use-display-layout";
import { CATALOGS } from "./copy";
import {
  pageSecondary,
  pageTitle,
  pagesFilterInput,
  type AdminPageRow,
  type AttachedFilter,
  type PageTypeFilter,
} from "./pages-model";

const LIMIT = 50;
const POD_WIDE = "pod-wide";
const PageIcon = kindIcon("document");

/** A page's own page: where it runs in its sandboxed frame. */
function pageHref(row: AdminPageRow): string {
  return openIn({ kind: "object", objectKind: "document", id: row.id }).href;
}

export function PagesTab() {
  const t = useT(CATALOGS);
  const searchBox = useDebouncedQuery();
  const [scope, setScope] = useState<string | null>(null);
  const [type, setType] = useState<PageTypeFilter | null>(null);
  const [attached, setAttached] = useState<AttachedFilter | null>(null);
  const [offset, setOffset] = useState(0);
  const { layout } = useDisplayLayout();

  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const workspaceId =
    scope === null ? undefined : scope === POD_WIDE ? null : scope;
  const page = trpc.documents.adminListPages.useQuery(
    {
      limit: LIMIT,
      offset,
      ...(searchBox.query ? { search: searchBox.query } : {}),
      ...pagesFilterInput({ type, attached }),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    },
    { placeholderData: keepPreviousData, staleTime: 15_000 }
  );

  useEffect(() => {
    if (page.error) redirectToLoginIfUnauthorized(page.error);
  }, [page.error]);

  const rows = (page.data?.items ?? []) as AdminPageRow[];
  const filtered =
    !!searchBox.query || scope !== null || type !== null || attached !== null;
  const words = {
    html: t("type.html"),
    document: t("type.document"),
    podWide: t("row.podWide"),
    attachedTo: (n: number) => t("row.attachedTo", { n }),
    notAttached: t("row.notAttached"),
    changed: (when: string) => t("row.changed", { when }),
  };

  return (
    <>
      <ListToolbar
        search={
          <ListSearch
            value={searchBox.input}
            onChange={(v) => {
              setOffset(0);
              searchBox.setInput(v);
            }}
            label={t("search")}
            className=""
          />
        }
        filters={
          <>
            <FilterChip<PageTypeFilter>
              label={t("filter.type")}
              allLabel={t("filter.type.all")}
              value={type}
              onChange={(next) => {
                setOffset(0);
                setType(next);
              }}
              showCount={false}
              options={[
                { id: "html", label: t("type.html") },
                { id: "document", label: t("type.document") },
              ]}
            />
            <FilterChip
              label={t("filter.space")}
              allLabel={t("filter.space.all")}
              value={scope}
              onChange={(next) => {
                setOffset(0);
                setScope(next);
              }}
              options={[
                { id: POD_WIDE, label: t("filter.space.podWide"), icon: Globe },
                ...(spaces.data ?? []).map((s) => ({
                  id: s.id,
                  label: s.name,
                  icon: Building2,
                })),
              ]}
            />
            <FilterChip<AttachedFilter>
              label={t("filter.attached")}
              allLabel={t("filter.attached.all")}
              value={attached}
              onChange={(next) => {
                setOffset(0);
                setAttached(next);
              }}
              showCount={false}
              options={[
                { id: "yes", label: t("attached.yes") },
                { id: "no", label: t("attached.no") },
              ]}
            />
          </>
        }
        tabs={<DisplayToolbarEnd />}
      />

      <ListCard
        title={t("list.title")}
        hint={t("list.hint")}
        count={page.data?.total ?? null}
        loading={page.isLoading}
        isError={page.isError}
        onRetry={() => void page.refetch()}
        errorMessage={t("list.failed")}
        rowCount={rows.length}
        emptyMessage={filtered ? t("list.emptyFiltered") : t("list.empty")}
        skeletonRows={5}
        pagination={{
          kind: "offset",
          offset,
          limit: LIMIT,
          total: page.data?.total ?? 0,
          onOffsetChange: setOffset,
        }}
      >
        {layout === "gallery" ? (
          <div className={GALLERY_GRID}>
            {rows.map((row) => (
              <div key={row.id} data-row-id={row.id} className="contents">
                <GalleryCard
                  href={pageHref(row)}
                  Icon={PageIcon}
                  title={pageTitle(row, t("row.untitled"))}
                  chip={row.type === "html" ? words.html : words.document}
                  description={pageSecondary(
                    row,
                    formatRelative(row.updatedAt),
                    words,
                    { withType: false }
                  )}
                  foot={
                    row.attachedCount > 0 ? (
                      <StatusPill kind="healthy" label={t("mark.attached")} />
                    ) : undefined
                  }
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="-mx-2 flex flex-col divide-y divide-foreground/[0.05]">
            {rows.map((row) => {
              const title = pageTitle(row, t("row.untitled"));
              return (
                <div key={row.id} data-row-id={row.id}>
                  <ResourceRow
                    Icon={PageIcon}
                    primary={title}
                    secondary={pageSecondary(
                      row,
                      formatRelative(row.updatedAt),
                      words
                    )}
                    status={
                      row.attachedCount > 0
                        ? { kind: "healthy", label: t("mark.attached") }
                        : undefined
                    }
                    wrap
                    actions={
                      <Button
                        as={Link}
                        href={pageHref(row)}
                        size="sm"
                        variant="light"
                        radius="md"
                        className="text-foreground/65"
                        aria-label={`${t("action.open")} ${title}`}
                      >
                        {t("action.open")}
                      </Button>
                    }
                  />
                </div>
              );
            })}
          </div>
        )}
      </ListCard>
    </>
  );
}
