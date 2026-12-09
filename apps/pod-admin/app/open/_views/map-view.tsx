"use client";

/**
 * `/open/workspace/<id>` for a reader who is not a pod admin (decision
 * 2fc8b713, 3 Dec 2026: members see the map too). A pod admin is sent to the
 * console page, which opens on the same map (`openRedirect`); the console
 * pages are pod-admin only, so a member gets the map here, on `/open`, within
 * what they can read. A project has its own page since lane G2
 * (`project-view.tsx`: its Home, its map a tab away).
 *
 * The object is named by `diagnose.resolveOpen` (user-floored, the same read
 * as the bounce card), and `mapOpenTarget` decides: the space this reader
 * sees draws its map (`SpaceMap`, anchored to it, the link's `?layer=`
 * focus, every read floored by the frame read door). A space the reader
 * cannot see, or a stale id, keeps the bounce card. A failed read says so
 * with Retry, never the bounce card.
 */

import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { mapOpenTarget, type MapOpenType } from "../open-model";
import { labelForOpenType } from "../open-params";
import { OpenLoading, OpenObject } from "../open-shell";
import { BounceView } from "./bounce-view";
import { OpenInAppLink } from "../../_lib/object/open-in-app-link";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { SpaceMap } from "../../_lib/space-map/space-map";
import { SPACE_MAP_CATALOGS } from "../../_lib/space-map/copy";
import type { SpaceMapLayer } from "../../_lib/space-map/layer";

export function MapView({
  type,
  id,
  layer,
  viewerIsPodAdmin,
}: {
  type: MapOpenType;
  id: string;
  /** The link's `?layer=` (`parseMapLayer`); null opens on every layer. */
  layer: SpaceMapLayer | null;
  viewerIsPodAdmin: boolean;
}) {
  const t = useT(SPACE_MAP_CATALOGS);
  const resolved = trpc.diagnose.resolveOpen.useQuery({ id }, { retry: false });
  useReauthOnUnauthorized(resolved.error);

  if (resolved.isLoading) return <OpenLoading />;

  const appLink = <OpenInAppLink type={type} id={id} />;
  if (resolved.error) {
    return (
      <OpenObject
        header={{
          kind: type,
          title: labelForOpenType(type),
          secondaryActions: appLink,
        }}
      >
        <ResourceRowError
          message={t("open.map.loadFailed", { kind: type })}
          onRetry={() => void resolved.refetch()}
        />
      </OpenObject>
    );
  }

  const target = mapOpenTarget(type, id, resolved.data);
  if (!target) {
    return (
      <BounceView type={type} id={id} viewerIsPodAdmin={viewerIsPodAdmin} />
    );
  }
  return (
    <OpenObject
      width="lg"
      header={{
        kind: type,
        title: target.name,
        secondaryActions: appLink,
      }}
    >
      <SpaceMap
        anchor={target.anchor}
        workspaceId={target.workspaceId}
        name={target.name}
        layer={layer}
        door={appLink}
      />
    </OpenObject>
  );
}
