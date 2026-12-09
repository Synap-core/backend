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
import { Button, addToast } from "@heroui/react";
import { AppWindow, Globe } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { readableError } from "../../../../lib/format";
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
import {
  OFFER_CAP,
  madeOnPodModel,
  shownOffers,
  type ClaimOffer,
  type MadeCard,
} from "./made-on-pod";

export function MadeOnPodSection({
  onlyMine = false,
}: {
  /** The member's own page draws only what they made. */
  onlyMine?: boolean;
} = {}) {
  const t = applicationsT();
  const made = trpc.apps.madeOnPod.useQuery(undefined, { staleTime: 30_000 });
  const model = useMemo(
    () => (made.data ? madeOnPodModel(made.data, { onlyMine }) : null),
    [made.data, onlyMine]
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
    body = (
      <ResourceRowEmpty message={t(onlyMine ? "mine.empty" : "made.empty")} />
    );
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
      title={t(onlyMine ? "mine.title" : "made.title")}
      hint={t(onlyMine ? "mine.hint" : "made.hint")}
      // A partly failed read is not a count of everything made.
      count={model && model.failed.length === 0 ? model.cards.length : null}
    >
      {body}
      {model && !model.allFailed && (
        <ClaimOffers
          offers={model.offers}
          failed={model.offersFailed}
          onRetry={() => void made.refetch()}
        />
      )}
    </SectionCard>
  );
}

/**
 * The reader's own connections no record of theirs names: "Record it as
 * yours" writes the record the pod decided (`offer.record`) through the
 * entity door. A connection never says who made the app, so the person says
 * it; nothing is recorded unasked. OMITTED when there is none.
 */
function ClaimOffers({
  offers,
  failed,
  onRetry,
}: {
  offers: ClaimOffer[];
  failed: boolean;
  onRetry: () => void;
}) {
  const t = applicationsT();
  const utils = trpc.useUtils();
  const [all, setAll] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, "recorded" | "proposed">>({});
  const record = trpc.entities.create.useMutation({
    onSuccess: () => void utils.apps.madeOnPod.invalidate(),
    onError: (err) =>
      addToast({
        title: t("offers.recordFailed"),
        description: readableError(err.message),
        color: "danger",
      }),
  });
  if (failed)
    return (
      <div className="pt-4">
        <ResourceRowError message={t("offers.failed")} onRetry={onRetry} />
      </div>
    );
  if (offers.length === 0) return null;
  const shown = shownOffers(offers, all);
  return (
    <div className="mt-4 border-t border-foreground/[0.06] pt-4">
      <div className="text-[13px] font-medium text-foreground">
        {t("offers.title")}
      </div>
      <p className="pb-2 text-[12px] text-foreground/65">{t("offers.hint")}</p>
      <ul className="flex flex-col divide-y divide-foreground/[0.05]">
        {shown.map((offer) => {
          const state = done[offer.publicId];
          return (
            <li
              key={offer.publicId}
              className="flex items-center justify-between gap-3 py-2"
            >
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-[13px] text-foreground">
                  {offer.name}
                </span>
                <span className="truncate text-[12px] text-foreground/60">
                  {offer.address ??
                    t(
                      offer.via === "key"
                        ? "offers.via.key"
                        : "offers.via.podApp"
                    )}
                </span>
              </div>
              {state ? (
                <span
                  className="shrink-0 text-[12px] text-foreground/70"
                  role="status"
                >
                  {t(
                    state === "proposed" ? "offers.proposed" : "offers.recorded"
                  )}
                </span>
              ) : (
                <Button
                  size="sm"
                  variant="flat"
                  radius="md"
                  className="shrink-0"
                  isLoading={pending === offer.publicId}
                  isDisabled={pending !== null}
                  onPress={() => {
                    setPending(offer.publicId);
                    record.mutate(offer.record, {
                      onSuccess: (res) =>
                        setDone((d) => ({
                          ...d,
                          [offer.publicId]:
                            res.status === "proposed" ? "proposed" : "recorded",
                        })),
                      onSettled: () => setPending(null),
                    });
                  }}
                >
                  {t("offers.record")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {!all && offers.length > OFFER_CAP && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          onPress={() => setAll(true)}
        >
          {t("offers.showAll", { n: offers.length })}
        </Button>
      )}
    </div>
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
