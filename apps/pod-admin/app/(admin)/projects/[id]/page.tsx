"use client";

/**
 * Project page — /projects/[id] (plan d6587451, wave 3; wave eb60e1fd lane H)
 *
 * A project's page opens on its Home (`ScopeHome`): what the one resolution
 * answers for its `home` subject (a cell, a page or a bento bound to it),
 * else an INVITATION to make one (decision 544dfb81: nothing is drawn by
 * default). "Change Home" in the header opens the same choices. Its map sits
 * under it on the Home (founder, 9 Dec 2026: "I really wanted to back the
 * map view"): the `space-map` cell of the pod's renderer bundle, anchored
 * to the project, across every space it spans that the viewer reads
 * (`SpaceMap`, the project lens, as its Map tab drew it before #1755);
 * `?layer=` focuses one layer, and an old `?tab=map` link lands on this
 * Home. `/open/project/<id>` lands here for a pod admin (`openRedirect`).
 *
 * Last, what happened in it (`HappenedSection`, founder answer
 * "project-activity": its filed records and its sessions), its "Show all"
 * the project's History page (`/projects/<id>/history`).
 *
 * States: loading (the page's skeleton), not found (no Retry: the link is
 * stale), failed (Retry), then the name, the Home, the map and Happened.
 */

import { Suspense } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  PageFallback,
  PageHeader,
  PageShell,
} from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { FrameProjectProvider } from "../../../_lib/lens/frame-project";
import { EditableIdentityMark } from "../../../_lib/identity-mark/editable-identity-mark";
import { SpaceMap } from "../../../_lib/space-map/space-map";
import { SPACE_MAP_CATALOGS } from "../../../_lib/space-map/copy";
import { parseMapLayer } from "../../../_lib/space-map/layer";
import { HappenedSection } from "../../../_lib/happened/happened-section";
import {
  DEFAULT_HAPPENED_RANGE,
  projectHistoryHref,
} from "../../../_lib/happened/happened-model";
import {
  ChangeHomeButton,
  HomePicker,
  ScopeHome,
  useHomeControl,
  useHomeState,
  type HomeScope,
} from "../../../_lib/scope-home/scope-home";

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
  const homeControl = useHomeControl(homeScope);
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

  return (
    <PageShell width="wide">
      <PageHeader
        leading={
          <EditableIdentityMark
            kind="project"
            workspaceId={project.workspaceId ?? null}
            place={{
              id: project.id,
              name: project.name,
              colorSlot: project.colorSlot ?? null,
              icon: project.icon ?? null,
            }}
          />
        }
        title={project.name}
        description={project.description ?? undefined}
        actions={
          homeIsSet ? (
            <ChangeHomeButton scope={homeScope} control={homeControl} />
          ) : undefined
        }
      />
      <div className="flex flex-col gap-6">
        <FrameProjectProvider projectId={project.id}>
          <ScopeHome scope={homeScope} control={homeControl} />
        </FrameProjectProvider>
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
            anchor={{ kind: "project", id: project.id }}
            workspaceId={project.workspaceId ?? null}
            name={project.name}
            layer={layer}
          />
        </section>
        <HappenedSection
          scope={{ projectId: project.id }}
          showAllHref={(range) =>
            projectHistoryHref(project.id, range, DEFAULT_HAPPENED_RANGE)
          }
        />
      </div>
      <HomePicker scope={homeScope} control={homeControl} />
    </PageShell>
  );
}
