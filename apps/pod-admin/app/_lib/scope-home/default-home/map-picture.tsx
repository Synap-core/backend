"use client";

/**
 * The space's map as a still picture with ONE door to the map itself: the
 * types that hold records, by where they come from. Its findings stay inside
 * the map.
 */
import Link from "next/link";
import { useT } from "../../../../lib/i18n/locale-provider";
import { SectionCard } from "../../../(admin)/components/section-card";
import { DEFAULT_HOME_CATALOGS } from "./copy";
import type { PictureLine } from "./model";

export function MapPicture({
  lines,
  href,
}: {
  lines: PictureLine[];
  href: string;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  return (
    <SectionCard variant="flat" title={t("map.title")}>
      <Link
        href={href}
        className="flex flex-col rounded-lg ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-foreground/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <span className="flex flex-col gap-4 p-5">
          {lines.map((line) => (
            <span
              key={line.key}
              className="flex flex-col gap-2 sm:flex-row sm:items-center"
            >
              <span className="shrink-0 truncate type-caption text-foreground/70 sm:w-36">
                {line.name}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                {line.types.map((x) => (
                  <span
                    key={x.slug}
                    className="flex items-center gap-3 rounded-md bg-content2 px-3 py-2 type-caption text-foreground"
                  >
                    {x.plural}
                    <span className="tabular-nums text-foreground/70">
                      {x.count}
                    </span>
                  </span>
                ))}
                {line.more > 0 && (
                  <span className="type-caption text-foreground/70">
                    {t("map.more", { n: line.more })}
                  </span>
                )}
              </span>
            </span>
          ))}
        </span>
        <span className="flex justify-between gap-3 border-t border-foreground/10 px-5 py-2.5 type-caption text-foreground/70">
          <span>{t("map.caption")}</span>
          <span className="text-foreground">{t("map.open")}</span>
        </span>
      </Link>
    </SectionCard>
  );
}
