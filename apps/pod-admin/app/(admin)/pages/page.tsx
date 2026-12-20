/**
 * /pages — Data › Pages: the HTML pages the person can read, the Documents
 * collection with its html preset (`documents/_lib/documents-page.tsx`).
 * This file gives `useSearchParams` (`?space=`) its Suspense boundary.
 */

import { Suspense } from "react";
import { PageFallback } from "../components/page-header";
import { DocumentsPage } from "../documents/_lib/documents-page";

export default function Pages() {
  return (
    <Suspense fallback={<PageFallback />}>
      <DocumentsPage preset="pages" />
    </Suspense>
  );
}
