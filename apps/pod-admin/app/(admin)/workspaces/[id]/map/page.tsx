"use client";

/**
 * A space's map on its own page: /workspaces/[id]/map, where the picture on
 * the space's default Home leads (the project map's twin). `?layer=` focuses
 * one layer.
 *
 * States: loading (the page's skeleton), not found (no Retry: the link is
 * stale), failed (Try again), then the map (its own states are `SpaceMap`'s).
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
import { spaceReadMissing } from "../_lib/space-tabs";

export default function SpaceMapPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <SpaceMapInner />
    </Suspense>
  );
}

function SpaceMapInner() {
  const { id } = useParams<{ id: string }>();
  const layer = parseMapLayer(useSearchParams().get("layer"));
  const t = useT(SPACE_MAP_CATALOGS);
  const locale = useConsoleLocale();
  const query = trpc.workspaces.adminGet.useQuery(
    { id },
    { retry: false, staleTime: 30_000 }
  );
  const space = query.data;

  if (query.isLoading) return <PageFallback />;
  if (!space) {
    // A read that answered nothing is not found; a failed read says so with
    // Retry: never one for the other.
    const missing = spaceReadMissing(query.error);
    return (
      <PageShell>
        <ResourceRowError
          message={missing ? t("space.notFound") : t("space.loadFailed")}
          onRetry={missing ? undefined : () => void query.refetch()}
        />
      </PageShell>
    );
  }

  const scope = { kind: "workspace" as const, id: space.id };
  return (
    <PageShell width="wide" className="flex flex-col gap-4">
      <ObjectHeader
        kind="workspace"
        noun={space.name}
        title={t("map.tab")}
        breadcrumb={[
          {
            label: resolveObjectNounPlural("workspace", locale),
            href: navHref("spaces"),
          },
          { label: space.name, href: scopeHref(scope, { kind: "home" }) },
          { label: t("map.tab") },
        ]}
      />
      <SpaceMap
        anchor={{ kind: "workspace", id: space.id }}
        workspaceId={space.id}
        name={space.name}
        layer={layer}
      />
    </PageShell>
  );
}
