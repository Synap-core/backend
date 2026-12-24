"use client";

/**
 * The Home of a space nobody chose one for (founder, 23 Dec 2026: "when a
 * space don't have an home it have this home that handle the extensions, and
 * discovering extensions").
 *
 * This screen renders ONE space's Home so the reader can take its next step:
 * the space leads (an extension does when the space has no type of its own),
 * then its types, its extensions, what it could add, and the map as a picture
 * once it holds records. One read, `workspaces.defaultHome`; a choice of Home
 * replaces all of it.
 */
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { spaceMapHref } from "../../../(admin)/workspaces/[id]/_lib/space-tabs";
import { DEFAULT_HOME_CATALOGS } from "./copy";
import { Discover } from "./discover";
import { ExtensionRows } from "./extension-rows";
import { ExtensionLead, OwnLead, type HomeSpace } from "./lead";
import { MapPicture } from "./map-picture";
import { leadExtension, onExtensions, pictureLines, spaceTypes } from "./model";
import { TypeTiles } from "./type-tiles";

export function DefaultHome({
  space,
  liveMap = false,
}: {
  space: HomeSpace;
  /** The page draws the map itself (a `?layer=` link): no picture of it. */
  liveMap?: boolean;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  // Never an old answer: a record made or an extension switched on another
  // page changes the next step.
  const read = trpc.workspaces.defaultHome.useQuery(
    { workspaceId: space.id },
    { staleTime: 0, retry: false }
  );
  const home = read.data;
  const retry = () => void read.refetch();
  const reload = { run: retry, running: read.isFetching };
  if (!home) {
    return read.isError ? (
      <ResourceRowError
        message={t("failed")}
        onRetry={retry}
        retrying={read.isFetching}
      />
    ) : (
      <div role="status" aria-busy="true" aria-label={t("loading")}>
        <ResourceRowSkeleton count={4} />
      </div>
    );
  }

  const lead = leadExtension(home);
  const lines = pictureLines(home, space.name);
  return (
    <div className="flex flex-col gap-6">
      {lead ? (
        <ExtensionLead ext={lead} space={space} reload={reload} />
      ) : (
        <OwnLead
          own={home.own}
          space={space}
          unread={home.extensions.some((e) => e.failed)}
          reload={reload}
        />
      )}
      <TypeTiles
        types={spaceTypes(home)}
        space={space}
        incomplete={home.own.incomplete}
      />
      <ExtensionRows
        on={onExtensions(home).filter((e) => e !== lead)}
        off={home.extensions.filter((e) => e.state === "off")}
        space={space}
        reload={reload}
      />
      <Discover
        available={home.available}
        spaceName={space.name}
        onRetry={retry}
        retrying={read.isFetching}
      />
      {!liveMap && lines.length > 0 && (
        <MapPicture lines={lines} href={spaceMapHref(space.id)} />
      )}
    </div>
  );
}
