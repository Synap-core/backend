"use client";

/**
 * Rules and access — the section's page: Rules, Who can do what and Approvals.
 * `/governance` was an old address of Approvals; it lists Approvals.
 * Decision 8ec6b558; the cards are `SectionHub`'s.
 */

import { SectionHub } from "../components/section-hub";

export default function GovernanceSectionPage() {
  return <SectionHub id="governance" />;
}
