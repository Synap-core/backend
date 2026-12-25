"use client";

/**
 * Home — where the console opens.
 *
 * A pod admin gets the projects Home (founder, 9 Dec 2026, decision 22027855,
 * mockup "Home D2"): the page of someone who OPERATES PROJECTS, not the pod
 * (`_lib/projects-home/projects-home.tsx`: the pill, the projects row, Needs
 * you, Agents at work and one line for stuck work), then the morning brief:
 * it is about the work, so it is Home's for everyone. Running the pod left
 * for the Status page (`status/page.tsx`: the health checks,
 * `_lib/health-band.tsx`, and "Pod at a glance") and the Safety page
 * (`safety/page.tsx`: the security nudge).
 *
 * A member (D8), and a pod owner who keeps operations off (founder, 15 Dec
 * 2026, managed pods U4), gets the member Home: their own account's security
 * nudge, the morning brief, the Requests card and their three cards
 * (`_lib/member-cards.tsx`: Made for you, Done for you, My spaces). No pod
 * health, no device or key counts: running the pod is the operator's, so
 * its checks live on Status, never on a member's Home. An admin sees it
 * through "Preview member menu".
 *
 * The "Getting started" band stays on both: the root gate opens Home when it
 * could not read the start state (`/home?start=unavailable`), and that
 * failure is said where the gate lands.
 */

import { Suspense } from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import {
  NeedsYouRow,
  ProjectsHome,
} from "../../_lib/projects-home/projects-home";
import { trpc } from "../../../lib/trpc";
import { reviewRows } from "../review/_lib/review-rows";
import { PROJECTS_HOME_CATALOGS } from "../../_lib/projects-home/copy";
import { PageHeader, PageShell } from "../components/page-header";
import { SecurityNudge } from "../components/recovery-codes-nudge";
import { useNeedsYouCount } from "../components/side-nav-badges";
import { useConsoleRole } from "../components/side-nav-role";
import { en, fr } from "./_lib/copy";
import { FinishSetupLine } from "./_lib/finish-setup-line";
import { MemberHomeCards } from "./_lib/member-cards";
import { MorningBriefCard } from "./_lib/morning-brief";
import { RequestsCardView, requestsCount } from "./_lib/requests-card";
import { StartUnavailableBand } from "./_lib/start-unavailable-band";

const CATALOGS = { en, fr };
const NO_FACTS = new Map();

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

      {isAdmin ? (
        <>
          <ProjectsHome />
          <div className="mt-4">
            <MorningBriefCard />
          </div>
        </>
      ) : (
        <MemberHome />
      )}
    </PageShell>
  );
}

/** A member's Home: what their AIs did and what waits for them, nothing technical. */
function MemberHome() {
  return (
    <>
      {/* Their OWN account's security (a way to confirm it's them, recovery
          codes): theirs to act on, unlike the pod's health. */}
      <SecurityNudge />
      <FinishSetupLine />

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <MorningBriefCard />
        <RequestsCard />
      </div>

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
    >
      <OwnSpaceUpdates />
    </RequestsCardView>
  );
}

/** The updates waiting in the spaces this person owns, one line each. */
function OwnSpaceUpdates() {
  const signals = trpc.signals.list.useQuery(
    { lens: "needs-you", limit: 50 },
    { staleTime: 15_000 }
  );
  const rows = reviewRows(
    (signals.data?.signals ?? []).filter((s) => s.link),
    NO_FACTS
  );
  // A failed read adds nothing here: the card's count and door stand.
  return rows.length > 0 ? (
    <ul className="divide-y divide-foreground/[0.05]">
      {rows.map((row) => (
        <NeedsYouRow key={row.key} row={row} />
      ))}
    </ul>
  ) : null;
}
