"use client";

/**
 * Who holds a role, as a card or a table row draws it: an avatar stack and
 * "3 agents · 1 key" (`grantRoles.holders`). Loading draws nothing, a failed
 * read says so (never "No one"), and a role the read names with no holder
 * says "No one yet".
 */

import { useT } from "../../../../lib/i18n/locale-provider";
import { HolderStack } from "../../../_lib/access/holder-stack";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import {
  holdersCountLabel,
  type RoleHoldersLike,
} from "../../../_lib/access/roles";
import { PERMISSIONS_CATALOGS } from "./copy";

export function RoleHoldersMark({
  entry,
  isLoading,
  isError,
  max = 4,
  withCount = true,
}: {
  entry: RoleHoldersLike | undefined;
  isLoading: boolean;
  isError: boolean;
  max?: number;
  /** The words beside the stack ("3 agents · 1 key"); a dense row may omit them. */
  withCount?: boolean;
}) {
  const t = useT(PERMISSIONS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  if (isLoading) return null;
  if (isError)
    return <span className="text-status-down">{t("home.holdersFailed")}</span>;
  const holders = entry?.holders ?? [];
  if (holders.length === 0)
    return (
      <span className="text-foreground/45">{tr("role.holders.none")}</span>
    );
  const label = holdersCountLabel(tr, holders);
  return (
    <>
      <HolderStack
        max={max}
        label={label}
        holders={holders.map((h) => ({
          id: `${h.kind}:${h.id}`,
          name: h.name ?? "",
          kind: "agent" as const,
        }))}
      />
      {withCount ? <span>{label}</span> : null}
    </>
  );
}
