"use client";

/**
 * "How agents work in this pod" — the pod's ONE mode switch (founder,
 * 17 Dec 2026): Optimistic or Careful, read from the class rows the mode is
 * made of (`governanceRules.podMode`) and set through its one door
 * (`governanceRules.setPodMode`, a pod admin's act with its proof of
 * presence). The switches it is made of stay below it, under "How your AIs
 * act" (`PodDefaults`): changing one there makes the mode read "Custom".
 * Worded by the one catalog (`podModeWords`, `@synap-core/types`).
 */
import { Radio, RadioGroup, addToast } from "@heroui/react";
import {
  POD_GOVERNANCE_MODES,
  podModeWords,
  type PodGovernanceModeChoice,
} from "@synap-core/types/governance-rules";
import { TRPCClientError } from "@trpc/client";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { SectionCard } from "../../../components/section-card";
import { useSetPodMode } from "../../../../_lib/presence/use-sensitive-actions";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function PodModeCard() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const words = podModeWords({ locale });
  const mode = trpc.governanceRules.podMode.useQuery(undefined, {
    staleTime: 30_000,
  });
  const setMode = useSetPodMode({
    onSuccess: (res) => {
      // Every switch the mode is made of, and what each agent reads of it.
      void utils.governanceRules.podMode.invalidate();
      void utils.governanceRules.reversibleDefault.invalidate();
      void utils.governanceRules.ownOrganiseDefault.invalidate();
      void utils.governanceRules.podFloorDefaults.invalidate();
      void utils.governanceRules.matrix.invalidate();
      void utils.agentUsers.governance.invalidate();
      addToast({
        title: t("podMode.saved", { mode: words.mode(res.mode).label }),
        color: "success",
      });
    },
    onError: (err) => {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      addToast({ title: t("podMode.notChanged"), color: "danger" });
    },
  });

  const current = mode.data?.mode;
  return (
    <SectionCard
      title={words.label}
      hint={current ? words.mode(current).line : undefined}
    >
      {mode.isError ? (
        <p className="flex items-center gap-2 text-[12px] text-status-down">
          {t("podMode.failed")}
          <button
            type="button"
            className="min-h-10 font-medium text-primary underline-offset-2 hover:underline"
            onClick={() => void mode.refetch()}
          >
            {t("retry")}
          </button>
        </p>
      ) : !mode.data ? (
        <div className="h-16 rounded bg-foreground/[0.04] shimmer-pulse" />
      ) : (
        <>
          <RadioGroup
            aria-label={words.label}
            value={current === "custom" ? "" : current}
            isDisabled={!mode.data.canManage || setMode.isPending}
            onValueChange={(v) =>
              setMode.mutate({ mode: v as PodGovernanceModeChoice })
            }
          >
            {POD_GOVERNANCE_MODES.map((m) => (
              <Radio key={m} value={m} description={words.mode(m).line}>
                {words.mode(m).label}
              </Radio>
            ))}
          </RadioGroup>
          {current === "custom" && (
            <p className="mt-2 text-[12px] text-foreground/65">
              {words.mode("custom").label}: {words.mode("custom").line}
            </p>
          )}
          <p className="mt-2 text-[12px] text-foreground/65">
            {mode.data.canManage
              ? t("podMode.advanced")
              : t("podMode.adminOnly")}
          </p>
        </>
      )}
    </SectionCard>
  );
}
