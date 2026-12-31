"use client";

/**
 * Know-how — the section's home (founder, 10–11 Dec 2026, variant A): what
 * the work is told, in three lanes left to right in delivery order: Skills
 * (loaded when they fit, or every turn), Rules (every turn), Exceptions
 * (enforced by the pod). The order is the explanation. On a phone they stack.
 * Above them, the personalities and whose default each is ("Who takes which",
 * the grid). "Needs a look" is in the header only when something does.
 *
 * Reads: `knowhow.overview` (`useKnowhowOverview`; `knowhowHomeOf` shapes it),
 * `workspaces.list` (space names), `personalities.list` and one
 * `personalities.usedBy` per personality (the faces). A failed overview is one
 * failed read where the lanes would be; personalities fail on their own.
 * An admin page (route-policy), so every door here is the admin's.
 */

import { Button } from "@heroui/react";
import { AlertTriangle, ChevronRight, Globe, UserRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { resolveActionRunModeLabel } from "@synap-core/types/vocabulary";
import { navHref } from "../../../lib/console-nav";
import {
  approvalMode,
  type ApprovalVerdict,
} from "../../../lib/governance-rules/approvals-model";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { HolderStack } from "../../_lib/access/holder-stack";
import { KNOWHOW_CATALOGS } from "../../_lib/knowhow/copy";
import { knowhowHomeOf } from "../../_lib/knowhow/home-model";
import {
  knowhowHref,
  livePersonalities,
  personalityHref,
  type Delivery,
  type SkillListRow,
} from "../../_lib/knowhow/knowhow-model";
import {
  DeliveryMeter,
  KnowhowEmpty,
  PersonalityIcon,
  ReachGapLine,
  roomMark,
  SKIP_WORD,
  SkillLine,
  useWhereLabel,
} from "../../_lib/knowhow/knowhow-parts";
import { useKnowhowOverview } from "../../_lib/knowhow/use-knowhow-overview";
import { kindIcon } from "../../_lib/object/kind-icon";
import { ListCard } from "../components/list-page";
import { PageHeader, PageShell } from "../components/page-header";
import { ResourceRow, ResourceRowError } from "../components/resource-row";
import { VerdictIcon } from "../components/verdict-mark";
import { KnowhowNewButton } from "./_lib/new-menu";

const SpaceIcon = kindIcon("workspace");
/** The Exceptions lane's rows, the strongest first, as Exceptions lists them. */
const VERDICT_ORDER: readonly ApprovalVerdict[] = ["deny", "propose", "auto"];

export default function KnowhowHomePage() {
  const t = useT(KNOWHOW_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const overview = useKnowhowOverview();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const where = useWhereLabel(spaces.data);
  const home = useMemo(
    () => (overview.data ? knowhowHomeOf(overview.data, where) : null),
    [overview.data, where]
  );
  const exceptions = overview.data?.exceptions.total ?? null;
  const loading = overview.isLoading;

  const showAll = (href: string, n: number, words?: string) => (
    <div className="px-1 pt-3">
      <Button
        as={Link}
        href={href}
        size="sm"
        variant="light"
        radius="md"
        className="text-primary"
      >
        {words ?? t("showAll", { n })}
      </Button>
    </div>
  );

  const skillLine = (row: SkillListRow) => (
    <SkillLine
      key={row.id}
      row={{
        id: row.id,
        name: row.name,
        // The group's line says it.
        delivery: null,
        when: row.delivery === "every-turn" ? null : row.when,
      }}
      href={knowhowHref("admin", "skill", row.id)}
      status={
        row.skipped
          ? { kind: "stale", label: t(SKIP_WORD[row.skipped]) }
          : undefined
      }
    />
  );

  /** The Skills lane's groups, in the Skills page's order; Off is its count. */
  const skillGroups: Array<
    [Delivery, { count: number; shown: SkillListRow[] }]
  > = home
    ? [
        ["every-turn", home.skills.everyTurn],
        ["when-it-fits", home.skills.whenItFits],
        ["off", { count: home.skills.off, shown: [] }],
      ]
    : [];

  return (
    <PageShell>
      <PageHeader
        title={t("title")}
        actions={
          <>
            {home?.needsLook && (
              <Button
                as={Link}
                href={navHref("rules")}
                size="sm"
                radius="md"
                variant="flat"
                className="bg-status-stale/[0.08] text-status-stale ring-1 ring-inset ring-status-stale/30"
                startContent={<AlertTriangle className="h-4 w-4" aria-hidden />}
              >
                {t("look.title")} · {home.needsLook.count}
              </Button>
            )}
            <KnowhowNewButton />
          </>
        }
      />

      <div className="flex flex-col gap-4">
        <PersonalitiesStrip />

        {overview.isError ? (
          <ResourceRowError
            message={t("home.failed")}
            onRetry={() => void overview.refetch()}
          />
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,5fr)_minmax(0,4fr)]">
            <ListCard
              title={t("section.skills")}
              count={home?.skills.total ?? null}
              loading={loading}
              isError={false}
              errorMessage={t("skills.failed")}
              rowCount={home?.skills.total ?? 0}
              emptyMessage={
                <KnowhowEmpty
                  title={t("skills.empty")}
                  hint={t("skills.empty.hint")}
                />
              }
              skeletonRows={3}
              footer={
                home && home.skills.total > 0
                  ? showAll(navHref("skills"), home.skills.total)
                  : undefined
              }
            >
              <div className="flex flex-col gap-3">
                {skillGroups.map(
                  ([delivery, group]) =>
                    group.count > 0 && (
                      <div key={delivery}>
                        <p className="flex items-center gap-1.5 type-meta text-foreground/65">
                          {delivery === "off" ? (
                            <Link
                              href={navHref("skills", {
                                focus: home?.skills.offFirstId,
                              })}
                              className="inline-flex min-h-9 items-center gap-1.5 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                            >
                              <DeliveryMeter delivery={delivery} withWord />
                              <span>· {group.count}</span>
                              <ChevronRight
                                className="h-3.5 w-3.5"
                                aria-hidden
                              />
                            </Link>
                          ) : (
                            <>
                              <DeliveryMeter delivery={delivery} withWord />
                              <span>· {group.count}</span>
                            </>
                          )}
                        </p>
                        <div className="-mx-2 divide-y divide-foreground/[0.05]">
                          {group.shown.map(skillLine)}
                        </div>
                      </div>
                    )
                )}
              </div>
            </ListCard>

            <ListCard
              title={t("section.rules")}
              count={home?.rules.total ?? null}
              loading={loading}
              isError={false}
              errorMessage={t("rules.failed")}
              rowCount={home?.rules.total ?? 0}
              emptyMessage={
                <KnowhowEmpty
                  title={t("rules.empty")}
                  hint={t("rules.empty.hint")}
                />
              }
              skeletonRows={3}
              above={
                <p className="pb-1 type-meta text-foreground/65">
                  <DeliveryMeter delivery="every-turn" withWord />
                </p>
              }
              footer={
                home && home.rules.total > 0
                  ? showAll(navHref("rules"), home.rules.total)
                  : undefined
              }
            >
              <div className="-mx-2 divide-y divide-foreground/[0.05]">
                {home?.rules.groups.map((g) => (
                  <ResourceRow
                    key={g.where}
                    Icon={
                      g.where === "pod"
                        ? Globe
                        : g.where === "user"
                          ? UserRound
                          : SpaceIcon
                    }
                    primary={where(g.where)}
                    secondary={t("personality.marks.rules", { n: g.count })}
                    onSelect={() =>
                      router.push(navHref("rules", { where: g.where }))
                    }
                    actions={roomMark(g.room)}
                    wrap
                  />
                ))}
              </div>
            </ListCard>

            <ListCard
              title={t("rule.exceptionDoor")}
              count={exceptions}
              loading={loading}
              isError={false}
              errorMessage={t("home.failed")}
              rowCount={exceptions ?? 0}
              emptyMessage={t("home.exceptions.empty")}
              skeletonRows={1}
              above={
                <p className="type-meta text-foreground/65">
                  <DeliveryMeter delivery="enforced" withWord />
                </p>
              }
              footer={
                exceptions !== null
                  ? showAll(
                      navHref("approvals"),
                      exceptions,
                      exceptions === 0 ? t("rule.exceptionDoor") : undefined
                    )
                  : undefined
              }
            >
              {/* Each verdict with an exception, a door to Exceptions filtered
                  to it, in that page's words. */}
              <div className="-mx-2 divide-y divide-foreground/[0.05]">
                {VERDICT_ORDER.map((verdict) => {
                  const n = overview.data?.exceptions.byVerdict[verdict] ?? 0;
                  if (n === 0) return null;
                  const mode = approvalMode(verdict);
                  return (
                    <ResourceRow
                      key={verdict}
                      leading={<VerdictIcon mode={mode} />}
                      primary={resolveActionRunModeLabel(mode, locale)}
                      marks={
                        <span className="type-meta tabular-nums text-foreground/65">
                          {n}
                        </span>
                      }
                      onSelect={() =>
                        router.push(navHref("approvals", { verdict }))
                      }
                    />
                  );
                })}
              </div>
            </ListCard>
          </div>
        )}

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
      </div>
    </PageShell>
  );
}

