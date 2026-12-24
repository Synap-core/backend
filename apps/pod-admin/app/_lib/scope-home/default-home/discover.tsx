"use client";

/**
 * "Add to ‹space›": the extensions this space could take, each a door to its
 * Marketplace page (the modal, as everywhere the product proposes one).
 * Nothing to add draws nothing; a list that could not be read says so.
 */
import { useRouter } from "next/navigation";
import { Puzzle } from "lucide-react";
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import { useT } from "../../../../lib/i18n/locale-provider";
import { readableDescription } from "../../../../lib/marketplace";
import {
  ResourceRow,
  ResourceRowError,
} from "../../../(admin)/components/resource-row";
import { SectionCard } from "../../../(admin)/components/section-card";
import { catalogDetailHref } from "../../../(admin)/marketplace/_lib/catalog-model";
import { useMarketplaceModal } from "../../../(admin)/marketplace/_lib/marketplace-modal";
import { DEFAULT_HOME_CATALOGS } from "./copy";
import type { DefaultHomeRead } from "./model";
import { useCapped } from "./type-tiles";

export function Discover({
  available,
  spaceName,
  onRetry,
  retrying,
}: {
  available: DefaultHomeRead["available"];
  spaceName: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const router = useRouter();
  const market = useMarketplaceModal();
  const { rows, more } = useCapped(
    available.status === "ok" ? available.items : []
  );
  if (available.status === "ok" && rows.length === 0) return null;
  return (
    <SectionCard
      variant="flat"
      title={t("discover.title", { space: spaceName })}
    >
      {available.status === "unavailable" ? (
        <ResourceRowError
          message={t("discover.unavailable")}
          onRetry={onRetry}
          retrying={retrying}
        />
      ) : (
        <div className="flex flex-col divide-y divide-foreground/[0.05]">
          {rows.map(({ slug, name, description }) => (
            <ResourceRow
              key={slug}
              Icon={Puzzle}
              primary={name}
              secondary={readableDescription(description) ?? undefined}
              onSelect={() =>
                market
                  ? market.open({ entry: { kind: "template", slug } })
                  : router.push(
                      catalogDetailHref({
                        kind: "template",
                        slug,
                        source: OFFICIAL_SOURCE_ID,
                      })
                    )
              }
            />
          ))}
        </div>
      )}
      {more}
    </SectionCard>
  );
}
