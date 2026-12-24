"use client";

/**
 * Safety — the section's page: Pod security, Keys, Backups and the Audit log,
 * the past, last (founder, 10–11 Dec 2026; the cards are `SectionHub`'s).
 * The security nudge (recovery codes, a second way in) comes first: it
 * cannot wait. It sat on the Pod page before Pod split into Status and
 * Safety.
 */

import { SecurityNudge } from "../components/recovery-codes-nudge";
import { SectionHub } from "../components/section-hub";

export default function SafetySectionPage() {
  return <SectionHub id="safety" before={<SecurityNudge />} />;
}
