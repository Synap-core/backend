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
 * Rows: every skill the reader can see (`useAllSkills`, the read Tools uses)
 * that `isRuleSkill` calls a rule, with where it is pushed and its one mark
 * when it has one (Ended, Off, Draft; the date it stops in its second line). A rule that
 * came with an automation (the rule loop, `skills.listRules`' `activates`
 * edge) links to it as its own object, in Engine. Each row opens the rule's
 * own page (`/knowhow/rules/<id>`; a member's, the `/open/skill/<id>`
 * receiver). Receivers: `?where=` and `?focus=<skill id>`.
 */

import { Button } from "@heroui/react";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo } from "react";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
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
import { ResourceRowError } from "../../components/resource-row";
import { useFocusRow } from "../../components/use-focus-row";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { knowhowHref, whereOptions } from "../../../_lib/knowhow/knowhow-model";
import {
  KnowhowEmpty,
  RuleLine,
  useWhereLabel,
} from "../../../_lib/knowhow/knowhow-parts";
import { KnowhowNewButton } from "../_lib/new-menu";
import { en, fr } from "./_lib/copy";
import {
  approvedByIdOf,
  automationsByRule,
  ruleMatchesSearch,
  ruleScopeKey,
  ruleSkillIsOff,
  rulesOf,
  type RuleSourceLike,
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
  const role = useConsoleRole();
  const params = useSearchParams();
  const where = params.get("where");
  const search = useDebouncedQuery();

  const skills = useAllSkills({ includeExpired: true });
  // Which rules came with an automation: the `activates` edge, read by the pod.
  const lineage = trpc.skills.listRules.useQuery(
    { limit: 100 },
    { staleTime: 30_000, retry: false }
  );
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });

  useEffect(() => {
    if (skills.error) redirectToLoginIfUnauthorized(skills.error);
  }, [skills.error]);

  const rows = useMemo(
    () => rulesOf((skills.skills ?? []) as readonly RuleSourceLike[]),
    [skills.skills]
  );
  const approvedById = useMemo(
    () => approvedByIdOf((skills.skills ?? []) as readonly RuleSourceLike[]),
    [skills.skills]
  );
  const automations = useMemo(
    () => automationsByRule(lineage.data?.rules ?? []),
    [lineage.data]
  );
  const label = useWhereLabel(spaces.data);

  const shown = rows.filter(
    (r) =>
      (!where || ruleScopeKey(r) === where) &&
      ruleMatchesSearch(r, search.query)
  );
  useFocusRow({ ready: !skills.isLoading });

  // A fresh pod: one invitation, no search or filter over nothing.
  const none = !skills.isLoading && !skills.isError && rows.length === 0;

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
      {skills.isError ? (
        <ResourceRowError message={t("list.failed")} onRetry={skills.refetch} />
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
                  options={whereOptions(
                    rows.map((r) => ({ where: ruleScopeKey(r) })),
                    label
                  )}
                />
              }
            />
          )}

          <ListCard
            title={t("list.title")}
            count={skills.isLoading ? null : shown.length}
            loading={skills.isLoading}
            isError={false}
            onRetry={skills.refetch}
            errorMessage={t("list.failed")}
            rowCount={shown.length}
            emptyMessage={
              none ? (
                <KnowhowEmpty
                  title={t("list.emptyTitle")}
                  hint={t("list.empty")}
                  action={
                    role === "admin" ? (
                      <KnowhowNewButton only="rule" />
                    ) : undefined
                  }
                />
              ) : search.query ? (
                t("list.none", { query: search.query })
              ) : (
                t("list.noneHere")
              )
            }
            skeletonRows={4}
            footer={
              <>
                {skills.capped && (
                  <p className="px-1 pt-3 text-[12px] text-foreground/65">
                    {t("list.partial", { count: skills.shown })}
                  </p>
                )}
                {/* The rows still draw; only their automation doors are unknown. */}
                {lineage.isError && !skills.isLoading && (
                  <ResourceRowError
                    message={t("automation.failed")}
                    onRetry={() => void lineage.refetch()}
                  />
                )}
              </>
            }
          >
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {shown.map((rule) => (
                <RuleLine
                  key={rule.id}
                  rule={rule}
                  where={label(ruleScopeKey(rule))}
                  href={knowhowHref(role, "rule", rule.id)}
                  skillOff={ruleSkillIsOff(rule, approvedById)}
                  renewable={role === "admin"}
                  actions={
                    automations.has(rule.id) ? (
                      <AutomationDoor ids={automations.get(rule.id) ?? []} />
                    ) : undefined
                  }
                />
              ))}
            </div>
          </ListCard>
        </>
      )}
    </PageShell>
  );
}

/** The automation a rule came with: its own object, its own page (Engine). */
function AutomationDoor({ ids }: { ids: readonly string[] }) {
  const t = useT(CATALOGS);
  const first = ids[0];
  if (!first) return null;
  return (
    <Button
      as={Link}
      href={
        ids.length === 1
          ? `${navHref("automations")}/${encodeURIComponent(first)}`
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
