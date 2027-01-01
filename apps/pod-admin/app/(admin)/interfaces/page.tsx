/**
 * /interfaces — the apps a person opens and the pages they share
 * (`_lib/interfaces-page.tsx`). Suspense: the Pages list reads the address.
 */

import { Suspense } from "react";
import { PageFallback } from "../components/page-header";
import { InterfacesPage } from "./_lib/interfaces-page";

export default function Interfaces() {
  return (
    <Suspense fallback={<PageFallback />}>
      <InterfacesPage />
    </Suspense>
  );
}
