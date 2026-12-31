"use client";

/**
 * The language the pod's names are written in (`podContentLanguage.set`): a
 * pod admin's choice for everyone, apart from each person's own screen
 * language (Profile and security).
 */
import { addToast } from "@heroui/react";
import { SUPPORTED_LOCALES } from "@synap-core/types/i18n";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { useT } from "../../../../../lib/i18n/locale-provider";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { SectionCard } from "../../../components/section-card";
import { SegmentedChoice } from "../../../components/segmented-choice";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function PodLanguageCard() {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const state = trpc.podContentLanguage.get.useQuery();
  const set = trpc.podContentLanguage.set.useMutation({
    onSuccess: () => void utils.podContentLanguage.get.invalidate(),
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({ title: t("podLanguage.failed"), color: "danger" });
    },
  });
  return (
    <SectionCard title={t("podLanguage.title")} hint={t("podLanguage.hint")}>
      {state.isLoading ? (
        <ResourceRowSkeleton count={1} />
      ) : state.isError || !state.data ? (
        <ResourceRowError
          message={t("podLanguage.unread")}
          onRetry={() => void state.refetch()}
        />
      ) : (
        <SegmentedChoice
          ariaLabel={t("podLanguage.title")}
          className=""
          // The pick shows while the pod saves it; a refused one falls back.
          active={
            set.isPending && set.variables
              ? set.variables.language
              : state.data.language
          }
          options={SUPPORTED_LOCALES.map((l) => ({
            key: l,
            label: t(`podLanguage.${l}`),
          }))}
          onSelect={(next) => {
            if (next !== state.data.language) set.mutate({ language: next });
          }}
        />
      )}
    </SectionCard>
  );
}
