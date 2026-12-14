"use client";

/**
 * Home — where the console opens.
 *
 * A pod admin gets the projects Home (founder, 9 Dec 2026, decision 22027855,
 * mockup "Home D2"): the page of someone who OPERATES PROJECTS, not the pod
 * (`_lib/projects-home/projects-home.tsx`: the pill, the projects row, Needs
 * you, Agents at work and one line for stuck work). Running the pod left for
 * the Status page (`status/page.tsx`: the morning brief, the health checks,
 * `_lib/health-band.tsx`, and "Pod at a glance") and the Safety page
 * (`safety/page.tsx`: the security nudge).
 *
 * A member (D8) keeps the member Home, unchanged: the morning brief, the
 * Requests card, the health checks floored on them (`diagnose` and `signals`
 * are user-floored; rows whose page a member cannot open are dropped) and
 * their three cards (`_lib/member-cards.tsx`, plan W4). Status and Safety are not
 * theirs to open, so nothing of theirs moved there. An admin sees it through
 * "Preview member menu".
 *
 * The "Getting started" band stays on both: the root gate opens Home when it
 * could not read the start state (`/home?start=unavailable`), and that
 * failure is said where the gate lands.
 */

import { Suspense } from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import { ProjectsHome } from "../../_lib/projects-home/projects-home";
import { PROJECTS_HOME_CATALOGS } from "../../_lib/projects-home/copy";
import { PageHeader, PageShell } from "../components/page-header";
import { SecurityNudge } from "../components/recovery-codes-nudge";
import { useNeedsYouCount } from "../components/side-nav-badges";
import { useConsoleRole } from "../components/side-nav-role";
import { en, fr } from "./_lib/copy";
import { NeedsYouBand } from "./_lib/health-band";
import { MemberHomeCards } from "./_lib/member-cards";
import { MorningBriefCard } from "./_lib/morning-brief";
import { RequestsCardView, requestsCount } from "./_lib/requests-card";
import { StartUnavailableBand } from "./_lib/start-unavailable-band";

const CATALOGS = { en, fr };

export default function HomePage() {
  const isAdmin = useConsoleRole() === "admin";
  const t = useT(CATALOGS);
  const tp = useT(PROJECTS_HOME_CATALOGS);
  return (
    <PageShell width={isAdmin ? "wide" : "console"}>
      <PageHeader
        title={t("title")}
        description={isAdmin ? tp("description") : t("description.member")}
      />

      <Suspense fallback={null}>
        <StartUnavailableBand />
      </Suspense>

      {isAdmin ? <ProjectsHome /> : <MemberHome />}
    </PageShell>
  );
}

/** A member's Home, as it was before the projects Home. */
function MemberHome() {
  return (
    <>
      <SecurityNudge />

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <MorningBriefCard />
        <RequestsCard />
      </div>

      <NeedsYouBand isAdmin={false} />

      <MemberHomeCards />
    </>
  );
}

// ─── Requests (a count door into Review) ──────────────────────────────

function RequestsCard() {
  // Review's own count (`signals.count`, the nav badge's read): "See all N"
  // always equals the number on the Requests badge.
  const count = useNeedsYouCount();
  return (
    <RequestsCardView
      state={requestsCount(count)}
      onRetry={() => void count.refetch()}
    />
  );
}
