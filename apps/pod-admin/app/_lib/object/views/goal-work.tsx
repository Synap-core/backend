"use client";

/**
 * A goal's Needs you and Moving sections (design note 94361622 §6, founder
 * 21 Dec 2026: "a promise and its progress"). This screen part renders THIS
 * goal's open sessions so the reader sees what waits on them, then what
 * moves and what it waits on: the goal's asks first, then the open work
 * grouped by wait kind, five per group with "Show all".
 *
 * One read: `focusSessions.list({ trackId, nextMove })`, whose rows carry the
 * needs-you facts and the holder's wait kind; the sorting is the pure
 * `goalWork`. The wait-kind chips of the map live in the renderer bundle and
 * are not drawn here: a group is its own heading. States: loading (skeleton),
 * failed (the message and Try again, never "nothing moving"), empty (Needs
 * you is OMITTED; Moving says no open session), then the rows.
 */

import { MessageSquare } from "lucide-react";
import { useMemo, useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import {
  GOAL_WORK_GROUP_CAP,
  goalWork,
  type GoalWorkGroup,
  type GoalWorkInput,
} from "../goal-work-model";
import type { GoalSessionRow } from "../goal-page-model";
import { GOAL_WORK_CATALOGS } from "./goal-work-copy";

/** Sessions read for the goal: the door's page maximum, open ones first. */
export const GOAL_WORK_READ_LIMIT = 50;

function Rows({
  rows,
  onOpen,
}: {
  rows: GoalSessionRow[];
  onOpen: (id: string) => void;
}) {
  return (
    <div className="-mx-2 divide-y divide-foreground/[0.05]">
      {rows.map((s) => (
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
  );
}

function Group({
  group,
  onOpen,
  headed = true,
}: {
  group: GoalWorkGroup;
  onOpen: (id: string) => void;
  /** false: the section's own heading names it (Needs you). */
  headed?: boolean;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const [all, setAll] = useState(false);
  const more = group.rows.length > GOAL_WORK_GROUP_CAP;
  return (
    <div className="flex flex-col gap-1" data-testid="goal-moving-group">
      {headed && (
        <h3 className="text-[12.5px] font-medium text-foreground/80">
          {t("goal.work.group", { label: group.label, n: group.rows.length })}
        </h3>
      )}
      <Rows
        rows={all ? group.rows : group.rows.slice(0, GOAL_WORK_GROUP_CAP)}
        onOpen={onOpen}
      />
      {more && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="self-start text-[12.5px] text-foreground/75 underline decoration-foreground/30 underline-offset-2 hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {all
            ? t("goal.work.showLess")
            : t("goal.work.showAll", { n: group.rows.length })}
        </button>
      )}
    </div>
  );
}

export function GoalWork({
  goalId,
  enabled,
  onOpen,
}: {
  goalId: string;
  enabled: boolean;
  onOpen: (sessionId: string) => void;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const read = trpc.focusSessions.list.useQuery(
    {
      trackId: goalId,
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [read.data]
  );

  if (read.isLoading) return <ResourceRowSkeleton count={2} />;
  if (read.isError || !work) {
    return (
      <ResourceRowError
        message={t("goal.work.failed")}
        onRetry={() => void read.refetch()}
      />
    );
  }
  return (
    <>
      {work.needsYou.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="goal-needs-you">
          <h2 className="text-[13px] font-medium text-foreground">
            {t("goal.needs.title")}
          </h2>
          <Group
            group={{ key: "needs-you", label: "", rows: work.needsYou }}
            onOpen={onOpen}
            headed={false}
          />
        </section>
      )}
      <section className="flex flex-col gap-3" data-testid="goal-moving">
        <h2 className="text-[13px] font-medium text-foreground">
          {t("goal.moving.title")}
        </h2>
        {work.moving.length === 0 ? (
          <ResourceRowEmpty message={t("goal.work.empty")} />
        ) : (
          work.moving.map((g) => (
            <Group key={g.key} group={g} onOpen={onOpen} />
          ))
        )}
        {(read.data?.length ?? 0) >= GOAL_WORK_READ_LIMIT && (
          <p className="text-[12.5px] text-foreground/65">
            {t("goal.work.truncated", { n: GOAL_WORK_READ_LIMIT })}
          </p>
        )}
      </section>
    </>
  );
}
