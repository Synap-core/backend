"use client";

/**
 * Space detail page — /workspaces/[id]
 *
 * Opens on the space's Home (wave eb60e1fd lane H, `ScopeHome`): what the
 * one resolution answers for its `home` subject (a cell, a page or a bento
 * bound as its start page), else an INVITATION to make one (decision
 * 544dfb81: nothing is drawn by default). "Change Home" in the header opens
 * the same choices. With no Home chosen the page draws the space's default
 * Home (`DefaultHome`, founder, 23 Dec 2026): its extensions, its types and a
 * picture of the map in place of the live one, "Choose a Home" in the header.
 * The space map sits under a chosen Home (the
 * `space-map` cell of the pod's renderer bundle, `SpaceMap`, as the Map tab
 * drew it before #1755; founder, 9 Dec 2026: "I really wanted to back the
 * map view"); `?layer=` focuses one layer, and an old `?tab=map` link lands
 * on the Home (`spaceTabShown`). Then Overview · Extensions · Members · API Keys ·
 * Connections · Governance.
 * Tab state encoded in ?tab=... URL param (see UrlTabs); the first tab is
 * the default (`SPACE_TABS`). The Home reads at the project page's width,
 * the other tabs at the console's (`spacePageWidth`).
 *
 * The way back is the sidebar's "Your pod" (scope nav), never a button of
 * the page. When the Home is a cell, "All projects" in the header narrows it
 * to one project of this space (`?project=<id>`, `space-project-filter`);
 * the space map under it is not filtered and says so.
 *
 * States: loading (the header's and tabs' skeletons), not found (no Retry:
 * the link is stale), failed (Retry), then the space and its tabs. Every
 * word through `SPACE_MAP_CATALOGS`.
 */

import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { redirect, useParams, useSearchParams } from "next/navigation";
import { trpc } from "../../../../lib/trpc";
import { Button } from "@heroui/react";
import { StatusPill } from "../../components/status-pill";
import { UrlTabs, type UrlTab } from "../../components/url-tabs";
import { resolveSpacePurpose } from "@synap-core/types/space-brief";
import { formatRelative } from "@synap-core/types/value-format";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { OverviewTab } from "./_lib/overview-tab";
import { ExtensionsTab } from "./_lib/extensions-tab";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { SpaceMap } from "../../../_lib/space-map/space-map";
import {
  HappenedHistory,
  HappenedSection,
} from "../../../_lib/happened/happened-section";
import { DEFAULT_HAPPENED_RANGE } from "../../../_lib/happened/happened-model";
import { SPACE_MAP_CATALOGS } from "../../../_lib/space-map/copy";
import { parseMapLayer } from "../../../_lib/space-map/layer";
import {
  ChangeHomeButton,
  HomePicker,
  ScopeHome,
  homeAccessOf,
  useHomeControl,
  useHomeState,
  type HomeScope,
} from "../../../_lib/scope-home/scope-home";
import { SCOPE_HOME_CATALOGS } from "../../../_lib/scope-home/copy";
import { DefaultHome } from "../../../_lib/scope-home/default-home/default-home";
import { drawsDefaultHome } from "../../../_lib/scope-home/default-home/model";
import { EditableIdentityMark } from "../../../_lib/identity-mark/editable-identity-mark";
import { ProjectFilterMenu } from "../../../_lib/space-project-filter/project-filter-menu";
import { useSpaceProjects } from "../../../_lib/space-project-filter/use-space-projects";
import {
  PROJECT_PARAM,
  filterApplies,
  selectedProject,
  withProjectParam,
} from "../../../_lib/space-project-filter/model";
import { IdentityMarkSkeleton } from "../../../_lib/identity-mark/identity-mark";
import { settingsIdentity } from "../../../_lib/identity-mark/identity-mark-model";
import {
  SPACE_TABS,
  spaceHistoryHref,
  spacePageWidth,
  spaceTabShown,
  spaceReadMissing,
  movedTabRedirect,
  spaceExceptionsHref,
  spaceKeysHref,
  spacePeopleHref,
  spaceSourcesHref,
} from "./_lib/space-tabs";

// ─── Types ────────────────────────────────────────────────────────────

type Workspace = {
  id: string;
  name: string;
  type: string;
  description: string | null;
  settings: Record<string, unknown>;
  ownerId: string;
  subscriptionTier: string | null;
  subscriptionStatus: string | null;
  memberCount: number;
  /** The Home the INSTALLED template declared (the pod computes it), else null. */
  declaredHome?:
    | { kind: "view"; viewId: string }
    | { kind: "cell"; cellKey: string }
    | { kind: "document"; documentId: string }
    | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  archivedAt?: Date | string | null;
};

