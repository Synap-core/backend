"use client";

/**
 * A goal's Needs you and Moving sections (design note 39964291 §5, founder
 * 21 Dec 2026: "a promise and its progress"). Needs you is THIS goal's asks:
 * the first carries the page's one filled button (its verb), the others a
 * quiet verb chip and open on a click. Moving is the open work that does not
 * need you, the five most recently moved at rest; ONE chip "Waiting on: All"
 * filters it by what it waits on.
 *
 * One read, `focusSessions.list({ trackId, nextMove })`, made once by the
 * page (`useGoalSessions`), the goal's playbook runs with its other sessions
 * (`includeTrackedRuns`, as every read of a goal's work): its rows carry the needs-you facts and the
 * holder's wait kind, and the page derives its layout from them
 * (`goal-sections-model.ts`). The sorting is the pure `goalWork`. States:
 * loading (skeleton), failed (the message and Try again, never "nothing
 * moving"), empty, then the rows.
 */

import { Button } from "@heroui/react";
import { MessageSquare } from "lucide-react";
import { useMemo, useState } from "react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { FilterChip } from "../../../(admin)/components/filter-chip";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import {
  GOAL_WORK_GROUP_CAP,
  goalWork,
  type GoalWork as GoalWorkModel,
  type GoalWorkInput,
} from "../goal-work-model";
import {
  ALL_WAITS,
  ASK_VERB_KEY,
  filterMoving,
  waitChoices,
} from "../goal-sections-model";
import { GOAL_WORK_CATALOGS } from "./goal-work-copy";

/** Sessions read for the goal: the door's page maximum, open ones first. */
export const GOAL_WORK_READ_LIMIT = 50;

/** Asks shown before "Show all". */
export const GOAL_ASKS_CAP = 4;

/** A session row as the goal's read carries it. */
export type GoalSessionRead = GoalWorkInput & { workspaceId?: string | null };

export type GoalSessions =
  | { status: "loading" }
  | { status: "failed"; retry: () => void }
  | {
      status: "ready";
      work: GoalWorkModel;
      /** Every row read (open and closed). */
      rows: ReadonlyArray<GoalSessionRead>;
      /** The read stopped at its limit. */
      truncated: boolean;
    };

/** The goal's sessions, read once and sorted; the page and its sections share it. */
export function useGoalSessions(
  goalId: string,
  enabled: boolean
): GoalSessions {
  const t = useT(GOAL_WORK_CATALOGS);
  const read = trpc.focusSessions.list.useQuery(
    {
      trackId: goalId,
      // A run filed in the goal is its work: without this the door leaves it out.
      includeTrackedRuns: true,
      order: "open_first",
      nextMove: true,
      limit: GOAL_WORK_READ_LIMIT,
    },
    { enabled, retry: false, staleTime: 15_000 }
  );
  const work = useMemo(
    () =>
      read.data
        ? goalWork(
            read.data as unknown as GoalWorkInput[],
            t("goal.moving.noWait")
          )
        : null,
    // `t` is stable per locale
    [read.data]
  );
  if (read.isLoading) return { status: "loading" };
  if (read.isError || !work || !read.data) {
    return { status: "failed", retry: () => void read.refetch() };
  }
  return {
    status: "ready",
    work,
    rows: read.data as unknown as GoalSessionRead[],
    truncated: read.data.length >= GOAL_WORK_READ_LIMIT,
  };
}

