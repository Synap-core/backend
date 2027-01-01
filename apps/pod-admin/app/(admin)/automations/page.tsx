"use client";

/**
 * Automations — what runs on its own, and whether it worked (at `/rules`
 * until "Rule" took its own meaning, founder 19 Nov 2026; old links redirect).
 *
 * Rows are `automations.listPage` (user-floored, D1a) followed to its end so
 * the filter counts are true over every rule, joined on `flowId` with the
 * `runs.groups` automation rows for health (latest run, failures this week),
 * AND the rules the pod applies itself (`skills.listReactionRules`, decision
 * D8: one list): its built-in rules and the roll-ups a relation declares. Those
 * read as rule rows (`reaction-rule-rows.ts`): the same filters and pill, their
 * recent outcomes as their runs, and one act, Pause or Turn on
 * (`skills.setReactionRule`, the governed rule door). Their row opens
 * `/automations/<rule id>`, which draws what it does and its history. The first page
 * draws at once; the counts say "…" until both reads are drained, and a pill
 * waits for its health rather than guessing. Each row is identity + one line +
 * one act (`rule-rows.ts` decides which), drawn by the shared
 * `ResponsiveTable`; the row opens `/automations/[id]`. An automation of a
 * space also has a ⋯ menu with "Move to a space…" (`_lib/move-to-space.tsx`,
 * the one move door). Authoring is not on this page.
 *
 * Receivers: `?filter=` (active · failing · never-ran · paused · drafts) and
 * `?focus=<automationId>` — Home's "rule never ran" links send both.
 */

import { addToast, Button } from "@heroui/react";
import type { ReactNode } from "react";
import { Cog, Workflow, Zap } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { ruleWhenWords } from "@synap-core/types/automations";
import {
  resolveActionLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import {
  navHref,
  objectHrefFor,
  type NavAudience,
} from "../../../lib/console-nav";
import { useConsoleRole } from "../components/side-nav-role";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { formatRelative } from "../../../lib/format";
import { filterBySearch } from "../components/list-search";
import { ListSearch, useDebouncedQuery } from "../components/list-search-box";
import { useT } from "../../../lib/i18n/locale-provider";
import { automationsT } from "./_lib/copy";
import { CATALOGS as AUTOMATION_CATALOGS } from "../../_lib/object/automation/copy";
import {
  startDisplayName,
  startMark,
  type StartsProcess,
} from "../../_lib/object/automation/start-name";
import { objectPage } from "../../_lib/object/content/markdown-model";
import { en, fr } from "../components/copy";
import { ConfirmModal } from "../components/confirm-modal";
import { StatusPill, type StatusKind } from "../components/status-pill";
import { PageFallback, PageHeader, PageShell } from "../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { ResponsiveTable } from "../components/responsive-table";
import { SectionCard } from "../components/section-card";
import { useFocusRow } from "../components/use-focus-row";
import { FilterChip, FilterRow } from "../components/filter-chip";
import { statusOption } from "../components/filter-options";
import {
  neverRanCallout,
  RULE_FILTERS,
  ruleCounts,
  ruleFilterOf,
  ruleMatches,
  rulePill,
  ruleInProcessScope,
  ruleRowAction,
  runResultMessage,
  runsPhrase,
  type RuleFacts,
  type RuleHealth,
  type RuleRowAction,
} from "./_lib/rule-rows";
import { useDrainPages } from "../../../lib/use-drain-pages";
import {
  reactionActivityPhrase,
  reactionPauseConsequence,
  reactionRuleAction,
  reactionRuleFacts,
  reactionRuleHealth,
  reactionRuleOrigin,
  ruleOriginLabel,
  type ReactionRuleWire,
} from "./_lib/reaction-rule-rows";
import {
  AutomationRowMenu,
  MoveToSpaceSheet,
  type MovingAutomation,
} from "./_lib/move-to-space";
import { personError } from "../../_lib/person-error";
import { FindInMarketplace } from "../marketplace/_lib/marketplace-link";
import { getQueryKey } from "@trpc/react-query";

const CATALOGS = { en, fr };

/** `?process=` values: only the automations that belong to no process. */
type ProcessFilter = "outside";

const TITLE = "Automations";
const DESCRIPTION = "What runs on its own, and whether it worked.";
/** 20 pages × 100 rows: past this the counts say they are partial. */
const MAX_PAGES = 20;
/** Rows drawn before "Show N more". */
const FIRST_ROWS = 25;

export default function AutomationsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <RulesInner />
    </Suspense>
  );
}

