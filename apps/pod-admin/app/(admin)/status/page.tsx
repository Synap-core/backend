"use client";

/**
 * Status — the section's page: Pod health, Storage and Server errors
 * (founder, 10–11 Dec 2026; the cards are `SectionHub`'s). `/pod`, the Pod
 * section's page it replaces, redirects here (its section's `legacy`).
 *
 * It keeps the read-outs the Pod page held about RUNNING the pod since Home
 * became the projects Home (founder, 9 Dec 2026, decision 22027855): the
 * morning brief, the health checks with their status line (Home's
 * stuck-work line lands on them, by `POD_HEALTH_ANCHOR`) and "Pod at a
 * glance". The security nudge went to Safety.
 */

import { POD_HEALTH_ANCHOR } from "../../_lib/projects-home/projects-home-model";
import { SectionHub } from "../components/section-hub";
import { GlanceCard, NeedsYouBand } from "../home/_lib/health-band";
import { MorningBriefCard } from "../home/_lib/morning-brief";

export default function StatusSectionPage() {
  return (
    <SectionHub
      id="status"
      after={
        <>
          <MorningBriefCard />
          <div id={POD_HEALTH_ANCHOR} className="scroll-mt-6">
            <NeedsYouBand isAdmin />
          </div>
          <GlanceCard />
        </>
      }
    />
  );
}
