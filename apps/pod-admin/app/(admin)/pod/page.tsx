"use client";

/**
 * Pod — the section's page: health, security, keys, backups, updates, the AI
 * it calls, server errors and the audit log (the past, last).
 * Decision 8ec6b558; the cards are `SectionHub`'s.
 *
 * It also holds what Home showed about RUNNING the pod until Home became the
 * projects Home (founder, 9 Dec 2026, decision 22027855), moved here as it
 * was: the security nudge first, then the morning brief, the health checks
 * with their status line (Home's stuck-work line lands on them, by
 * `POD_HEALTH_ANCHOR`) and "Pod at a glance".
 */

import { POD_HEALTH_ANCHOR } from "../../_lib/projects-home/projects-home-model";
import { SecurityNudge } from "../components/recovery-codes-nudge";
import { SectionHub } from "../components/section-hub";
import { GlanceCard, NeedsYouBand } from "../home/_lib/health-band";
import { MorningBriefCard } from "../home/_lib/morning-brief";

export default function PodSectionPage() {
  return (
    <SectionHub
      id="pod"
      before={<SecurityNudge />}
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
