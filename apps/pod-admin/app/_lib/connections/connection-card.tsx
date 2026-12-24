"use client";

/**
 * ONE card for one connection, the same on every page that shows how a thing
 * is reached (a service, a tool, a capability): its mark, the account label or
 * name, its kind, its state dot. The whole card is a door to the connection's
 * page (`/sources/<id>`), where it is reloaded, revoked or removed. Pages lay
 * cards in a scrollable row; this is the card only.
 */

import Link from "next/link";
import { ServiceMark } from "../object/service-mark";
import { StatusPill } from "../../(admin)/components/status-pill";
import { SOURCE_LIST_CATALOGS } from "../../(admin)/sources/_lib/source-list-copy";
import { toneOfState } from "../../(admin)/sources/_lib/source-list-model";
import { useT } from "../../../lib/i18n/locale-provider";
import { CONNECTION_CATALOGS } from "./connection-copy";
import type { ConnectionKind, ConnectionState } from "./connection-model";

export interface ConnectionCardInput {
  id: string;
  /** The service's mark id (`google-calendar`, `generic`). */
  provider: string;
  kind: ConnectionKind;
  name: string;
  /** The account it signs in as, when the row holds a label the caller may read. */
  account: string | null;
  state: ConnectionState;
}

export function ConnectionCard({
  connection,
}: {
  connection: ConnectionCardInput;
}) {
  const t = useT(CONNECTION_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const label = connection.account ?? connection.name;
  return (
    <Link
      href={`/sources/${encodeURIComponent(connection.id)}`}
      aria-label={t("card.open", { name: label })}
      className="flex w-44 shrink-0 flex-col items-start gap-1.5 rounded-lg border border-divider p-3 text-left hover:bg-foreground/5"
    >
      <ServiceMark service={connection.provider} size={24} decorative />
      <span className="break-all text-[13px] font-medium">{label}</span>
      <span className="text-[12px] text-foreground/65">
        {t(`kind.${connection.kind}`)}
      </span>
      <StatusPill
        kind={toneOfState(connection.state)}
        label={tList(`state.${connection.state}`)}
        quiet={connection.state === "live"}
      />
    </Link>
  );
}
