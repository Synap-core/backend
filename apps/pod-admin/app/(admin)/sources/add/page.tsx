"use client";

/**
 * `/sources/add`: "Add a source", one grid with two halves (a tool, an
 * address), then one step of the way chosen (Island). The flow is
 * `_lib/add-source.tsx`; this route only mounts it. The step and the filter
 * chip are in the address (`?intent=&step=&service=`), which reads
 * `useSearchParams`.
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
