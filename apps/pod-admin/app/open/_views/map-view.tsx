"use client";

/**
 * `/open/workspace/<id>` for a reader who is not a pod admin: the space's
 * HOME in the whole view (`ObjectVersions`), its normal version (the
 * invitation or Change Home, and its map one tab away) one button from it, as
 * a project's page does (`project-view.tsx`). With
 * no Home, the invitation to make one; nothing is drawn by default (decision
 * 28158a74). A pod admin is sent to the console page (`openRedirect`), which
 * opens on the same Home; the console pages are pod-admin only, so a member
 * gets it here, on `/open`, within what they can read.
 *
 * The object is named by `diagnose.resolveOpen` (user-floored, the same read
 * as the bounce card), and `mapOpenTarget` decides: the space this reader
 * sees draws its page (the Home, then `SpaceMap` anchored to it, which a
 * `?layer=` link opens on, every read floored by the frame read door). A
 * space the reader cannot see, or a stale id, keeps the bounce card. A failed
 * read says so with Retry, never the bounce card.
 */

import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { mapOpenTarget, type MapOpenType } from "../open-model";
import { labelForOpenType } from "../open-params";
import { OPEN_FRAME, OpenLoading, OpenObject } from "../open-shell";
import { ObjectVersions } from "../../_lib/object/views/object-versions";
import { BounceView } from "./bounce-view";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { SpaceMap } from "../../_lib/space-map/space-map";
import { SPACE_MAP_CATALOGS } from "../../_lib/space-map/copy";
import { ScopeHomeWithPicker } from "../../_lib/scope-home/scope-home";
import { SCOPE_HOME_CATALOGS } from "../../_lib/scope-home/copy";
import { homeSubject, projectLandingTab } from "../../_lib/scope-home/model";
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
  const th = useT(SCOPE_HOME_CATALOGS);
  const resolved = trpc.diagnose.resolveOpen.useQuery({ id }, { retry: false });
  useReauthOnUnauthorized(resolved.error);

  if (resolved.isLoading) return <OpenLoading />;

  if (resolved.error) {
    return (
      <OpenObject
        header={{
          kind: type,
          title: labelForOpenType(type),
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
    <ObjectVersions
      frame={OPEN_FRAME}
      kind={type}
      id={id}
      title={target.name}
      subject={homeSubject(type, id)}
      workspaceId={target.workspaceId}
      loading="Loading…"
    >
      <OpenObject
        width="lg"
        header={{
          kind: type,
          title: target.name,
        }}
        // A map link (`?layer=`) opens on the map, focused.
        defaultTab={projectLandingTab(layer)}
        tabs={[
          {
            key: "home",
            label: th("home.tab"),
            content: (
              <ScopeHomeWithPicker
                scope={{
                  of: type,
                  id,
                  name: target.name,
                  workspaceId: target.workspaceId,
                }}
                canPickView={false}
              />
            ),
          },
          {
            key: "map",
            label: t("map.tab"),
            content: (
              <SpaceMap
                anchor={target.anchor}
                workspaceId={target.workspaceId}
                name={target.name}
                layer={layer}
              />
            ),
          },
        ]}
      />
    </ObjectVersions>
  );
}
