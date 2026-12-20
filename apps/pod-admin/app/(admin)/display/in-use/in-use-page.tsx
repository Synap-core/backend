"use client";

/**
 * Building blocks › In use: every look that exists, in two lists on one page:
 * the kinds that have a look of their own (each opens the kind's page, where
 * its "Default view" is changed) and the single objects opened on an
 * attached surface. The page's one search box reads the kinds; the Single
 * objects list is always a list.
 */
import { AttachedSurfacesTab } from "../_lib/attached/attached-tab";
import { KindLooksTab } from "../_lib/kind-looks/kind-looks-tab";

export default function InUsePage() {
  return (
    <div className="flex flex-col gap-8">
      <KindLooksTab />
      <AttachedSurfacesTab embedded />
    </div>
  );
}
