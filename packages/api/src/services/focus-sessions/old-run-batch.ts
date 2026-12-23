/**
 * Grade OLD runs, one small batch at a time, started by an operator
 * (`scripts/grade-old-runs-cli.ts`). Nothing starts a batch by itself.
 *
 * THE CAP: at most {@link OLD_RUN_BATCH}.runs runs and .criteria criteria. A
 * judge call grades at least one criterion, so .criteria also bounds the
 * batch's judge calls. A batch is refused while another is unfinished, so the
 * cap holds until somebody starts the next one.
 *
 * Which runs is the grader's own rule (`gradableRun`, read again by each job);
 * this file only orders, counts and queues.
 */
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  isNull,
} from "@synap/database";
import { backfillQueue } from "@synap/jobs/workers/ended-run-grade-worker.js";
import { claimOfRow, claimableRun, gradableRun } from "./gradable-run.js";
import { sessionKindWhere } from "./session-kind.js";

export const OLD_RUN_BATCH = { runs: 25, criteria: 100 } as const;

export interface OldRunPlan {
  /** Everything that could be graded now. */
  total: { runs: number; criteria: number };
  /** What one batch takes, runs never asked first, the most recently closed first. */
  batch: { sessionIds: string[]; criteria: number };
}

export async function planOldRunBatch(): Promise<OldRunPlan> {
  const rows = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.status, "closed"),
        isNull(focusSessions.trackId),
        // A run closed today has its own job, queued by its close.
        drizzleSql`${focusSessions.closedAt} < now() - interval '1 day'`,
        drizzleSql`${focusSessions.criteria} @> '[{"check":{"kind":"judge"}}]'::jsonb`,
        sessionKindWhere("run"),
        claimableRun
      )
    )
    // A run an outage missed already cost a request: it goes behind the runs
    // never asked, the longest unasked first, so one that always times out
    // does not come back in every batch.
    .orderBy(
      drizzleSql`${claimOfRow} IS NOT NULL`,
      drizzleSql`${claimOfRow} ->> 'at'`,
      desc(focusSessions.closedAt)
    );
  const plan: OldRunPlan = {
    total: { runs: 0, criteria: 0 },
    batch: { sessionIds: [], criteria: 0 },
  };
  let full = false;
  for (const { id } of rows) {
    const due = await gradableRun(id, true);
    if (!due) continue;
    const n = due.criterionKeys.length;
    plan.total.runs++;
    plan.total.criteria += n;
    full ||=
      plan.batch.sessionIds.length >= OLD_RUN_BATCH.runs ||
      plan.batch.criteria + n > OLD_RUN_BATCH.criteria;
    if (full) continue;
    plan.batch.sessionIds.push(id);
    plan.batch.criteria += n;
  }
  return plan;
}

export async function startOldRunBatch(
  queue: Pick<typeof backfillQueue, "unfinished" | "send"> = backfillQueue
): Promise<
  | { status: "busy"; unfinished: number }
  | { status: "started"; plan: OldRunPlan }
> {
  const unfinished = await queue.unfinished();
  if (unfinished < 0) return { status: "busy", unfinished };
  const plan = await planOldRunBatch();
  await queue.send(plan.batch.sessionIds);
  return { status: "started", plan };
}
