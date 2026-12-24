"use client";

/**
 * `/sources/service/<key>`: ONE service (Google, GitHub…) and the connections
 * inside it: accounts, keys, webhooks, feeds, a GitHub account. A Collection
 * page under the Sources list, which shows the service once however many
 * connections it holds.
 *
 *   header   the family's mark, its name, ONE state chip, "Add a connection"
 *   body     one row per connection: its kind, name, the account it signs in
 *            as, whose it is (an admin's view), its state; each a door to its
 *            own page, where its detail and its remove live
 *
 * It reads `connectors.sources` → `services[]` (both lenses for an admin) and
 * names a read that failed, never "not found" for it.
 */

import Link from "next/link";
import { Button } from "@heroui/react";
import { Plug } from "lucide-react";
import type { TFunction } from "@synap-core/types/i18n";
import { usePathname } from "next/navigation";
import { useMemo } from "react";
import { trpc } from "../../../../lib/trpc";
import { navHref, navLabel } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useReauthOnUnauthorized } from "../../../_lib/object/use-reauth";
import { ObjectPage } from "../../../_lib/object/object-page";
import { ServiceMark } from "../../../_lib/object/service-mark";
import { ConnectionRow as ConnectionsRow } from "../../../_lib/connections";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { StatusPill } from "../../components/status-pill";
import { StopNote } from "../../components/stop-note";
import { useConsoleRole } from "../../components/side-nav-role";
import {
  codeHostBindingMessage,
  repositoryCount,
} from "./github-account-model";
import { IntakeChip } from "./sources-list";
import { SERVICE_PAGE_CATALOGS, type en as pageEn } from "./service-page-copy";
import {
  addConnectionHref,
  connectionRows,
  findService,
  type ConnectionRow,
} from "./service-page-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { toneOfState, type ServiceInput } from "./source-list-model";

export function ServicePage({ serviceKey }: { serviceKey: string }) {
  const t = useT(SERVICE_PAGE_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const isAdmin = useConsoleRole() === "admin";
  const pathname = usePathname();
  // An admin reads every member's connections; a member, their own. `mine`
  // also marks which of an admin's the caller owns.
  const mine = trpc.connectors.sources.useQuery(
    { whose: "mine" },
    { staleTime: 30_000, retry: false }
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
  const rows = useMemo(
    () =>
      entry
        ? connectionRows(entry, {
            // Whose a row is can only be told from a `mine` read that answered:
            // a failed one hides the marks, never calls every row another's.
            isAdmin: isAdmin && !!mine.data,
            mineIds: new Set(
              (mine.data?.services ?? []).flatMap((e) =>
                e.connections.map((c) => c.id)
              )
            ),
          })
        : [],
    [entry, isAdmin, mine.data]
  );

  // A GitHub account's row counts its repositories: the person's own
  // installations (the same read and cache as its page), read only when such
  // a row exists. Not read or failed: the row says "GitHub account", no number.
  const hasCodeHost = rows.some((r) => r.kind === "githubAccount");
  const codeHost = trpc.preferences.codeHostConnections.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
    enabled: hasCodeHost,
  });
  const repoCounts = useMemo(
    () =>
      new Map<string, ReturnType<typeof repositoryCount>>(
        (codeHost.data?.connections ?? []).map(
          (c) =>
            [
              `code_host:${c.installationId}`,
              repositoryCount(c.repositories),
            ] as const
        )
      ),
    [codeHost.data]
  );

  if (read.isLoading) return <PageFallback />;
  const crumbs = [{ label: navLabel("sources"), href: navHref("sources") }];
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
            connections: entry.connections,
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
        <ul aria-label={t("list.label")} className="flex flex-col gap-2">
          {rows.map((row) => (
            <li key={row.id}>
              <ConnectionRowView
                row={row}
                repositories={repoCounts.get(row.id) ?? null}
              />
            </li>
          ))}
        </ul>
      </ObjectPage>
    </PageShell>
  );
}

/** One connection: its kind, name, account, whose, state; a door to its page. */
function ConnectionRowView({
  row,
  repositories,
}: {
  row: ConnectionRow;
  /** A GitHub account's repositories (`repositoryCount`); null = not known. */
  repositories: number | "all" | null;
}) {
  const t = useT(SERVICE_PAGE_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const binding = bindingLine(row, repositories, t);
  const body = (
    <>
      <ServiceMark service={row.provider} size={20} decorative />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13.5px] font-medium text-foreground">
            {row.name}
          </span>
          <span className="shrink-0 text-[12px] text-foreground/65">
            {t(`kind.${row.kind}`)}
          </span>
        </span>
        {(row.accountHint || binding || row.owner) && (
          <span className="flex min-w-0 items-baseline gap-2 text-[12px] text-foreground/65">
            {row.accountHint && (
              <span className="truncate">{row.accountHint}</span>
            )}
            {binding && <span>{binding}</span>}
            {row.owner && <span>{t(`owner.${row.owner}`)}</span>}
          </span>
        )}
        {row.kinds.length > 0 && (
          <span className="flex flex-wrap gap-1">
            {row.kinds.map((k) => (
              <IntakeChip key={k} kind={k} />
            ))}
          </span>
        )}
      </span>
      <StatusPill
        kind={row.tone}
        label={tList(`state.${row.state}`)}
        quiet={row.state === "live"}
      />
    </>
  );
  const className =
    "flex w-full items-center gap-3 rounded-medium p-3 text-left ring-1 ring-inset ring-foreground/10 bg-foreground/[0.02]";
  return row.href ? (
    <Link
      href={row.href}
      data-connection-row={row.id}
      className={`${className} transition-colors hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      {body}
    </Link>
  ) : (
    <div data-connection-row={row.id} className={className}>
      {body}
    </div>
  );
}

/** A GitHub account's "12 repositories" (or "every repository"); nothing for the others. */
function bindingLine(
  row: ConnectionRow,
  repositories: number | "all" | null,
  t: TFunction<typeof pageEn>
): string | null {
  if (row.kind !== "githubAccount") return null;
  const msg = codeHostBindingMessage(repositories);
  // No count known: say nothing (the kind's word says "GitHub account").
  if (msg.key === "card.codeHost") return null;
  return msg.key === "card.codeHostRepos"
    ? t("repos.n", { n: msg.n })
    : t("repos.all");
}
