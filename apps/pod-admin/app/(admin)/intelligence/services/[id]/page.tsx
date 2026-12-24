"use client";

/**
 * `/intelligence/services/[id]` — one registered AI service, keyed by its row
 * id (`aiServiceHref`). The body is `ServicePage`.
 */

import { useParams } from "next/navigation";
import { ServicePage } from "../../_lib/service-page";

export default function AiServiceRoute() {
  const { id } = useParams<{ id: string }>();
  return <ServicePage id={id} />;
}
