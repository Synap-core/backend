"use client";

/**
 * `/intelligence/providers/[id]` — one AI provider, keyed by its
 * `providerId` (`aiProviderHref`). The body is `ProviderPage`.
 */

import { useParams } from "next/navigation";
import { ProviderPage } from "../../_lib/provider-page";

export default function AiProviderRoute() {
  const { id } = useParams<{ id: string }>();
  return <ProviderPage providerId={id} />;
}
