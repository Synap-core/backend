"use client";

/**
 * One quiet line: what draws the person's boards, pages and cards
 * (`renderers.status`). A pod admin's door chooses it (Settings); a member's
 * explains it. Loading or unread, it is not drawn: it states a fact, and an
 * unread one is none.
 */
import { ChevronRight, Shapes } from "lucide-react";
import Link from "next/link";
import { settingsHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { readRenderersStatus } from "../../../_lib/object/content/use-object-renderer";
import { useConsoleRole } from "../../components/side-nav-role";
import { drawnBy } from "../../display/blocks/renderers/drawn-by";
import { displayPlaceHref } from "../../display/_lib/display-tabs";
import {
  en as rendererEn,
  fr as rendererFr,
} from "../../display/renderers/_lib/copy";
import { rendererPackName } from "../../display/renderers/_lib/renderers-model";
import { CATALOGS } from "./copy";

const RENDERER_CATALOGS = { en: rendererEn, fr: rendererFr };

export function RendererLine() {
  const t = useT(CATALOGS);
  const renderers = useT(RENDERER_CATALOGS);
  const admin = useConsoleRole() === "admin";
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const parsed = readRenderersStatus(status.data);
  if (status.isError || !parsed) return null;
  // What really draws them, as the page behind this line says: a pack that is
  // installed but declares none of them leaves them as plain cards.
  const drawn = drawnBy(parsed);
  const pack = [...drawn.views, ...drawn.documents, ...drawn.records][0];
  const href = admin
    ? settingsHref("renderers")
    : displayPlaceHref("renderers");
  return (
    <Link
      href={href}
      prefetch={false}
      className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-foreground/[0.04] px-4 py-2.5 type-meta ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-foreground/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <Shapes className="h-4 w-4 shrink-0 text-foreground/65" aria-hidden />
      <span className="min-w-0 flex-1 text-foreground">
        {pack
          ? t("renderer.drawnBy", {
              name: rendererPackName(pack, renderers),
            })
          : t("renderer.plain")}
      </span>
      <span className="flex shrink-0 items-center gap-1 font-medium text-foreground">
        {t(
          !pack
            ? "renderer.seeHow"
            : admin
              ? "renderer.choose"
              : "renderer.whatIsIt"
        )}
        <ChevronRight className="h-3.5 w-3.5" aria-hidden />
      </span>
    </Link>
  );
}
