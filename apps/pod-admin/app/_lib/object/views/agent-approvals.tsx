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
 * where a rule came from; a row opens its line on Exceptions. Its posture is
 * the agent's own default, so its home IS this page (lead, 14 Dec 2026): the
 * Everywhere row carries ONE quiet Change (owner or pod admin). An approval
 * keeps its way back in a ⋯ menu (W3's `approvalMenu`), never a filled
 * button. A read that failed says so with a retry, never "none".
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import { resolveActionRunModeLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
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
import {
  APPROVAL_HREFS,
  MODE_TONE,
  approvalMenu,
  type ApprovalMenuItem,
} from "../../../(admin)/approvals/_lib/approval-line";
import { useTakeBack } from "../../../(admin)/approvals/_lib/use-take-back";
import {
  en as approvalsEn,
  fr as approvalsFr,
} from "../../../(admin)/approvals/_lib/copy";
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

const APPROVALS_CATALOGS = { en: approvalsEn, fr: approvalsFr };

export function AgentApprovals({
  agentUserId,
  readOnly,
  onChangeWrites,
}: {
  agentUserId: string;
  /** A member's view: words only, no door into the console. */
  readOnly: boolean;
  /** Opens THE posture choice; absent = this viewer may not change it. */
  onChangeWrites?: () => void;
}) {
  const t = objectViewsT();
  const ta = useT(APPROVALS_CATALOGS);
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
  const titleOf = (row: GovernanceRuleRow) => approvalTitle(row, { toolName });
  const takeBack = useTakeBack<GovernanceRuleRow>(titleOf);
  const home = agentExceptionsHref(agentUserId);
  // Exceptions' own words for a row's menu.
  const menuWord = (i: ApprovalMenuItem) =>
    i.key === "takeBack"
      ? ta("takeBack.label")
      : i.key === "settings"
        ? ta("takeBack.settings")
        : i.key === "agent"
          ? ta("takeBack.agent")
          : i.key === "source"
            ? ta("takeBack.source")
            : ta("row.open");
  const menu = (row: GovernanceRuleRow, title: string): ReactNode => {
    const items = approvalMenu(row, APPROVAL_HREFS, true);
    if (items.length === 0) return undefined;
    return (
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            isIconOnly
            size="sm"
            variant="light"
            radius="md"
            aria-label={ta("row.menu", { what: title })}
            className="min-h-9 min-w-9"
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={ta("row.menu", { what: title })}
          onAction={(key) => {
            const item = items.find((i) => i.key === key);
            if (!item) return;
            if (item.key === "takeBack") takeBack.ask(row);
            else router.push(item.href);
          }}
        >
          {items.map((i) => (
            <DropdownItem
              key={i.key}
              color={i.key === "takeBack" ? "danger" : "default"}
            >
              {menuWord(i)}
            </DropdownItem>
          ))}
        </DropdownMenu>
      </Dropdown>
    );
  };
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
  const rows: Array<{
    key: string;
    primary: string;
    secondary: string | null;
    mode: keyof typeof MODE_TONE;
    href: string;
    actions?: ReactNode;
  }> = [
    ...posture.map((p) => ({
      key: p.key,
      primary: p.spaceName ?? t("agent.exceptions.everywhere"),
      secondary: t("agent.exceptions.writes"),
      mode: p.mode,
      href: home,
      // Its default's one Change: on the Everywhere row, quiet.
      actions:
        p.workspaceId === null && onChangeWrites ? (
          <Button
            size="sm"
            variant="light"
            radius="md"
            className="min-h-9"
            data-agent-writes-change=""
            onPress={onChangeWrites}
          >
            {t("agent.writes.changeShort")}
          </Button>
        ) : undefined,
    })),
    ...own.map((r) => {
      const title = titleOf(r);
      return {
        key: r.id,
        primary: title,
        // Everywhere is the default: only a space is said.
        secondary:
          r.scopeKind === "workspace"
            ? (spaceName(r.workspaceId) ?? t("agent.exceptions.aSpace"))
            : null,
        mode: approvalMode(r.verdict),
        href: `${home}&focus=${encodeURIComponent(r.id)}`,
        actions: readOnly ? undefined : menu(r, title),
      };
    }),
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
            actions={row.actions}
            wrap
          />
        </div>
      ))}
      {rows.length > FIRST_ROWS ? (
        <p className="px-3 py-2 text-[12px] text-foreground/65">
          {t("agent.exceptions.more", { n: rows.length - FIRST_ROWS })}
        </p>
      ) : null}
      {takeBack.modal}
    </div>
  );
}
