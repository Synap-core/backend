"use client";

/**
 * `/sources/[connectionId]` — one of the caller's connected sources (Sources
 * design be766def §4, slice S5): what it brings in, the rules that steer it,
 * and what it brought. `connectionId` is the registry row id (the id
 * `connectors.syncStatus` rows carry). The page is `SourcePage`; this route
 * only reads the id. Reached from Sources › Your sources.
 */

import { useParams } from "next/navigation";
import { Suspense } from "react";
import { PageFallback } from "../../components/page-header";
import { SourcePage } from "../_lib/source-page";

export default function SourceRoute() {
  const { connectionId } = useParams<{ connectionId: string }>();
  return (
    // The feed's filter chip reads the address (`useSearchParams`).
    <Suspense fallback={<PageFallback />}>
      <SourcePage connectionId={decodeURIComponent(connectionId)} />
    </Suspense>
  );
}
