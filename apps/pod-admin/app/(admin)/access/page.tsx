"use client";

/**
 * Who can do what — every holder of the pod against every area, a full page
 * on the shared grid (`components/access-grid`; founder, 22 Dec 2026: no
 * card around it), the first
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
 * Group by Type | Role (`?group=role`): grouped by role, a role heads its
 * holders with its levels; people group by pod role, or by their role in the
 * chosen space.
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
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { MD_UP, useMediaQuery } from "../../../lib/use-media-query";
import { useReplaceParams } from "../../../lib/use-replace-params";
import { FilterChip, ListToolbar, PageHeader } from "../components/list-page";
import { PageFallback, PageShell } from "../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { SegmentedChoice } from "../components/segmented-choice";
import { AccessGrid } from "../components/access-grid/access-grid";
import { AccessWhyDrawer, type WhyTarget } from "./_lib/access-why";
import { ROLES_CATALOGS } from "../../_lib/access/roles-copy";
import { useRolesData } from "../permissions/_lib/use-roles";
import { WHO_CAN_CATALOGS } from "../components/access-grid/copy";
import { HolderList, WhoCanView } from "./_lib/who-can-view";
import {
  ACCESS_VIEWS,
  ASK_PARAM,
  FOLDED_AT_START,
  GROUP_PARAM,
  LEVEL_PARAM,
  SPACE_PARAM,
  TYPE_PARAM,
  VIEW_PARAM,
  gridRows,
  groupByOf,
  readQuestion,
  roleGroups,
  roleRows,
  shownHolders,
  spaceOf,
  spaceOptions,
  toggleFolded,
  typeOf,
  typeOptions,
  type AccessGridRow,
  type AccessPageView,
  type GroupBy,
} from "../components/access-grid/who-can-model";

export default function AccessPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <AccessInner />
    </Suspense>
  );
}

function AccessInner() {
  const t = useT(WHO_CAN_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const wide = useMediaQuery(MD_UP);
  const asked = params.get(VIEW_PARAM);
  const view: AccessPageView = ACCESS_VIEWS.find((v) => v === asked) ?? "grid";
  const type = typeOf(params.get(TYPE_PARAM));
  const groupBy = groupByOf(params.get(GROUP_PARAM));
  const byRole = groupBy === "role";

  const list = trpc.access.list.useQuery(undefined, { staleTime: 30_000 });
  // The kinds the question can ask about (the pod's own, never a hand list).
  const profiles = trpc.profiles.list.useQuery(undefined, {
    staleTime: 60_000,
    enabled: view === "who",
  });

  const spaces = useMemo(() => list.data?.spaces ?? [], [list.data]);
  const space = spaceOf(params.get(SPACE_PARAM), spaces);
  // Grouped by role with a space chosen, people are read by their role
  // THERE: the pod names it (`access.list({ space })`), never derived here.
  const inSpaceRoles = byRole && space !== null;
  const spaced = trpc.access.list.useQuery(
    { space: space ?? "" },
    { staleTime: 30_000, enabled: inSpaceRoles }
  );
  const read = inSpaceRoles ? spaced : list;
  // The roles themselves (their names and levels), for the role rows.
  const { roles } = useRolesData({ people: false, enabled: byRole });

  useEffect(() => {
    const err = list.error ?? spaced.error;
    if (err) redirectToLoginIfUnauthorized(err);
  }, [list.error, spaced.error]);

  const holders = useMemo(() => read.data?.holders ?? [], [read.data]);
  const spaceNames = useMemo(
    () =>
      Object.fromEntries(
        (list.data?.spaces ?? []).map((s) => [s.id, s.name] as const)
      ),
    [list.data]
  );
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
  const locale = useConsoleLocale();
  const [foldedRoles, setFoldedRoles] = useState<Set<string>>(() => new Set());
  const groups = useMemo(
    () =>
      byRole
        ? roleGroups(t, tr, shown, roles, {
            spaceChosen: space !== null,
            locale,
          })
        : null,
    [byRole, t, tr, shown, roles, space, locale]
  );
  const rows = useMemo(
    () =>
      groups
        ? roleRows(groups, foldedRoles)
        : gridRows(t, shown, folded, locale),
    [groups, foldedRoles, t, shown, folded, locale]
  );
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

  const groupSwitch = (
    <div className="flex items-center gap-2">
      <span className="type-meta text-foreground/65">{t("group.label")}</span>
      <SegmentedChoice<GroupBy>
        ariaLabel={t("group.label")}
        radio
        options={[
          { key: "type", label: t("filter.type") },
          { key: "role", label: t("group.role") },
        ]}
        active={groupBy}
        onSelect={(next) =>
          replaceParams((p) => {
            if (next === "type") p.delete(GROUP_PARAM);
            else p.set(GROUP_PARAM, next);
          })
        }
      />
    </div>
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
    <PageShell width="wide">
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
              options={typeOptions(t, holders, inSpace, locale)}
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
            {view === "grid" ? groupSwitch : null}
          </>
        }
        tabs={viewSwitch}
      />

      {list.isLoading || read.isLoading ? (
        <div role="status" aria-label={t("state.loading")}>
          <ResourceRowSkeleton count={6} />
        </div>
      ) : read.error || !read.data ? (
        <ResourceRowError
          message={t("state.failed")}
          onRetry={() => void read.refetch()}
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
        <AccessGrid
          rows={rows}
          groupBy={groupBy}
          onToggle={(key) => {
            const row = rows.find((r) => r.key === key);
            if (!row?.isGroup) return;
            const kind = row.kind;
            if (kind) setFolded((f) => toggleFolded(f, kind));
            else setFoldedRoles((f) => toggleFolded(f, row.key));
          }}
          onWhy={(row: AccessGridRow, area: AccessAreaId) =>
            setWhy({ row, area })
          }
        />
      ) : (
        <HolderList holders={shown} groups={groups ?? undefined} />
      )}

      <AccessWhyDrawer
        target={whyTarget}
        spaceNames={spaceNames}
        space={space ? (spaceNames[space] ?? null) : null}
        onClose={() => setWhy(null)}
      />
    </PageShell>
  );
}
