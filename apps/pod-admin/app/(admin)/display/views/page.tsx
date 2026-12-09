/**
 * Display › Views and boards: every saved view of the pod, every space
 * (`_lib/views-tab.tsx`). This file gives `useSearchParams` (`?drawn=`) its
 * Suspense boundary.
 */
import { Suspense } from "react";
import { PageFallback } from "../../components/page-header";
import { ViewsTab } from "./_lib/views-tab";

export default function DisplayViewsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ViewsTab />
    </Suspense>
  );
}
