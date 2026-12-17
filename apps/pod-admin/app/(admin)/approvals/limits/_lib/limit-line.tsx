"use client";

/**
 * One limit: the number in its axis's words as the title (writes a day,
 * read-only runs at once, or another door's limit by its humanized name),
 * who · where (an agent is a door to its page) and, for an "approve and allow
 * today" raise, that it ends at midnight; for one agent's daily write limit,
 * today's use against it as the mark (`governanceCeilings.usageToday`, the
 * counter the gate reads); Take back. And the line of a default that holds
 * where no row does (`DefaultLimitLine`).
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { Gauge, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useCallback } from "react";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { agentHref } from "../../../../../lib/console-nav";
import { useT } from "../../../../../lib/i18n/locale-provider";
import {
  limitAxis,
  limitCountsToday,
  limitEndsAt,
  limitSpaceId,
  limitUsage,
  type LimitAxis,
  type LimitRowLike,
  type LimitWho,
} from "../../../../../lib/governance-ceilings/limits-model";
import { ResourceRow } from "../../../components/resource-row";
import { ApprovalWhoMark } from "../../_lib/approval-line";
import type { StatusKind } from "../../../components/status-pill";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/** Who a limit caps, in words (an unnamed agent is "An agent", never an id). */
export function useWhoWords(): (who: LimitWho) => string {
  const t = useT(CATALOGS);
  return useCallback(
    (who: LimitWho) =>
      who.kind === "any"
        ? t("who.any")
        : who.kind === "computers"
          ? t("who.computers")
          : (who.name ?? t("who.unnamed")),
    [t]
  );
}

/** A limit's number in its axis's words (the line's title). */
export function useLimitWords(): (row: LimitRowLike, count: number) => string {
  const t = useT(CATALOGS);
  return useCallback(
    (row: LimitRowLike, count: number) => {
      const axis = limitAxis(row);
      if (axis === "read_recipe_open_runs")
        return t("row.readsOpen", { count });
      if (axis === "other")
        return t("row.other", {
          name: humanizeToken(row.axis ?? ""),
          count: String(count),
        });
      return limitEndsAt(row) !== null
        ? t("row.perDayUntilMidnight", { count })
        : t("row.perDay", { count });
    },
    [t]
  );
}

/** The default of an axis where no row holds (e.g. 5 read-only runs at once). */
export function DefaultLimitLine({
  axis,
  value,
}: {
  axis: LimitAxis;
  value: number;
}) {
  const t = useT(CATALOGS);
  return (
    <div data-default-axis={axis} className="rounded-md">
      <ResourceRow
        Icon={Gauge}
        primary={
          axis === "read_recipe_open_runs"
            ? t("row.readsOpen", { count: value })
            : t("row.perDay", { count: value })
        }
        secondary={
          <>
            {t("row.default")} · {t("who.any")} · {t("where.pod")} ·{" "}
            {t("row.defaultHint")}
          </>
        }
        wrap
      />
    </div>
  );
}

export function LimitLine({
  row,
  who,
  where,
  onTakeBack,
}: {
  row: LimitRowLike;
  who: LimitWho;
  where: string;
  onTakeBack: () => void;
}) {
  const t = useT(CATALOGS);
  const whoWords = useWhoWords();
  const whoText = whoWords(who);
  const limitWords = useLimitWords();
  const agentId = who.kind === "agent" ? who.agentUserId : null;
  // Today's use is the daily write limit's only: no other axis has its count.
  const counts = limitCountsToday(limitAxis(row));
  const usage = trpc.governanceCeilings.usageToday.useQuery(
    {
      agentUserId: agentId ?? "",
      ...(limitSpaceId(row) ? { workspaceId: limitSpaceId(row)! } : {}),
    },
    { enabled: counts && agentId !== null, staleTime: 30_000 }
  );
  const gauge = limitUsage(usage.data?.count, row.limitValue);
  const inForce = usage.data?.limit ?? null;

  const status: { kind: StatusKind; label: string } | undefined = usage.isError
    ? { kind: "unknown", label: t("row.usageFailed") }
    : gauge
      ? {
          kind: gauge.reached ? "down" : gauge.warn ? "stale" : "healthy",
          label: gauge.reached
            ? t("row.reached")
            : t("row.today", { used: gauge.used, limit: gauge.limit }),
        }
      : undefined;

  return (
    <div data-row-id={row.id} className="rounded-md transition-shadow">
      <ResourceRow
        // Who it caps leads the row, as on Exceptions' other tabs.
        leading={
          <ApprovalWhoMark
            row={{
              principalKind:
                who.kind === "agent"
                  ? "agent"
                  : who.kind === "computers"
                    ? "class"
                    : "any",
            }}
            who={whoText}
          />
        }
        primary={limitWords(row, row.limitValue)}
        secondary={
          <>
            {agentId ? (
              <Link
                href={agentHref(agentId)}
                className="text-foreground/85 underline-offset-2 hover:underline"
              >
                {whoText}
              </Link>
            ) : (
              whoText
            )}
            {" · "}
            {where}
            {/* The gate applies the limit it resolves; say when it is not this one. */}
            {inForce !== null && inForce !== row.limitValue && (
              <> · {t("row.otherInForce", { limit: inForce })}</>
            )}
          </>
        }
        status={status}
        wrap
        // The way back sits in the row menu, as on Exceptions' Approvals.
        actions={
          <Dropdown placement="bottom-end">
            <DropdownTrigger>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                radius="md"
                aria-label={t("row.menu", { who: whoText })}
                className="min-h-9 min-w-9"
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownTrigger>
            <DropdownMenu
              aria-label={t("row.menu", { who: whoText })}
              onAction={(key) => {
                if (key === "takeBack") onTakeBack();
              }}
            >
              <DropdownItem
                key="takeBack"
                color="danger"
                aria-label={t("takeBack.aria", { who: whoText })}
              >
                {t("takeBack.label")}
              </DropdownItem>
            </DropdownMenu>
          </Dropdown>
        }
      />
    </div>
  );
}
