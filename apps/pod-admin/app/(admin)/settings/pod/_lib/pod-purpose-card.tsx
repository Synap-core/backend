"use client";

/**
 * "Who is this pod for?" on Settings (R4 wave 1): the pod's purpose, read by
 * every connected AI first. The form is shared with the onboarding start
 * (`app/_lib/pod-purpose`); this is its card.
 */
import { SectionCard } from "../../../components/section-card";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { PodPurposeForm } from "../../../../_lib/pod-purpose/pod-purpose-form";
import { en, fr } from "../../../../_lib/pod-purpose/copy";

const CATALOGS = { en, fr };

export function PodPurposeCard() {
  const t = useT(CATALOGS);
  return (
    <SectionCard title={t("title")} hint={t("hint")}>
      <PodPurposeForm source="admin" />
    </SectionCard>
  );
}
