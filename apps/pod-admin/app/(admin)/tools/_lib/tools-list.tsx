"use client";

/**
 * Tools — the one list (contract a0f787b7): a search box, ONE type chip with
 * counts (`?type=`), a list / gallery switch (`?view=`, kept per viewer), and
 * every row opens its tool's page. Shaping and every rule in `tools-model.ts`;
 * the one status mark in `tool-status.ts`.
 *
 * Four reads, all user-floored: `capabilities.compositions` (the installed
 * capabilities and their run health), `capabilities.catalog` (their state and
 * actions), `skills.list` in every space (its code skills, drained in
 * `useAllSkills`), and `workspaces.list` (space names). The list waits for all
 * of them to answer or fail; a failed read says so above the list and its
 * tools are absent, never shown as "none".
 *
 * With no tool yet, "Browse the Marketplace" opens the Marketplace modal on
 * its capabilities (founder, 20 Dec 2026); the link stays the Marketplace
 * page for a modified click, and where there is no modal.
 */

import { Input } from "@heroui/react";
import { Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { getQueryKey } from "@trpc/react-query";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { navHref } from "../../../../lib/console-nav";
import { readableDescription } from "../../../../lib/marketplace";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { useT } from "../../../../lib/i18n/locale-provider";
import { kindIcon } from "../../../_lib/object/kind-icon";
import {
  FilterChip,
  FilterRow,
  type FilterOption,
} from "../../components/filter-chip";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { StatusPill } from "../../components/status-pill";
import { GALLERY_GRID, GalleryCard } from "../../components/gallery-card";
import { ViewSwitch } from "../../components/view-switch";
import { TOOLS_CATALOGS } from "./copy";
import type { CardLike, CompositionLike } from "./installed-model";
import {
  addOnOfLine,
  CAPABILITY_READ_OPTIONS,
  CATALOG_INPUT,
  filterTools,
  initialToolsView,
  storeToolsView,
  toolCounts,
  toolFilterOf,
  toolItems,
  toolSecondary,
  toolWhere,
  type SkillLike,
  type ToolFilter,
  type ToolItem,
  type ToolsView,
} from "./tools-model";
import { RemovedTools } from "./removed-tools";
import { useAllSkills } from "./use-all-skills";
import { useMarketplaceModal } from "../../marketplace/_lib/marketplace-modal";
import { opensBesideOnClick } from "../../../_lib/beside/beside-door";

const CapabilityIcon = kindIcon("capability");
const SkillIcon = kindIcon("skill");

function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function ToolsList() {
  const t = useT(TOOLS_CATALOGS);
  const router = useRouter();
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const marketplace = useMarketplaceModal();
  const filter = toolFilterOf(params.get("type"));
  const [view, setView] = useState<ToolsView>(() =>
    initialToolsView(params.get("view"), browserStorage())
  );
  const [search, setSearch] = useState("");

  const compositions = trpc.capabilities.compositions.useQuery(
    undefined,
    CAPABILITY_READ_OPTIONS
  );
  const catalog = trpc.capabilities.catalog.useQuery(
    CATALOG_INPUT,
    CAPABILITY_READ_OPTIONS
  );
  const skills = useAllSkills();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });

  useEffect(() => {
    const err = compositions.error ?? catalog.error ?? skills.error;
    if (err) redirectToLoginIfUnauthorized(err);
  }, [compositions.error, catalog.error, skills.error]);

  const settled =
    !compositions.isLoading && !catalog.isLoading && !skills.isLoading;
  const items = useMemo(
    () =>
      toolItems({
        compositions: compositions.isSuccess
          ? (compositions.data as readonly CompositionLike[])
          : null,
        cards: catalog.isSuccess ? (catalog.data as readonly CardLike[]) : null,
        skills: skills.skills as readonly SkillLike[] | null,
      }),
    [
      compositions.isSuccess,
      compositions.data,
      catalog.isSuccess,
      catalog.data,
      skills.skills,
    ]
  );
  const query = search.trim();
  const shown = useMemo(
    () => filterTools(items, filter, query),
    [items, filter, query]
  );
  const counts = useMemo(() => toolCounts(items, query), [items, query]);

  const spaceName = useMemo(() => {
    const byId = new Map((spaces.data ?? []).map((s) => [s.id, s.name]));
    return (id: string) => byId.get(id);
  }, [spaces.data]);

  // A count is a fact only when the read behind it answered.
  const capsKnown = compositions.isSuccess;
  const skillsKnown = !skills.isError && skills.skills !== null;
  const skillCount = (n: number) => (skills.capped ? `${n}+` : n);
  const allCount =
    settled && capsKnown && skillsKnown ? skillCount(counts.all) : null;
  const typeOptions: FilterOption<Exclude<ToolFilter, "all">>[] = [
    {
      id: "capabilities",
      label: t("type.capabilities"),
      count: settled && capsKnown ? counts.capabilities : null,
    },
    {
      id: "code",
      label: t("type.code"),
      count: settled && skillsKnown ? skillCount(counts.code) : null,
    },
  ];

  const chooseView = (next: ToolsView) => {
    setView(next);
    storeToolsView(next, browserStorage());
    replaceParams((p) => {
      if (next === "list") p.delete("view");
      else p.set("view", next);
    });
  };

  const bothFailed = compositions.isError && skills.isError;
  const emptyMessage =
    items.length === 0 ? (
      <>
        {t("empty.none")}{" "}
        <Link
          href={navHref("marketplace")}
          onClick={(event) => {
            if (!marketplace || !opensBesideOnClick(event)) return;
            event.preventDefault();
            marketplace.open({
              filter: { kind: "capability" },
              // The capabilities are read again by every install; a code
              // skill added from the catalog lands in this list too.
              invalidate: [getQueryKey(trpc.skills.list)],
            });
          }}
          className="rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {t("empty.browse")}
        </Link>
      </>
    ) : query ? (
      t("empty.search", { query })
    ) : (
      t("empty.type")
    );

  return (
    <div className="flex flex-col gap-3">
      <FilterRow
        className="mb-1"
        search={
          <Input
            aria-label={t("search.aria")}
            placeholder={t("search.placeholder")}
            value={search}
            onValueChange={setSearch}
            size="sm"
            radius="md"
            variant="bordered"
            startContent={<Search size={14} className="text-foreground/40" />}
          />
        }
        filters={
          <FilterChip
            label={t("type.aria")}
            allLabel={t("type.all")}
            param="type"
            value={filter === "all" ? null : filter}
            allCount={allCount}
            options={typeOptions}
          />
        }
        tabs={
          <ViewSwitch
            view={view}
            onChange={chooseView}
            labels={{
              aria: t("view.aria"),
              list: t("view.list"),
              gallery: t("view.gallery"),
            }}
          />
        }
      />

      {compositions.isError && (
        <ResourceRowError
          message={t("failed.capabilities")}
          onRetry={() => void compositions.refetch()}
        />
      )}
      {skills.isError && (
        <ResourceRowError
          message={t("failed.skills")}
          onRetry={skills.refetch}
        />
      )}
      {catalog.isError && compositions.isSuccess && (
        <p className="text-[12px] text-status-stale" role="status">
          {t("failed.catalog")}
        </p>
      )}

      {!settled ? (
        <ResourceRowSkeleton count={5} />
      ) : bothFailed ? null : shown.length === 0 ? (
        <ResourceRowEmpty message={emptyMessage} />
      ) : view === "gallery" ? (
        <div className={GALLERY_GRID}>
          {shown.map((item) => (
            <ToolCard
              key={item.key}
              item={item}
              where={toolWhere(item, spaceName)}
            />
          ))}
        </div>
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {shown.map((item) => (
            <ResourceRow
              key={item.key}
              Icon={item.type === "capability" ? CapabilityIcon : SkillIcon}
              primary={item.name}
              secondary={toolSecondary(item, toolWhere(item, spaceName))}
              status={item.status}
              onSelect={() => router.push(item.href)}
              wrap
            />
          ))}
        </div>
      )}

      {settled && skills.capped && (
        <p className="text-[11.5px] text-foreground/65">
          {t("skills.capped", { n: skills.shown })}
        </p>
      )}

      {settled && <RemovedTools />}
    </div>
  );
}

function ToolCard({ item, where }: { item: ToolItem; where: string }) {
  const t = useT(TOOLS_CATALOGS);
  const chip =
    item.type === "capability" ? t("chip.capability") : t("chip.code");
  return (
    <GalleryCard
      href={item.href}
      Icon={item.type === "capability" ? CapabilityIcon : SkillIcon}
      title={item.name}
      chip={chip}
      description={readableDescription(item.description) ?? undefined}
      foot={
        <>
          <StatusPill {...item.status} />
          <span className="truncate">
            {item.addOnOf
              ? `${addOnOfLine(item.addOnOf.name)} · ${where}`
              : where}
          </span>
        </>
      }
    />
  );
}
