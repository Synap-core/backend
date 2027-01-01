"use client";

/**
 * Space detail page — /workspaces/[id]
 *
 * Opens on the Home chosen for the space, in the whole view
 * (`ObjectVersions`). This page is its normal version, and what a space with
 * no Home shows: the space's default Home (`DefaultHome`, founder, 23 Dec
 * 2026), its extensions, its types and, with no Home chosen, a picture of the
 * map in place of the live one. "Choose a Home" / "Change Home" is in the
 * header. The space map sits under it (the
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
 * the page. When the Home is a cell, "For one project" in the header opens the
 * space as one of its projects sees it (`/projects/<id>/spaces/<space>`); an
 * old `?project=` link goes there.
 *
 * States: loading (the page's skeleton), not found (no Retry:
 * the link is stale), failed (Retry), then the space and its tabs. Every
 * word through `SPACE_MAP_CATALOGS`.
 */

import { Suspense } from "react";
import Link from "next/link";
import { redirect, useParams, useSearchParams } from "next/navigation";
import { trpc } from "../../../../lib/trpc";
import { Button } from "@heroui/react";
import { StatusPill } from "../../components/status-pill";
import { UrlTabs, type UrlTab } from "../../components/url-tabs";
import { resolveSpacePurpose } from "@synap-core/types/space-brief";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { formatRelative } from "@synap-core/types/value-format";
import { isUuid } from "../../../../lib/format";
import { navHref } from "../../../../lib/console-nav";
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
import { ByProjectMenu } from "../../../_lib/space-by-project/by-project-menu";
import { useSpaceProjects } from "../../../_lib/space-by-project/use-space-projects";
import { projectSpaceHref } from "../../../_lib/lens/hrefs";
import { homeSubject } from "../../../_lib/scope-home/model";
import { consoleFrame } from "../../../_lib/object/views/object-frame";
import { ObjectVersions } from "../../../_lib/object/views/object-versions";
import { settingsIdentity } from "../../../_lib/identity-mark/identity-mark-model";
import {
  SPACE_TABS,
  spaceHistoryHref,
  spacePageWidth,
  spaceReadMissing,
  movedTabRedirect,
  spaceExceptionsHref,
  spaceKeysHref,
  spacePeopleHref,
  spaceSourcesHref,
} from "./_lib/space-tabs";

/** The console's full page of a space; its list is the way back. */
const FRAME = consoleFrame({
  get label() {
    return resolveObjectNounPlural("workspace");
  },
  href: navHref("spaces"),
});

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
  // A link that narrowed this page to one project: the space as it sees it.
  const project = searchParams.get("project");
  if (project && isUuid(project)) redirect(projectSpaceHref(project, id));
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
  const projects = useSpaceProjects(id);

  if (wsQuery.isLoading) return <PageFallback />;
  if (!ws) {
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

  const status = deriveStatus(ws);
  const markLabel = {
    archived: t("space.mark.archived"),
    active: t("space.mark.active"),
    idle: t("space.mark.idle"),
  };
  // Every tab, by key; `SPACE_TABS` orders them (the Home first).
  const tabsByKey: Record<(typeof SPACE_TABS)[number], UrlTab> = {
    home: {
      key: "home",
      label: th("home.tab"),
      content: (
        <div className="flex flex-col gap-6">
          <ScopeHome
            scope={homeScope}
            control={homeControl}
            // With a Home chosen this is the normal version, which never
            // draws that Home a second time: the default one stands here.
            unbound={
              (isDefaultHome || homeIsSet) && (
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
      ),
    },
    history: {
      key: "history",
      label: t("space.tab.history"),
      content: <HappenedHistory scope={{ workspaceId: ws.id }} />,
    },
    overview: {
      key: "overview",
      label: t("space.tab.overview"),
      content: <OverviewTab ws={ws} />,
    },
    extensions: {
      key: "extensions",
      label: t("space.tab.extensions"),
      content: <ExtensionsTab workspaceId={ws.id} />,
    },
  };

  return (
    <>
      <ObjectVersions
        frame={FRAME}
        kind="workspace"
        id={ws.id}
        title={ws.name}
        subject={homeSubject("workspace", ws.id)}
        workspaceId={ws.id}
        loading="Loading…"
      >
        <PageShell width={width}>
          {/* Header */}
          <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-center gap-3">
              <EditableIdentityMark
                kind="workspace"
                workspaceId={ws.id}
                place={{
                  id: ws.id,
                  name: ws.name,
                  ...settingsIdentity(ws.settings),
                }}
              />
              <div className="flex flex-col gap-0.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="font-heading type-title font-medium tracking-tight text-foreground leading-tight">
                    {ws.name}
                  </h1>
                  <StatusPill
                    kind={status.kind}
                    label={markLabel[status.mark]}
                    quiet={status.mark === "active"}
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              <span className="type-meta text-foreground/65">
                {t("space.updated", {
                  when: formatRelative(ws.updatedAt, Date.now(), { locale }),
                })}
              </span>
              {/* Only a cell can be narrowed to one project. */}
              {home.state === "cell" && (
                <ByProjectMenu spaceId={ws.id} read={projects} />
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
          </header>
          {/* Tabs. A failed refresh keeps the space already shown. */}
          <UrlTabs
            param="tab"
            ariaLabel={t("space.tabs.label")}
            tabs={SPACE_TABS.map((key) => tabsByKey[key])}
          />
        </PageShell>
      </ObjectVersions>
      <HomePicker
        scope={homeScope}
        control={homeControl}
        declaredHome={ws.declaredHome ?? null}
      />
    </>
  );
}
