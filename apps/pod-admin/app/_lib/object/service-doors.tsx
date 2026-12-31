"use client";

/**
 * A record's service doors: one chip per service the record lives on, each
 * opening it there in a new tab ("Open in Spotify"). Drawn only when it has
 * any; a record with none, or whose links were not read, draws nothing.
 */

import { ArrowUpRight } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { ServiceMark } from "./service-mark";
import { SERVICE_DOORS_CATALOGS } from "./service-doors-copy";
import { serviceDoorsOf, type WireExternalLink } from "./service-doors-model";

export function ServiceDoors({
  links,
}: {
  links: readonly WireExternalLink[] | null | undefined;
}) {
  const t = useT(SERVICE_DOORS_CATALOGS);
  const doors = serviceDoorsOf(links);
  if (!doors || doors.length === 0) return null;
  return (
    <ul aria-label={t("doors.label")} className="flex flex-wrap gap-1.5">
      {doors.map((door) => (
        <li key={door.href}>
          <a
            href={door.href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-7 items-center gap-1.5 rounded-full bg-foreground/[0.04] px-2.5 type-meta text-foreground/80 ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <ServiceMark service={door.provider} size={14} decorative />
            {door.host
              ? t("door.openAt", { service: door.service, host: door.host })
              : t("door.open", { service: door.service })}
            <ArrowUpRight className="h-3 w-3" aria-hidden />
          </a>
        </li>
      ))}
    </ul>
  );
}
