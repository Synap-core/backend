"use client";

/**
 * /settings/renderers — what draws the pod's content, for everyone on it (a
 * pod admin's page; Building blocks › Renderers explains it to anyone).
 * First what is installed: Synap's renderers, then under Advanced the other
 * packs, whether the catalog is signed, and a pack served from this computer
 * (a person's own renderer). Then what draws each type; `?tab=who-draws` lands
 * there, as when it was a tab.
 */
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";
import { navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { en as shellEn, fr as shellFr } from "../../components/copy";
import { PageHeader, PageShell } from "../../components/page-header";
import { LINK_UNDERLINE } from "../../display/_lib/focus";
import { en, fr } from "../../display/renderers/_lib/copy";
import {
  RENDERERS_TAB_PARAM,
  WHO_DRAWS_TAB,
} from "../../display/renderers/_lib/packs-model";
import { AdvancedSection } from "./_lib/advanced-section";
import { CatalogTrustCard } from "./_lib/catalog-trust-card";
import { LocalPackCard } from "./_lib/local-pack-card";
import { PacksCard } from "./_lib/packs-card";
import { RenderersCard } from "./_lib/renderers-card";
import { WhoDrawsCard } from "./_lib/who-draws-card";

const CATALOGS = { en, fr };
const SHELL = { en: shellEn, fr: shellFr };

export default function RenderersSettingsPage() {
  const t = useT(CATALOGS);
  const shell = useT(SHELL);
  return (
    <PageShell width="personal">
      <PageHeader
        title={shell("settings.page.renderers")}
        description={t("page.description")}
      />
      <div className="flex flex-col gap-4">
        <RenderersCard />
        <Suspense fallback={<WhoDrawsCard />}>
          <WhoDraws />
        </Suspense>
        <AdvancedSection>
          <PacksCard />
          <CatalogTrustCard />
          <LocalPackCard />
        </AdvancedSection>
        <Link
          href={navHref("buildingBlocks")}
          className={`w-fit type-meta text-foreground/75 ${LINK_UNDERLINE}`}
        >
          {t("page.blocks")}
        </Link>
      </div>
    </PageShell>
  );
}

function WhoDraws() {
  const asked = useSearchParams().get(RENDERERS_TAB_PARAM) === WHO_DRAWS_TAB;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asked) ref.current?.scrollIntoView({ block: "start" });
  }, [asked]);
  return (
    <div ref={ref} id={WHO_DRAWS_TAB} className="scroll-mt-6">
      <WhoDrawsCard />
    </div>
  );
}
