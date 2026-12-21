"use client";

/**
 * `/sources/[id]`: ONE source. The id is a registry connection (the page of
 * `SourcePage`) or an inbound webhook source (`WebhookSourcePage`), told apart
 * by the `store` of its row in `connectors.sources` (slice U2). A read that
 * fails, or an id the list does not hold, falls to the connection page, which
 * has its own failed and not-yours answers.
 */

import { useParams } from "next/navigation";
import { Suspense } from "react";
import { trpc } from "../../../../lib/trpc";
import { useConsoleRole } from "../../components/side-nav-role";
import { PageFallback } from "../../components/page-header";
import { SourcePage } from "../_lib/source-page";
import { WebhookSourcePage } from "../_lib/webhook-source-page";

export default function SourceRoute() {
  const { connectionId } = useParams<{ connectionId: string }>();
  return (
    // The feed's filter chip reads the address (`useSearchParams`).
    <Suspense fallback={<PageFallback />}>
      <SourceRouteBody id={decodeURIComponent(connectionId)} />
    </Suspense>
  );
}

function SourceRouteBody({ id }: { id: string }) {
  const isAdmin = useConsoleRole() === "admin";
  // An admin reads every member's webhook source; a member, their own.
  const list = trpc.connectors.sources.useQuery(
    { whose: isAdmin ? "everyone" : "mine" },
    { staleTime: 30_000, retry: false }
  );
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  if (list.isLoading) return <PageFallback />;
  const row = list.data?.sources.find((s) => s.id === id);
  if (row?.store === "webhook_subscription") {
    return (
      <WebhookSourcePage
        row={row}
        spaceName={
          (spaces.data ?? []).find((s) => s.id === row.workspaceId)?.name ??
          null
        }
      />
    );
  }
  return <SourcePage connectionId={id} />;
}
