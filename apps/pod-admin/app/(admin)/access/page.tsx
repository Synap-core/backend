"use client";

/**
 * Who can do what — every holder of the pod against every area, the first
 * page of the Access group (Access in pod admin P4, design 8a6437cb §4,
 * variant 4A, founder approval of 29 Nov 2026). A Collection with one filter
 * row (page grammar):
 *
 *   (grid)       holders × areas (`access.list`, one read): a type's group
 *                folds, a computer's agents sit under it, Keys and Members
 *                open folded; a cell opens its Why (level, where, the source
 *                as a door, Change); a holder's name opens its page;
 *   ?view=who    "Who can [Change] [Tasks]?": the holders that reach it,
 *                widest first (`?level=`, `?ask=area:<id>|kind:<slug>`).
 *
 * The filter row: one chip per filter, Type (the holder types the pod has)
 * and Space (`?space=`: the holders whose access reaches that space, each
 * cell at its level there; "in every space" reaches each one), then the view
 * switch. On a phone the grid becomes a list of holders with their summary.
 * States: a skeleton of the rows · failed + Retry (never an empty grid) · a
 * type with no holder is absent (OMIT) · a filter with no match says so with
 * the way back. The owner or a pod admin only (the `(admin)` proxy gate and
 * the door's own check).
 */

import { Button } from "@heroui/react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import type { AccessAreaId, HolderKind } from "@synap-core/types/grants";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useT } from "../../../lib/i18n/locale-provider";
import { MD_UP, useMediaQuery } from "../../../lib/use-media-query";
import { useReplaceParams } from "../../../lib/use-replace-params";
import { FilterChip, ListToolbar, PageHeader } from "../components/list-page";
import { PageFallback, PageShell } from "../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { SectionCard } from "../components/section-card";
import { SegmentedChoice } from "../components/segmented-choice";
import { AccessGrid, AccessLegend } from "./_lib/access-grid";
import { AccessWhyDrawer, type WhyTarget } from "./_lib/access-why";
import { WHO_CAN_CATALOGS } from "./_lib/copy";
import { HolderList, WhoCanView } from "./_lib/who-can-view";
import {
  ACCESS_VIEWS,
  ASK_PARAM,
  FOLDED_AT_START,
  LEVEL_PARAM,
  SPACE_PARAM,
  TYPE_PARAM,
  VIEW_PARAM,
  gridRows,
  readQuestion,
  shownHolders,
  spaceOf,
  spaceOptions,
  toggleFolded,
  typeOf,
  typeOptions,
  type AccessGridRow,
  type AccessPageView,
} from "./_lib/who-can-model";

export default function AccessPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <AccessInner />
    </Suspense>
  );
}

