"use client";

/**
 * A space seen through a project: /projects/[id]/spaces/[spaceId] (founder,
 * 21 Dec 2026: a space opened from a project STAYS in the project; design
 * note 94361622 §5).
 *
 * This screen renders ONE space as one project sees it so the reader can
 * work the project's part of it. It opens DIRECTLY on the Home (design note
 * 39964291 §4): the top bar's lens says "<Project> › <Space>" (`LensHeader`),
 * the project's sidebar stays (`scopeOf` reads the `/projects/<id>` segment)
 * with this space's row marked, and the body is the space's Home narrowed to
 * the project (`ScopeHome` with `projectFilter`, the same filter the space
 * page's "All projects" menu sets). No header block here: "Whole space" and
 * the note "This Home shows all of <space>" are the lens menu's. A visually
 * hidden `h1` keeps the page named.
 *
 * Left out, on purpose: a Home of the pair's OWN. Home storage binds a
 * subject to a space or a project (`HomeScope`), never a pair, and no storage
 * is invented here; "Change Home" is not offered, because it would change the
 * whole space's Home.
 *
 * States: loading (skeleton), not found (no Retry), failed (Retry), then the
 * Home.
 */

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { useT } from "../../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../../lib/trpc";
import { LENS_CATALOGS } from "../../../../../_lib/lens/copy";
import {
  ScopeHome,
  useHomeControl,
  type HomeScope,
} from "../../../../../_lib/scope-home/scope-home";
import { PageFallback, PageShell } from "../../../../components/page-header";
import { ResourceRowError } from "../../../../components/resource-row";
import { spaceReadMissing } from "../../../../workspaces/[id]/_lib/space-tabs";

export default function ProjectSpacePage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ProjectSpaceInner />
    </Suspense>
  );
}

function ProjectSpaceInner() {
  const { id, spaceId } = useParams<{ id: string; spaceId: string }>();
  const t = useT(LENS_CATALOGS);
  const projectRead = trpc.projects.get.useQuery(
    { id },
    { retry: false, staleTime: 30_000 }
  );
  const spaceRead = trpc.workspaces.adminGet.useQuery(
    { id: spaceId },
    { retry: false, staleTime: 30_000 }
  );
  const project = projectRead.data?.project;
  const space = spaceRead.data as { id: string; name: string } | undefined;

  const homeScope: HomeScope = {
    of: "workspace",
    id: spaceId,
    name: space?.name ?? "",
    workspaceId: spaceId,
  };
  const homeControl = useHomeControl(homeScope);

  if (projectRead.isLoading || spaceRead.isLoading) return <PageFallback />;
  if (!project || !space) {
    // A read that answered nothing is not found; a failed read says so with
    // Retry: never one for the other.
    const failed = !project ? projectRead : spaceRead;
    const missing = spaceReadMissing(failed.error);
    const what = !project ? "project" : "space";
    return (
      <PageShell>
        <ResourceRowError
          message={
            missing
              ? what === "project"
                ? t("lens.projectNotFound")
                : t("lens.spaceNotFound")
              : what === "project"
                ? t("lens.projectLoadFailed")
                : t("lens.spaceLoadFailed")
          }
          onRetry={missing ? undefined : () => void failed.refetch()}
        />
      </PageShell>
    );
  }

  return (
    <PageShell width="wide">
      <h1 className="sr-only">{space.name}</h1>
      <div className="flex flex-col gap-6">
        <ScopeHome
          scope={homeScope}
          control={homeControl}
          projectFilter={project.id}
          holdForFilter={false}
        />
      </div>
    </PageShell>
  );
}
