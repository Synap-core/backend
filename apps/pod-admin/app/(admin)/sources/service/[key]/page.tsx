"use client";

/** `/sources/service/<key>`: ONE service and its connections (`ServicePage`). */

import { useParams } from "next/navigation";
import { Suspense } from "react";
import { PageFallback } from "../../../components/page-header";
import { ServicePage } from "../../_lib/service-page";

/** A malformed `%` in the address is a key like any other, never a crash. */
function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export default function ServiceRoute() {
  const { key } = useParams<{ key: string }>();
  return (
    <Suspense fallback={<PageFallback />}>
      <ServicePage serviceKey={decodeKey(key)} />
    </Suspense>
  );
}
