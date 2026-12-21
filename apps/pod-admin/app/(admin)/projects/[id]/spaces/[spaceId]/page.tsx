"use client";

/**
 * A space seen through a project: /projects/[id]/spaces/[spaceId] (founder,
 * 21 Dec 2026: a space opened from a project STAYS in the project; design
 * note 94361622 §5).
 *
 * This screen renders ONE space as one project sees it so the reader can
 * work the project's part of it. The project's sidebar stays (`scopeOf`
 * reads the `/projects/<id>` segment) with this space's row marked; the
 * header says "<Project> / <Space>"; the body is the space's Home narrowed
 * to the project (`ScopeHome` with `projectFilter`, the same filter the space
 * page's "All projects" menu sets). A plain `/workspaces/<id>` stays the
 * whole space, one door away ("Whole space").
 *
 * Left out, on purpose: a Home of the pair's OWN. Home storage binds a
 * subject to a space or a project (`HomeScope`), never a pair, and no storage
 * is invented here; "Change Home" is not drawn, because it would change the
 * whole space's Home. A Home that is a view or a page cannot be narrowed (the
 * cell alone takes the filter): the page says so rather than pretend.
 *
 * States: loading (skeleton), not found (no Retry), failed (Retry), then the
 * header and the Home.
 */

import { Suspense } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { navHref } from "../../../../../../lib/console-nav";
import {
  useConsoleLocale,
  useT,
} from "../../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../../lib/trpc";
import { LENS_CATALOGS } from "../../../../../_lib/lens/copy";
import { ObjectHeader } from "../../../../../_lib/object/object-header";
import {
  ScopeHome,
  useHomeControl,
  useHomeState,
  type HomeScope,
} from "../../../../../_lib/scope-home/scope-home";
import { PageFallback, PageShell } from "../../../../components/page-header";
import { ResourceRowError } from "../../../../components/resource-row";
import { scopeHref } from "../../../../components/scope-nav/scope";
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
  const locale = useConsoleLocale();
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
  const home = useHomeState(homeScope);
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

  const scope = { kind: "project" as const, id: project.id };
  return (
    <PageShell width="wide">
      <div className="flex flex-col gap-6">
        <ObjectHeader
          kind="workspace"
          noun={project.name}
          title={space.name}
          breadcrumb={[
            {
              label: resolveObjectNounPlural("project", locale),
              href: navHref("projects"),
            },
            { label: project.name, href: scopeHref(scope, { kind: "home" }) },
            { label: space.name },
          ]}
          secondaryActions={
            <Link
              href={`/workspaces/${encodeURIComponent(space.id)}`}
              className="text-small text-foreground/75 underline decoration-foreground/30 underline-offset-2 hover:text-foreground"
            >
              {t("lens.wholeSpace")}
            </Link>
          }
        />
        {(home.state === "surface" || home.state === "undrawable") && (
          <p className="text-tiny text-foreground/65" role="note">
            {t("lens.unfiltered", { project: project.name, space: space.name })}
          </p>
        )}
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
