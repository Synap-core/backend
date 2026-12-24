"use client";

/**
 * A catalog package's page (`/marketplace/<slug>?kind=&source=`). The page
 * reads its address and draws the package (`_lib/package-detail.tsx`, the
 * one detail and guided install, shared with the Marketplace modal).
 */

import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { trpc } from "../../../../lib/trpc";
import { PageFallback } from "../../components/page-header";
import { errorDetail } from "../../../_lib/copy-button";
import {
  Choose,
  Detail,
  Failure,
  type CatalogKind,
} from "../_lib/package-detail";

/** Next hands a dynamic segment back still encoded on some paths (`a%2Fb`). */
function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export default function CatalogEntryPage() {
  // `useSearchParams` needs a Suspense boundary for the static build.
  return (
    <Suspense fallback={<PageFallback />}>
      <CatalogEntryRoute />
    </Suspense>
  );
}

function CatalogEntryRoute() {
  const params = useParams<{ slug: string }>();
  const search = useSearchParams();
  const slug = decodeSegment(params?.slug ?? "");
  const kindParam = search.get("kind") as CatalogKind | null;
  const source = search.get("source") ?? undefined;

  // A link that names no kind (an older bookmark) is resolved by slug: one
  // match opens it, several are offered — never a silent pick.
  const bySlug = trpc.marketplace.list.useQuery(
    { query: slug, limit: 100 },
    { enabled: !kindParam && !!slug, retry: false }
  );
  if (!kindParam) {
    if (bySlug.isLoading) return <PageFallback />;
    const matches = (bySlug.data?.entries ?? []).filter((e) => e.slug === slug);
    if (bySlug.error || matches.length === 0) {
      return (
        <Failure
          message={
            bySlug.error
              ? "The pod couldn't read its catalog."
              : `"${slug}" is not in this pod's catalog.`
          }
          detail={bySlug.error ? errorDetail(bySlug.error) : undefined}
          onRetry={bySlug.error ? () => void bySlug.refetch() : undefined}
        />
      );
    }
    if (matches.length > 1) return <Choose matches={matches} />;
    return <Detail target={matches[0]!} />;
  }
  return <Detail target={{ kind: kindParam, slug, source }} />;
}
