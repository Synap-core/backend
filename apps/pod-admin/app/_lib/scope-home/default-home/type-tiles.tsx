"use client";

/** "In ‹space›": its types, one tile each, a door to the type's page; capped. */
import { useState } from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { markChipStyle } from "../../../(admin)/components/gallery-card";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { SectionCard } from "../../../(admin)/components/section-card";
import { objectMark } from "../../object/kind-icon";
import { DEFAULT_HOME_CATALOGS } from "./copy";
import { HOME_ROWS, HOME_TILES, typeHref, type HomeType } from "./model";

export function TypeTiles({
  types,
  space,
  incomplete,
}: {
  types: HomeType[];
  space: { id: string; name: string };
  /** Types may be left out: an extension could not be read. */
  incomplete: boolean;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const { rows, more } = useCapped(types, HOME_TILES);
  if (rows.length === 0 && !incomplete) return null;
  return (
    <SectionCard variant="flat" title={t("in", { space: space.name })}>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {rows.map((x) => {
          const mark = objectMark(x.slug, {
            profile: { slug: x.slug, label: x.name, uiHints: x },
          });
          return (
            <li key={x.slug}>
              <Link
                href={typeHref(space.id, x.slug)}
                className="flex h-full items-center gap-3 rounded-lg p-3 ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-foreground/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <span
                  aria-hidden
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                  style={markChipStyle(mark.color)}
                >
                  <mark.Icon size={16} />
                </span>
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 type-row-title text-foreground">
                  <span className="min-w-0 break-words">{x.plural}</span>
                  {x.count > 0 && (
                    <span className="tabular-nums type-caption text-foreground/70">
                      {x.count}
                    </span>
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {more}
      {incomplete && <ResourceRowError compact message={t("incomplete")} />}
    </SectionCard>
  );
}

/** The first of a list, and the quiet act that shows them all. */
export function useCapped<T>(all: T[], cap = HOME_ROWS) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const [open, setOpen] = useState(false);
  const capped = !open && all.length > cap;
  return {
    rows: capped ? all.slice(0, cap) : all,
    more: capped ? (
      <Button
        size="sm"
        variant="light"
        radius="md"
        className="self-start"
        onPress={() => setOpen(true)}
      >
        {t("showAll", { n: all.length })}
      </Button>
    ) : null,
  };
}
