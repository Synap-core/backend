"use client";

/**
 * Know-how — the section's home (founder, 10–11 Dec 2026, variant A): what
 * the work is told, in three capped sections, each with "Show all N" to its
 * own page: Skills (the instruction skills), Rules, Personalities. One quiet
 * header link says where processes live (Engine); one New opens the picker
 * (skill or rule, `KnowhowNewButton`).
 *
 * Reads, each one pod admin already makes: every skill the reader can see
 * (`useAllSkills`, Tools' drained read: skills and rules come from it),
 * `workspaces.list` (space names and their declared skills), and
 * `personalities.list`. A failed read fails its own section, with Retry;
 * the others still draw.
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { PageHeader, PageShell } from "../components/page-header";
import { useConsoleRole } from "../components/side-nav-role";
import { useAllSkills } from "../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS } from "../../_lib/knowhow/copy";
import {
  capped,
  deliveryOfRow,
  knowhowHref,
  knowhowSkillsOf,
  livePersonalities,
  personalityHref,
  type KnowhowSkillSource,
} from "../../_lib/knowhow/knowhow-model";
import {
  HOME_CAP,
  KnowhowEmpty,
  KnowhowSection,
  PersonalityLine,
  RuleLine,
  SkillLine,
  useWhereLabel,
} from "../../_lib/knowhow/knowhow-parts";
import { KnowhowNewButton } from "./_lib/new-menu";
import {
  approvedByIdOf,
  rulesOf,
  ruleScopeKey,
  ruleSkillIsOff,
} from "../../_lib/knowhow/rules-model";

const READ = { staleTime: 30_000, retry: false } as const;

export default function KnowhowHomePage() {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const skills = useAllSkills({ includeExpired: true });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const personalities = trpc.personalities.list.useQuery(undefined, READ);
  const where = useWhereLabel(spaces.data);

  const rows = useMemo(
    () => (skills.skills ?? []) as readonly KnowhowSkillSource[],
    [skills.skills]
  );
  const skillRows = useMemo(
    () => capped(knowhowSkillsOf(rows, spaces.data ?? []), HOME_CAP),
    [rows, spaces.data]
  );
  const ruleRows = useMemo(() => capped(rulesOf(rows), HOME_CAP), [rows]);
  const approvedById = useMemo(() => approvedByIdOf(rows), [rows]);
  const people = useMemo(
    () =>
      capped(
        livePersonalities(personalities.data?.personalities ?? []),
        HOME_CAP - 1
      ),
    [personalities.data]
  );
  // Who holds each shown personality: its avatar stack (one read per row).
  const holders = trpc.useQueries((q) =>
    people.shown.map((p) =>
      q.personalities.usedBy(
        { slug: p.slug },
        { staleTime: 30_000, retry: false }
      )
    )
  );

  return (
    <PageShell>
      <PageHeader
        title={t("title")}
        description={
          <>
            {t("description")}{" "}
            <Link
              href={navHref("processes")}
              className="inline-flex items-center gap-0.5 rounded-sm text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {t("processes")}
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </>
        }
        actions={<KnowhowNewButton />}
      />

      <div className="flex flex-col gap-4">
        <KnowhowSection
          title={t("section.skills")}
          total={skillRows.total}
          partial={skills.capped}
          allHref={navHref("skills")}
          loading={skills.isLoading}
          isError={skills.isError}
          onRetry={skills.refetch}
          errorMessage={t("skills.failed")}
          empty={
            // The header's New is the one action (one primary per page).
            <KnowhowEmpty
              title={t("skills.empty")}
              hint={t("skills.empty.hint")}
            />
          }
          rowCount={skillRows.shown.length}
        >
          {skillRows.shown.map((row) => (
            <SkillLine
              key={row.id}
              row={{
                id: row.id,
                name: row.name,
                delivery: deliveryOfRow(row),
                when: row.reach.when,
              }}
              where={where(row.where)}
              href={knowhowHref(role, "skill", row.id)}
            />
          ))}
        </KnowhowSection>

        <KnowhowSection
          title={t("section.rules")}
          total={ruleRows.total}
          partial={skills.capped}
          allHref={navHref("rules")}
          loading={skills.isLoading}
          isError={skills.isError}
          onRetry={skills.refetch}
          errorMessage={t("rules.failed")}
          empty={
            <KnowhowEmpty
              title={t("rules.empty")}
              hint={t("rules.empty.hint")}
            />
          }
          rowCount={ruleRows.shown.length}
        >
          {ruleRows.shown.map((rule) => (
            <RuleLine
              key={rule.id}
              rule={rule}
              where={where(ruleScopeKey(rule))}
              href={knowhowHref(role, "rule", rule.id)}
              skillOff={ruleSkillIsOff(rule, approvedById)}
              renewable={role === "admin"}
            />
          ))}
        </KnowhowSection>

        {/* No personality yet: OMIT (the header's New writes the first). */}
        {!(personalities.isSuccess && people.total === 0) && (
          <KnowhowSection
            title={t("section.personalities")}
            total={personalities.data ? people.total : null}
            allHref={navHref("personalities")}
            loading={personalities.isLoading}
            isError={personalities.isError}
            onRetry={() => void personalities.refetch()}
            errorMessage={t("personalities.failed")}
            empty={t("personalities.empty")}
            rowCount={people.shown.length}
          >
            {people.shown.map((p, i) => (
              <PersonalityLine
                key={p.id}
                personality={p}
                href={personalityHref(p.slug)}
                holders={(holders[i]?.data?.agents ?? []).map((a) => ({
                  id: a.agentUserId,
                  name: a.name?.trim() || t("personality.unnamedAgent"),
                  kind: "agent" as const,
                  ai: Boolean(a.synapAi),
                }))}
              />
            ))}
          </KnowhowSection>
        )}
      </div>
    </PageShell>
  );
}
