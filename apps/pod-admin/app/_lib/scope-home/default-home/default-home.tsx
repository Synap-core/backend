"use client";

/**
 * The Home of a space nobody chose one for (founder, 23 Dec 2026: "when a
 * space don't have an home it have this home that handle the extensions, and
 * discovering extensions").
 *
 * This screen renders ONE space's Home so the reader can take the next step
 * in what was added to it: one open extension (newest first) with its next
 * move, the others a row each opening in its place, the space's own types,
 * what it could add, and the map as a picture. One read,
 * `workspaces.defaultHome`; a choice of Home replaces all of it.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Map as MapIcon, Puzzle } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { SectionCard } from "../../../(admin)/components/section-card";
import {
  spaceMapHref,
  spaceTabHref,
} from "../../../(admin)/workspaces/[id]/_lib/space-tabs";
import { DEFAULT_HOME_CATALOGS } from "./copy";
import { Discover } from "./discover";
import { ExtensionLead, OwnLead, type HomeSpace } from "./lead";
import { MapPicture } from "./map-picture";
import {
  onExtensions,
  openExtension,
  pictureLines,
  usedTypes,
  type HomeExtension,
} from "./model";
import { TypeRows } from "./type-rows";

export function DefaultHome({
  space,
  liveMap = false,
}: {
  space: HomeSpace;
  /** The page draws the map itself (a `?layer=` link): no picture of it. */
  liveMap?: boolean;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  // Never an old answer: a record made or an extension switched on another
  // page changes the next step.
  const read = trpc.workspaces.defaultHome.useQuery(
    { workspaceId: space.id },
    { staleTime: 0, retry: false }
  );
  const [opened, setOpened] = useState<string | null>(null);
  // The row pressed is gone once its extension opens: focus follows it.
  const leadRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opened) leadRef.current?.focus();
  }, [opened]);

  const home = read.data;
  const retry = () => void read.refetch();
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

  const lead = openExtension(home, opened);
  const others = onExtensions(home).filter((e) => e !== lead);
  const off = home.extensions.filter((e) => e.state === "off");
  const lines = pictureLines(home, space.name);
  const mapHref = spaceMapHref(space.id);
  const mapRow = !liveMap && lines.length === 0;
  const about = (e: HomeExtension) => {
    const used = usedTypes(e.types).slice(0, 2);
    if (used.length > 0)
      return used
        .map((x) => t("type.count", { name: x.name, count: x.count }))
        .join(" · ");
    return e.firstStep
      ? t("ext.notStarted", { title: e.firstStep.title })
      : t("ext.unlisted");
  };

  return (
    <div className="flex flex-col gap-6">
      {off.length > 0 && (
        <p className="type-caption text-foreground/70">
          {t("off", {
            n: off.length,
            names: new Intl.ListFormat(locale).format(off.map((e) => e.name)),
          })}{" "}
          <Link
            href={spaceTabHref(space.id, "extensions")}
            className="text-foreground underline underline-offset-2"
          >
            {t("off.door")}
          </Link>
        </p>
      )}
      <div ref={leadRef} tabIndex={-1} className="outline-none">
        {lead ? (
          <ExtensionLead
            key={lead.slug}
            ext={lead}
            space={space}
            onAdded={retry}
          />
        ) : (
          <OwnLead own={home.own} space={space} onAdded={retry} />
        )}
      </div>
      {(others.length > 0 || (lead && home.own.types.length > 0) || mapRow) && (
        <SectionCard variant="flat" title={t("also", { space: space.name })}>
          <div className="flex flex-col divide-y divide-foreground/[0.05]">
            {others.map((e) => (
              <ResourceRow
                key={e.slug}
                Icon={Puzzle}
                primary={e.name}
                secondary={about(e)}
                expanded={false}
                onSelect={() => setOpened(e.slug)}
              />
            ))}
            {lead && <TypeRows types={home.own.types} spaceId={space.id} />}
            {mapRow && (
              <ResourceRow
                Icon={MapIcon}
                primary={t("map.title")}
                secondary={t("map.none")}
                onSelect={() => router.push(mapHref)}
              />
            )}
          </div>
        </SectionCard>
      )}
      <Discover
        available={home.available}
        spaceName={space.name}
        onRetry={retry}
        retrying={read.isFetching}
      />
      {!liveMap && lines.length > 0 && (
        <MapPicture lines={lines} href={mapHref} />
      )}
    </div>
  );
}
