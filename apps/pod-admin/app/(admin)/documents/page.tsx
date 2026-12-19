/**
 * /documents — Data › Documents: every document the person can read
 * (`_lib/documents-page.tsx`). This file gives `useSearchParams` (`?space=`,
 * `?type=`) its Suspense boundary.
 */

import { Suspense } from "react";
import { PageFallback } from "../components/page-header";
import { DocumentsPage } from "./_lib/documents-page";

export default function Documents() {
  return (
    <Suspense fallback={<PageFallback />}>
      <DocumentsPage />
    </Suspense>
  );
}
