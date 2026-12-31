"use client";

/**
 * Approvals — the ONE place pod admin edits who × what × where → runs on its
 * own / asks first / never (decision b387ca45 D5, founder 19 Nov 2026). Every
 * way of answering lands here: "Always approve…" / "Always reject…" and "Next
 * time, do it and tell me" on a request, a playbook pre-approval, a tool's run
 * mode, an agent's posture, a pod default, Widen in the grid. Each row says
 * where it came from (a door to it) and how it is taken back.
 *
 *   (list)        every active `governance_rules` row the reader can see
 *                 (`governanceRules.listAll`: pod rows and the reader's
 *                 spaces), newest first, narrowed by ONE filter row: agent,
 *                 tool, verdict, space (`approvals-model.ts`);
 *   ?view=grid    the agents × tools grid, read from the same rows (lane
 *                 W3, `tools-grid.tsx`): who × each tool those rows name,
 *                 narrowed by the same filter row; a row on the pod's own
 *                 actions names no tool, so it is counted there with a door
 *                 back to this list;
 *   ?view=work    the agent × work matrix (each space's processes; it was
 *                 Governance › Agents & work, `/governance/agents`
 *                 redirects here), `?agent=` narrowing it to one agent's row.
 *
 * Taking a row back is `governanceRules.revoke` (the pod re-checks who may,
 * `use-take-back.tsx`, the same on a tool's and an agent's page); a pod
 * default is changed by its switch and a posture row on its agent's page, so
 * a revoke here never fights the setting that wrote it. Receivers:
 * `?agent=`, `?tool=`, `?verdict=`, `?space=`, `?view=`, `?focus=<row id>`.
 *
 * Exceptions (founder, 10–11 Dec 2026): this list and its two tuning pages,
 * Limits (`/approvals/limits`) and Calibration (`/approvals/calibration`), are
 * its three tabs (`exceptions-frame.tsx`). The list groups its rows by mode,
 * Never · Asks first · Goes ahead, each heading drawn once (a row repeats no
 * mode chip); a row's way back sits in its menu. Rows saying the same who ·
 * where · from (one agent's posture over every action) fold into one line
 * that opens in place (`groupApprovals`). "Add exception" writes one
 * row through `governanceRules.create` (every agent or one, a tool,
 * everywhere or a space, and how), with the proof of presence.
 */

import { Button } from "@heroui/react";
import { Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import {
  humanizePrincipal,
  humanizeScope,
  type ActionRunMode,
} from "@synap-core/types/governance-rules";
import { resolveActionRunModeLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { navHref } from "../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { useReplaceParams } from "../../../lib/use-replace-params";
import {
  buildConnectionLabelLookup,
  type GovernanceRuleRow,
} from "../../../lib/governance-rules/rule-view-model";
import {
  APPROVAL_VERDICTS,
  POD_SPACE,
  approvalAgentKey,
  approvalMatches,
  approvalMode,
  approvalRowCount,
  approvalSpaceKey,
  approvalTitle,
  approvalToolName,
  filterValues,
  groupApprovals,
  toolNamesOf,
} from "../../../lib/governance-rules/approvals-model";
import {
  CAPABILITY_READ_OPTIONS,
  CATALOG_INPUT,
} from "../tools/_lib/tools-model";
import { matrixAgents } from "../../../lib/agent-matrix/matrix-view-model";
import {
  toolIndex,
  toolsGrid,
} from "../../../lib/governance-rules/tool-approvals-model";
import { FilterChip, ListCard, ListToolbar } from "../components/list-page";
import { PageFallback, PageShell } from "../components/page-header";
import { SegmentedChoice } from "../components/segmented-choice";
import { useFocusRow } from "../components/use-focus-row";
import { en, fr } from "./_lib/copy";
import { AddExceptionModal, ExceptionReason } from "./_lib/add-exception-modal";
import {
  ADD_PARAM,
  FROM_RULE_PARAM,
  addFromAddress,
} from "./_lib/add-exception-model";
import { VERDICT_STYLE, VerdictMark } from "../components/verdict-mark";
import {
  APPROVAL_HREFS,
  ApprovalGroupLine,
  ApprovalLine,
} from "./_lib/approval-line";
import { usePersonalAgentIds } from "../../_lib/access/personal-agents";
import { ExceptionsHeader } from "./_lib/exceptions-frame";
import { ApprovalsGrid } from "./_lib/matrix/matrix-view";
import { ToolsGridView } from "./_lib/tools-grid";
import { useTakeBack } from "./_lib/use-take-back";

const CATALOGS = { en, fr };
const BASE = navHref("approvals");
/**
 * Lines drawn before "Show N more" (lists are capped, ui-composition §4): a
 * folded group is one line.
 */
const FIRST_ROWS = 50;

type View = "list" | "grid" | "work";
const VIEWS: readonly View[] = ["list", "grid", "work"];
/** The list's groups, the strongest first: Never · Asks first · Goes ahead. */
const MODE_GROUPS: readonly ActionRunMode[] = ["never", "ask", "auto"];

export default function ApprovalsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ApprovalsInner />
    </Suspense>
  );
}