type PendingAct = {
  kind: NonNullable<RuleRowAction>;
  id: string;
  name: string;
  /** A rule the pod applies (paused through the rule door, not an automation). */
  pod?: true;
};

function RulesInner() {
  const searchParams = useSearchParams();
  const filter = ruleFilterOf(searchParams.get("filter"));
  // `?process=outside`: only the automations that belong to no process
  // (Processes' door). Membership is the pod's (`playbooks.processes`
  // `automationsOutsideProcess`), never re-derived here.
  const processFilter: ProcessFilter | null =
    searchParams.get("process") === "outside" ? "outside" : null;
  const t = useT(CATALOGS);
  const ta = automationsT();
  // A start's name and mark: one copy message per locale (start-name.ts).
  const ts = useT(AUTOMATION_CATALOGS);
  const nameOf = (r: RuleRow) => startDisplayName(ts, r, r.startsProcess);
  const search = useDebouncedQuery();
  const utils = trpc.useUtils();

  const rules = trpc.automations.listPage.useInfiniteQuery(
    { limit: 100 },
    {
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      staleTime: 30_000,
    }
  );
  const groups = trpc.runs.groups.useInfiniteQuery(
    { flowType: "automation", limit: 100 },
    {
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      staleTime: 30_000,
    }
  );
  // The rules the pod applies itself (built-in, declared on a relation).
  const podRules = trpc.skills.listReactionRules.useQuery(undefined, {
    staleTime: 30_000,
  });
  // Names for space ids; a failed read leaves the column saying "A space".
  // Every space for a pod admin, the member's own for a member (Lane M).
  const role = useConsoleRole();
  const isAdmin = role === "admin";
  const adminSpaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
    enabled: isAdmin,
  });
  const memberSpaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    enabled: !isAdmin,
  });
  const spaces = isAdmin ? adminSpaces : memberSpaces;
  const index = trpc.playbooks.processes.useQuery(
    {},
    { staleTime: 30_000, enabled: processFilter !== null }
  );
  const outsideIds = useMemo(() => {
    const list = index.data?.automationsOutsideProcess;
    return list ? new Set(list.map((a) => a.id)) : null;
  }, [index.data]);
  // The filter is on and its read failed, or answered "could not read".
  const outsideFailed =
    processFilter !== null &&
    (index.isError || (index.isSuccess && outsideIds === null));
  const ruleDrain = useDrainPages(rules, MAX_PAGES);
  const groupDrain = useDrainPages(groups, MAX_PAGES);

  useEffect(() => {
    if (rules.isError) redirectToLoginIfUnauthorized(rules.error);
  }, [rules.isError, rules.error]);
  const isAuthRedirecting = rules.error?.data?.code === "UNAUTHORIZED";

  const podById = useMemo(
    () =>
      new Map(
        ((podRules.data ?? []) as unknown as ReactionRuleWire[]).map((r) => [
          r.id,
          r,
        ])
      ),
    [podRules.data]
  );
  const all = useMemo(
    // The person's own automations in the list's own order, then the pod's
    // (built in, declared on a link): one order, each row marked with where
    // it comes from, never a block pinned above theirs.
    (): RuleRow[] => [
      ...(rules.data?.pages ?? [])
        .flatMap((p) => p.automations)
        .filter((r) => r.status !== "archived"),
      ...[...podById.values()].map((r) => ({
        ...reactionRuleFacts(r),
        triggerConfig: null,
      })),
    ],
    [rules.data, podById]
  );
  const healthById = useMemo(() => {
    const map = new Map<string, RuleHealth>();
    for (const g of (groups.data?.pages ?? []).flatMap((p) => p.groups)) {
      map.set(g.flowId, g);
    }
    for (const r of podById.values()) map.set(r.id, reactionRuleHealth(r));
    return map;
  }, [groups.data, podById]);
  const healthOf = (id: string) => healthById.get(id);
  const spaceName = useMemo(() => {
    const byId = new Map((spaces.data ?? []).map((s) => [s.id, s.name]));
    return (id: string | null) =>
      id ? (byId.get(id) ?? "A space") : "All spaces";
  }, [spaces.data]);

  // The pod's automations load beside the person's: the list draws once, in
  // its final order, never with rows popping in under a Pause button.
  const loading = rules.isLoading || podRules.isLoading || isAuthRedirecting;
  // Counts and pills wait for health too: "Failing" read before the groups
  // land would undercount and then jump.
  const healthReady = !groups.isLoading && !groupDrain.draining;
  const counting = ruleDrain.draining || !healthReady;
  // The Process filter narrows first, so the Show chip's counts are over the
  // same set the list draws (Processes' footer counts the active ones).
  const scoped = all.filter((r) =>
    ruleInProcessScope(r.id, processFilter, outsideIds)
  );
  const counts = ruleCounts(scoped, healthOf);
  const visible = filterBySearch(
    scoped.filter((r) => ruleMatches(filter, r, healthOf(r.id))),
    search.query,
    (r) => [nameOf(r), r.name, spaceName(r.workspaceId)]
  );
  const focusId = useFocusRow({ ready: !loading });
  const [expanded, setExpanded] = useState(false);
  // A focused row past the fold must still be drawn for the highlight to land.
  const focusIndex = focusId ? visible.findIndex((r) => r.id === focusId) : -1;
  const shown =
    expanded || focusIndex >= FIRST_ROWS
      ? visible
      : visible.slice(0, FIRST_ROWS);
  const callout = filter === "never-ran" ? null : neverRanCallout(all);

  const [pending, setPending] = useState<PendingAct | null>(null);
  const [moving, setMoving] = useState<MovingAutomation | null>(null);
  const [actError, setActError] = useState<string | null>(null);
  const refresh = async () => {
    await Promise.all([
      utils.automations.invalidate(),
      utils.runs.groups.invalidate(),
      utils.skills.listReactionRules.invalidate(),
    ]);
  };
  const pause = trpc.automations.pause.useMutation();
  const setPodRule = trpc.skills.setReactionRule.useMutation();
  const trigger = trpc.automations.trigger.useMutation();
  const activate = trpc.automations.activate.useMutation();

  async function confirmPending() {
    if (!pending) return;
    setActError(null);
    try {
      if (pending.pod) {
        const on = pending.kind === "turn_on";
        const result = await setPodRule.mutateAsync({ id: pending.id, on });
        addToast({
          title:
            result.status === "proposed"
              ? `Sent “${pending.name}” for review`
              : on
                ? `${resolveActionLabel("turn_on", "past")} “${pending.name}”`
                : `Paused “${pending.name}”`,
          color: "default",
        });
      } else if (pending.kind === "pause") {
        await pause.mutateAsync({ id: pending.id });
        addToast({ title: `Paused “${pending.name}”`, color: "default" });
      } else if (pending.kind === "turn_on") {
        const result = await activate.mutateAsync({ id: pending.id });
        addToast({
          // An agent's key proposes instead of switching it on: said so.
          title:
            result.status === "proposed"
              ? `Sent “${pending.name}” for review`
              : `${resolveActionLabel("turn_on", "past")} “${pending.name}”`,
          color: "default",
        });
      } else {
        const result = await trigger.mutateAsync({ id: pending.id });
        addToast({
          title: runResultMessage(pending.name, result),
          color: "default",
        });
      }
    } catch (err) {
      // The pod's refusal, as it said it — writes to a rule pass only for its
      // creator or a space admin, and guessing that client-side would hide a
      // button the owner may in fact be allowed to press.
      setActError(personError(err, "That didn’t work."));
      return;
    }
    setPending(null);
    // The write is done: a failed refresh is a notice, never a "failed".
    try {
      await refresh();
    } catch {
      addToast({ title: ta("list.staleList"), color: "default" });
    }
  }

  /** One rule's cells, shared by the table and the stacked row. */
  function rowOf(rule: RuleRow): RuleRowView {
    const health = healthOf(rule.id);
    const pod = podById.get(rule.id);
    // A rule the pod applies itself is the pod's: only a pod admin switches
    // it (Lane M). A member's own automations keep their acts, re-checked on
    // the loaded row by the pod.
    const act = pod
      ? isAdmin
        ? reactionRuleAction(pod)
        : null
      : ruleRowAction(rule, health);
    // A space's own automation moves; a pod rule or a pod-wide one does not.
    const homeId = pod ? null : rule.workspaceId;
    const menu = homeId ? (
      <AutomationRowMenu
        name={rule.name}
        onMove={() =>
          setMoving({ id: rule.id, name: rule.name, workspaceId: homeId })
        }
      />
    ) : null;
    return {
      when: pod
        ? pod.when
        : ruleWhenWords(
            rule.triggerType,
            rule.triggerConfig as Record<string, unknown> | null
          ).text,
      runs: pod ? reactionActivityPhrase(pod) : null,
      origin:
        ruleOriginLabel(pod ? reactionRuleOrigin(pod) : "yours") +
        (pod?.alwaysOnWhy ? " · always on" : ""),
      space: spaceName(rule.workspaceId),
      lastRun: formatRelative(rule.lastRunAt, { empty: "never" }),
      pill: healthReady ? rulePill(rule, health) : undefined,
      action:
        act || menu ? (
          <div className="flex items-center justify-end gap-1">
            {act && (
              <RuleActButton
                act={act}
                onPress={() => {
                  setActError(null);
                  setPending({
                    kind: act,
                    id: rule.id,
                    name: rule.name,
                    ...(pod ? { pod: true as const } : {}),
                  });
                }}
              />
            )}
            {menu}
          </div>
        ) : undefined,
    };
  }

  const views = new Map(shown.map((rule) => [rule.id, rowOf(rule)]));
  const view = (rule: RuleRow) => views.get(rule.id)!;

  return (
    <PageShell>
      <PageHeader
        title={TITLE}
        description={DESCRIPTION}
        actions={
          <FindInMarketplace
            kind="automation"
            label={ta("list.find")}
            reads={() => [getQueryKey(trpc.automations.listPage)]}
          />
        }
      />

      <FilterRow
        filters={
          <>
            <FilterChip
              label={ta("filter.show")}
              allLabel={null}
              param="filter"
              defaultValue="active"
              value={filter}
              options={RULE_FILTERS.map((f) =>
                statusOption(f.key, {
                  label: f.label,
                  count:
                    loading ||
                    rules.isError ||
                    outsideFailed ||
                    (processFilter !== null && index.isLoading)
                      ? null
                      : counting
                        ? "…"
                        : counts[f.key],
                })
              )}
            />
            <FilterChip<ProcessFilter>
              label={resolveObjectNoun("playbook")}
              allLabel={t("rules.anyProcess")}
              param="process"
              value={processFilter}
              options={[
                {
                  id: "outside",
                  label: t("rules.outside"),
                  icon: Workflow,
                },
              ]}
            />
          </>
        }
        search={
          <ListSearch
            value={search.input}
            onChange={search.setInput}
            label={t("listSearch.rules")}
            className=""
          />
        }
      />

      {callout && !loading && !ruleDrain.draining && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-foreground/[0.04] px-3 py-2.5 ring-1 ring-inset ring-foreground/10">
          <p className="min-w-0 flex-1 type-meta leading-relaxed text-foreground/80">
            {callout}
          </p>
          <Button
            as={Link}
            href={navHref("automations", { filter: "never-ran" })}
            size="sm"
            variant="flat"
            radius="md"
          >
            {ta("callout.review")}
          </Button>
        </div>
      )}

      <SectionCard
        title={RULE_FILTERS.find((f) => f.key === filter)!.label}
        hint={
          loading || rules.isError
            ? undefined
            : counting
              ? "Counting…"
              : `${counts.active} active · ${counts.failing} failing${
                  ruleDrain.capped
                    ? " · counts cover the first 2,000 automations"
                    : ""
                }`
        }
      >
        {loading ||
        (visible.length === 0 && counting) ||
        (processFilter !== null && index.isLoading) ? (
          <ResourceRowSkeleton count={4} />
        ) : rules.isError ? (
          <ResourceRowError
            message={ta("loadFailed")}
            onRetry={() => void rules.refetch()}
          />
        ) : outsideFailed ? (
          <ResourceRowError
            message={t("rules.outsideFailed")}
            onRetry={() => void index.refetch()}
          />
        ) : visible.length === 0 ? (
          <>
            <ResourceRowEmpty
              message={
                search.query
                  ? t("listSearch.none", { query: search.query })
                  : emptyMessage(filter, all.length)
              }
            />
          </>
        ) : (
          <>
            {search.query && (ruleDrain.draining || ruleDrain.capped) && (
              <p className="mb-2 type-meta text-foreground/65">
                {t("listSearch.partial.rules", { n: all.length })}
              </p>
            )}
            <ResponsiveTable
              ariaLabel="Automations"
              rows={shown}
              rowKey={(rule) => rule.id}
              rowId={(rule) => rule.id}
              href={(rule) => ruleHref(role, rule)}
              name={{
                header: "Name",
                width: "minmax(0,2fr)",
                label: (rule) => nameOf(rule),
                sub: (rule) => {
                  const mark = startMark(ts, rule.startsProcess);
                  const markHref = mark
                    ? objectPage("playbook", mark.processId)
                    : null;
                  return (
                    <span className="type-meta text-foreground/65">
                      {view(rule).origin}
                      {mark && !markHref && (
                        <>
                          {" · "}
                          {mark.label}
                        </>
                      )}
                      {mark && markHref && (
                        <>
                          {" · "}
                          <Link
                            href={markHref}
                            data-starts-process=""
                            onClick={(e) => e.stopPropagation()}
                            className="font-medium text-primary underline-offset-4 hover:underline"
                          >
                            {mark.label}
                          </Link>
                        </>
                      )}
                    </span>
                  );
                },
              }}
              columns={[
                {
                  header: "Trigger",
                  width: "minmax(0,2fr)",
                  cell: (rule) => view(rule).when,
                },
                {
                  header: "Space",
                  width: "minmax(0,1fr)",
                  cell: (rule) => view(rule).space,
                },
                {
                  header: "Last run",
                  width: "minmax(0,0.9fr)",
                  cell: (rule) => view(rule).lastRun,
                },
                {
                  header: "Runs / fails",
                  width: "minmax(0,0.9fr)",
                  cell: (rule) =>
                    view(rule).runs ?? (
                      <span className="tabular">
                        {rule.runCount.toLocaleString("en-US")} /{" "}
                        {rule.failureCount.toLocaleString("en-US")}
                      </span>
                    ),
                },
                {
                  header: "Status",
                  width: "minmax(0,1.2fr)",
                  className: "min-w-0",
                  cell: (rule) => <RulePill pill={view(rule).pill} />,
                },
              ]}
              action={{
                width: "9rem",
                cell: (rule) => view(rule).action,
              }}
              phone={(rule) => {
                const row = view(rule);
                return {
                  Icon: podById.has(rule.id) ? Cog : Zap,
                  secondary: [
                    row.origin,
                    startMark(ts, rule.startsProcess)?.label,
                    row.when,
                    row.space,
                    `Last run ${row.lastRun}`,
                    row.runs ?? runsPhrase(rule),
                  ]
                    .filter(Boolean)
                    .join(" · "),
                  status: row.pill,
                };
              }}
            />
            {shown.length < visible.length && (
              <div className="px-1 pt-3">
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  onPress={() => setExpanded(true)}
                >
                  {ta("showMore", { n: visible.length - shown.length })}
                </Button>
              </div>
            )}
          </>
        )}
        {podRules.isError && !loading && (
          <div className="px-1 pt-3">
            <ResourceRowError
              compact
              message={ta("podRulesFailed")}
              onRetry={() => void podRules.refetch()}
            />
          </div>
        )}
        {groups.isError && !loading && (
          <div className="px-1 pt-3">
            <ResourceRowError
              compact
              message={ta("healthFailed")}
              onRetry={() => void groups.refetch()}
            />
          </div>
        )}
        {groupDrain.capped && (
          <p className="px-1 pt-3 type-meta text-foreground/65">
            {ta("healthCapped")}
          </p>
        )}
      </SectionCard>

      <ConfirmModal
        isOpen={pending !== null}
        onClose={() => {
          setPending(null);
          setActError(null);
        }}
        onConfirm={() => void confirmPending()}
        title={
          pending?.kind === "run"
            ? `Run “${pending.name}” now?`
            : pending?.kind === "turn_on"
              ? `${resolveActionLabel("turn_on")} “${pending.name}”?`
              : `Pause “${pending?.name ?? ""}”?`
        }
        consequence={
          pending?.kind === "run" ? (
            <>{ta("confirm.run.body")}</>
          ) : pending?.pod && pending.kind === "turn_on" ? (
            <>{ta("confirm.podTurnOn.body")}</>
          ) : pending?.pod && podById.get(pending.id) ? (
            <>{reactionPauseConsequence(podById.get(pending.id)!)}</>
          ) : pending?.kind === "turn_on" ? (
            <>{ta("confirm.turnOn.body")}</>
          ) : (
            <>{ta("confirm.pause.body")}</>
          )
        }
        confirmLabel={
          pending?.kind === "run"
            ? "Run now"
            : pending?.kind === "turn_on"
              ? resolveActionLabel("turn_on")
              : "Pause automation"
        }
        confirmColor="warning"
        isPending={
          pause.isPending ||
          trigger.isPending ||
          activate.isPending ||
          setPodRule.isPending
        }
      >
        {actError && <p className="type-meta text-status-down">{actError}</p>}
      </ConfirmModal>
      <MoveToSpaceSheet
        moving={moving}
        spaces={spaces.data ?? []}
        spacesFailed={spaces.isError}
        onRetrySpaces={() => void spaces.refetch()}
        onClose={() => setMoving(null)}
        onMoved={refresh}
      />
    </PageShell>
  );
}

