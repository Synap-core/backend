"use client";

/**
 * Project page — /projects/[id] (plan d6587451, wave 3; wave eb60e1fd lane H)
 *
 * This screen renders ONE project's Home so the reader can work from it. It
 * opens DIRECTLY on the Home (`ScopeHome`): what the one resolution answers
 * for its `home` subject (a cell, a page or a bento bound to it), else ONE
 * invitation to make one (decision 544dfb81: nothing is drawn by default),
 * with a quiet "Or open the map".
 *
 * Nothing sits above the Home (founder, 22 Dec 2026, design note 39964291
 * §3): the name, the colour and the "where" are the top bar's lens
 * (`LensHeader`); the description is its "About" side panel; "Change Home" is
 * its menu's; the Map and What happened are rows of the project's sidebar
 * (`/projects/<id>/map`, `/projects/<id>/history`). A visually hidden `h1`
 * keeps the page named. An old `?layer=` map link lands on the Map page.
 * `/open/project/<id>` lands here for a pod admin (`openRedirect`).
 *
 * Under the Home, a quiet Sub-projects section (`SubProjects`): its rows, or
 * one invitation to add one. A sub-project's own page names its parent as a
 * breadcrumb door in the top bar's lens.
 *
 * States: loading (the page's skeleton), not found (no Retry: the link is
 * stale), failed (Retry), then the Home (its own failure keeps the lens and
 * says so with Retry, never the invitation).
 */

import { Suspense, useEffect } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { SubProjects } from "../../../_lib/sub-projects/sub-projects";
import { FrameProjectProvider } from "../../../_lib/lens/frame-project";
import { parseMapLayer } from "../../../_lib/space-map/layer";
import { SPACE_MAP_CATALOGS } from "../../../_lib/space-map/copy";
import {
  HomePicker,
  ScopeHome,
  useHomeControl,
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
  const router = useRouter();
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
  const homeControl = useHomeControl(homeScope);

  // The map left this page for its own (design note 39964291 §3): an old map
  // link (`?layer=`) follows it.
  useEffect(() => {
    if (layer)
      router.replace(`/projects/${encodeURIComponent(id)}/map?layer=${layer}`);
  }, [layer, id, router]);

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
      <h1 className="sr-only">{project.name}</h1>
      <FrameProjectProvider projectId={project.id}>
        <ScopeHome
          scope={homeScope}
          control={homeControl}
          mapHref={`/projects/${encodeURIComponent(project.id)}/map`}
        />
      </FrameProjectProvider>
      <HomePicker scope={homeScope} control={homeControl} />
      <SubProjects projectId={project.id} />
    </PageShell>
  );
}
