"use client";

/**
 * Building blocks › Renderers: what a renderer is and what draws
 * each type, read only, for everyone (`renderers.status`). Choosing and
 * updating are a pod admin's, in Settings: an admin gets one door there,
 * which keeps the address's query.
 */
import { FileText, LayoutDashboard, LayoutGrid } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { settingsHref } from "../../../../../lib/console-nav";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { useConsoleRole } from "../../../components/side-nav-role";
import { LINK_UNDERLINE } from "../../_lib/focus";
import { en as rendererEn, fr as rendererFr } from "../../renderers/_lib/copy";
import { rendererPackName } from "../../renderers/_lib/renderers-model";
import { CATALOGS } from "./copy";
import { TYPE_FAMILIES, drawnBy } from "./drawn-by";

const RENDERER_CATALOGS = { en: rendererEn, fr: rendererFr };
const ICONS = {
  views: LayoutDashboard,
  documents: FileText,
  records: LayoutGrid,
};

export default function DisplayRenderersPage() {
  return (
    // The door reads the address.
    <Suspense fallback={<ResourceRowSkeleton count={3} />}>
      <WhatDraws />
    </Suspense>
  );
}

function WhatDraws() {
  const t = useT(CATALOGS);
  const renderers = useT(RENDERER_CATALOGS);
  const admin = useConsoleRole() === "admin";
  const query = useSearchParams()?.toString();
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const parsed = readRenderersStatus(status.data);
  const families = parsed ? drawnBy(parsed) : null;
  const name = (slug: string) => rendererPackName(slug, renderers);
  const settings = settingsHref("renderers");

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-2xl type-caption leading-relaxed text-foreground/80">
        {t("explain")}
      </p>
      {status.isLoading ? (
        <ResourceRowSkeleton count={3} />
      ) : status.isError || !families ? (
        <ResourceRowError
          message={t("failed")}
          onRetry={() => void status.refetch()}
        />
      ) : (
        <ul
          className="-mx-2 flex flex-col divide-y divide-foreground/[0.05]"
          aria-label={t("types.label")}
        >
          {TYPE_FAMILIES.map((family) => (
            <li key={family}>
              <ResourceRow
                Icon={ICONS[family]}
                primary={t(`types.${family}`)}
                secondary={
                  families[family].length > 0
                    ? t("drawnBy", {
                        names: families[family].map(name).join(", "),
                      })
                    : t("plain")
                }
                wrap
              />
            </li>
          ))}
        </ul>
      )}
      <p className="type-meta text-foreground/65">
        {admin ? (
          <>
            {t("admin.note")}{" "}
            <Link
              href={query ? `${settings}?${query}` : settings}
              prefetch={false}
              className={`font-medium text-foreground ${LINK_UNDERLINE}`}
            >
              {t("admin.door")}
            </Link>
          </>
        ) : (
          t("member.note")
        )}
      </p>
    </div>
  );
}
