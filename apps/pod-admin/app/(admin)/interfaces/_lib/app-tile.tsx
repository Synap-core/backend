"use client";

/** One app: its mark, name and where it comes from; a door to the app itself. */
import { ArrowUpRight } from "lucide-react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { IdentityMark } from "../../../_lib/identity-mark/identity-mark";
import type { AppTileModel } from "./apps-model";
import { CATALOGS } from "./copy";

export function AppTile({ app }: { app: AppTileModel }) {
  const t = useT(CATALOGS);
  return (
    <li className="w-32 shrink-0 snap-start">
      <a
        href={app.url}
        target="_blank"
        rel="noopener noreferrer"
        title={t("apps.open", { name: app.name })}
        className="flex w-full flex-col items-center gap-2.5 rounded-2xl px-2 py-4 text-center transition-colors hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <IdentityMark
          kind="project"
          place={{ id: app.key, name: app.name }}
          size="lg"
        />
        <span className="flex w-full min-w-0 flex-col">
          <span className="flex min-w-0 items-center justify-center gap-0.5">
            <span className="truncate type-caption font-medium text-foreground">
              {app.name}
            </span>
            <ArrowUpRight
              className="h-3 w-3 shrink-0 text-foreground/65"
              aria-hidden
            />
            <span className="sr-only">{t("apps.newTab")}</span>
          </span>
          <span className="type-label text-foreground/65">
            {t(`apps.from.${app.from}`)}
          </span>
        </span>
      </a>
    </li>
  );
}
