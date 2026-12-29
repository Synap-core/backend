"use client";

/**
 * A member's records: search, Type and Space, then one paged table of
 * `/open/entity/<id>` doors. Used by the member's Entities and Data pages.
 *
 * Person-filtered reads only: `entities.list` (the caller's read floor),
 * `entities.get` for a `?focus=` row outside the page, `workspaces.list`
 * (their spaces). No delete: the console's delete acts are pod-admin ones.
 */
import { keepPreviousData } from "@tanstack/react-query";
import { Building2, Globe } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  resolveObjectIdentity,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { formatRelative, isUuid } from "../../../../lib/format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { trpc } from "../../../../lib/trpc";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { TypeGlyph } from "../../components/card-preview";
import { kindOption } from "../../components/filter-options";
import { FilterChip, ListCard, ListToolbar } from "../../components/list-page";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { ResourceRowError } from "../../components/resource-row";
import { SectionHead } from "../../components/section-head";
import { useFocusRow } from "../../components/use-focus-row";
import { ENTITIES_CATALOGS } from "../copy";
import { EntityTableHeader, EntityTableRowFrame } from "./entity-table";
import {
  MEMBER_PAGE_SIZE,
  POD_WIDE,
  memberListInput,
  type MemberKind,
} from "./member-entities-model";

type Row = {
  id: string;
  title: string | null;
  type: string;
  workspaceId: string | null;
  updatedAt: Date | string;
};

