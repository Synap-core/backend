"use client";

/**
 * Know-how › Skills — every INSTRUCTION skill the reader can see (founder,
 * 10–11 Dec 2026), grouped by how the pod delivers it (`knowhow.overview`,
 * never worked out here): "Every turn", each row with its cause (a space or a
 * personality); "When it fits", each with its "when" line; and "Off", folded.
 * Rules are skills too and live under Rules.
 *
 * One filter row: search and ONE Where chip whose values are the scopes the
 * skills are in. A row is marked only for an exception: a skill the turns
 * leave out (too long, no room), or one with no "when". A row opens the
 * skill's page (`/knowhow/skills/<id>`; a member's, the `/open/skill/<id>`
 * receiver), where an off one is read and turned on. Receivers: `?where=`,
 * `?focus=<skill id>`.
 */

import { ChevronDown, ChevronRight, Globe } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState, type ReactNode } from "react";
import { objectHrefFor } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  FilterChip,
  ListCard,
  ListToolbar,
  PageHeader,
} from "../../components/list-page";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { useConsoleRole } from "../../components/side-nav-role";
import { useFocusRow } from "../../components/use-focus-row";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import {
  knowhowHref,
  matchesKnowhowSearch,
  skillGroupsOf,
  skillListRowsOf,
  whereOptions,
  type EveryTurnCauseLike,
  type SkillListRow,
} from "../../../_lib/knowhow/knowhow-model";
import {
  DeliveryMeter,
  KnowhowEmpty,
  ReachGapLine,
  SKIP_WORD,
  SkillLine,
  useWhereLabel,
} from "../../../_lib/knowhow/knowhow-parts";
import { useKnowhowOverview } from "../../../_lib/knowhow/use-knowhow-overview";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import { DoorChip } from "../../../_lib/object/door-chip";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { PersonalityChip } from "../../../_lib/object/views/agent-tabs";
import { KnowhowNewButton } from "../_lib/new-menu";
import { FindInMarketplace } from "../../marketplace/_lib/marketplace-link";
import { getQueryKey } from "@trpc/react-query";

const SpaceIcon = kindIcon("workspace");

/** A row's chips stay few (ui polish §4): the rest is a count. */
const CAUSES_SHOWN = 2;

export default function SkillsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <SkillsInner />
    </Suspense>
  );
}

