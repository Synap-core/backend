"use client";

/**
 * /settings/look — what everyone on this pod sees: the theme, and a door to
 * what draws the content. A pod admin's page (route-policy: any path not
 * listed is); the pod re-checks each write. A person's own light or dark
 * choice is on Settings › Language and theme.
 */
import { Shapes } from "lucide-react";
import { useRouter } from "next/navigation";
import { settingsHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { en as shellEn, fr as shellFr } from "../../components/copy";
import { PageHeader, PageShell } from "../../components/page-header";
import { ResourceRow } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { AppearanceSetting } from "./_lib/appearance";
import { en, fr } from "./_lib/copy";

const CATALOGS = { en, fr };
const SHELL = { en: shellEn, fr: shellFr };

export default function LookPage() {
  const t = useT(CATALOGS);
  const shell = useT(SHELL);
  const router = useRouter();
  return (
    <PageShell width="personal">
      <PageHeader
        title={shell("settings.page.look")}
        description={t("description")}
      />
      <div className="flex flex-col gap-4">
        <AppearanceSetting />
        <SectionCard title={t("renderers.title")} hint={t("renderers.hint")}>
          <ResourceRow
            Icon={Shapes}
            primary={shell("settings.page.renderers")}
            secondary={t("renderers.line")}
            onSelect={() => router.push(settingsHref("renderers"))}
          />
        </SectionCard>
      </div>
    </PageShell>
  );
}
