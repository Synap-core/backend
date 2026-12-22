"use client";

/**
 * The projects step (`/start/projects`): the templates proposed from the
 * intent answer and the tools on the pod (`proposeFirstProjects`, a
 * deterministic seam for later AI proposals). A card is the Marketplace's own
 * `EntryCard`; opening it shows the package and its guided install in the
 * Marketplace modal, where the admin confirms: nothing is created before
 * that, and an admin's install is direct (an agent's would be a proposal, the
 * pod decides). The step never creates anything itself.
 *
 * With nothing to propose the step INVITEs: what a template is, and a door to
 * the templates in the Marketplace. A FAILED catalog read is shown with Retry,
 * never read as "nothing to propose".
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
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { StepActions, stepAction } from "../_lib/step-actions";
import { pickTemplateCards, proposeFirstProjects } from "./_lib/projects-model";
import { en, fr } from "./_lib/copy";

const CATALOGS = { en, fr };

const keyOf = (e: Pick<CatalogEntry, "source" | "kind" | "slug">) =>
  `${e.source}|${e.kind}|${e.slug}`;

export function ProjectsStepForm({
  intent,
  projectsCount,
}: {
  intent: string | null;
  projectsCount: number | null;
}) {
  const t = useT(CATALOGS);
  const market = useMarketplaceModal();
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const catalog = trpc.marketplace.list.useQuery(
    { kind: "template", limit: 100 },
    { staleTime: 60_000, retry: false }
  );
  // The tools already on the pod: read-only signal for the proposals. A
  // failed read only drops the tools signal; the intent still proposes.
  const tools = trpc.capabilities.compositions.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const cards = catalog.data
    ? pickTemplateCards(
        catalog.data.entries,
        proposeFirstProjects({
          intent,
          toolNames: (tools.data ?? []).map((c) => c.name),
        })
      )
    : [];
  const acted = added.size > 0 || (projectsCount ?? 0) > 0;
  const browse = () => market?.open({ filter: { kind: "template" } });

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

      {catalog.data && cards.length === 0 && (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-foreground/15 px-4 py-4">
          <p className="text-[13.5px] font-medium text-foreground">
            {t("emptyTitle")}
          </p>
          <p className="text-[12.5px] text-foreground/70">{t("empty")}</p>
          {market ? (
            <Button size="sm" variant="flat" radius="md" onPress={browse}>
              {t("browse")}
            </Button>
          ) : (
            <Button
              as={Link}
              href={navHref("marketplace")}
              size="sm"
              variant="flat"
              radius="md"
            >
              {t("browse")}
            </Button>
          )}
        </div>
      )}

      {cards.length > 0 && (
        <div className="flex flex-col gap-2.5">
          {cards.map(({ entry, because }) => (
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
              <p className="flex items-center gap-2 px-1 text-[12px] text-foreground/65">
                {added.has(keyOf(entry)) && (
                  <Chip
                    size="sm"
                    radius="sm"
                    variant="flat"
                    color="success"
                    startContent={<Check aria-hidden className="h-3 w-3" />}
                  >
                    {t("added")}
                  </Chip>
                )}
                {because === "intent" ? t("becauseIntent") : t("becauseTools")}
              </p>
            </div>
          ))}
        </div>
      )}

      <StepActions
        step="projects"
        action={stepAction(acted)}
        backHref="/start/tools"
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
