"use client";

/**
 * Projects — every project on this pod as an "app store" grid (founder, 6 Dec
 * 2026, decision 8ec6b558): each card says what the project is (its mark,
 * status, main goal, how far its goals are, when it is due) and what it is
 * linked to (the spaces it uses, each a door). A card opens the project's own
 * page, `/projects/[id]` (its map). Shaping in `_lib/projects-grid-model.ts`.
 *
 * Data source: `projects.adminList` for a pod admin (every project), and
 * for a member `projects.cards`, the same cards floored on them (Lane M);
 * their card opens `/open/project/<id>`. A project is made and edited in the
 * app: this page reads.
 */

import { Suspense, useEffect, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import {
  humanizeToken,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import {
  navHref,
  objectHrefFor,
  type NavAudience,
} from "../../../lib/console-nav";
import { navWord } from "../components/copy";
import { useConsoleRole } from "../components/side-nav-role";
import { formatDate } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";
import { PageFallback, PageHeader, PageShell } from "../components/page-header";
import { FilterChip, FilterRow } from "../components/filter-chip";
import { statusOption } from "../components/filter-options";
import { GALLERY_GRID } from "../components/gallery-card";
import { PlaceCard } from "../components/place-card";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { useFocusRow } from "../components/use-focus-row";
import { IdentityMark } from "../../_lib/identity-mark/identity-mark";
import { identityColor } from "../../_lib/identity-mark/identity-mark-model";
import { PROJECTS_GRID_CATALOGS } from "./_lib/copy";
import {
  ARCHIVED_PROJECT_STATUS,
  filterProjects,
  goalProgress,
  projectStatusOf,
  projectStatusValues,
  type ProjectCardLike,
} from "./_lib/projects-grid-model";

export default function ProjectsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ProjectsInner />
    </Suspense>
  );
}

function ProjectsInner() {
  const t = useT(PROJECTS_GRID_CATALOGS);
  const params = useSearchParams();
  // A pod admin reads every project; a member the cards floored on them.
  const role: NavAudience = useConsoleRole();
  const isAdmin = role === "admin";
  const adminQuery = trpc.projects.adminList.useQuery(undefined, {
    staleTime: 30_000,
    enabled: isAdmin,
  });
  const memberQuery = trpc.projects.cards.useQuery(undefined, {
    staleTime: 30_000,
    enabled: !isAdmin,
  });
  const query = isAdmin ? adminQuery : memberQuery;
  useFocusRow({ ready: !query.isLoading });
  useEffect(() => {
    if (query.isError) redirectToLoginIfUnauthorized(query.error);
  }, [query.isError, query.error]);
  const isAuthRedirecting = query.error?.data?.code === "UNAUTHORIZED";

  const all = (query.data ?? []) as readonly ProjectCardLike[];
  const status = projectStatusOf(params.get("status"), all);
  const values = useMemo(() => projectStatusValues(all), [all]);
  const shown = useMemo(() => filterProjects(all, status), [all, status]);

  return (
    <PageShell width="wide">
      <PageHeader
        title={navWord("projects")}
        description={t("page.description")}
      />

      <FilterRow
        filters={
          query.isSuccess && values.values.length > 0 ? (
            <FilterChip
              label={t("filter.label")}
              allLabel={t("filter.all")}
              allCount={values.all}
              param="status"
              value={status}
              options={values.values.map((v) =>
                statusOption(v.status, { count: v.count })
              )}
            />
          ) : undefined
        }
      />

      {query.isLoading || isAuthRedirecting ? (
        <ResourceRowSkeleton count={4} />
      ) : query.isError ? (
        <ResourceRowError
          message={t("state.failed")}
          onRetry={() => void query.refetch()}
        />
      ) : shown.length === 0 ? (
        <ResourceRowEmpty
          message={all.length === 0 ? t("state.none") : t("state.noneHere")}
        />
      ) : (
        <div className={GALLERY_GRID}>
          {shown.map((p) => (
            <ProjectCard key={p.id} project={p} role={role} />
          ))}
        </div>
      )}
    </PageShell>
  );
}

function ProjectCard({
  project: p,
  role,
}: {
  project: ProjectCardLike;
  role: NavAudience;
}) {
  const t = useT(PROJECTS_GRID_CATALOGS);
  const progress = goalProgress(p);
  const color = identityColor({ id: p.id, colorSlot: p.colorSlot });
  const stats = [
    p.phase ? humanizeToken(p.phase) : null,
    p.targetDate ? t("stat.due", { date: formatDate(p.targetDate) }) : null,
    progress ? null : t("stat.noGoal"),
  ].filter((s): s is string => s !== null);
  return (
    <PlaceCard
      rowId={p.id}
      href={objectHrefFor(
        role,
        `/projects/${encodeURIComponent(p.id)}`,
        "project",
        p.id
      )}
      mark={
        <IdentityMark
          kind="project"
          place={{
            id: p.id,
            name: p.name,
            colorSlot: p.colorSlot,
            icon: p.icon,
          }}
        />
      }
      title={p.name}
      pill={p.sample ? t("pill.sample") : resolveStatusLabel(p.status)}
      description={
        p.mainGoal ? t("goal.main", { name: p.mainGoal.name }) : p.description
      }
      progress={
        progress
          ? {
              value: progress.value,
              color,
              label: t("progress.goals", {
                closed: progress.closed,
                total: progress.total,
              }),
            }
          : undefined
      }
      stats={stats}
      links={p.usedWorkspaces.map((w) => ({
        key: w.id,
        href: objectHrefFor(
          role,
          `${navHref("spaces")}/${encodeURIComponent(w.id)}`,
          "workspace",
          w.id
        ),
        label: w.name,
      }))}
      linksEmpty={t("links.none")}
      moreLinks={(n) => t("links.more", { n })}
      dimmed={p.status === ARCHIVED_PROJECT_STATUS}
    />
  );
}