function AccessInner() {
  const t = useT(WHO_CAN_CATALOGS);
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const wide = useMediaQuery(MD_UP);
  const asked = params.get(VIEW_PARAM);
  const view: AccessPageView = ACCESS_VIEWS.find((v) => v === asked) ?? "grid";
  const type = typeOf(params.get(TYPE_PARAM));

  const list = trpc.access.list.useQuery(undefined, { staleTime: 30_000 });
  // The kinds the question can ask about (the pod's own, never a hand list).
  const profiles = trpc.profiles.list.useQuery(undefined, {
    staleTime: 60_000,
    enabled: view === "who",
  });

  useEffect(() => {
    if (list.error) redirectToLoginIfUnauthorized(list.error);
  }, [list.error]);

  const holders = useMemo(() => list.data?.holders ?? [], [list.data]);
  const spaceNames = useMemo(
    () =>
      Object.fromEntries(
        (list.data?.spaces ?? []).map((s) => [s.id, s.name] as const)
      ),
    [list.data]
  );
  const spaces = useMemo(() => list.data?.spaces ?? [], [list.data]);
  const space = spaceOf(params.get(SPACE_PARAM), spaces);
  const shown = useMemo(
    () => shownHolders(holders, type, space),
    [holders, type, space]
  );
  // Each chip counts within the other's choice.
  const inSpace = useMemo(
    () => shownHolders(holders, null, space),
    [holders, space]
  );
  const ofType = useMemo(() => shownHolders(holders, type), [holders, type]);
  const [folded, setFolded] = useState<Set<HolderKind>>(
    () => new Set(FOLDED_AT_START)
  );
  // A type chosen opens its group: the chip asked to see it.
  useEffect(() => {
    if (!type) return;
    setFolded((f) => {
      if (!f.has(type)) return f;
      const next = new Set(f);
      next.delete(type);
      return next;
    });
  }, [type]);
  const rows = useMemo(() => gridRows(t, shown, folded), [t, shown, folded]);
  const [why, setWhy] = useState<WhyTarget | null>(null);
  // The drawer re-reads its holder from the CURRENT list after a change.
  const whyTarget = useMemo<WhyTarget | null>(() => {
    if (!why) return null;
    const fresh = rows.find((r) => r.key === why.row.key);
    return fresh ? { row: fresh, area: why.area } : why;
  }, [why, rows]);

  const kinds = useMemo(
    () =>
      (profiles.data?.profiles ?? []).map((p) => ({
        slug: p.slug,
        name: p.displayName ?? null,
      })),
    [profiles.data]
  );
  const question = readQuestion(
    params.get(LEVEL_PARAM),
    params.get(ASK_PARAM),
    // Until the kinds are read, a kind in the address is taken as asked.
    profiles.isSuccess ? kinds.map((k) => k.slug) : null
  );

  const viewSwitch = (
    <SegmentedChoice<AccessPageView>
      ariaLabel={t("view.label")}
      options={[
        { key: "grid", label: t("view.grid") },
        { key: "who", label: t("view.whoCan") },
      ]}
      active={view}
      onSelect={(next) =>
        replaceParams((p) => {
          if (next === "grid") p.delete(VIEW_PARAM);
          else p.set(VIEW_PARAM, next);
        })
      }
    />
  );

  const clearFilters = (
    <Button
      size="sm"
      variant="flat"
      radius="md"
      onPress={() =>
        replaceParams((p) => {
          p.delete(TYPE_PARAM);
          p.delete(SPACE_PARAM);
        })
      }
    >
      {t("state.clear")}
    </Button>
  );

  return (
    <PageShell>
      <PageHeader title={t("page.title")} description={t("page.description")} />

      <ListToolbar
        filters={
          <>
            <FilterChip
              label={t("filter.type")}
              allLabel={t("filter.anyType")}
              allCount={list.data ? inSpace.length : null}
              param={TYPE_PARAM}
              value={type}
              options={typeOptions(t, holders, inSpace)}
            />
            {spaces.length > 0 ? (
              <FilterChip
                label={t("filter.space")}
                allLabel={t("filter.anySpace")}
                allCount={list.data ? ofType.length : null}
                param={SPACE_PARAM}
                value={space}
                options={spaceOptions(spaces, ofType)}
              />
            ) : null}
          </>
        }
        tabs={viewSwitch}
      />

      <SectionCard
        title={view === "who" ? t("view.whoCan") : t("page.title")}
        count={list.data ? shown.length : null}
      >
        {list.isLoading ? (
          <div role="status" aria-label={t("state.loading")}>
            <ResourceRowSkeleton count={6} />
          </div>
        ) : list.error || !list.data ? (
          <ResourceRowError
            message={t("state.failed")}
            onRetry={() => void list.refetch()}
          />
        ) : shown.length === 0 ? (
          <div className="flex flex-col items-center gap-2">
            <ResourceRowEmpty message={t("state.noMatch")} />
            {type || space ? clearFilters : null}
          </div>
        ) : view === "who" ? (
          <WhoCanView
            holders={shown}
            question={question}
            kinds={kinds}
            spaceNames={spaceNames}
          />
        ) : wide ? (
          <>
            <AccessGrid
              rows={rows}
              onToggle={(key) => {
                const row = rows.find((r) => r.key === key);
                if (row?.isGroup) setFolded((f) => toggleFolded(f, row.kind));
              }}
              onWhy={(row: AccessGridRow, area: AccessAreaId) =>
                row.holder ? setWhy({ row, area }) : undefined
              }
            />
            <AccessLegend />
          </>
        ) : (
          <HolderList holders={shown} />
        )}
      </SectionCard>

      <AccessWhyDrawer
        target={whyTarget}
        spaceNames={spaceNames}
        space={space ? (spaceNames[space] ?? null) : null}
        onClose={() => setWhy(null)}
      />
    </PageShell>
  );
}
