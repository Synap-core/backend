"use client";

/**
 * An agent's exceptions on its May do, READ-ONLY (UX review r2, 14 Dec 2026:
 * their home is Permissions › Exceptions; one object, one home). Two reads,
 * the same rows Exceptions lists, no store of its own:
 *  - its posture (`agentUsers.governance`): Everywhere when it names one of
 *    its own, then each space's own (`postureExceptions`);
 *  - its own approvals (`governanceRules.listAll`, `agentOwnRows`): the
 *    action, and the space only when it is not everywhere.
 * Each row is where or what, then the shared verdict chip (Asks first · Goes
 * ahead · Never). It is on this agent's page, so no row repeats its name or
 * where a rule came from; a row opens its line on Exceptions, where Take
 * back lives. A read that failed says so with a retry, never "none".
 */

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { resolveActionRunModeLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { useConsoleLocale } from "../../../../lib/i18n/locale-provider";
import {
  approvalMode,
  approvalTitle,
  toolNamesOf,
} from "../../../../lib/governance-rules/approvals-model";
import type { GovernanceRuleRow } from "../../../../lib/governance-rules/rule-view-model";
import { agentOwnRows } from "../../../../lib/governance-rules/tool-approvals-model";
import {
  postureExceptions,
  type AgentWritesRead,
} from "../../../../lib/agent-writes/agent-writes";
import { MODE_TONE } from "../../../(admin)/approvals/_lib/approval-line";
import {
  ResourceRow,
  ResourceRowError,
} from "../../../(admin)/components/resource-row";
import {
  CAPABILITY_READ_OPTIONS,
  CATALOG_INPUT,
} from "../../../(admin)/tools/_lib/tools-model";
import { objectViewsT } from "./copy";

/** Rows drawn before the door says how many more (lists are capped, ui-composition §4). */
const FIRST_ROWS = 8;

/** Exceptions, filtered to this agent: the one door, and every row's home. */
export function agentExceptionsHref(agentUserId: string): string {
  return `${navHref("approvals")}?agent=${encodeURIComponent(agentUserId)}`;
}

export function AgentApprovals({
  agentUserId,
  readOnly,
}: {
  agentUserId: string;
  /** A member's view: words only, no door into the console. */
  readOnly: boolean;
}) {
  const t = objectViewsT();
  const locale = useConsoleLocale();
  const router = useRouter();
  const gov = trpc.agentUsers.governance.useQuery(
    { agentUserId },
    { staleTime: 60_000, retry: false }
  );
  const rules = trpc.governanceRules.listAll.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const own = useMemo(
    () =>
      agentOwnRows(
        (rules.data?.rules ?? []) as GovernanceRuleRow[],
        agentUserId
      ),
    [rules.data, agentUserId]
  );
  const namesTools = own.some((r) => r.targetKind === "capability");
  const catalog = trpc.capabilities.catalog.useQuery(CATALOG_INPUT, {
    ...CAPABILITY_READ_OPTIONS,
    enabled: namesTools,
  });
  const compositions = trpc.capabilities.compositions.useQuery(undefined, {
    ...CAPABILITY_READ_OPTIONS,
    enabled: namesTools,
  });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: own.some((r) => r.scopeKind === "workspace"),
    retry: false,
  });
  const toolName = useMemo(
    () => toolNamesOf(catalog.data ?? [], compositions.data ?? []),
    [catalog.data, compositions.data]
  );
  const home = agentExceptionsHref(agentUserId);
  const verdict = (mode: keyof typeof MODE_TONE) => ({
    kind: MODE_TONE[mode],
    label: resolveActionRunModeLabel(mode, locale),
  });
  const open = (href: string) =>
    readOnly ? undefined : () => router.push(href);

  // The posture's read answers NOT_FOUND to anyone it does not answer to:
  // its rows are then absent, never a failure.
  const govHidden = gov.error?.data?.code === "NOT_FOUND";
  const failed = (gov.isError && !govHidden) || rules.isError;
  if (failed)
    return (
      <div data-approvals-failed="">
        <ResourceRowError
          message={t("agent.approvals.failed")}
          onRetry={() => {
            if (gov.isError) void gov.refetch();
            if (rules.isError) void rules.refetch();
          }}
        />
      </div>
    );
  if ((!gov.isSuccess && !govHidden) || !rules.isSuccess)
    return (
      <div className="h-10 rounded-lg bg-foreground/[0.04] shimmer-pulse" />
    );

  const posture = gov.data
    ? postureExceptions(gov.data as AgentWritesRead)
    : [];
  const spaceName = (id: string | null) =>
    (spaces.data ?? []).find((s) => s.id === id)?.name ?? null;
  const rows = [
    ...posture.map((p) => ({
      key: p.key,
      primary: p.spaceName ?? t("agent.exceptions.everywhere"),
      secondary: t("agent.exceptions.writes"),
      mode: p.mode,
      href: home,
    })),
    ...own.map((r) => ({
      key: r.id,
      primary: approvalTitle(r, { toolName }),
      // Everywhere is the default: only a space is said.
      secondary:
        r.scopeKind === "workspace"
          ? (spaceName(r.workspaceId) ?? t("agent.exceptions.aSpace"))
          : null,
      mode: approvalMode(r.verdict),
      href: `${home}&focus=${encodeURIComponent(r.id)}`,
    })),
  ];
  if (rows.length === 0)
    return (
      <p data-agent-approvals="" className="text-[12.5px] text-foreground/65">
        {t("agent.approvals.none")}
      </p>
    );
  return (
    <div
      data-agent-approvals=""
      className="-mx-2 divide-y divide-foreground/[0.05]"
    >
      {rows.slice(0, FIRST_ROWS).map((row) => (
        <div key={row.key} data-row-id={row.key} data-row-href={row.href}>
          <ResourceRow
            primary={row.primary}
            secondary={row.secondary ?? undefined}
            status={verdict(row.mode)}
            onSelect={open(row.href)}
            wrap
          />
        </div>
      ))}
      {rows.length > FIRST_ROWS ? (
        <p className="px-3 py-2 text-[12px] text-foreground/65">
          {t("agent.exceptions.more", { n: rows.length - FIRST_ROWS })}
        </p>
      ) : null}
    </div>
  );
}
