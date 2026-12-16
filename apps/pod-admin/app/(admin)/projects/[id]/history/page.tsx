"use client";

/**
 * What happened in a project: /projects/[id]/history, the "Show all" of the
 * project page's Happened section (founder answer "project-activity", 15 Dec
 * 2026: the activity of the records filed in it and of its sessions).
 *
 * This screen renders ONE project's past over a range so the reader can see
 * what changed in it and open any of it. A Collection page: its header (the
 * trail back to the project), ONE range chip, the range's rows paged older
 * (`HappenedHistory`, the space's History tab with a project scope).
 *
 * States: loading (the page's skeleton), not found (no Retry: the link is
 * stale), failed (Retry), then the list, whose own states (empty, failed,
 * partly unreadable) are `HappenedHistory`'s.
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
import { ObjectHeader } from "../../../../_lib/object/object-header";
import { SPACE_MAP_CATALOGS } from "../../../../_lib/space-map/copy";
import { HAPPENED_CATALOGS } from "../../../../_lib/happened/copy";
import { HappenedHistory } from "../../../../_lib/happened/happened-section";
import { PageFallback, PageShell } from "../../../components/page-header";
import { ResourceRowError } from "../../../components/resource-row";
import { scopeHref } from "../../../components/scope-nav/scope";

export default function ProjectHistoryPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ProjectHistoryInner />
    </Suspense>
  );
}

function ProjectHistoryInner() {
  const { id } = useParams<{ id: string }>();
  const t = useT(SPACE_MAP_CATALOGS);
  const th = useT(HAPPENED_CATALOGS);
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
  return (
    <PageShell className="flex flex-col gap-4">
      <ObjectHeader
        kind="project"
        noun={project.name}
        title={th("heading")}
        breadcrumb={[
          {
            label: resolveObjectNounPlural("project", locale),
            href: navHref("projects"),
          },
          { label: project.name, href: scopeHref(scope, { kind: "home" }) },
          { label: th("heading") },
        ]}
      />
      <HappenedHistory scope={{ projectId: project.id }} />
    </PageShell>
  );
}
