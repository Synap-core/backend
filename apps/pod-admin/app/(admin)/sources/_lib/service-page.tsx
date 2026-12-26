"use client";

/**
 * `/sources/service/<key>`: ONE service (Google, GitHub…) and the connections
 * inside it: accounts, keys, webhooks, feeds, a GitHub account. A Collection
 * page under the Sources list, which shows the service once however many
 * connections it holds.
 *
 *   header   the family's mark, its name, ONE state chip, "Add a connection"
 *   body     the ONE connection row (`ConnectionRow`): a card per connection,
 *            each a door to its own page, where its detail and its remove
 *            live, then "Add another"
 *
 * It reads `connectors.sources` → `services[]` (both lenses for an admin) and
 * names a read that failed, never "not found" for it.
 */

import Link from "next/link";
import { Button } from "@heroui/react";
import { Plug } from "lucide-react";
import { usePathname } from "next/navigation";
import { useMemo } from "react";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useReauthOnUnauthorized } from "../../../_lib/object/use-reauth";
import { ObjectPage } from "../../../_lib/object/object-page";
import { ServiceMark } from "../../../_lib/object/service-mark";
import { ConnectionRow as ConnectionsRow } from "../../../_lib/connections";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { StopNote } from "../../components/stop-note";
import { useConsoleRole } from "../../components/side-nav-role";
import { SERVICE_PAGE_CATALOGS } from "./service-page-copy";
import { addConnectionHref, findService } from "./service-page-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { toneOfState, type ServiceInput } from "./source-list-model";

export function ServicePage({ serviceKey }: { serviceKey: string }) {
  const t = useT(SERVICE_PAGE_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const isAdmin = useConsoleRole() === "admin";
  const pathname = usePathname();
  // An admin reads every member's connections; a member, their own.
  const mine = trpc.connectors.sources.useQuery(
    { whose: "mine" },
    { staleTime: 30_000, retry: false, enabled: !isAdmin }
  );
  const all = trpc.connectors.sources.useQuery(
    { whose: "everyone" },
    { staleTime: 30_000, retry: false, enabled: isAdmin }
  );
  const read = isAdmin ? all : mine;
  useReauthOnUnauthorized(mine.error, all.error);

  const entry = useMemo(
    () =>
      findService((read.data?.services ?? []) as ServiceInput[], serviceKey),
    [read.data, serviceKey]
  );
  // The cards draw the server's own rows: they say whose each one is.
  const connections =
    read.data?.services.find((s) => s.key === entry?.key)?.connections ?? [];
  if (read.isLoading) return <PageFallback />;
  const crumbs = [{ label: navWord("sources"), href: navHref("sources") }];
  if (read.isError) {
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "source",
            title: t("failed"),
            breadcrumb: [...crumbs, { label: t("failed") }],
          }}
        >
          <ResourceRowError
            message={t("failed")}
            onRetry={() => void read.refetch()}
          />
        </ObjectPage>
      </PageShell>
    );
  }
  // A store that could not be read leaves its connections MISSING, not
  // absent: an entry that is not there is "not found" only for a full read.
  if (!entry && (read.data?.unavailable.length ?? 0) > 0) {
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "source",
            title: t("failed"),
            breadcrumb: [...crumbs, { label: t("failed") }],
          }}
        >
          <ResourceRowError
            message={t("failed")}
            onRetry={() => void read.refetch()}
          />
        </ObjectPage>
      </PageShell>
    );
  }
  if (!entry) {
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "source",
            title: t("notFound.title"),
            breadcrumb: [...crumbs, { label: t("notFound.title") }],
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

  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "source",
          mark: <ServiceMark service={entry.provider} size={32} decorative />,
          title: entry.name,
          summary: t("summary.service", { n: entry.connections.length }),
          status: {
            kind: toneOfState(entry.state),
            label: tList(`state.${entry.state}`),
          },
          primaryAction: (
            <Button
              as={Link}
              href={addConnectionHref(entry)}
              color="primary"
              radius="md"
              data-add-connection=""
            >
              {t("add")}
            </Button>
          ),
          breadcrumb: [...crumbs, { label: entry.name }],
        }}
      >
        <ConnectionsRow
          read={{
            state: "ok",
            connections,
            partial: (read.data?.unavailable.length ?? 0) > 0,
          }}
          service={
            entry.kind === "service" && entry.provider !== "generic"
              ? entry.provider
              : null
          }
          serviceName={entry.name}
          returnTo={pathname}
          onRetry={() => void read.refetch()}
        />
      </ObjectPage>
    </PageShell>
  );
}
