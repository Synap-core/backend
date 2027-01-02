"use client";

/**
 * "What can be approved in the app": on a trusted app's own page, what
 * people may approve inside that app (`apps.adminPolicy` reads it,
 * `apps.adminSetAppDecides` sets it). Three parts: a choice of how much
 * (nothing, everyday things, almost everything), one switch per kind of
 * thing, and a last row that is never a switch: access, tools and security
 * always open in the pod. Only the groups the pod can open are drawn.
 *
 * Opening sends or deletions asks first, then the pod's own proof of
 * presence. A save that fails puts the switches back to what the pod holds,
 * with a sentence. An app that is not trusted, or whose trust lapsed, says so
 * with the way to trust it (the same door as the Pod apps card).
 */

import { Switch, addToast } from "@heroui/react";
import { useState } from "react";
import type { AppDecidesGroup } from "@synap-core/types/app-decides";
import { trpc } from "../../../../lib/trpc";
import {
  useSetAppDecides,
  useTrustPodApp,
} from "../../../_lib/presence/use-request-doors";
import { readableError } from "../../../../lib/format";
import { ConfirmModal } from "../../components/confirm-modal";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { SegmentedChoice } from "../../components/segmented-choice";
import {
  askKind,
  askedFor,
  atLevel,
  drawnGroups,
  drawnLevels,
  restLine,
  shownLevel,
  toggled,
} from "./app-decides-model";
import { applicationsT } from "./copy";

/** The anchor the Pod apps card links to. */
export const APP_DECIDES_ANCHOR = "app-decides";

