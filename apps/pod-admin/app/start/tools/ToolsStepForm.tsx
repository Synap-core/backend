"use client";

/**
 * The tools step (`/start/tools`): about six marketplace tiles chosen by the
 * intent answer (`pickToolTiles`), and "Show all tools", which opens the
 * Marketplace modal on the whole catalog. A tile is the Marketplace's own
 * `EntryCard`; its click opens that package in the Marketplace modal, whose
 * guided install is the one install door (an admin's install is direct
 * there). Each add is independent: the step never installs anything itself.
 *
 * Continue / Skip only records that the owner went past the step.
 */
import Link from "next/link";
import { useState } from "react";
import { Button, Chip } from "@heroui/react";
import { Check } from "lucide-react";
import { trpc } from "../../../lib/trpc";
import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { EntryCard } from "../../(admin)/marketplace/_lib/catalog-tab";
import { marketEntryOf } from "../../(admin)/marketplace/_lib/market-address";
import { useMarketplaceModal } from "../../(admin)/marketplace/_lib/marketplace-modal";
import type { CatalogEntry } from "../../(admin)/marketplace/_lib/types";
import {
  ResourceRowEmpty,
  ResourceRowError,
} from "../../(admin)/components/resource-row";
import { StepActions, stepAction } from "../_lib/step-actions";
import { pickToolTiles, TOOL_TILE_COUNT } from "./_lib/tools-model";
import { en, fr } from "./_lib/copy";

const CATALOGS = { en, fr };

/** A tile's identity in the added set: the catalog's own key. */
const keyOf = (e: Pick<CatalogEntry, "source" | "kind" | "slug">) =>
  `${e.source}|${e.kind}|${e.slug}`;

export function ToolsStepForm({
  intent,
  toolsInstalled,
}: {
  /** The start slug the person picked, or null (skipped or not recorded). */
  intent: string | null;
  toolsInstalled: number | null;
}) {
  const t = useT(CATALOGS);
  const market = useMarketplaceModal();
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const catalog = trpc.marketplace.list.useQuery(
    { kind: "capability", limit: 100 },
    { staleTime: 60_000, retry: false }
  );
  const tiles = catalog.data
    ? pickToolTiles(catalog.data.entries, intent, TOOL_TILE_COUNT)
    : [];
  const acted = added.size > 0 || (toolsInstalled ?? 0) > 0;

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading text-[22px] font-semibold leading-tight tracking-tight text-foreground">
          {t("title")}
        </h1>
        <p className="text-[13.5px] text-foreground/70">{t("lead")}</p>
      </div>

      {catalog.isLoading && (
        <p
          role="status"
          aria-busy="true"
          className="text-[12.5px] text-foreground/60"
        >
          {t("loading")}
        </p>
      )}
      {catalog.isError && (
        <ResourceRowError
          message={t("failed")}
          retrying={catalog.isFetching}
          onRetry={() => void catalog.refetch()}
        />
      )}
      {catalog.data && tiles.length === 0 && (
        <ResourceRowEmpty message={t("empty")} />
      )}

      {tiles.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {tiles.map((entry) => (
            <div key={keyOf(entry)} className="flex flex-col gap-1.5">
              <EntryCard
                entry={entry}
                showSource={false}
                onOpen={
                  market
                    ? (row) =>
                        market.open({
                          entry: marketEntryOf(row),
                          onInstalled: () =>
                            setAdded((prev) => new Set(prev).add(keyOf(row))),
                        })
                    : undefined
                }
              />
              {added.has(keyOf(entry)) && (
                <Chip
                  size="sm"
                  radius="sm"
                  variant="flat"
                  color="success"
                  startContent={<Check aria-hidden className="h-3 w-3" />}
                  className="self-start"
                >
                  {t("added")}
                </Chip>
              )}
            </div>
          ))}
        </div>
      )}

      <div>
        {market ? (
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => market.open({ filter: { kind: "capability" } })}
          >
            {t("showAll")}
          </Button>
        ) : (
          <Button
            as={Link}
            href={navHref("marketplace")}
            size="sm"
            variant="light"
            radius="md"
          >
            {t("showAll")}
          </Button>
        )}
      </div>

      <StepActions
        step="tools"
        action={stepAction(acted)}
        backHref="/start?step=intent"
        labels={{
          continue: t("continue"),
          skip: t("skip"),
          back: t("back"),
          recordFailed: t("recordFailed"),
        }}
        hint={t("skipHint")}
      />
    </>
  );
}
