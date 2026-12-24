"use client";

/**
 * A project's map: /projects/[id]/map, the Map row of its sidebar (design
 * note 39964291 §3: the map left the bottom of the project's page, which now
 * opens on the Home and nothing else).
 *
 * This screen renders ONE project's map so the reader can see what it holds,
 * runs, shows and connects to across its spaces. The `space-map` cell of the
 * pod's renderer bundle, anchored to the project (`SpaceMap`, the project
 * lens), under a header that leads back to the project; `?layer=` focuses
 * one layer.
 *
 * States: loading (the page's skeleton), not found (no Retry: the link is
 * stale), failed (Retry), then the map (its own states are `SpaceMap`'s).
 */

import { Suspense } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { navHref } from "../../../../../lib/console-nav";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { ObjectHeader } from "../../../../_lib/object/object-header";
import { SpaceMap } from "../../../../_lib/space-map/space-map";
import { SPACE_MAP_CATALOGS } from "../../../../_lib/space-map/copy";
import { parseMapLayer } from "../../../../_lib/space-map/layer";
import { PageFallback, PageShell } from "../../../components/page-header";
import { ResourceRowError } from "../../../components/resource-row";
import { scopeHref } from "../../../components/scope-nav/scope";

export default function ProjectMapPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ProjectMapInner />
    </Suspense>
  );
}

function ProjectMapInner() {
  const { id } = useParams<{ id: string }>();
  const layer = parseMapLayer(useSearchParams().get("layer"));
  const t = useT(SPACE_MAP_CATALOGS);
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
    <PageShell width="wide" className="flex flex-col gap-4">
      <ObjectHeader
        kind="project"
        noun={project.name}
        title={t("map.tab")}
        breadcrumb={[
          {
            label: resolveObjectNounPlural("project", locale),
            href: navHref("projects"),
          },
          { label: project.name, href: scopeHref(scope, { kind: "home" }) },
          { label: t("map.tab") },
        ]}
      />
      <SpaceMap
        anchor={{ kind: "project", id: project.id }}
        workspaceId={project.workspaceId ?? null}
        name={project.name}
        layer={layer}
      />
    </PageShell>
  );
}