// ─── Helpers (same as list page) ──────────────────────────────────────

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function isArchived(ws: Workspace): boolean {
  if (ws.archivedAt) return true;
  const s = (ws.settings ?? {}) as Record<string, unknown>;
  return Boolean(s.archivedAt || s.archived === true);
}

function deriveStatus(ws: Workspace): {
  kind: "healthy" | "stale" | "unknown";
  mark: "archived" | "active" | "idle";
} {
  if (isArchived(ws)) return { kind: "stale", mark: "archived" };
  const updated =
    ws.updatedAt instanceof Date ? ws.updatedAt : new Date(ws.updatedAt);
  if (Date.now() - updated.getTime() < SEVEN_DAYS_MS)
    return { kind: "healthy", mark: "active" };
  return { kind: "unknown", mark: "idle" };
}

// ─── Page shell ───────────────────────────────────────────────────────

export default function WorkspaceDetailPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <WorkspaceDetailInner />
    </Suspense>
  );
}

function WorkspaceDetailInner() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const layer = parseMapLayer(searchParams.get("layer"));
  const tab = searchParams.get("tab");
  // A tab that moved: its content's home is another page, filtered.
  const moved = movedTabRedirect(tab, id, searchParams.get("focus"));
  if (moved) redirect(moved);
  const width = spacePageWidth(tab);
  const t = useT(SPACE_MAP_CATALOGS);
  const th = useT(SCOPE_HOME_CATALOGS);
  const locale = useConsoleLocale();

  const wsQuery = trpc.workspaces.adminGet.useQuery(
    { id },
    { retry: false, staleTime: 30_000 }
  );

  const ws = wsQuery.data as Workspace | undefined;
  const homeScope: HomeScope = {
    of: "workspace",
    id,
    name: ws?.name ?? "",
    workspaceId: id,
  };
  const home = useHomeState(homeScope);
  const homeControl = useHomeControl(homeScope);
  // Change Home is offered once a Home is drawn. With none, the invitation is
  // already the page's first section; with one pod admin cannot draw, the
  // Home's own EXPLAIN carries "Choose another Home" (one door, not two).
  const homeIsSet = home.state === "cell" || home.state === "surface";
  // Nothing chosen: the default Home, with a picture in place of the live
  // map. A `?layer=` link asked for the map itself, so it is drawn.
  const isDefaultHome = drawsDefaultHome(
    home,
    homeControl.write.state.kind === "proposed"
  );
  const liveMap = home.state !== "loading" && (!isDefaultHome || !!layer);
  // The project filter (`?project=`): a cell Home on the Home tab only.
  const replaceParams = useReplaceParams();
  const projects = useSpaceProjects(id);
  const rawProject = searchParams.get(PROJECT_PARAM);
  const filterOn = filterApplies(spaceTabShown(tab), home.state);
  const picked =
    projects.state === "ready"
      ? selectedProject(rawProject, projects.projects)
      : null;
  // Ready: only a project of this space. Failed: the pod validates what the
  // link names. Loading: held (the skeleton), never the unfiltered cell.
  const projectFilter = !filterOn
    ? null
    : projects.state === "ready"
      ? (picked?.id ?? null)
      : projects.state === "failed"
        ? rawProject
        : null;
  const holdForFilter =
    filterOn && projects.state === "loading" && Boolean(rawProject);
  const setProject = (next: string | null) =>
    replaceParams((params) => withProjectParam(params, next));
  const status = ws ? deriveStatus(ws) : null;
  const markLabel = {
    archived: t("space.mark.archived"),
    active: t("space.mark.active"),
    idle: t("space.mark.idle"),
  };
  const body = (loaded: ReactNode) =>
    loaded || (wsQuery.isLoading ? <TabSkeleton /> : null);
  // Every tab, by key; `SPACE_TABS` orders them (the Home first).
  const tabsByKey: Record<(typeof SPACE_TABS)[number], UrlTab> = {
    home: {
      key: "home",
      label: th("home.tab"),
      content: body(
        ws && (
          <div className="flex flex-col gap-6">
            <ScopeHome
              scope={homeScope}
              control={homeControl}
              projectFilter={projectFilter}
              holdForFilter={holdForFilter}
              onShowAll={() => setProject(null)}
              unbound={
                isDefaultHome && (
                  <DefaultHome
                    space={{
                      id: ws.id,
                      name: ws.name,
                      purpose: resolveSpacePurpose(ws),
                      canWrite:
                        homeAccessOf(homeScope, homeControl.write) !==
                        "read-only",
                    }}
                    liveMap={liveMap}
                  />
                )
              }
            />
            {liveMap && (
              <section
                aria-labelledby="scope-home-map"
                className="flex flex-col gap-2"
              >
                <h2
                  id="scope-home-map"
                  className="text-small font-medium text-foreground"
                >
                  {t("map.tab")}
                </h2>
                {picked && (
                  <p className="text-tiny text-foreground/65">
                    {th("home.filter.mapNote", { project: picked.name })}
                  </p>
                )}
                <SpaceMap
                  anchor={{ kind: "workspace", id: ws.id }}
                  workspaceId={ws.id}
                  name={ws.name}
                  layer={layer}
                />
              </section>
            )}
            <HappenedSection
              scope={{ workspaceId: ws.id }}
              showAllHref={(range) =>
                spaceHistoryHref(ws.id, range, DEFAULT_HAPPENED_RANGE)
              }
            />
          </div>
        )
      ),
    },
    history: {
      key: "history",
      label: t("space.tab.history"),
      content: body(ws && <HappenedHistory scope={{ workspaceId: ws.id }} />),
    },
    overview: {
      key: "overview",
      label: t("space.tab.overview"),
      content: body(ws && <OverviewTab ws={ws} />),
    },
    extensions: {
      key: "extensions",
      label: t("space.tab.extensions"),
      content: body(ws && <ExtensionsTab workspaceId={ws.id} />),
    },
  };

  if (!ws && !wsQuery.isLoading) {
    // A read that answered nothing is not found; a failed read says so with
    // Retry: never one for the other (the project page's states).
    const missing = spaceReadMissing(wsQuery.error);
    return (
      <PageShell>
        <ResourceRowError
          message={missing ? t("space.notFound") : t("space.loadFailed")}
          hint={
            missing ? (
              <p className="text-tiny text-foreground/65">
                {t("space.notFoundHint")}
              </p>
            ) : undefined
          }
          onRetry={missing ? undefined : () => void wsQuery.refetch()}
        />
      </PageShell>
    );
  }

  return (
    <PageShell width={width}>
      {/* Header */}
      <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-center gap-3">
          {ws ? (
            <EditableIdentityMark
              kind="workspace"
              workspaceId={ws.id}
              place={{
                id: ws.id,
                name: ws.name,
                ...settingsIdentity(ws.settings),
              }}
            />
          ) : (
            <IdentityMarkSkeleton kind="workspace" />
          )}
          <div className="flex flex-col gap-0.5 min-w-0">
            {ws ? (
              <>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="font-heading type-title font-medium tracking-tight text-foreground leading-tight">
                    {ws.name}
                  </h1>
                  {status ? (
                    <StatusPill
                      kind={status.kind}
                      label={markLabel[status.mark]}
                      quiet={status.mark === "active"}
                    />
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="h-7 w-48 rounded bg-foreground/[0.08] shimmer-pulse" />
                <div className="h-3.5 w-72 rounded bg-foreground/[0.05] shimmer-pulse mt-1" />
              </>
            )}
          </div>
        </div>

        {ws ? (
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            <span className="type-meta text-foreground/65">
              {t("space.updated", {
                when: formatRelative(ws.updatedAt, Date.now(), { locale }),
              })}
            </span>
            {filterOn && (
              <ProjectFilterMenu
                read={projects}
                selected={picked}
                onSelect={setProject}
              />
            )}
            <Button
              as={Link}
              href={spaceSourcesHref(id)}
              size="sm"
              variant="light"
              radius="md"
            >
              {t("space.door.sources")}
            </Button>
            <Button
              as={Link}
              href={spacePeopleHref(id)}
              size="sm"
              variant="light"
              radius="md"
            >
              {t("space.door.people")}
            </Button>
            <Button
              as={Link}
              href={spaceKeysHref(id)}
              size="sm"
              variant="light"
              radius="md"
            >
              {t("space.door.keys")}
            </Button>
            <Button
              as={Link}
              href={spaceExceptionsHref(id)}
              size="sm"
              variant="light"
              radius="md"
            >
              {t("space.door.exceptions")}
            </Button>
            {(homeIsSet || isDefaultHome) && (
              <ChangeHomeButton
                scope={homeScope}
                control={homeControl}
                first={isDefaultHome}
              />
            )}
          </div>
        ) : null}
      </header>
      {ws && (
        <HomePicker
          scope={homeScope}
          control={homeControl}
          declaredHome={ws.declaredHome ?? null}
        />
      )}

      {/* Tabs. A failed refresh keeps the space already shown. */}
      <UrlTabs
        param="tab"
        ariaLabel={t("space.tabs.label")}
        tabs={SPACE_TABS.map((key) => tabsByKey[key])}
      />
    </PageShell>
  );
}

function TabSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      {[1, 2, 3].map((i) => (
        <div
          key={i}
          className="h-14 rounded-lg bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10 shimmer-pulse"
        />
      ))}
    </div>
  );
}