export function MemberEntityList({
  kind,
  onKindChange,
  space,
  onSpaceChange,
  kinds,
  title,
  heading = false,
}: {
  kind: string;
  onKindChange: (kind: string) => void;
  /** The Space chip, held by the page: the type counts follow it. */
  space: string | null;
  onSpaceChange: (space: string | null) => void;
  kinds: readonly MemberKind[];
  /** What the list is called. */
  title: string;
  /** Draw it over the filters (a page that holds more than this list). */
  heading?: boolean;
}) {
  const t = useT(ENTITIES_CATALOGS);
  const locale = useConsoleLocale();
  const searchBox = useDebouncedQuery();
  const [offset, setOffset] = useState(0);
  const [focusResolved, setFocusResolved] = useState(false);
  const focusId = useFocusRow({ ready: focusResolved });

  const filters = `${searchBox.query}|${kind}|${space ?? ""}`;
  const [pagedFor, setPagedFor] = useState(filters);
  // A new filter starts at its first page, before anything is asked.
  if (pagedFor !== filters) {
    setPagedFor(filters);
    setOffset(0);
  }

  const list = trpc.entities.list.useQuery(
    memberListInput({ search: searchBox.query, kind, space, offset }),
    { placeholderData: keepPreviousData, staleTime: 15_000 }
  );
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
  });

  useEffect(() => {
    if (list.isError) redirectToLoginIfUnauthorized(list.error);
  }, [list.isError, list.error]);
  const isAuthRedirecting = list.error?.data?.code === "UNAUTHORIZED";

  const items = (list.data?.items ?? []) as unknown as Row[];
  const total = list.data?.total ?? 0;

  // `?focus=` may name a record outside this page: read it on its own.
  const focusLookupEnabled =
    focusId != null &&
    isUuid(focusId) &&
    !list.isLoading &&
    !items.some((i) => i.id === focusId);
  const focusLookup = trpc.entities.get.useQuery(
    { id: focusId ?? "" },
    { enabled: focusLookupEnabled, retry: false, staleTime: 30_000 }
  );
  const pinned = focusLookupEnabled
    ? (focusLookup.data?.entity as Row | undefined)
    : undefined;

  useEffect(() => {
    if (!focusId || focusResolved || list.isLoading) return;
    if (focusLookupEnabled && focusLookup.isLoading) return;
    setFocusResolved(true);
  }, [
    focusId,
    focusResolved,
    list.isLoading,
    focusLookupEnabled,
    focusLookup.isLoading,
  ]);

  const spaceName = (id: string | null): string =>
    id === null
      ? t("member.podWide")
      : (spaces.data?.find((s) => s.id === id)?.name ?? "—");

  const row = (item: Row): ReactNode => {
    const type = resolveObjectNoun(item.type, locale);
    const where = spaceName(item.workspaceId);
    const changed = formatRelative(item.updatedAt);
    return (
      <EntityTableRowFrame
        key={item.id}
        id={item.id}
        columns="member"
        mark={
          <TypeGlyph
            Icon={kindIcon(item.type)}
            color={resolveObjectIdentity(item.type).color}
          />
        }
        // The link covers the row: the whole row is the door.
        name={
          <Link
            href={
              openIn({ kind: "object", objectKind: "entity", id: item.id }).href
            }
            className="truncate type-meta text-foreground after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary/40"
          >
            {item.title ?? t("member.untitled")}
          </Link>
        }
        phoneLine={`${type} · ${where} · ${changed}`}
        cellClassName="type-meta text-foreground/65"
        cells={[type, where, changed]}
      />
    );
  };

  // A linked type with no record here is still the chip's chosen value.
  const typeSlugs = kinds.map((k) => k.slug);
  if (kind && !typeSlugs.includes(kind)) typeSlugs.push(kind);
  const filtered = !!searchBox.query.trim() || !!kind || space !== null;

  return (
    <div className="flex flex-col gap-2">
      {heading && <SectionHead title={title} fact={list.data ? total : null} />}
      <ListToolbar
        search={
          <ListSearch
            value={searchBox.input}
            onChange={searchBox.setInput}
            label={t("member.search")}
            className=""
          />
        }
        filters={
          <>
            <FilterChip
              label={t("member.type")}
              allLabel={t("member.type.all")}
              value={kind || null}
              onChange={(next) => onKindChange(next ?? "")}
              options={typeSlugs.map((slug) => kindOption(slug))}
            />
            <FilterChip
              label={t("member.space")}
              allLabel={t("member.space.all")}
              value={space}
              onChange={onSpaceChange}
              options={[
                { id: POD_WIDE, label: t("member.podWide"), icon: Globe },
                ...(spaces.data ?? []).map((s) => ({
                  id: s.id,
                  label: s.name,
                  icon: Building2,
                })),
              ]}
            />
          </>
        }
      />

      <ListCard
        variant="flat"
        hideTitle
        title={title}
        count={list.data ? total : null}
        loading={list.isLoading || isAuthRedirecting}
        isError={list.isError}
        onRetry={() => void list.refetch()}
        errorMessage={t("member.failed")}
        rowCount={items.length}
        emptyMessage={filtered ? t("member.noMatch") : t("member.empty")}
        skeletonRows={6}
        above={
          <>
            {spaces.isError && (
              <ResourceRowError
                compact
                message={t("member.spacesFailed")}
                onRetry={() => void spaces.refetch()}
              />
            )}
            {pinned && (
              <div className="mb-3 rounded-md bg-content2/40 ring-1 ring-inset ring-foreground/10">
                <p className="px-3 pt-2 type-label text-foreground/65">
                  {t("member.focus.outside")}
                </p>
                {row(pinned)}
              </div>
            )}
            {focusLookupEnabled && focusLookup.isError && (
              <p className="mb-3 type-meta text-foreground/65">
                {t("member.focus.gone")}
              </p>
            )}
          </>
        }
        pagination={{
          kind: "offset",
          offset,
          limit: MEMBER_PAGE_SIZE,
          total,
          onOffsetChange: setOffset,
        }}
      >
        <div className="flex flex-col">
          <EntityTableHeader
            columns="member"
            labels={[
              t("member.column.name"),
              t("member.column.type"),
              t("member.column.space"),
              t("member.column.changed"),
            ]}
          />
          {items.map(row)}
        </div>
      </ListCard>
    </div>
  );
}
