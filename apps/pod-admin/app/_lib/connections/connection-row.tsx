"use client";

/**
 * ONE row of the connections a tool, a package or a service is reached
 * through, the same on every page that has them: a horizontal, scrollable row
 * of `ConnectionCard`s ending in an "Add another" card that opens Add a source
 * on that service and comes back here. Each card opens its connection's page
 * (where it is reloaded, revoked or removed); the row only lists and opens.
 *
 * States, one at a time: reading (a quiet placeholder), failed (says so, with
 * Try again), empty (one invitation card "Connect <service>"), cards.
 * `ConnectionRow` draws a read it is given; `ConnectionsOf` makes the read
 * (`connectors.connectionsFor`) for an anchor.
 */

import Link from "next/link";
import { Plus } from "lucide-react";
import { useMemo } from "react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { useReauthOnUnauthorized } from "../object/use-reauth";
import { ConnectionCard } from "./connection-card";
import { CONNECTION_CATALOGS } from "./connection-copy";
import {
  addAnotherHref,
  rowViewOf,
  type ConnectionsRead,
} from "./connection-row-model";

const TILE =
  "flex w-44 shrink-0 flex-col items-start justify-center gap-1.5 rounded-lg border border-dashed border-divider p-3 text-left type-caption font-medium text-primary hover:bg-foreground/5";

export function ConnectionRow({
  read,
  service,
  serviceName,
  returnTo,
  onRetry,
}: {
  read: ConnectionsRead;
  /** The service's id for Add a source (`google`); null = the plain list. */
  service: string | null;
  /** Its name, for the words ("Connect Spotify"); null = "Connect an account". */
  serviceName: string | null;
  /** This page's path, where Add a source comes back to. */
  returnTo: string | null;
  onRetry: () => void;
}) {
  const t = useT(CONNECTION_CATALOGS);
  const view = rowViewOf(read);
  const href = addAnotherHref({ service, returnTo });
  return (
    <section
      data-connection-row-section={view.view}
      aria-label={t("row.label")}
      aria-busy={view.view === "loading" ? true : undefined}
      className="flex flex-col gap-2"
    >
      <h2 className="type-caption font-medium text-foreground">
        {t("row.label")}
      </h2>
      {view.view === "loading" && (
        <span
          role="status"
          aria-label={t("row.loading")}
          className="h-24 w-44 animate-pulse rounded-lg bg-foreground/[0.08]"
        />
      )}
      {view.view === "failed" && (
        <ResourceRowError compact message={t("row.failed")} onRetry={onRetry} />
      )}
      {view.view === "empty" && (
        <div className="flex">
          <Link
            href={addAnotherHref({ service, returnTo, add: false })}
            data-connection-empty=""
            className={TILE}
          >
            <Plus size={18} aria-hidden />
            {serviceName
              ? t("row.empty", { service: serviceName })
              : t("row.emptyAny")}
          </Link>
        </div>
      )}
      {view.view === "cards" && (
        <>
          <ul
            aria-label={t("row.label")}
            className="flex gap-2 overflow-x-auto pb-1"
          >
            {view.connections.map((c) => (
              <li key={c.id} className="flex">
                <ConnectionCard connection={c} />
              </li>
            ))}
            <li className="flex">
              <Link
                href={href}
                data-connection-add=""
                aria-label={
                  serviceName
                    ? t("row.addOpen", { service: serviceName })
                    : t("row.add")
                }
                className={TILE}
              >
                <Plus size={18} aria-hidden />
                {t("row.add")}
              </Link>
            </li>
          </ul>
          {view.partial && (
            <p role="status" className="type-meta text-foreground/65">
              {t("row.partial")}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** The row for one anchor: reads `connectors.connectionsFor`, draws `ConnectionRow`. */
export function ConnectionsOf({
  anchor,
  service,
  serviceName,
  returnTo,
}: {
  anchor: { kind: "capability" | "service"; id: string };
  /** Overrides the service the server names (a page that already knows it). */
  service?: string | null;
  serviceName?: string | null;
  returnTo: string | null;
}) {
  const query = trpc.connectors.connectionsFor.useQuery(
    { anchor },
    { staleTime: 30_000, retry: false }
  );
  useReauthOnUnauthorized(query.error);
  const read: ConnectionsRead = useMemo(() => {
    if (query.isError) return { state: "failed" };
    if (!query.data) return { state: "loading" };
    return {
      state: "ok",
      connections: query.data.connections,
      partial: query.data.unavailable.length > 0,
    };
  }, [query.isError, query.data]);
  const key = query.data?.service?.key ?? null;
  return (
    <ConnectionRow
      read={read}
      service={
        service !== undefined
          ? service
          : key && !key.startsWith("capability:")
            ? key
            : null
      }
      serviceName={
        serviceName !== undefined
          ? serviceName
          : (query.data?.service?.name ?? null)
      }
      returnTo={returnTo}
      onRetry={() => void query.refetch()}
    />
  );
}
