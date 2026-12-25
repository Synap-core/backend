"use client";

/**
 * `/sources/[id]`: ONE connection of any kind (an account, a key, an events
 * hook, a feed, a GitHub account), drawn by the one `ConnectionPage`. The id is
 * the connection's row id; an older `/sources/<connectionId>` link keeps
 * landing on it.
 */

import { useParams } from "next/navigation";
import { Suspense } from "react";
import { PageFallback } from "../../components/page-header";
import { ConnectionPage } from "../_lib/connection-page";

/** A malformed `%` in the address is an id like any other, never a crash. */
function decodeId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export default function SourceRoute() {
  const { connectionId } = useParams<{ connectionId: string }>();
  return (
    // The feed's filter chip reads the address (`useSearchParams`).
    <Suspense fallback={<PageFallback />}>
      <ConnectionPage id={decodeId(connectionId)} />
    </Suspense>
  );
}
