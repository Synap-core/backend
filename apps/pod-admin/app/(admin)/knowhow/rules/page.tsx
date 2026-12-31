"use client";

/**
 * Know-how › Rules — the guidelines (always / never) pushed into every piece
 * of work in their scope; the agent cannot skip one (founder, 19 Nov 2026,
 * document b387ca45 §9). Know-how an agent loads when needed is a skill
 * (Know-how › Skills); what runs by itself is an Automation
 * (`/automations`); what the pod itself stops is an Exception (Permissions).
 * At `/knowhow/rules` since 11 Dec 2026 (`/rules` redirects here; its old
 * `/rules/<id>` addresses still answer Automations' links).
 *
 * Rows: `knowhow.overview` (the one Know-how read, `useKnowhowOverview`),
 * grouped by where the rule applies: Everywhere, each space, Only me. Each
 * group's header carries how full its per-turn room is; each row its delivery
 * meter and, only for an exception, one mark. "Needs a look" is drawn above
 * them only when a rule needs the person, with one action each. A rule that
 * came with an automation (the rule loop, `skills.listRules`' `activates`
 * edge) links to it as its own object, in Engine. Each row opens the rule's
 * own page (`/knowhow/rules/<id>`; a member's, the `/open/skill/<id>`
 * receiver). Receivers: `?where=` and `?focus=<skill id>`.
 */

import { Button } from "@heroui/react";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo, type ReactNode } from "react";
import {
  resolveActionLabel,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import {
  navHref,
  objectHrefFor,
  type NavAudience,
} from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  FilterChip,
  ListCard,
  ListToolbar,
  PageHeader,
} from "../../components/list-page";
import { PageFallback, PageShell } from "../../components/page-header";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { useConsoleRole } from "../../components/side-nav-role";
import { ResourceRow, ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { useFocusRow } from "../../components/use-focus-row";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import {
  knowhowHref,
  leftOutSkillsOf,
  matchesKnowhowSearch,
  skillListRowsOf,
  turnOnHref,
  whereOptions,
  type SkillListRow,
} from "../../../_lib/knowhow/knowhow-model";
import {
  KnowhowEmpty,
  ReachGapLine,
  roomMark,
  RuleIcon,
  RuleLine,
  SKIP_WORD,
  SkillIcon,
  useWhereLabel,
} from "../../../_lib/knowhow/knowhow-parts";
import { RenewRuleButton } from "../../../_lib/knowhow/renew-rule";
import { useKnowhowOverview } from "../../../_lib/knowhow/use-knowhow-overview";
import { KnowhowNewButton } from "../_lib/new-menu";
import { en, fr } from "./_lib/copy";
import {
  automationsByRule,
  needsLookOf,
  roomOfWhere,
  ruleDaysLeft,
  ruleGroupsOf,
  ruleListRowsOf,
  type NeedsLookWhy,
  type RuleListRow,
} from "../../../_lib/knowhow/rules-model";

const CATALOGS = { en, fr };
const TITLE = resolveObjectNounPlural("rule");

export default function RulesPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <RulesInner />
    </Suspense>
  );
}