function ApprovalsInner() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  // Another page may open Add exception at once (`?add=1`), its space
  // preset and the rule it comes from as its reason (`addFromAddress`).
  const fromAddress = addFromAddress(params);
  const [adding, setAdding] = useState(fromAddress.open);
  const asked = params.get("view");
  const view: View = VIEWS.find((v) => v === asked) ?? "list";
  const filters = {
    agent: params.get("agent"),
    tool: params.get("tool"),
    verdict: params.get("verdict"),
    space: params.get("space"),
  };

  const rules = trpc.governanceRules.listAll.useQuery(undefined, {
    staleTime: 30_000,
    enabled: view !== "work",
  });
  // The work grid's agents, for the Agent chip when it is shown.
  const matrix = trpc.governanceRules.matrix.useQuery(
    { lens: "pod" },
    { staleTime: 30_000, enabled: view === "work" }
  );
  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  // The rule an exception is made from: its words as the reason, a door
  // back to it. Unknown or unreadable: no reason line, the form still opens.
  const fromRule = trpc.skills.getRule.useQuery(
    { id: fromAddress.fromRule ?? "" },
    { enabled: adding && !!fromAddress.fromRule, retry: false }
  );
  // Which agents are a person's own Synap AI (their rows' AI tile).
  const personal = usePersonalAgentIds();
  // Add exception's agents (read when it opens).
  const agents = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000, enabled: adding }
  );
  const all: GovernanceRuleRow[] = useMemo(
    () => rules.data?.rules ?? [],
    [rules.data]
  );
  // A connection rule names a registry row: its provider, never the uuid.
  const connections = trpc.connectors.allConnections.useQuery(undefined, {
    enabled: all.some((r) => r.targetKind === "connection"),
  });
  const connectionLabel = useMemo(
    () => buildConnectionLabelLookup(connections.data ?? []),
    [connections.data]
  );
  // A tool rule names an action by its stable id: its words come from the
  // catalog (the Tools list's read), else the vocabulary; never the raw id.
  const namesTools = all.some((r) => r.targetKind === "capability");
  const catalog = trpc.capabilities.catalog.useQuery(CATALOG_INPUT, {
    ...CAPABILITY_READ_OPTIONS,
    // Add exception picks one of the pod's tools from the same read.
    enabled: namesTools || adding,
  });
  // A row made from a grant names one of a tool's member tool rows.
  const compositions = trpc.capabilities.compositions.useQuery(undefined, {
    ...CAPABILITY_READ_OPTIONS,
    enabled: namesTools,
  });
  const toolName = useMemo(
    () => toolNamesOf(catalog.data ?? [], compositions.data ?? []),
    [catalog.data, compositions.data]
  );

  useEffect(() => {
    if (rules.error) redirectToLoginIfUnauthorized(rules.error);
  }, [rules.error]);

  const spaceName = useMemo(() => {
    const byId = new Map((spaces.data ?? []).map((s) => [s.id, s.name]));
    return (id: string) => byId.get(id);
  }, [spaces.data]);
  const whereOf = (row: GovernanceRuleRow) =>
    approvalSpaceKey(row) === POD_SPACE
      ? t("space.pod")
      : humanizeScope(row, spaceName(row.workspaceId ?? ""));

  // Pattern → the tool it belongs to: the Tool filter and the grid's columns
  // are tools, each holding the rows on the whole tool and on its actions.
  const index = useMemo(
    () => toolIndex(catalog.data ?? [], compositions.data ?? []),
    [catalog.data, compositions.data]
  );
  const toolKeyOf = useMemo(
    () => (row: { targetKind: string; targetPattern: string }) =>
      row.targetKind === "capability"
        ? (index.get(row.targetPattern)?.id ?? row.targetPattern)
        : null,
    [index]
  );
  const shown = useMemo(
    () =>
      all.filter((r) =>
        approvalMatches(
          r,
          {
            agent: filters.agent,
            tool: filters.tool,
            verdict: filters.verdict,
            space: filters.space,
          },
          toolKeyOf
        )
      ),
    [
      all,
      filters.agent,
      filters.tool,
      filters.verdict,
      filters.space,
      toolKeyOf,
    ]
  );
  const items = useMemo(() => groupApprovals(shown, APPROVAL_HREFS), [shown]);
  const [expanded, setExpanded] = useState(false);
  // The groups the reader flipped open (or shut, when focus opened one).
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const toggle = (key: string) =>
    setOpenGroups((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const focusId = useFocusRow({ ready: !rules.isLoading });
  const holdsFocus = (rows: readonly GovernanceRuleRow[]) =>
    !!focusId && rows.some((r) => r.id === focusId);
  const focusIndex = focusId
    ? items.findIndex((i) => holdsFocus(i.kind === "row" ? [i.row] : i.rows))
    : -1;
  const drawn =
    expanded || focusIndex >= FIRST_ROWS ? items : items.slice(0, FIRST_ROWS);
  const hidden = shown.length - approvalRowCount(drawn);

  // Each chip's values come from the rows (or the grid's agents).
  const agentOptions =
    view === "work"
      ? matrix.data
        ? matrixAgents(matrix.data).map(({ agent }) => ({
            id: agent.agentUserId,
            label: agent.name,
          }))
        : []
      : filterValues(all, approvalAgentKey).map((v) => ({
          id: v.id,
          label: humanizePrincipal(v.sample),
          count: v.count,
        }));
  const toolOptions = filterValues(all, toolKeyOf).map((v) => ({
    id: v.id,
    label: index.get(v.id)?.name ?? approvalToolName(v.id, toolName),
    count: v.count,
  }));
  const verdictOptions = APPROVAL_VERDICTS.map((v) => {
    const mode = approvalMode(v);
    return {
      id: v,
      label: resolveActionRunModeLabel(mode, locale),
      count: all.filter((r) => r.verdict === v).length,
      icon: VERDICT_STYLE[mode].icon,
      tone: VERDICT_STYLE[mode].kind,
    };
  });
  const spaceOptions = filterValues(all, approvalSpaceKey).map((v) => ({
    id: v.id,
    label:
      v.id === POD_SPACE
        ? t("space.pod")
        : (spaceName(v.id) ?? t("space.unknown")),
    count: v.count,
  }));

  const titleOf = (row: GovernanceRuleRow) =>
    approvalTitle(row, { connectionLabel, toolName });
  const takeBack = useTakeBack<GovernanceRuleRow>(titleOf);
  const isAi = (row: GovernanceRuleRow) =>
    !!row.agentUserId && personal.has(row.agentUserId);
  const approvalLine = (row: GovernanceRuleRow) => (
    <ApprovalLine
      key={row.id}
      row={row}
      title={titleOf(row)}
      where={whereOf(row)}
      onTakeBack={() => takeBack.ask(row)}
      grouped
      ai={isAi(row)}
    />
  );

  // The agents × tools grid: the filtered rows, each tool grouped through
  // the catalog (a failed catalog read is a failure, never fewer columns).
  const gridReady =
    !namesTools || (catalog.isSuccess && compositions.isSuccess);
  const grid = useMemo(
    () => (view === "grid" && gridReady ? toolsGrid(shown, index) : null),
    [view, gridReady, shown, index]
  );
  // The List with the same filters: where the rows naming no tool are.
  const listHere = useMemo(() => {
    const next = new URLSearchParams(params.toString());
    next.delete("view");
    const query = next.toString();
    return query ? `${BASE}?${query}` : BASE;
  }, [params]);
  const gridWaits = namesTools && (catalog.isLoading || compositions.isLoading);
  const gridFailed = namesTools && (catalog.isError || compositions.isError);

  const viewSwitch = (
    <SegmentedChoice<View>
      ariaLabel={t("view.label")}
      options={[
        { key: "list", label: t("view.list") },
        { key: "grid", label: t("view.grid") },
        { key: "work", label: t("view.work") },
      ]}
      active={view}
      onSelect={(next) =>
        replaceParams((p) => {
          if (next === "list") p.delete("view");
          else p.set("view", next);
        })
      }
    />
  );

  return (
    <PageShell>
      <ExceptionsHeader tab="approvals" />

      <ListToolbar
        filters={
          <>
            <FilterChip
              label={t("filter.agent")}
              allLabel={t("filter.anyAgent")}
              param="agent"
              value={filters.agent}
              options={agentOptions}
            />
            {view !== "work" && (
              <>
                <FilterChip
                  label={t("filter.tool")}
                  allLabel={t("filter.anyTool")}
                  param="tool"
                  value={filters.tool}
                  options={toolOptions}
                />
                <FilterChip
                  label={t("filter.verdict")}
                  allLabel={t("filter.anyVerdict")}
                  param="verdict"
                  value={filters.verdict}
                  options={verdictOptions}
                />
                <FilterChip
                  label={t("filter.space")}
                  allLabel={t("filter.anySpace")}
                  param="space"
                  value={filters.space}
                  options={spaceOptions}
                />
              </>
            )}
          </>
        }
        tabs={viewSwitch}
        primary={
          <Button
            size="md"
            color="primary"
            radius="md"
            startContent={<Plus className="h-4 w-4" />}
            onPress={() => setAdding(true)}
          >
            {t("add.open")}
          </Button>
        }
      />

      {view === "work" ? (
        <ApprovalsGrid agentId={filters.agent} base={BASE} />
      ) : view === "grid" ? (
        <ListCard
          // The active view names it: the card draws no "By tool".
          title=""
          count={null}
          loading={rules.isLoading || gridWaits}
          isError={rules.isError || gridFailed}
          onRetry={() => {
            if (rules.isError) void rules.refetch();
            if (catalog.isError) void catalog.refetch();
            if (compositions.isError) void compositions.refetch();
          }}
          errorMessage={
            rules.isError ? t("list.failed") : t("toolsGrid.failed")
          }
          rowCount={grid ? Math.max(grid.principals.length, 1) : 1}
          emptyMessage={t("toolsGrid.empty")}
          skeletonRows={4}
        >
          {grid && (
            <ToolsGridView
              grid={grid}
              toolName={toolName}
              listHref={(agent) => `${BASE}?agent=${encodeURIComponent(agent)}`}
              listHere={listHere}
            />
          )}
        </ListCard>
      ) : (
        <ListCard
          // The page names the list: the card draws no "Every exception".
          title=""
          count={null}
          loading={rules.isLoading}
          isError={rules.isError}
          onRetry={() => void rules.refetch()}
          errorMessage={t("list.failed")}
          rowCount={shown.length}
          emptyMessage={
            all.length === 0 ? t("list.empty") : t("list.emptyFiltered")
          }
          skeletonRows={5}
          footer={
            hidden > 0 ? (
              <div className="px-1 pt-3">
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  onPress={() => setExpanded(true)}
                >
                  {t("list.more", { count: hidden })}
                </Button>
              </div>
            ) : undefined
          }
        >
          <div className="-mx-2 flex flex-col gap-4">
            {MODE_GROUPS.map((mode) => {
              const lines = drawn.filter(
                (i) => approvalMode(i.row.verdict) === mode
              );
              // OMIT: a mode with no row draws nothing (absence says zero).
              if (lines.length === 0) return null;
              const of = shown.filter(
                (r) => approvalMode(r.verdict) === mode
              ).length;
              return (
                <section
                  key={mode}
                  aria-label={resolveActionRunModeLabel(mode, locale)}
                  className="flex flex-col"
                >
                  <h3 className="flex items-center gap-2 px-2 pb-1">
                    <VerdictMark mode={mode} />
                    <span className="type-meta tabular-nums text-foreground/50">
                      {of}
                    </span>
                  </h3>
                  <div className="divide-y divide-foreground/[0.05]">
                    {lines.map((line) =>
                      line.kind === "row" ? (
                        approvalLine(line.row)
                      ) : (
                        <ApprovalGroupLine
                          key={line.key}
                          row={line.row}
                          count={line.rows.length}
                          where={whereOf(line.row)}
                          // `?focus=` on one of its rows opens it; a
                          // press flips it either way.
                          open={
                            openGroups.has(line.key) !== holdsFocus(line.rows)
                          }
                          onToggle={() => toggle(line.key)}
                          ai={isAi(line.row)}
                        >
                          {line.rows.map(approvalLine)}
                        </ApprovalGroupLine>
                      )
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </ListCard>
      )}

      {takeBack.modal}
      {adding ? (
        <AddExceptionModal
          agents={agents}
          tools={{
            data: (catalog.data ?? []).flatMap((c) =>
              c.id ? [{ id: c.id, name: c.name }] : []
            ),
            isError: catalog.isError,
            isLoading: catalog.isLoading,
            refetch: () => catalog.refetch(),
          }}
          spaces={spaces.data ?? []}
          initial={fromAddress.draft}
          reason={
            fromRule.data ? (
              <ExceptionReason
                words={fromRule.data.rule.name}
                href={navHref("rules", { focus: fromRule.data.rule.id })}
              />
            ) : null
          }
          onClose={() => {
            setAdding(false);
            // Closing forgets the ask: a reload does not reopen it.
            replaceParams((p) => {
              p.delete(ADD_PARAM);
              p.delete(FROM_RULE_PARAM);
            });
          }}
        />
      ) : null}
    </PageShell>
  );
}