function SkillsInner() {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const params = useSearchParams();
  const where = params.get("where");
  const focus = params.get("focus");
  const search = useDebouncedQuery();
  const [offOpen, setOffOpen] = useState<boolean | null>(null);

  const overview = useKnowhowOverview();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });

  const label = useWhereLabel(spaces.data);
  const rows = useMemo(
    () => skillListRowsOf(overview.data?.items ?? []),
    [overview.data]
  );
  const shown = rows.filter(
    (r) =>
      (!where || r.where === where) &&
      matchesKnowhowSearch(
        { ...r, description: [r.when, r.description].join("\n") },
        search.query
      )
  );
  const groups = skillGroupsOf(shown);
  // Folded until asked; a search or a `?focus=` landing on an off skill
  // opens it, and the person's own toggle wins.
  const offShown =
    offOpen ??
    (search.query.trim() !== "" || groups.off.some((r) => r.id === focus));
  useFocusRow({ ready: !overview.isLoading });

  // A fresh pod: one invitation, no search or filter over nothing.
  const none = !overview.isLoading && !overview.isError && rows.length === 0;

  const spaceHref = (id: string) => {
    const page = objectPage("workspace", id);
    return page && objectHrefFor(role, page, "workspace", id);
  };

  const cause = (c: EveryTurnCauseLike) =>
    c.kind === "personality" ? (
      <PersonalityChip key={c.slug} p={c} readOnly={role !== "admin"} />
    ) : c.kind === "space" ? (
      <DoorChip
        key={c.workspaceId}
        href={spaceHref(c.workspaceId)}
        Icon={SpaceIcon}
        label={label(c.workspaceId)}
      />
    ) : (
      <DoorChip key="pod" href={null} Icon={Globe} label={label("pod")} />
    );

  const line = (row: SkillListRow) => {
    const fits = row.delivery === "when-it-fits";
    const status = row.skipped
      ? {
          kind: "stale" as const,
          label: t(SKIP_WORD[row.skipped]),
        }
      : fits && row.noTrigger
        ? { kind: "stale" as const, label: t("skills.noWhen") }
        : undefined;
    return (
      <SkillLine
        key={row.id}
        row={{
          id: row.id,
          name: row.name,
          // The group's header says it; only Draft and Ended differ from it.
          delivery:
            row.delivery === "draft" || row.delivery === "ended"
              ? row.delivery
              : null,
          when: row.delivery === "every-turn" ? null : row.when,
        }}
        href={knowhowHref(role, "skill", row.id)}
        status={status}
        marks={
          row.causes.length > 0 ? (
            <span className="flex items-center gap-1">
              {row.causes.slice(0, CAUSES_SHOWN).map(cause)}
              {row.causes.length > CAUSES_SHOWN && (
                <span className="type-meta text-foreground/65">
                  +{row.causes.length - CAUSES_SHOWN}
                </span>
              )}
            </span>
          ) : undefined
        }
      />
    );
  };

  const list = (items: readonly SkillListRow[]) => (
    <div className="-mx-2 divide-y divide-foreground/[0.05]">
      {items.map(line)}
    </div>
  );

  /** The one card of a list with no group to draw: loading, or nothing. */
  const blank = (emptyMessage: ReactNode) => (
    <ListCard
      title=""
      loading={overview.isLoading}
      isError={false}
      errorMessage={t("skills.failed")}
      rowCount={0}
      emptyMessage={emptyMessage}
      skeletonRows={5}
    >
      {null}
    </ListCard>
  );

  const body = () => {
    if (none)
      // A member cannot write one here: EXPLAIN, with no action.
      return blank(
        <KnowhowEmpty
          title={t("skills.empty")}
          hint={
            role === "admin" ? t("skills.empty.hint") : t("skills.empty.member")
          }
          action={
            role === "admin" ? <KnowhowNewButton only="skill" /> : undefined
          }
        />
      );
    if (overview.isLoading || shown.length === 0)
      return blank(
        search.query
          ? t("skills.none", { query: search.query })
          : t("skills.noneHere")
      );
    return (
      <div className="flex flex-col gap-4">
        {groups.everyTurn.length > 0 && (
          <SectionCard
            title={t("reach.always")}
            titleMark={<DeliveryMeter delivery="every-turn" withWord />}
            count={groups.everyTurn.length}
          >
            {list(groups.everyTurn)}
          </SectionCard>
        )}
        {groups.whenItFits.length > 0 && (
          <SectionCard
            title={t("reach.fits")}
            titleMark={<DeliveryMeter delivery="when-it-fits" withWord />}
            count={groups.whenItFits.length}
          >
            {list(groups.whenItFits)}
          </SectionCard>
        )}
        {groups.off.length > 0 && (
          <SectionCard
            title={t("mark.off")}
            titleMark={
              <button
                type="button"
                aria-expanded={offShown}
                onClick={() => setOffOpen(!offShown)}
                className="inline-flex items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {offShown ? (
                  <ChevronDown aria-hidden className="h-4 w-4" />
                ) : (
                  <ChevronRight aria-hidden className="h-4 w-4" />
                )}
                <DeliveryMeter delivery="off" withWord />
              </button>
            }
            count={groups.off.length}
            collapsed={!offShown}
          >
            {list(groups.off)}
          </SectionCard>
        )}
      </div>
    );
  };

  return (
    <PageShell>
      <PageHeader
        title={t("section.skills")}
        description={t("skills.description")}
        actions={
          <>
            <FindInMarketplace
              kind="skill"
              label={t("skills.find")}
              reads={() => [getQueryKey(trpc.skills)]}
            />
            {!none && role === "admin" && <KnowhowNewButton only="skill" />}
          </>
        }
      />

      {/* A failed read: the shared failed-read line where the list would be
          (no search, filter or count over a list that did not load). */}
      {overview.isError ? (
        <ResourceRowError
          message={t("skills.failed")}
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
                  label={t("skills.search")}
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
        </>
      )}
    </PageShell>
  );
}