function RulesInner() {
  const t = useT(CATALOGS);
  const k = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const params = useSearchParams();
  const where = params.get("where");
  const search = useDebouncedQuery();

  const overview = useKnowhowOverview();
  // Which rules came with an automation: the `activates` edge, read by the pod.
  const lineage = trpc.skills.listRules.useQuery(
    { limit: 100 },
    { staleTime: 30_000, retry: false }
  );
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });

  const rows = useMemo(
    () => ruleListRowsOf(overview.data?.items ?? []),
    [overview.data]
  );
  const automations = useMemo(
    () => automationsByRule(lineage.data?.rules ?? []),
    [lineage.data]
  );
  const label = useWhereLabel(spaces.data);

  const shown = rows.filter(
    (r) =>
      (!where || r.where === where) && matchesKnowhowSearch(r, search.query)
  );
  const look = needsLookOf(shown);
  // A skill the turns leave out needs the person too: the home's count is
  // these two together.
  const leftOut = leftOutSkillsOf(
    skillListRowsOf(overview.data?.items ?? [])
  ).filter(
    (s) =>
      (!where || s.where === where) && matchesKnowhowSearch(s, search.query)
  );
  useFocusRow({ ready: !overview.isLoading });

  // A fresh pod: one invitation, no search or filter over nothing.
  const none = !overview.isLoading && !overview.isError && rows.length === 0;

  const line = (rule: RuleListRow) => (
    <RuleLine
      key={rule.id}
      rule={rule}
      where={null}
      href={knowhowHref(role, "rule", rule.id)}
      skillOff={rule.skillOff}
      skipped={rule.skipped}
      delivery={rule.skipped ? null : rule.delivery}
      renewable={role === "admin"}
      actions={
        automations.has(rule.id) ? (
          <AutomationDoor ids={automations.get(rule.id) ?? []} role={role} />
        ) : undefined
      }
    />
  );

  /** The one card of a list with no group to draw: loading, or nothing. */
  const blank = (emptyMessage: ReactNode) => (
    <ListCard
      title=""
      loading={overview.isLoading}
      isError={false}
      errorMessage={t("list.failed")}
      rowCount={0}
      emptyMessage={emptyMessage}
      skeletonRows={4}
    >
      {null}
    </ListCard>
  );

  const strip = look.length + leftOut.length > 0 && (
    <SectionCard title={k("look.title")} count={look.length + leftOut.length}>
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {look.map(({ row, why }) => (
          <LookRow
            key={row.id}
            row={row}
            why={why}
            role={role}
            where={label(row.where)}
          />
        ))}
        {leftOut.map((skill) => (
          <LeftOutRow
            key={skill.id}
            skill={skill}
            role={role}
            where={label(skill.where)}
          />
        ))}
      </div>
    </SectionCard>
  );

  const rest = () => {
    if (none)
      return blank(
        <KnowhowEmpty
          title={t("list.emptyTitle")}
          hint={t("list.empty")}
          action={
            role === "admin" ? <KnowhowNewButton only="rule" /> : undefined
          }
        />
      );
    if (overview.isLoading || shown.length === 0)
      return blank(
        search.query
          ? t("list.none", { query: search.query })
          : t("list.noneHere")
      );
    return ruleGroupsOf(shown, label).map((group) => (
      <SectionCard
        key={group.where}
        title={label(group.where)}
        count={group.rows.length}
        actions={roomMark(roomOfWhere(overview.data?.lenses, group.where))}
      >
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {group.rows.map(line)}
        </div>
      </SectionCard>
    ));
  };

  const body = () => (
    <div className="flex flex-col gap-4">
      {strip}
      {rest()}
    </div>
  );

  return (
    <PageShell>
      <PageHeader
        title={TITLE}
        description={
          <>
            {t("description")}
            {/* What the pod itself stops is an Exception (an admin page). */}
            {role === "admin" && (
              <>
                {" "}
                <Link
                  href={navHref("approvals")}
                  className="inline-flex items-center gap-0.5 rounded-sm text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  {t("exceptionDoor")}
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              </>
            )}
          </>
        }
        actions={
          none || role !== "admin" ? undefined : (
            <KnowhowNewButton only="rule" />
          )
        }
      />

      {/* A failed read: the shared failed-read line, Retry inside, where the
          list would be. No search or filter over a list that did not load,
          and no count ("0 rules" would be a lie). */}
      {overview.isError ? (
        <ResourceRowError
          message={t("list.failed")}
          onRetry={() => void overview.refetch()}
        />
      ) : (
        <>
          {!none && (
            <ListToolbar
              search={
                <ListSearch
                  value={search.input}
                  onChange={search.setInput}
                  label={t("search")}
                  className=""
                />
              }
              filters={
                <FilterChip
                  label={t("filter.where")}
                  allLabel={t("filter.anywhere")}
                  param="where"
                  value={where}
                  options={whereOptions(rows, label)}
                />
              }
            />
          )}

          {body()}

          <ReachGapLine
            unread={overview.data?.unreadAgents}
            capped={
              overview.data?.capped
                ? {
                    read: overview.data.agents.length,
                    total: overview.data.agentsTotal,
                  }
                : null
            }
          />
          {/* The rows still draw; only their automation doors are unknown. */}
          {lineage.isError && !overview.isLoading && (
            <ResourceRowError
              message={t("automation.failed")}
              onRetry={() => void lineage.refetch()}
            />
          )}
        </>
      )}
    </PageShell>
  );
}

