"use client";

/**
 * `/open/project/<id>` — a project's page for anyone who reads it (lane G2,
 * wave 16d6efaf; decision 544dfb81: pod admin is the one app). The ONE link
 * of a project opens on its HOME: the surface attached in its `detail` slot
 * has the whole view (`ObjectVersions`), and what follows is its normal
 * version; with none, the invitation to start one on a whiteboard.
 * Nothing is drawn or created by default. Its map is the next tab (the
 * bundle's `space-map` cell, anchored to the project; a map link's
 * `?layer=` opens on it); the surfaces it carries read beside the body
 * (`SurfacesSection`, each a door: an attached one opens this page on it,
 * `?surface=`). The Home itself, in the project's `detail` slot, is worn by
 * the page and never listed there (`listedSurfaceRows`), so no Detach in the
 * list can take it off.
 *
 * A pod admin is sent to the console page (`/projects/<id>`, `openRedirect`,
 * with the link's `?layer=` and `?tab=`), which opens on the same Home; a
 * link that opens on a surface (`?surface=`) stays here for everyone. Here the page or bento pick is left out: it
 * lists the space's views through a pod-admin read.
 *
 * States: loading, not found (no Retry: the link is stale or the reader
 * cannot see it), failed (Retry, never "not found"), then the Home.
 */

import { trpc } from "../../../lib/trpc";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { SurfacesSection } from "../../_lib/object/surfaces-section";
import { SpaceMap } from "../../_lib/space-map/space-map";
import { SPACE_MAP_CATALOGS } from "../../_lib/space-map/copy";
import type { SpaceMapLayer } from "../../_lib/space-map/layer";
import {
  ScopeHomeWithPicker,
  type HomeScope,
} from "../../_lib/scope-home/scope-home";
import { SCOPE_HOME_CATALOGS } from "../../_lib/scope-home/copy";
import { homeSubject, projectLandingTab } from "../../_lib/scope-home/model";
import { WorkMap } from "../../_lib/work-map/work-map";
import { labelForOpenType } from "../open-params";
import { OPEN_FRAME, OpenLoading, OpenObject } from "../open-shell";
import { ObjectVersions } from "../../_lib/object/views/object-versions";

export function ProjectView({
  id,
  layer,
}: {
  id: string;
  /** The link's `?layer=` (`parseMapLayer`): the map tab's focus. */
  layer: SpaceMapLayer | null;
}) {
  const t = useT(SPACE_MAP_CATALOGS);
  const th = useT(SCOPE_HOME_CATALOGS);
  const locale = useConsoleLocale();
  const query = trpc.projects.get.useQuery(
    { id },
    { retry: false, staleTime: 30_000 }
  );
  useReauthOnUnauthorized(query.error);
  const project = query.data?.project;

  if (query.isLoading) return <OpenLoading />;

  if (!project) {
    // A read that answered nothing is not found; a failed read says so with
    // Retry: never one for the other.
    const missing = !query.error || query.error.data?.code === "NOT_FOUND";
    return (
      <OpenObject
        header={{
          kind: "project",
          title: labelForOpenType("project"),
        }}
      >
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
      </OpenObject>
    );
  }

  const scope: HomeScope = {
    of: "project",
    id: project.id,
    name: project.name,
    workspaceId: project.workspaceId ?? null,
  };
  return (
    <ObjectVersions
      frame={OPEN_FRAME}
      kind="project"
      id={project.id}
      title={project.name}
      subject={homeSubject("project", project.id)}
      workspaceId={scope.workspaceId}
      loading="Loading…"
    >
      <OpenObject
        width="lg"
        header={{
          kind: "project",
          title: project.name,
          summary: project.description ?? undefined,
        }}
        // A map link (`?layer=`) opens on the map, focused.
        defaultTab={projectLandingTab(layer)}
        tabs={[
          {
            key: "home",
            label: th("home.tab"),
            content: <ScopeHomeWithPicker scope={scope} canPickView={false} />,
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
              />
            ),
          },
          {
            // Its goals as a map (the work map): a goal card opens the goal.
            key: "goals",
            label: resolveObjectNounPlural("track", locale),
            content: (
              <WorkMap
                scope={{
                  projectId: project.id,
                  workspaceId: project.workspaceId ?? null,
                  name: project.name,
                }}
              />
            ),
          },
        ]}
        rail={<SurfacesSection anchor={{ kind: "project", id: project.id }} />}
      />
    </ObjectVersions>
  );
}
