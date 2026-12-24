"use client";

/**
 * `/sources/[id]`: ONE source. The id is a registry connection (the page of
 * `SourcePage`), an inbound webhook source (`WebhookSourcePage`) or the
 * person's GitHub account (`GithubAccountPage`, `code_host:<installation>`,
 * slice BE5) or an older feed (`FeedSourcePage`), told apart by the `store` of its row in `connectors.sources`
 * (slice U2). A read that
 * fails, or an id the list does not hold, falls to the connection page, which
 * has its own failed and not-yours answers. A connection that is only a key
 * has no sync rows for that page to read: `KeySourcePage` draws it from its
 * list row. This is each connection's own detail; the list shows a service
 * once and its page (`/sources/service/<key>`) lists them, so an old
 * `/sources/<connectionId>` link keeps landing on the connection itself.
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { Suspense } from "react";
import { Plug } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ObjectPage } from "../../../_lib/object/object-page";
import { StopNote } from "../../components/stop-note";
import { PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { WEBHOOK_SOURCE_CATALOGS } from "../_lib/webhook-source-copy";
import { useConsoleRole } from "../../components/side-nav-role";
import { PageFallback } from "../../components/page-header";
import { KeySourcePage } from "../_lib/key-source-page";
import { SourcePage } from "../_lib/source-page";
import { isKeySource } from "../_lib/source-page-model";
import { WebhookSourcePage } from "../_lib/webhook-source-page";
import { GithubAccountPage } from "../_lib/github-account-page";
import { FeedSourcePage } from "../_lib/feed-source-page";
import { serviceCrumbOf } from "../_lib/service-page-model";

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
      <SourceRouteBody id={decodeId(connectionId)} />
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
  const t = useT(WEBHOOK_SOURCE_CATALOGS);
  if (list.isLoading) return <PageFallback />;
  // A GitHub account whose store could not be read: a failed read, never
  // the connection page's "not found" for an id it does not hold.
  const codeHostUnread =
    id.startsWith("code_host:") &&
    !list.data?.sources.some((s) => s.id === id) &&
    !!list.data?.unavailable.includes("code_host");
  if (list.isError || codeHostUnread) {
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "source",
            title: t("read.failed"),
            breadcrumb: [
              { label: navWord("sources"), href: navHref("sources") },
              { label: t("read.failed") },
            ],
          }}
        >
          <ResourceRowError
            message={t("read.failed")}
            onRetry={() => void list.refetch()}
          />
        </ObjectPage>
      </PageShell>
    );
  }
  const row = list.data?.sources.find(
    (s) => s.id === id || s.connectionIds?.includes(id)
  );
  // Absent from a list that was read in full: there is no such source for this
  // reader. A store that could not be read leaves the answer to the page.
  if (!row && list.data && list.data.unavailable.length === 0) {
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "source",
            title: t("notFound.title"),
            breadcrumb: [
              { label: navWord("sources"), href: navHref("sources") },
              { label: t("notFound.title") },
            ],
          }}
        >
          <StopNote
            icon={Plug}
            title={t("notFound.title")}
            body={t("notFound.body")}
          />
          <Link
            href={navHref("sources")}
            className="self-start text-[12.5px] font-medium text-primary underline-offset-2 hover:underline"
          >
            {t("notFound.back")}
          </Link>
        </ObjectPage>
      </PageShell>
    );
  }
  const serviceCrumb = serviceCrumbOf(list.data, id);
  if (row?.store === "webhook_subscription") {
    return (
      <WebhookSourcePage
        row={row}
        serviceCrumb={serviceCrumb}
        spaceName={
          (spaces.data ?? []).find((s) => s.id === row.workspaceId)?.name ??
          null
        }
      />
    );
  }
  if (row?.store === "source_config") {
    return (
      <FeedSourcePage
        id={row.id}
        state={row.state}
        serviceCrumb={serviceCrumb}
      />
    );
  }
  if (row && isKeySource(row))
    return <KeySourcePage row={row} serviceCrumb={serviceCrumb} />;
  if (row?.store === "code_host") {
    return (
      <GithubAccountPage
        row={row}
        serviceCrumb={serviceCrumb}
        spaceName={
          (spaces.data ?? []).find((s) => s.id === row.workspaceId)?.name ??
          null
        }
      />
    );
  }
  return <SourcePage connectionId={id} serviceCrumb={serviceCrumb} />;
}
