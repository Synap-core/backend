"use client";

/**
 * Project page — /projects/[id] (plan d6587451, wave 3; wave eb60e1fd lane H)
 *
 * A project's page opens on its Home (`ScopeHome`): what the one resolution
 * answers for its `home` subject (a cell, a page or a bento bound to it),
 * else an INVITATION to make one (decision 544dfb81: nothing is drawn by
 * default). "Change Home" in the header opens the same choices. Its map is
 * the next tab: the `space-map` cell of the pod's renderer bundle, anchored
 * to the project, across every space it spans that the viewer reads
 * (`SpaceMap`, the project lens); `?layer=` focuses one layer.
 * `/open/project/<id>` lands here for a pod admin (`openRedirect`).
 *
 * States: loading (the page's skeleton), not found (no Retry: the link is
 * stale), failed (Retry), then the name, the Home and the map.
 */

import { Suspense, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { ExitLink } from "../../../../lib/exit-link";
import {
  PageFallback,
  PageHeader,
  PageShell,
} from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { UrlTabs } from "../../components/url-tabs";
import { SpaceMap } from "../../../_lib/space-map/space-map";
import { SPACE_MAP_CATALOGS } from "../../../_lib/space-map/copy";
import { parseMapLayer } from "../../../_lib/space-map/layer";
import {
  ChangeHomeButton,
  HomePicker,
  ScopeHome,
  useHomeState,
  type HomeScope,
} from "../../../_lib/scope-home/scope-home";
import { SCOPE_HOME_CATALOGS } from "../../../_lib/scope-home/copy";
import { projectLandingTab } from "../../../_lib/scope-home/model";

export default function ProjectPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ProjectPageInner />
    </Suspense>
  );
}

function ProjectPageInner() {
  const { id } = useParams<{ id: string }>();
  const layer = parseMapLayer(useSearchParams().get("layer"));
  const t = useT(SPACE_MAP_CATALOGS);
  const th = useT(SCOPE_HOME_CATALOGS);
  const [picking, setPicking] = useState(false);
  const query = trpc.projects.get.useQuery(
    { id },
    { retry: false, staleTime: 30_000 }
  );
  const project = query.data?.project;
  const homeScope: HomeScope = {
    of: "project",
    id,
    name: project?.name ?? "",
    workspaceId: project?.workspaceId ?? null,
  };
  const home = useHomeState(homeScope);
  // Change Home is offered once a Home is drawn. With none, the invitation is
  // already the page's first section; with one pod admin cannot draw, the
  // Home's own EXPLAIN carries "Choose another Home" (one door, not two).
  const homeIsSet = home.state === "cell" || home.state === "surface";

  if (query.isLoading) return <PageFallback />;
  if (!project) {
    // A read that answered nothing is not found; a failed read says so with
    // Retry: never one for the other.
    const missing = !query.error || query.error.data?.code === "NOT_FOUND";
    return (
      <PageShell>
        <ResourceRowError
          message={missing ? t("project.notFound") : t("project.loadFailed")}
          hint={
            missing ? (
              <p className="text-tiny text-foreground/65">
                {t("project.notFoundHint")}
              </p>
            ) : undefined
          }
          onRetry={missing ? undefined : () => void query.refetch()}
        />
      </PageShell>
    );
  }

  const door = (
    <ExitLink
      // `objectInApp`: a project is hosted now, so `object` would be this
      // very page (`/open/project/<id>` sends a pod admin back here).
      exit={openIn({
        kind: "objectInApp",
        objectKind: "project",
        id: project.id,
      })}
      label={t("project.openInApp")}
    />
  );
  return (
    <PageShell width="wide">
      <PageHeader
        title={project.name}
        description={project.description ?? undefined}
        actions={
          <>
            {homeIsSet && <ChangeHomeButton onPress={() => setPicking(true)} />}
            {door}
          </>
        }
      />
      <UrlTabs
        param="tab"
        ariaLabel={th("home.tabs.label")}
        // A map link (`?layer=`) opens on the map, focused.
        defaultKey={projectLandingTab(layer)}
        tabs={[
          {
            key: "home",
            label: th("home.tab"),
            content: (
              <ScopeHome
                scope={homeScope}
                onChooseHome={() => setPicking(true)}
              />
            ),
          },
          {
            key: "map",
            label: t("map.tab"),
            content: (
              <SpaceMap
                anchor={{ kind: "project", id: project.id }}
                workspaceId={project.workspaceId ?? null}
                name={project.name}
                layer={layer}
                door={door}
              />
            ),
          },
        ]}
      />
      <HomePicker
        scope={homeScope}
        isOpen={picking}
        onClose={() => setPicking(false)}
      />
    </PageShell>
  );
}
