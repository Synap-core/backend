"use client";

/**
 * Project page — /projects/[id] (plan d6587451, wave 3)
 *
 * A project's page opens on its map: the `space-map` cell of the pod's
 * renderer bundle, anchored to the project, across every space it spans that
 * the viewer reads (`SpaceMap`, the project lens). `?layer=` focuses one
 * layer. `/open/project/<id>` lands here for a pod admin (`openRedirect`).
 * What needs you, sessions and goals stay in the browser and relay: this
 * page shows how the project works (decision 98be6953).
 *
 * States: loading (the page's skeleton), not found (no Retry: the link is
 * stale), failed (Retry), then the name and the map.
 */

import { Suspense } from "react";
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
import { SpaceMap } from "../../../_lib/space-map/space-map";
import { SPACE_MAP_CATALOGS } from "../../../_lib/space-map/copy";
import { parseMapLayer } from "../../../_lib/space-map/layer";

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
      exit={openIn({ kind: "object", objectKind: "project", id: project.id })}
      label={t("project.openInApp")}
    />
  );
  return (
    <PageShell width="wide">
      <PageHeader
        title={project.name}
        description={project.description ?? undefined}
        actions={door}
      />
      <SpaceMap
        anchor={{ kind: "project", id: project.id }}
        workspaceId={project.workspaceId ?? null}
        name={project.name}
        layer={layer}
        door={door}
      />
    </PageShell>
  );
}
