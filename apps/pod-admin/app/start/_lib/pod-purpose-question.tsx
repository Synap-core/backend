"use client";

/**
 * R4: "Who is this pod for?", asked once at the start, above S1's cards (and
 * editable in Settings). It saves on its own: Continue and Skip never wait
 * on it, so a person who skips it is asked again in Settings, never blocked.
 */
import { PodPurposeForm } from "../../_lib/pod-purpose/pod-purpose-form";
import { en, fr } from "../../_lib/pod-purpose/copy";
import { useT } from "../../../lib/i18n/locale-provider";

const CATALOGS = { en, fr };

export function PodPurposeQuestion() {
  const t = useT(CATALOGS);
  return (
    <section
      aria-labelledby="start-pod-purpose"
      className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] p-3 ring-1 ring-inset ring-foreground/10"
    >
      <h2
        id="start-pod-purpose"
        className="text-[14px] font-medium text-foreground"
      >
        {t("title")}
      </h2>
      <p className="text-[12.5px] text-foreground/70">{t("hint")}</p>
      <PodPurposeForm source="onboarding" />
    </section>
  );
}
