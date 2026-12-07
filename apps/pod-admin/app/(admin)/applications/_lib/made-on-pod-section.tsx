"use client";

/**
 * Apps › "Made on your pod": the apps made ON this pod (app records, and the
 * published sites not recorded yet), as identity cards. Each card opens its
 * own page: a record's object page (drawn by renderer bundles), a site's
 * project. The model is `made-on-pod.ts`; the read `apps.madeOnPod`.
 *
 * States: loading (skeleton), every source failed (error + Retry), one source
 * failed (its cards missing, said under the grid with Retry), empty (EXPLAIN:
 * only a playbook or the Website Factory makes an app today).
 */
import { Button } from "@heroui/react";
import { AppWindow, Globe } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { trpc } from "../../../../lib/trpc";
import { GALLERY_GRID, GalleryCard } from "../../components/gallery-card";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";
import { applicationsT } from "./copy";
import { madeOnPodModel, type MadeCard } from "./made-on-pod";

export function MadeOnPodSection() {
  const t = applicationsT();
  const made = trpc.apps.madeOnPod.useQuery(undefined, { staleTime: 30_000 });
  const model = useMemo(
    () => (made.data ? madeOnPodModel(made.data) : null),
    [made.data]
  );

  let body: ReactNode;
  if (made.isLoading) {
    body = <ResourceRowSkeleton count={2} />;
  } else if (made.isError || !model || model.allFailed) {
    body = (
      <ResourceRowError
        message={t("made.failed")}
        onRetry={() => void made.refetch()}
      />
    );
  } else if (model.cards.length === 0 && model.failed.length === 0) {
    body = <ResourceRowEmpty message={t("made.empty")} />;
  } else {
    body = (
      <>
        {model.cards.length > 0 && (
          <div className={GALLERY_GRID}>
            {model.cards.map((card) => (
              <MadeCardView key={card.key} card={card} />
            ))}
          </div>
        )}
        {model.failed.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 px-1 pt-3 text-[12px] text-status-down">
            {model.failed.map((f) => (
              <span key={f}>
                {t(
                  f === "records"
                    ? "made.partlyFailed.records"
                    : "made.partlyFailed.sites"
                )}
              </span>
            ))}
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => void made.refetch()}
            >
              {t("made.retry")}
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <SectionCard
      title={t("made.title")}
      hint={t("made.hint")}
      // A partly failed read is not a count of everything made.
      count={model && model.failed.length === 0 ? model.cards.length : null}
    >
      {body}
    </SectionCard>
  );
}

function MadeCardView({ card }: { card: MadeCard }) {
  const t = applicationsT();
  const name =
    card.name ?? (card.unrecorded ? t("made.site.unnamed") : t("made.unnamed"));
  return (
    <GalleryCard
      href={card.href ?? undefined}
      Icon={card.unrecorded ? Globe : AppWindow}
      title={name}
      chip={card.typeLabel ?? undefined}
      description={
        card.unrecorded
          ? t("made.site.notRecorded")
          : card.reads
            ? t("made.reads", { kinds: card.reads })
            : undefined
      }
      foot={
        <>
          {card.status && (
            <StatusPill kind={card.status.kind} label={card.status.label} />
          )}
          {card.address && (
            <span className="min-w-0 truncate">{card.address}</span>
          )}
        </>
      }
    />
  );
}