/** One rule that needs the person: why, and the one action that answers it. */
function LookRow({
  row,
  why,
  role,
  where,
}: {
  row: RuleListRow;
  why: NeedsLookWhy;
  role: NavAudience;
  where: string;
}) {
  const t = useT(CATALOGS);
  const k = useT(KNOWHOW_CATALOGS);
  const word =
    why === "ended"
      ? k("mark.ended")
      : why === "ending"
        ? k("mark.endsIn", { n: ruleDaysLeft(row) ?? 1 })
        : why === "skill-off"
          ? k("mark.skillOff")
          : why === "skipped" && row.skipped
            ? k(SKIP_WORD[row.skipped])
            : t("look.automation");
  const door = (href: string, words: string) => (
    <Button as={Link} href={href} size="sm" variant="flat" radius="md">
      {words}
    </Button>
  );
  const action =
    (why === "ended" || why === "ending") && role === "admin" ? (
      <RenewRuleButton ruleId={row.id} workspaceId={row.workspaceId} />
    ) : why === "skill-off" && role === "admin" && row.factSkillId ? (
      door(turnOnHref(role, row.factSkillId), k("readAndTurnOn"))
    ) : (
      door(
        knowhowHref(role, "rule", row.id),
        resolveActionLabel("open", "imperative")
      )
    );
  return (
    <ResourceRow
      Icon={RuleIcon}
      primary={row.name}
      secondary={where}
      status={{ kind: why === "automation" ? "down" : "stale", label: word }}
      actions={action}
      wrap
    />
  );
}

/** A skill the turns leave out: why, and the door to its page. */
function LeftOutRow({
  skill,
  role,
  where,
}: {
  skill: SkillListRow;
  role: NavAudience;
  where: string;
}) {
  const k = useT(KNOWHOW_CATALOGS);
  return (
    <ResourceRow
      Icon={SkillIcon}
      primary={skill.name}
      secondary={where}
      status={
        skill.skipped
          ? { kind: "stale", label: k(SKIP_WORD[skill.skipped]) }
          : undefined
      }
      actions={
        <Button
          as={Link}
          href={knowhowHref(role, "skill", skill.id)}
          size="sm"
          variant="flat"
          radius="md"
        >
          {resolveActionLabel("open", "imperative")}
        </Button>
      }
      wrap
    />
  );
}

/** The automation a rule came with: its own object, its own page (Engine). */
function AutomationDoor({
  ids,
  role,
}: {
  ids: readonly string[];
  role: NavAudience;
}) {
  const t = useT(CATALOGS);
  const first = ids[0];
  if (!first) return null;
  return (
    <Button
      as={Link}
      href={
        ids.length === 1
          ? objectHrefFor(
              role,
              `${navHref("automations")}/${encodeURIComponent(first)}`,
              "automation",
              first
            )
          : navHref("automations", { focus: first })
      }
      size="sm"
      variant="light"
      radius="md"
      className="min-h-9"
    >
      {ids.length === 1
        ? t("automation.one")
        : t("automation.many", { count: ids.length })}
    </Button>
  );
}