/**
 * The personalities, each with the faces of the agents it is the default of.
 * None yet: nothing (the header's New writes the first).
 */
function PersonalitiesStrip() {
  const t = useT(KNOWHOW_CATALOGS);
  const list = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const rows = livePersonalities(list.data?.personalities ?? []);
  const usage = trpc.useQueries((q) =>
    rows.map((p) =>
      q.personalities.usedBy(
        { slug: p.slug },
        { staleTime: 30_000, retry: false }
      )
    )
  );
  const failed = usage.filter((u) => u.isError);

  if (list.isLoading)
    return (
      <section
        aria-label={t("section.personalities")}
        aria-busy="true"
        className="flex flex-wrap items-center gap-2"
      >
        <h2 className="mr-1 type-caption font-medium text-foreground">
          {t("section.personalities")}
        </h2>
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            aria-hidden
            className="h-9 w-28 rounded-full bg-foreground/[0.07] shimmer-pulse"
          />
        ))}
      </section>
    );
  if (list.isError)
    return (
      <ResourceRowError
        message={t("personalities.failed")}
        onRetry={() => void list.refetch()}
      />
    );
  if (rows.length === 0) return null;

  return (
    <section
      aria-label={t("section.personalities")}
      className="flex flex-col gap-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-1 type-caption font-medium text-foreground">
          {t("section.personalities")}
        </h2>
        {rows.map((p, i) => {
          // Unread holders draw no face, never "nobody's".
          const holders = (usage[i]?.data?.agents ?? [])
            .filter((a) => a.isDefault)
            .map((a) => ({
              id: a.agentUserId,
              name: a.name?.trim() || t("personality.unnamedAgent"),
              kind: "agent" as const,
              ai: Boolean(a.synapAi),
            }));
          return (
            <Link
              key={p.id}
              href={personalityHref(p.slug)}
              className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-full bg-foreground/[0.04] px-3 type-caption text-foreground ring-1 ring-inset ring-foreground/10 hover:bg-foreground/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <PersonalityIcon
                className="h-4 w-4 shrink-0 text-foreground/50"
                aria-hidden
              />
              <span className="truncate">{p.name}</span>
              <HolderStack
                holders={holders}
                label={t("personality.defaultFor", {
                  names: holders.map((h) => h.name).join(", "),
                })}
              />
            </Link>
          );
        })}
        <Link
          href={navHref("personalities")}
          className="inline-flex items-center gap-0.5 rounded-sm px-1 type-caption text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {t("home.whoTakes")}
          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </Link>
      </div>
      {failed.length > 0 && (
        <ResourceRowError
          message={t("personality.usageFailed")}
          onRetry={() => failed.forEach((u) => void u.refetch())}
        />
      )}
    </section>
  );
}
