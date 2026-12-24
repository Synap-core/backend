/**
 * `/kinds/[slug]` — one kind's own page (founder, 6-7 Dec 2026, decision
 * 8ec6b558: a page per kind). The page is the client component; this file
 * gives `useParams` its Suspense boundary.
 */

import { Suspense } from "react";
import { PageFallback } from "../../components/page-header";
import { KindPage } from "../_lib/kind-page";

export default function Kind() {
  return (
    <Suspense fallback={<PageFallback />}>
      <KindPage />
    </Suspense>
  );
}