type RuleRow = RuleFacts & {
  workspaceId: string | null;
  triggerConfig: unknown;
  /** The process it starts (`automations.listPage`); absent on pod rules. */
  startsProcess?: StartsProcess | null;
};

interface RuleRowView {
  when: string;
  /** Where it comes from: Built in, Declared on a link, Yours. */
  origin: string;
  /** A pod rule's "2 applied lately", in place of runs / fails. */
  runs: string | null;
  space: string;
  lastRun: string;
  /** Absent until the rule's run health is read. */
  pill: { kind: StatusKind; label: string } | undefined;
  action: ReactNode;
}

function RuleActButton({
  act,
  onPress,
}: {
  act: NonNullable<RuleRowAction>;
  onPress: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="flat"
      radius="md"
      className="min-h-9"
      onPress={onPress}
    >
      {act === "pause"
        ? "Pause"
        : act === "turn_on"
          ? resolveActionLabel("turn_on")
          : "Run now"}
    </Button>
  );
}

/** A rule's pill, or a placeholder while its run health is read. */
function RulePill({ pill }: { pill: RuleRowView["pill"] }) {
  const t = automationsT();
  return pill ? (
    <StatusPill kind={pill.kind} label={pill.label} />
  ) : (
    <span
      aria-label={t("reading")}
      className="inline-block h-4 w-16 rounded bg-foreground/[0.07] shimmer-pulse"
    />
  );
}

/** An automation's page: the console's for an admin, `/open` for a member. */
const ruleHref = (role: NavAudience, rule: { id: string }) =>
  objectHrefFor(
    role,
    `/automations/${encodeURIComponent(rule.id)}`,
    "automation",
    rule.id
  );

function emptyMessage(
  filter: ReturnType<typeof ruleFilterOf>,
  total: number
): string {
  if (total === 0) {
    return "No automations yet. An automation runs by itself: “when this happens, do that”.";
  }
  switch (filter) {
    case "active":
      return "No automation is switched on.";
    case "failing":
      return "Nothing is failing. Every live automation’s runs this week went through.";
    case "never-ran":
      return "Every automation has run at least once.";
    case "paused":
      return "No paused rules.";
    case "drafts":
      return "No drafts.";
  }
}
