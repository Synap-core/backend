"use client";

/**
 * The projects Home: the Home of someone who OPERATES PROJECTS (founder, 9 Dec
 * 2026, decision 22027855, mockup "Home D2"). This screen renders ONE
 * person's set of projects so they can open anything, see where each project
 * stands and what needs them. Running the pod itself is the Status and
 * Safety pages'.
 *
 * Top to bottom, in the one main region:
 *   1. the pill          — the pod's search, typed here (`home-pill.tsx`);
 *   2. Projects          — ONE row that scrolls sideways, the projects that
 *                          need the person first; `projects.adminList` (a
 *                          member never draws this page: `home/page.tsx`)
 *                          and ONE `signals.countByProject` for the cards
 *                          the row draws (`PROJECT_COUNT_WINDOW`);
 *   3. Needs you         — the first requests, Review's own read
 *                          (`signals.list`, lens needs-you) and rows
 *                          (`reviewRows`), each a door into Requests;
 *      Agents at work    — `agentUsers.roster` (duty, where, live) and
 *                          `lifecycle.moving` (what each is on);
 *   4. one stuck line    — the stuck-work health checks (`diagnose.global`),
 *                          a door to the Status page where each is listed.
 *
 * What each section shows is decided in `projects-home-model.ts`. Every
 * section owns its reads and says its own failure with Retry: one failed
 * read never blanks another section, and is never drawn as "none".
 *
 * Pillar health is on the cards from the list read itself (`rootHealth` of
 * `projects.adminList`): a row never asks once per card.
 */

import { Button } from "@heroui/react";
import { Bot, ChevronRight, FolderKanban, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatRelative } from "@synap-core/types/value-format";

import {
  agentHref,
  navHref,
  navSection,
  objectHrefFor,
  type NavAudience,
} from "../../../lib/console-nav";
import { DIAGNOSE_QUERY_OPTIONS } from "../../../lib/diagnose-query";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { NEEDS_YOU_POLL_MS } from "../../(admin)/components/attention-live";
import { PlaceCard } from "../../(admin)/components/place-card";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { StatusDot } from "../../(admin)/components/status-pill";
import type { DiagnoseSection } from "../../(admin)/home/_lib/needs-you";
import {
  goalProgress,
  pillarsMark,
  type PillarsMark,
  type ProjectCardLike,
} from "../../(admin)/projects/_lib/projects-grid-model";
import {
  reviewRows,
  rowOpenHref,
  type ProposalFacts,
} from "../../(admin)/review/_lib/review-rows";
import { kindIcon, kindLabel } from "../object/kind-icon";
import { IdentityMark } from "../identity-mark/identity-mark";
import { identityColor } from "../identity-mark/identity-mark-model";
import { PROJECTS_HOME_CATALOGS } from "./copy";
import { HomePill } from "./home-pill";
import {
  agentsAtWork,
  HOME_REQUESTS_CAP,
  POD_HEALTH_ANCHOR,
  projectRow,
  rowCandidates,
  sectionRead,
  stuckLine,
  type AgentRow,
  type ProjectRowCard,
} from "./projects-home-model";

const NO_FACTS: ReadonlyMap<string, ProposalFacts> = new Map();

const BOX =
  "rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10";
const DOOR =
  "rounded-md text-[12.5px] text-foreground/80 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export function ProjectsHome() {
  return (
    <div className="flex flex-col gap-8">
      <HomePill />
      <ProjectsSection />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <NeedsYouSection />
        <AgentsSection />
      </div>
      <StuckWorkLine />
    </div>
  );
}

/** A section's heading row: its name, a quiet fact, and its one door. */
function SectionHead({
  title,
  fact,
  door,
}: {
  title: string;
  fact?: ReactNode;
  door?: { href: string; label: string };
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="flex min-w-0 items-baseline gap-2 text-[14px] font-medium tracking-tight text-foreground">
        <span className="truncate">{title}</span>
        {fact !== undefined && fact !== null && (
          <span className="shrink-0 text-[13px] font-normal tabular-nums text-foreground/55">
            {fact}
          </span>
        )}
      </h2>
      {door && (
        <Link href={door.href} prefetch={false} className={`shrink-0 ${DOOR}`}>
          {door.label}
        </Link>
      )}
    </div>
  );
}

// ─── 2. Projects ────────────────────────────────────────────────────────────

