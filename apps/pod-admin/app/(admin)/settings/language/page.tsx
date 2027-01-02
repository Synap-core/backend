"use client";

/**
 * /settings/language — what is only this person's: their language and their
 * light or dark choice (`display-card.tsx`). Any signed-in member's page.
 */
import { useT } from "../../../../lib/i18n/locale-provider";
import { en as shellEn, fr as shellFr } from "../../components/copy";
import { PageHeader, PageShell } from "../../components/page-header";
import { DisplayCard } from "./display-card";

const SHELL = { en: shellEn, fr: shellFr };

export default function LanguagePage() {
  const shell = useT(SHELL);
  return (
    <PageShell width="personal">
      <PageHeader title={shell("settings.page.language")} />
      <DisplayCard />
    </PageShell>
  );
}
