"use client";

/**
 * `/sources/add`: "Add a source", the step flow (Island): one question per
 * step, intent first. The flow is `_lib/add-source.tsx`; this route only
 * mounts it. The step is in the address (`?intent=&step=&service=`), which
 * reads `useSearchParams`.
 */

import { Suspense } from "react";
import { PageFallback } from "../../components/page-header";
import { AddSource } from "./_lib/add-source";

export default function AddSourceRoute() {
  return (
    <Suspense fallback={<PageFallback />}>
      <AddSource />
    </Suspense>
  );
}
