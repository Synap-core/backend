"use client";

/**
 * The card of Settings › Language and theme: what is only this person's. The
 * language is kept on their account; light or dark is this device's
 * (next-themes keeps it in this browser). The theme everyone sees is
 * Settings › Pod theme.
 */
import { addToast } from "@heroui/react";
import { SUPPORTED_LOCALES } from "@synap-core/types/i18n";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { SectionCard } from "../../components/section-card";
import { SegmentedChoice } from "../../components/segmented-choice";
import { en, fr } from "./display-copy";

const CATALOGS = { en, fr };

export function DisplayCard() {
  const t = useT(CATALOGS);
  return (
    // The page header already says the title.
    <SectionCard
      title={t("display.title")}
      hint={t("display.hint")}
      variant="flat"
      hideTitle
    >
      <div className="flex flex-col gap-5">
        <LanguageChoice />
        <ModeChoice />
      </div>
    </SectionCard>
  );
}

/**
 * The person's language (`users.setLocale`). The console re-reads `users.me`
 * and speaks it at once (`ConsoleLocaleProvider`): the page changing language
 * IS the receipt; a failure says so and leaves the choice as it was.
 */
function LanguageChoice() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const setLocale = trpc.users.setLocale.useMutation({
    onSuccess: () => void utils.users.me.invalidate(),
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: t("language.failed"),
        description: t("language.failedHint"),
        color: "danger",
      });
    },
  });
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-caption font-medium text-foreground">
        {t("language.title")}
      </span>
      <SegmentedChoice
        ariaLabel={t("language.title")}
        className=""
        // The pick shows while the pod saves it; a refused one falls back.
        active={
          setLocale.isPending && setLocale.variables
            ? setLocale.variables.locale
            : locale
        }
        options={SUPPORTED_LOCALES.map((l) => ({
          key: l,
          label: t(`language.${l}`),
        }))}
        onSelect={(next) => {
          if (next !== locale) setLocale.mutate({ locale: next });
        }}
      />
      <span className="type-meta text-foreground/65">{t("language.hint")}</span>
    </div>
  );
}

const MODES = ["system", "light", "dark"] as const;

function ModeChoice() {
  const t = useT(CATALOGS);
  const { theme, setTheme } = useTheme();
  // The saved choice is only known in the browser: draw nothing until then.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return <div className="h-[52px]" aria-hidden />;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-caption font-medium text-foreground">
        {t("mode.title")}
      </span>
      <SegmentedChoice
        ariaLabel={t("mode.title")}
        className=""
        active={MODES.find((m) => m === theme) ?? "system"}
        options={MODES.map((m) => ({ key: m, label: t(`mode.${m}`) }))}
        onSelect={setTheme}
      />
      <span className="type-meta text-foreground/65">{t("mode.hint")}</span>
    </div>
  );
}