function ShowAll({
  all,
  n,
  onToggle,
}: {
  all: boolean;
  n: number;
  onToggle: () => void;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  return (
    <button
      type="button"
      onClick={onToggle}
      className="self-start type-meta text-foreground/75 underline decoration-foreground/30 underline-offset-2 hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {all ? t("goal.work.showLess") : t("goal.work.showAll", { n })}
    </button>
  );
}

/** This goal's asks, under the promise. OMITTED when nothing waits on the person. */
export function GoalNeedsYou({
  sessions,
  onOpen,
  quiet = false,
}: {
  sessions: GoalSessions;
  onOpen: (sessionId: string) => void;
  /** The page's header carries the first ask's filled button: none here. */
  quiet?: boolean;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const [all, setAll] = useState(false);
  if (sessions.status !== "ready" || sessions.work.needsYou.length === 0) {
    return null;
  }
  const { needsYou, asks } = sessions.work;
  const shown = all ? needsYou : needsYou.slice(0, GOAL_ASKS_CAP);
  return (
    <section className="flex flex-col gap-2" data-testid="goal-needs-you">
      <h2 className="type-caption font-medium text-foreground">
        {t("goal.needs.title")}
      </h2>
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {shown.map((s, i) => {
          const reason = asks.find((a) => a.sessionId === s.id)?.reason;
          const verb = reason
            ? resolveActionLabel(ASK_VERB_KEY[reason], "imperative")
            : null;
          return (
            <ResourceRow
              key={s.id}
              Icon={MessageSquare}
              primary={s.title}
              status={s.status}
              onSelect={() => onOpen(s.id)}
              wrap
              actions={
                verb ? (
                  i === 0 && !quiet ? (
                    <Button
                      size="sm"
                      radius="md"
                      color="primary"
                      onPress={() => onOpen(s.id)}
                    >
                      {verb}
                    </Button>
                  ) : (
                    <span className="type-meta text-foreground/65">{verb}</span>
                  )
                ) : undefined
              }
            />
          );
        })}
      </div>
      {needsYou.length > GOAL_ASKS_CAP && (
        <ShowAll all={all} n={needsYou.length} onToggle={() => setAll(!all)} />
      )}
    </section>
  );
}

/** The ONE chip over Moving: "Waiting on" All, its menu the waits with counts. */
function WaitChip({
  choices,
  value,
  onChange,
}: {
  choices: ReturnType<typeof waitChoices>;
  value: string;
  onChange: (key: string) => void;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const [all, ...waits] = choices;
  return (
    <div className="flex items-center gap-2" data-testid="goal-wait-chip">
      <span className="type-meta text-foreground/65">
        {t("goal.wait.label")}
      </span>
      <FilterChip
        label={t("goal.wait.label")}
        allLabel={all!.label}
        allCount={all!.n}
        options={waits.map((w) => ({ id: w.key, label: w.label, count: w.n }))}
        value={value === ALL_WAITS ? null : value}
        onChange={(next) => onChange(next ?? ALL_WAITS)}
      />
    </div>
  );
}

/** The open work that does not need the person. */
export function GoalMoving({
  sessions,
  onOpen,
  nothingWaits,
  empty = "none",
  aside = false,
}: {
  sessions: GoalSessions;
  onOpen: (sessionId: string) => void;
  /** Say "Nothing waits on you" (REASSURE) when the goal moves and no ask is open. */
  nothingWaits: boolean;
  /** Why there is nothing here to list, when the goal's state says more than "none filed". */
  empty?: "none" | "paused" | "waits" | "pausedWaits";
  /** A start form is open: the filter waits, unless it is filtering. */
  aside?: boolean;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const [all, setAll] = useState(false);
  const [wait, setWait] = useState(ALL_WAITS);
  return (
    <section className="flex flex-col gap-2" data-testid="goal-moving">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="type-caption font-medium text-foreground">
          {t("goal.moving.title")}
        </h2>
        {sessions.status === "ready" &&
          sessions.work.moving.length > 0 &&
          !(aside && wait === ALL_WAITS) && (
            <MovingChip sessions={sessions} wait={wait} onWait={setWait} />
          )}
      </div>
      {sessions.status === "loading" && <ResourceRowSkeleton count={2} />}
      {sessions.status === "failed" && (
        <ResourceRowError
          message={t("goal.work.failed")}
          onRetry={sessions.retry}
        />
      )}
      {sessions.status === "ready" && (
        <>
          {nothingWaits && (
            <p className="type-meta text-foreground/65">
              {t("goal.nothingWaits")}
            </p>
          )}
          {sessions.work.movingRows.length === 0 ? (
            <ResourceRowEmpty
              message={t(
                empty === "none"
                  ? "goal.work.empty"
                  : empty === "paused"
                    ? "goal.work.emptyPaused"
                    : empty === "waits"
                      ? "goal.work.emptyWaits"
                      : "goal.work.emptyPausedWaits"
              )}
            />
          ) : (
            <MovingRows
              sessions={sessions}
              wait={wait}
              all={all}
              onAll={() => setAll(!all)}
              onOpen={onOpen}
            />
          )}
          {sessions.truncated && (
            <p className="type-meta text-foreground/65">
              {t("goal.work.truncated", { n: GOAL_WORK_READ_LIMIT })}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function MovingChip({
  sessions,
  wait,
  onWait,
}: {
  sessions: Extract<GoalSessions, { status: "ready" }>;
  wait: string;
  onWait: (key: string) => void;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const { work } = sessions;
  // One wait that names nothing is no choice to make: no chip.
  if (work.moving.length === 1 && work.moving[0]!.key === "none") return null;
  return (
    <WaitChip
      choices={waitChoices(work.movingRows, work.moving, t("goal.wait.all"))}
      value={wait}
      onChange={onWait}
    />
  );
}

function MovingRows({
  sessions,
  wait,
  all,
  onAll,
  onOpen,
}: {
  sessions: Extract<GoalSessions, { status: "ready" }>;
  wait: string;
  all: boolean;
  onAll: () => void;
  onOpen: (id: string) => void;
}) {
  const rows = filterMoving(sessions.work.movingRows, wait);
  const shown = all ? rows : rows.slice(0, GOAL_WORK_GROUP_CAP);
  return (
    <>
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {shown.map((s) => (
          <ResourceRow
            key={s.id}
            Icon={MessageSquare}
            primary={s.title}
            status={s.status}
            onSelect={() => onOpen(s.id)}
            wrap
          />
        ))}
      </div>
      {rows.length > GOAL_WORK_GROUP_CAP && (
        <ShowAll all={all} n={rows.length} onToggle={onAll} />
      )}
    </>
  );
}
