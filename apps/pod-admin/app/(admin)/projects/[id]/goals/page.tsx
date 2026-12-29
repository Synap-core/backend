"use client";

/**
 * A project's goals as a map: /projects/[id]/goals (founder, 9 Dec 2026:
 * "a big graph of relationships between goals ... we see first the goals.
 * And then we can dive on one goal and see the sessions on it").
 *
 * This screen renders ONE project's goals so the reader can see how they
 * fit together and open one. A View page: its header (the trail back to the
 * project), then the map as the body (`WorkMap`, the `work-map` cell of the
 * pod's renderer bundle, anchored to the project). A goal card opens the
 * goal's page, where its sessions are the same map. Reached from the Goals
 * heading of the project's sidebar.
 *
 * States: loading (the page's skeleton), not found (no Retry: the link is
 * stale), failed (Retry), then the map; the map's own states (no goal yet,
 * a failed read, what it left out) are the cell's. The header's one filled
 * button starts a goal (`goal-start/`: a template or from scratch). A pod whose bundle has
 * no such cell says the map comes with a Synap plan.
 */

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { navHref } from "../../../../../lib/console-nav";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { NewGoalButton } from "../../../../_lib/goal-start/new-goal-button";
import { FrameProjectProvider } from "../../../../_lib/lens/frame-project";
import { ObjectHeader } from "../../../../_lib/object/object-header";
import { WORK_MAP_CATALOGS } from "../../../../_lib/work-map/copy";
import { WorkMap } from "../../../../_lib/work-map/work-map";
import { PageFallback, PageShell } from "../../../components/page-header";
import { ResourceRowError } from "../../../components/resource-row";
import { scopeHref } from "../../../components/scope-nav/scope";

export default function ProjectGoalsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ProjectGoalsInner />
    </Suspense>
  );
}

function ProjectGoalsInner() {
  const { id } = useParams<{ id: string }>();
  const t = useT(WORK_MAP_CATALOGS);
  const locale = useConsoleLocale();
  const query = trpc.projects.get.useQuery(
    { id },
    { retry: false, staleTime: 30_000 }
  );
  const project = query.data?.project;

  if (query.isLoading) return <PageFallback />;
  if (!project) {
    // A read that answered nothing is not found; a failed read says so with
    // Retry: never one for the other.
    const missing = !query.error || query.error.data?.code === "NOT_FOUND";
    return (
      <PageShell>
        <ResourceRowError
          message={missing ? t("project.notFound") : t("project.loadFailed")}
          onRetry={missing ? undefined : () => void query.refetch()}
        />
      </PageShell>
    );
  }

  const scope = { kind: "project" as const, id: project.id };
  const goals = resolveObjectNounPlural("track", locale);
  return (
    <PageShell width="wide" className="flex flex-col gap-4">
      <ObjectHeader
        kind="track"
        noun={project.name}
        title={goals}
        primaryAction={<NewGoalButton projectId={project.id} />}
        breadcrumb={[
          {
            label: resolveObjectNounPlural("project", locale),
            href: navHref("projects"),
          },
          { label: project.name, href: scopeHref(scope, { kind: "home" }) },
          { label: goals },
        ]}
      />
      <FrameProjectProvider projectId={project.id}>
        <WorkMap
          scope={{
            projectId: project.id,
            workspaceId: project.workspaceId ?? null,
            name: project.name,
          }}
        />
      </FrameProjectProvider>
    </PageShell>
  );
}
