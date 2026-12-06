"use client";

/**
 * People and agents — the section's page: Members and Agents. `/people` was an
 * old address of Members; it lists Members first.
 * Decision 8ec6b558; the cards are `SectionHub`'s.
 */

import { SectionHub } from "../components/section-hub";

export default function PeopleSectionPage() {
  return <SectionHub id="people" />;
}
