"use client";

/**
 * /settings/pod — "Purpose and defaults": what this pod is for (every AI
 * reads it first), the language its names are written in, the mode agents work
 * in, and the switches the mode is made of. The same for everyone on the pod,
 * so a pod admin's page; how one person reviews is "How I review".
 */
import { useT } from "../../../../lib/i18n/locale-provider";
import { en as shellEn, fr as shellFr } from "../../components/copy";
import { PageHeader, PageShell } from "../../components/page-header";
import { en, fr } from "./_lib/copy";
import { PodDefaults } from "./_lib/pod-defaults";
import { PodLanguageCard } from "./_lib/pod-language-card";
import { PodModeCard } from "./_lib/pod-mode";
import { PodPurposeCard } from "./_lib/pod-purpose-card";

const CATALOGS = { en, fr };
const SHELL = { en: shellEn, fr: shellFr };

export default function PodSettingsPage() {
  const t = useT(CATALOGS);
  const shell = useT(SHELL);
  return (
    <PageShell width="personal">
      <PageHeader
        title={shell("settings.page.podDefaults")}
        description={t("description")}
      />
      <div className="flex flex-col gap-4">
        <PodPurposeCard />
        <PodLanguageCard />
        <PodModeCard />
        <PodDefaults />
      </div>
    </PageShell>
  );
}