export function AppDecidesSection({
  clientId,
  appName,
}: {
  clientId: string;
  /** The app's own name, as its page names it. */
  appName: string;
}) {
  const t = applicationsT();
  const utils = trpc.useUtils();
  const policy = trpc.apps.adminPolicy.useQuery(undefined, {
    staleTime: 30_000,
  });
  const row = policy.data?.trusted.find((r) => r.clientId === clientId);
  const held: readonly AppDecidesGroup[] = row?.decides ?? [];
  const decidable: readonly AppDecidesGroup[] =
    policy.data?.decidableGroups ?? [];

  // What the person asked for while it saves; null otherwise (the pod's
  // answer is then the only truth, so a failed save shows it again).
  const [wanted, setWanted] = useState<readonly AppDecidesGroup[] | null>(null);
  // An opening that asks first, kept until they confirm or cancel.
  const [asking, setAsking] = useState<readonly AppDecidesGroup[] | null>(null);
  const [failed, setFailed] = useState(false);

  const save = useSetAppDecides(
    {
      current: held,
      documentSha256: row?.documentSha256 ?? null,
      label: t("decides.title"),
    },
    {
      onSuccess: (next) => {
        utils.apps.adminPolicy.setData(undefined, next);
        setWanted(null);
        setAsking(null);
        setFailed(false);
      },
      onError: () => {
        setAsking(null);
        // Said only once the pod was read again: the answer may have been lost
        // after the change was stored, or somebody else may have changed it.
        void policy.refetch().finally(() => {
          setWanted(null);
          setFailed(true);
        });
      },
    }
  );
  const trust = useTrustPodApp(
    () => t("podApps.trust.title", { name: appName }),
    {
      onSuccess: (next) => {
        utils.apps.adminPolicy.setData(undefined, next);
        addToast({ title: t("podApps.trust.done"), color: "default" });
      },
      onError: (err) =>
        addToast({
          title: t("podApps.approved.failed"),
          description: readableError(err.message),
          color: "danger",
        }),
    }
  );

  const apply = (next: readonly AppDecidesGroup[]) => {
    setFailed(false);
    if (askedFor(held, next).length > 0) {
      setAsking(next);
      return;
    }
    setWanted(next);
    save.mutate({ clientId, from: [...held], decides: [...next] });
  };

  const body = (() => {
    if (policy.isLoading) {
      return (
        <div role="status" aria-label={t("decides.loading")}>
          <ResourceRowSkeleton count={2} />
        </div>
      );
    }
    if (policy.error || !policy.data) {
      return (
        <ResourceRowError
          message={t("decides.failed")}
          onRetry={() => void policy.refetch()}
          retrying={policy.isRefetching}
        />
      );
    }
    if (!row || row.lapsed) {
      return (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-pretty type-meta text-foreground/75">
            {row?.lapsed
              ? t("decides.lapsed", { name: appName })
              : t("decides.untrusted", { name: appName })}
          </p>
          <Switch
            size="sm"
            aria-label={t("podApps.trust.label")}
            isSelected={false}
            isDisabled={trust.isPending}
            onValueChange={(on) => on && trust.mutate({ clientId })}
          >
            {row?.lapsed ? t("decides.trustAgain") : t("podApps.trust.label")}
          </Switch>
        </div>
      );
    }
    const shown = wanted ?? held;
    const busy = save.isPending || (wanted !== null && policy.isFetching);
    const level = shownLevel(shown, decidable);
    const levels = drawnLevels(decidable);
    return (
      <div className="flex flex-col gap-3">
        <SegmentedChoice
          radio
          tall
          ariaLabel={t("decides.title")}
          disabled={busy}
          // A list none of the choices names shows no choice pressed.
          active={level ?? ("custom" as never)}
          options={levels.map((l) => ({
            key: l,
            label: t(`decides.level.${l}`),
          }))}
          onSelect={(l) => apply(atLevel(l, decidable))}
        />
        <ul className="flex flex-col divide-y divide-foreground/[0.06]">
          {drawnGroups(decidable).map((g) => (
            <li
              key={g}
              className="flex min-h-12 items-center justify-between gap-3 py-2"
            >
              <div className="min-w-0">
                <p
                  id={`decides-${g}`}
                  className="type-row-title text-foreground"
                >
                  {t(`decides.${g}`)}
                </p>
                <p className="type-meta text-foreground/65">
                  {t(`decides.${g}.hint`)}
                </p>
              </div>
              <Switch
                size="sm"
                aria-labelledby={`decides-${g}`}
                isSelected={shown.includes(g)}
                isDisabled={busy}
                onValueChange={(on) => apply(toggled(shown, g, on, decidable))}
              />
            </li>
          ))}
          <li className="flex min-h-12 items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="type-row-title text-foreground">
                {t("decides.pod")}
              </p>
              <p className="type-meta text-foreground/65">
                {t("decides.pod.hint")}
              </p>
            </div>
            <p className="shrink-0 type-meta text-foreground/65">
              {t("decides.pod.always")}
            </p>
          </li>
        </ul>
        <p className="type-meta text-foreground/65">
          {t(`decides.${restLine(shown)}`)}
        </p>
        <div role="status" aria-live="polite" className="min-h-5">
          {busy ? (
            <p className="type-meta text-foreground/65">
              {t("decides.saving")}
            </p>
          ) : failed ? (
            <p className="type-meta text-danger">{t("decides.saveFailed")}</p>
          ) : null}
        </div>
      </div>
    );
  })();

  const kind = askKind(asking ? askedFor(held, asking) : []);
  return (
    <section id={APP_DECIDES_ANCHOR} aria-label={t("decides.title")}>
      <SectionCard variant="flat" title={t("decides.title")}>
        {body}
      </SectionCard>
      <ConfirmModal
        isOpen={asking !== null && kind !== null}
        onClose={() => setAsking(null)}
        onConfirm={() => {
          if (!asking) return;
          setWanted(asking);
          setAsking(null);
          save.mutate({
            clientId,
            from: [...held],
            decides: [...asking],
          });
        }}
        title={kind ? t(`decides.ask.${kind}`, { name: appName }) : ""}
        consequence={<p>{t("decides.ask.body", { name: appName })}</p>}
        confirmLabel={t("decides.ask.confirm")}
        cancelLabel={t("decides.ask.cancel")}
        confirmColor="primary"
      />
    </section>
  );
}
