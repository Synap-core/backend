"use client";

/**
 * Pod — the section's page: health, security, keys, backups, updates, the AI
 * it calls, server errors and the audit log (the past, last).
 * Decision 8ec6b558; the cards are `SectionHub`'s.
 */

import { SectionHub } from "../components/section-hub";

export default function PodSectionPage() {
  return <SectionHub id="pod" />;
}
