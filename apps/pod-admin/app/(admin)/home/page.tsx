"use client";

/**
 * Home — where the console opens, the same page for every role (founder,
 * 29 Dec 2026: "the home stay the one I have when owner, it should be the one
 * for all"; decision 22027855, mockup "Home D2"). It is the page of someone who
 * OPERATES PROJECTS, not the pod: the projects Home
 * (`_lib/projects-home/projects-home.tsx`), then the morning brief. Running
 * the pod is on the Status page (`status/page.tsx`: the health checks,
 * `_lib/health-band.tsx`, and "Pod at a glance") and the Safety page.
 *
 * What differs by role is the READ, never the page: a member's sections ask
 * only reads floored on them, and pod health is not asked at all.
 *
 * Setup is a card here, not a page (founder, 29 Dec 2026): the root gate opens
 * Home with `?start=setup` once the first question is answered. Where it could
 * not ask, it opens Home plain: the card asks again and says a failure itself
 * (`_lib/projects-home/use-setup.ts`).
 */

import { Suspense } from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import { ProjectsHome } from "../../_lib/projects-home/projects-home";
import { PageHeader, PageShell } from "../components/page-header";
import { en, fr } from "./_lib/copy";
import { MorningBriefCard } from "./_lib/morning-brief";

const CATALOGS = { en, fr };

export default function HomePage() {
  const t = useT(CATALOGS);
  return (
    <PageShell width="wide">
      {/* It reads the address (`useSearchParams`). */}
      <Suspense fallback={<PageHeader title={t("title")} />}>
        <ProjectsHome
          title={t("title")}
          after={(firstDay) => (
            <div className="mt-4 empty:hidden">
              <MorningBriefCard omitEmpty={firstDay} />
            </div>
          )}
        />
      </Suspense>
    </PageShell>
  );
}
