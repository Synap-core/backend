"use client";

/**
 * Building blocks › In use: every look that exists, in two lists on one page:
 * the kinds that have a look of their own (each opens the kind's page, where
 * its "Default view" is changed) and the single objects opened on an
 * attached surface. The page's one search box reads the kinds; the Single
 * objects list is always a list.
 *
 * Both reads are a pod admin's. A member gets one list of the places they can
 * see that are drawn by a cell (`member-places.tsx`).
 */
import { AttachedSurfacesTab } from "../_lib/attached/attached-tab";
import { KindLooksTab } from "../_lib/kind-looks/kind-looks-tab";
import { useConsoleRole } from "../../components/side-nav-role";
import { MemberPlaces } from "./member-places";

export default function InUsePage() {
  if (useConsoleRole() !== "admin") return <MemberPlaces />;
  return (
    <div className="flex flex-col gap-8">
      <KindLooksTab />
      <AttachedSurfacesTab embedded />
    </div>
  );
}