function ProjectsSection() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const role: NavAudience = useConsoleRole();
  // The Projects page's own read (same input, same freshness: one cache).
  const query = trpc.projects.adminList.useQuery(undefined, {
    staleTime: 30_000,
  });
  const projects = (query.data ?? []) as readonly ProjectCardLike[];
  // ONE count read for the projects the row chooses among, never one per card.
  const ids = rowCandidates(projects).map((p) => p.id);
  const counts = trpc.signals.countByProject.useQuery(
    { projectIds: ids },
    { staleTime: 30_000, enabled: ids.length > 0 }
  );
  const row = projectRow(
    projects,
    counts.data ?? (counts.isError ? "failed" : undefined)
  );
  const read = sectionRead(query);

  return (
    <section className="flex flex-col gap-3">
      <SectionHead
        title={t("projects.title")}
        fact={read === "ready" && row.total > 0 ? row.total : undefined}
        door={
          read === "ready" && row.total > 0
            ? {
                href: navHref("projects"),
                label: t("projects.showAll", { n: row.total }),
              }
            : undefined
        }
      />
      {read === "loading" ? (
        <div className={BOX}>
          <ResourceRowSkeleton count={2} />
        </div>
      ) : read === "failed" ? (
        <div className={BOX}>
          <ResourceRowError
            message={t("projects.failed")}
            onRetry={() => void query.refetch()}
          />
        </div>
      ) : row.cards.length === 0 ? (
        <NoProjectYet />
      ) : (
        <>
          {/* The row itself takes focus, so the arrow keys scroll it. */}
          <ul
            tabIndex={0}
            aria-label={t("projects.row")}
            className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pb-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {row.cards.map((card) => (
              <li
                key={card.project.id}
                // Equal cards: the one column may shrink to the fixed width
                // (an `auto` column grows to a long name and its needs-you
                // mark, and the card then covers the next one).
                className="grid w-[300px] shrink-0 snap-start grid-cols-[minmax(0,1fr)]"
              >
                <ProjectRowCardView card={card} role={role} />
              </li>
            ))}
          </ul>
          {row.needsFailed && (
            <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-status-down">
              {t("projects.needsFailed")}
              <Button
                size="sm"
                variant="flat"
                radius="md"
                onPress={() => void counts.refetch()}
              >
                {t("retry")}
              </Button>
            </p>
          )}
        </>
      )}
    </section>
  );
}

function ProjectRowCardView({
  card,
  role,
}: {
  card: ProjectRowCard;
  role: NavAudience;
}) {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const { project: p, needs } = card;
  const progress = goalProgress(p);
  return (
    <PlaceCard
      rowId={p.id}
      href={objectHrefFor(
        role,
        `${navHref("projects")}/${encodeURIComponent(p.id)}`,
        "project",
        p.id
      )}
      mark={
        <IdentityMark
          place={{
            id: p.id,
            name: p.name,
            colorSlot: p.colorSlot,
            icon: p.icon,
          }}
        />
      }
      title={p.name}
      pill={
        needs.state === "counted" && needs.count > 0
          ? needs.floor
            ? t("projects.needsFloor", { n: needs.count })
            : t("projects.needs", { n: needs.count })
          : undefined
      }
      description={
        <>
          <span className="line-clamp-1">
            {p.mainGoal
              ? t("projects.goal", { name: p.mainGoal.name })
              : t("projects.noGoal")}
          </span>
          <PillarsLine mark={pillarsMark(p.rootHealth)} />
        </>
      }
      progress={
        progress
          ? {
              value: progress.value,
              color: identityColor({ id: p.id, colorSlot: p.colorSlot }),
              label: t("projects.goalsClosed", {
                closed: progress.closed,
                total: progress.total,
              }),
            }
          : undefined
      }
      links={[]}
    />
  );
}

/** How many dots a card draws; the count is always said in words. */
const PILLAR_DOTS = 6;

/** "2 of 3 pillars moving": one dot per pillar, filled when it moves. */
function PillarsLine({ mark }: { mark: PillarsMark }) {
  const t = useT(PROJECTS_HOME_CATALOGS);
  if (mark.state === "omit") return null;
  if (mark.state === "failed") {
    return <span className="block">{t("projects.pillarsFailed")}</span>;
  }
  return (
    <span className="flex items-center gap-1.5">
      {mark.total <= PILLAR_DOTS && (
        <span className="flex items-center gap-0.5" aria-hidden>
          {Array.from({ length: mark.total }, (_, i) => (
            <span
              key={i}
              className={
                i < mark.moving
                  ? "h-1.5 w-1.5 rounded-full bg-foreground/70"
                  : "h-1.5 w-1.5 rounded-full ring-1 ring-inset ring-foreground/40"
              }
            />
          ))}
        </span>
      )}
      {t("projects.pillars", {
        moving: mark.moving,
        n: mark.total,
      })}
    </span>
  );
}

