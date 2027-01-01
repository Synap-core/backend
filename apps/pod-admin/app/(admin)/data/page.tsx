"use client";

/**
 * Data — the Data section's page: the pod's data map (the `data-map` cell of
 * the renderer bundle, never drawn here) fills the screen, and one panel
 * beside it holds the section (Needs you now, Kinds and Entities, what the
 * map leaves out) or the kind the person selected on the map.
 * Inside a space or a project (`?scope=`), both read in that scope.
 * Decisions 8ec6b558 and 573c6a88; the layout is `MapSectionPage`'s.
 *
 * A member gets the simple page instead: their records by type
 * (`entities/_lib/member-records-page.tsx`).
 */

import { Suspense } from "react";
import { PageFallback } from "../components/page-header";
import { MapSectionPage } from "../components/map-section/map-section-page";
import { useConsoleRole } from "../components/side-nav-role";
import { MemberRecordsPage } from "../entities/_lib/member-records-page";

export default function DataSectionPage() {
  const role = useConsoleRole();
  // The scope (`?scope=`) is read from the address.
  return (
    <Suspense fallback={<PageFallback />}>
      {role === "admin" ? (
        <MapSectionPage id="data" />
      ) : (
        <MemberRecordsPage tiles />
      )}
    </Suspense>
  );
}
