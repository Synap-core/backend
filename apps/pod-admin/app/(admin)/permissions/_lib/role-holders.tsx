"use client";

/**
 * Who holds a role, as a card or a table row draws it: an avatar stack and
 * "3 agents · 1 key" (`grantRoles.holders`). Loading and a failed read draw
 * nothing here: the page says a failed read ONCE, above its cards or table,
 * with Retry (never "No one", never the same sentence on every card). A role
 * the read names with no holder says "No one yet".
 */

import { useT } from "../../../../lib/i18n/locale-provider";
import { HolderStack } from "../../../_lib/access/holder-stack";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import {
  holdersCountLabel,
  type RoleHoldersLike,
} from "../../../_lib/access/roles";
import { usePersonalAgentIds } from "../../../_lib/access/personal-agents";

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
  const tr = useT(ROLES_CATALOGS);
  const personal = usePersonalAgentIds();
  if (isLoading || isError) return null;
  const holders = entry?.holders ?? [];
  if (holders.length === 0)
    return (
      <span className="whitespace-nowrap text-foreground/45">
        {tr("role.holders.none")}
      </span>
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
          ai: h.kind === "agent" && personal.has(h.id),
        }))}
      />
      {withCount ? <span>{label}</span> : null}
    </>
  );
}