/** No project: the row becomes ONE invitation, which says what a project is. */
function NoProjectYet() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-foreground/15 px-6 py-10 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-foreground/[0.06] text-foreground/70">
        <FolderKanban size={18} aria-hidden />
      </span>
      <h3 className="text-[15px] font-medium tracking-tight text-foreground">
        {t("projects.none.title")}
      </h3>
      <p className="max-w-md text-[12.5px] leading-relaxed text-foreground/65">
        {t("projects.none.body")}
      </p>
      <Link href={navHref("projects")} prefetch={false} className={DOOR}>
        {t("projects.none.door")}
      </Link>
    </div>
  );
}

// ─── 3a. Needs you ──────────────────────────────────────────────────────────

function NeedsYouSection() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const locale = useConsoleLocale();
  // Review's population and order, the first rows only.
  const signals = trpc.signals.list.useQuery(
    { lens: "needs-you", limit: HOME_REQUESTS_CAP },
    // Live through `useAttentionLive`; the poll is the fallback.
    { staleTime: 15_000, refetchInterval: NEEDS_YOU_POLL_MS }
  );
  const read = sectionRead(signals);
  const rows = reviewRows(signals.data?.signals ?? [], NO_FACTS).slice(
    0,
    HOME_REQUESTS_CAP
  );

  return (
    <section className="flex flex-col gap-3">
      <SectionHead
        title={t("needs.title")}
        door={{ href: navHref("review"), label: t("needs.showAll") }}
      />
      <div className={BOX}>
        {read === "loading" ? (
          <ResourceRowSkeleton count={HOME_REQUESTS_CAP} />
        ) : read === "failed" ? (
          <ResourceRowError
            message={t("needs.failed")}
            onRetry={() => void signals.refetch()}
          />
        ) : rows.length === 0 ? (
          <p className="px-4 py-6 text-[12.5px] text-foreground/65">
            {t("needs.none")}
          </p>
        ) : (
          <ul className="divide-y divide-foreground/[0.05]">
            {rows.map((row) => {
              const Icon = kindIcon(row.nounKind);
              return (
                <li key={row.key}>
                  {/* Review's door (`rowOpenHref`): a request opens on its
                    object, the change drawn there; its kind is the row's
                    mark, as in Review (review 0d30741a). */}
                  <Link
                    href={rowOpenHref(row)}
                    prefetch={false}
                    className="flex min-h-14 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
                  >
                    <span
                      data-row-kind={row.nounKind}
                      role="img"
                      aria-label={kindLabel(row.nounKind)}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-content3 text-foreground/70"
                    >
                      <Icon aria-hidden className="h-3.5 w-3.5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[13px] font-medium text-foreground">
                        {row.title}
                      </span>
                      {(row.where || row.who) && (
                        <span className="truncate text-[12px] text-foreground/65">
                          {row.where && row.who
                            ? t("needs.where", {
                                where: row.where,
                                who: row.who,
                              })
                            : (row.where ?? row.who)}
                        </span>
                      )}
                    </span>
                    {row.occurredAt && (
                      <span className="shrink-0 text-[12px] tabular-nums text-foreground/65">
                        {formatRelative(row.occurredAt, Date.now(), { locale })}
                      </span>
                    )}
                    <ChevronRight
                      className="h-3.5 w-3.5 shrink-0 text-foreground/45"
                      aria-hidden
                    />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

// ─── 3b. Agents at work ─────────────────────────────────────────────────────

function AgentsSection() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const roster = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
  });
  // What each is on. A failed read leaves the rows without it, and says so.
  const moving = trpc.lifecycle.moving.useQuery(
    { limit: 50 },
    { staleTime: 30_000 }
  );
  const read = sectionRead(roster);
  const agents = agentsAtWork(roster.data?.agents ?? [], moving.data);
  const movingFailed = sectionRead(moving) === "failed";

  return (
    <section className="flex flex-col gap-3">
      <SectionHead
        title={t("agents.title")}
        fact={
          read === "ready" && agents.total > 0
            ? t("agents.live", { n: agents.live })
            : undefined
        }
        door={
          read === "ready" && agents.total > 0
            ? {
                href: navHref("agents"),
                label: t("agents.showAll", { n: agents.total }),
              }
            : undefined
        }
      />
      <div className={BOX}>
        {read === "loading" ? (
          <ResourceRowSkeleton count={3} />
        ) : read === "failed" ? (
          <ResourceRowError
            message={t("agents.failed")}
            onRetry={() => void roster.refetch()}
          />
        ) : agents.rows.length === 0 ? (
          <p className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 text-[12.5px] text-foreground/65">
            {t("agents.none")}
            <Link href={navHref("agents")} prefetch={false} className={DOOR}>
              {t("agents.none.door")}
            </Link>
          </p>
        ) : (
          <ul className="divide-y divide-foreground/[0.05]">
            {agents.rows.map((row) => (
              <li key={row.id}>
                <AgentRowView row={row} />
              </li>
            ))}
          </ul>
        )}
        {read === "ready" && agents.rows.length > 0 && movingFailed && (
          <p className="flex flex-wrap items-center gap-2 border-t border-foreground/[0.05] px-4 py-2 text-[12px] text-status-down">
            {t("agents.workFailed")}
            <Button
              size="sm"
              variant="flat"
              radius="md"
              onPress={() => void moving.refetch()}
            >
              {t("retry")}
            </Button>
          </p>
        )}
      </div>
    </section>
  );
}

function AgentRowView({ row }: { row: AgentRow }) {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const where = row.where
    ? row.where.kind === "on"
      ? t("agents.on", { name: row.where.name })
      : t("agents.lastSeenOn", { name: row.where.name })
    : null;
  const second = row.doing
    ? t("agents.doing", { label: row.doing })
    : row.dutySentence;
  const stateLabel = t(`agents.state.${row.state}`);
  return (
    <Link
      href={agentHref(row.id)}
      prefetch={false}
      className="flex min-h-14 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground/70">
        <Bot size={14} aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5 text-[13px]">
          <span className="truncate font-medium text-foreground">
            {row.name}
          </span>
          <span className="truncate text-foreground/65">
            {[row.duty ?? t("agents.noDuty"), where]
              .filter((s): s is string => s !== null)
              .join(" · ")}
          </span>
        </span>
        {second && (
          <span className="truncate text-[12px] text-foreground/65">
            {second}
          </span>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-foreground/65">
        {row.state === "live" && (
          <StatusDot kind="healthy" label={stateLabel} />
        )}
        <span aria-hidden={row.state === "live"}>{stateLabel}</span>
      </span>
    </Link>
  );
}

// ─── 4. The one stuck line ──────────────────────────────────────────────────

function StuckWorkLine() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const role: NavAudience = useConsoleRole();
  const diagnose = trpc.diagnose.global.useQuery(
    undefined,
    DIAGNOSE_QUERY_OPTIONS
  );
  const read = sectionRead(diagnose);
  // Nothing while it loads: one line, and most days there is none to draw.
  if (read === "loading") return null;
  if (read === "failed") {
    return (
      <p
        className={`flex flex-wrap items-center gap-2 px-4 py-2.5 text-[12.5px] text-status-down ${BOX}`}
      >
        {t("stuck.failed")}
        <Button
          size="sm"
          variant="flat"
          radius="md"
          onPress={() => void diagnose.refetch()}
        >
          {t("retry")}
        </Button>
      </p>
    );
  }
  const line = stuckLine(
    (diagnose.data?.sections ?? []) as DiagnoseSection[],
    role
  );
  if (!line) return null;
  return (
    <Link
      href={`${navSection("status").href}#${POD_HEALTH_ANCHOR}`}
      prefetch={false}
      className={`flex min-h-11 items-center gap-3 px-4 py-2.5 text-[12.5px] transition-colors hover:bg-foreground/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${BOX}`}
    >
      <TriangleAlert
        className={`h-4 w-4 shrink-0 ${
          line.tone === "degraded" ? "text-status-down" : "text-status-stale"
        }`}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate text-foreground">
        {[
          line.headline,
          line.secondary,
          line.more > 0 ? t("stuck.more", { n: line.more }) : null,
        ]
          .filter((s): s is string => !!s)
          .join(" · ")}
      </span>
      <span className="flex shrink-0 items-center gap-1 font-medium text-foreground">
        {t("stuck.door")}
        <ChevronRight className="h-3.5 w-3.5" aria-hidden />
      </span>
    </Link>
  );
}
