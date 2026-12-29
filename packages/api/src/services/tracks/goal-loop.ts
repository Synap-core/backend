/**
 * THE LOOP — a goal proposes its next run (work model W4, decision 1,
 * 2026-10-23): "The track proposes its next session while criteria are unmet
 * (budgeted; stops and asks when the same criterion fails twice)."
 *
 * ONE function decides and acts: {@link runGoalLoop}. Its rule is the pure
 * `decideGoalNextRun` (@synap-core/types/units); everything it reads already
 * exists — the goal row (its `loop`, 0350, set by a person through the goal's
 * governed write door), the runs filed into it and their `session_evaluations`
 * rows (`loadGoalRuns`, the read W2's marks use), and the proposals it filed.
 *
 * WHEN it runs — only from seams that already exist, never a scheduler of its
 * own:
 *   · a run filed into the goal closes (`focus_session.closed`) and the goal
 *     changes status or has its loop switched on (`track.update`): two
 *     built-in rules, one effect (`reactions/goal-loop-effect.ts`);
 *   · the hourly focus-session reaper tick (@synap/jobs, through the
 *     `registerGoalLoopSweeper` slot) — {@link sweepGoalLoops}, for the goals
 *     whose budget or a pending proposal held them, and for a criterion the
 *     judge sent back.
 *
 * WHAT it does:
 *   · PROPOSES the next run through the existing session start door
 *     (`createFocusSession`, `focus_session/create`) with `goalLoopOf`, which
 *     forces a proposal — it never starts a run, whoever switched the loop on.
 *     The run is filed into the goal, carries every unmet criterion by the
 *     SAME key (so the goal's marks count its grades) and the goal's end
 *     state as its brief, for the goal's owner to decide (`goalOwnerToAsk`)
 *     and authored by the pod (`GOAL_LOOP_AUTHOR`, code-core F3) — never
 *     the owner's own act. It names who works it (the goal's agent
 *     delegate, `goalWorkerAgent`) and how (the goal's method playbook),
 *     so approving it hands real work to someone (plan v5 T2).
 *   · Or HOLDS, saying why. One hold acts: `stopped` — a required criterion
 *     failed in two runs — asks the owner once per stop
 *     (`track.loop_stopped`, see {@link askOwnerLoopStopped}).
 *
 * Budget: the proposals the loop authored (`created_by`, indexed — F5) that
 * carry `goalLoopOf` = this goal, filed in the last
 * {@link GOAL_LOOP_WINDOW_DAYS} days, whatever became of them; one pending
 * at a time. KNOWN LIMIT: two triggers racing on the same goal in the same
 * instant can both pass the one-pending check (no lock is held across the
 * start door, which commits on its own connections) — the budget still caps
 * the week.
 */

import { listEnabledWorkers } from "../playbooks/workers.js";
import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  eq,
  gt,
  or,
  notifications,
  projectTracks,
  projects,
  playbooks,
  proposals,
  drizzleSql,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import type { SQL } from "@synap/database";
import type { ProjectTrack } from "@synap/database/schema";
import {
  GOAL_LOOP_WINDOW_DAYS,
  decideGoalNextRun,
  deriveGoalCriteria,
  goalCriteriaFailedTwice,
  readGoalLoop,
  trackStatusCategory,
  type GoalLoopHold,
  type GoalLoopStop,
} from "@synap-core/types/units";
import { SESSION_TITLE_MAX } from "@synap-core/types/focus-sessions";
import { GOAL_FIELD_LABELS } from "@synap-core/types/vocabulary";
import type { SessionCriterion } from "@synap/playbooks";
import {
  goalOwnerToAsk,
  loadGoalRuns,
  readEndState,
  readAskedCriteria,
  readGoalCriteria,
  type GoalCriterion,
} from "./goal-content.js";
import {
  loadGoalJudge,
  loadGoalWorkerAgent,
} from "./track-participant-store.js";
import { asRunCriterion } from "./goal-run-criteria.js";
import {
  GOAL_LOOP_AUTHOR,
  createFocusSession,
} from "../focus-sessions/create-session.js";
import { NotificationService } from "../../notifications/NotificationService.js";
import { AccessContext, scopedDb } from "../../access/index.js";

const logger = createLogger({ module: "goal-loop" });

/**
 * The registry type the stop produces — under a lowercase `notificationType`
 * key, so the source-scan producer allowlist sees the literal.
 */
const notificationType = "track.loop_stopped" as const;
export const GOAL_LOOP_STOPPED_TYPE = notificationType;

/**
 * One ask per STOP: the goal, the criterion, and the run that made it the
 * second failure. The same stop re-read on every tick is the same key; a new
 * stop (after the owner answered and it failed twice again) is a new one.
 */
export function goalLoopStopGroupKey(goalId: string, stop: GoalLoopStop) {
  return `${GOAL_LOOP_STOPPED_TYPE}:${goalId}:${stop.key}:${stop.sessionIds.at(-1)}`;
}

export type GoalLoopRunResult =
  | { status: "proposed"; proposalId: string; carry: string[] }
  | { status: "held"; hold: GoalLoopHold; stoppedOn?: GoalLoopStop[] }
  | { status: "not_found" };

/** The name of the run the loop proposes — what the review queue shows. */
export function goalNextRunTitle(goalName: string): string {
  const title = `Next run: ${goalName.trim()}`;
  return title.length > SESSION_TITLE_MAX
    ? `${title.slice(0, SESSION_TITLE_MAX - 1)}…`
    : title;
}

/**
 * The brief of the run the loop proposes: the goal, its end state, and what is
 * not met yet — the run's own criteria repeat the last part as checks.
 */
export function goalNextRunBrief(input: {
  goalName: string;
  endState: string | null;
  unmet: ReadonlyArray<Pick<SessionCriterion, "statement">>;
}): string {
  return [
    `Move the goal "${input.goalName.trim()}" closer to done.`,
    ...(input.endState
      ? [`${GOAL_FIELD_LABELS.endState}: ${input.endState}`]
      : []),
    "Not met yet:",
    ...input.unmet.map((c) => `- ${c.statement}`),
  ].join("\n");
}

/**
 * The proposals a loop beside a goal filed (the goal loop, the pathway
 * re-plan): still pending, and in the budget window. Narrowed by the indexed
 * author column first (`idx_proposals_created_by`: only that loop's own
 * rows), then by the goal its payload names (`loopOf`, F5).
 */
export async function loopProposalCounts(input: {
  author: `system:${string}`;
  goalId: string;
  /** The payload path that names the goal (the loop's own key). */
  loopOf: SQL;
}): Promise<{ pending: number; recent: number }> {
  const { author, goalId, loopOf } = input;
  const recentSql = drizzleSql<boolean>`${proposals.createdAt} > now() - (${GOAL_LOOP_WINDOW_DAYS}::int * interval '1 day')`;
  const rows = await db
    .select({ status: proposals.status, recent: recentSql })
    .from(proposals)
    .where(
      and(
        eq(proposals.createdBy, author),
        drizzleSql`${loopOf} = ${goalId}`,
        or(eq(proposals.status, ProposalStatus.PENDING), recentSql)
      )
    );
  return {
    pending: rows.filter((r) => r.status === ProposalStatus.PENDING).length,
    recent: rows.filter((r) => r.recent === true).length,
  };
}

/**
 * THE loop, for one goal: decide, then propose the next run or hold. Acts as
 * the pod (no caller): the proposal is the pod's (`GOAL_LOOP_AUTHOR`), filed
 * for the owner, and waits on a person. Never throws for a hold; a failed
 * read or write throws.
 */
export async function runGoalLoop(goalId: string): Promise<GoalLoopRunResult> {
  const [row] = await db
    .select({ track: projectTracks, workspaceId: projects.workspaceId })
    .from(projectTracks)
    .innerJoin(projects, eq(projects.id, projectTracks.projectId))
    .where(eq(projectTracks.id, goalId))
    .limit(1);
  if (!row) return { status: "not_found" };
  const track = row.track as ProjectTrack;
  const loop = readGoalLoop(track.loop);
  // The cheap holds first — no run read for a goal whose loop is off.
  if (!loop.on) return { status: "held", hold: "loop_off" };

  const criteria = readGoalCriteria(track.criteria);
  const [{ runsOf }, judgeId, workerAgentId] = await Promise.all([
    loadGoalRuns([track]),
    loadGoalJudge(track),
    loadGoalWorkerAgent(track),
  ]);
  const runs = runsOf.get(track.id) ?? [];
  const states = deriveGoalCriteria(readAskedCriteria(track.criteria), runs, {
    judgeId,
    operation: track.workKind === "operation",
  });
  const counts = await loopProposalCounts({
    author: GOAL_LOOP_AUTHOR,
    goalId: track.id,
    loopOf: drizzleSql`${proposals.data}->'data'->>'goalLoopOf'`,
  });
  const decision = decideGoalNextRun({
    loop,
    category: trackStatusCategory(track.status),
    criteria,
    marks: states,
    openRuns: runs.filter((r) => r.open).length,
    pendingProposals: counts.pending,
    proposedThisWeek: counts.recent,
    stops: goalCriteriaFailedTwice(criteria, runs, loop.onAt),
  });

  if (!decision.propose) {
    if (decision.hold === "stopped" && decision.stoppedOn) {
      await askOwnerLoopStopped(
        track,
        row.workspaceId,
        decision.stoppedOn,
        criteria
      );
    }
    return {
      status: "held",
      hold: decision.hold,
      ...(decision.stoppedOn ? { stoppedOn: decision.stoppedOn } : {}),
    };
  }

  const carried = criteria.filter((c) => decision.carry.includes(c.key));
  const owner = await goalOwnerToAsk(track);
  const templateId = await methodPlaybookFor(track, owner);
  // No space named: the session space ladder places the run in the project's
  // home (`project_home`) when the owner may start work there.
  const result = await createFocusSession({
    userId: owner,
    projectId: track.projectId,
    trackId: track.id,
    title: goalNextRunTitle(track.name),
    goal: goalNextRunBrief({
      goalName: track.name,
      endState: readEndState(track.endState),
      unmet: carried,
    }),
    // By the SAME key, as any start that names them, but required as the goal
    // has them, with a playbook too: this run exists to pass them. Optional,
    // it could close with one never checked, and the loop would never see it
    // fail twice.
    criteria: carried.map((c) => ({
      ...asRunCriterion(c, track.id),
      required: c.required !== false,
    })),
    // WHO works it and HOW (plan v5 T2): the goal's agent delegate is on the
    // proposed run's roster, so approving the run hands it to that agent (the
    // devbox worker picks up what is handed to it); the goal's method
    // playbook is the run's playbook. Before, the run named neither and an
    // approved run waited for someone to notice it.
    ...(workerAgentId ? { agentIds: [workerAgentId] } : {}),
    ...(templateId ? { templateId } : {}),
    goalLoopOf: track.id,
  });
  if (result.status !== "proposed") {
    // `goalLoopOf` forces a proposal; a run that STARTED would break the
    // loop's one promise. Loud, never silent.
    logger.error(
      { goalId: track.id, status: result.status },
      "goal loop: the start door did not file a proposal"
    );
    throw new Error(
      `The goal loop must propose its next run, but the start door answered "${result.status}".`
    );
  }
  return {
    status: "proposed",
    proposalId: result.proposalId,
    carry: decision.carry,
  };
}

/**
 * The goal's method playbook, when the person the run is proposed for can see
 * it — the start door refuses a playbook its caller cannot see
 * (`createFocusSession`, BAD_REQUEST), read through the SAME access-layer
 * floor. On a shared goal whose owner-to-ask is not the playbook's owner, a
 * refusal would throw on every tick and the goal would never propose again;
 * so the run is proposed without the playbook, and that is logged.
 */
async function methodPlaybookFor(
  track: Pick<ProjectTrack, "id" | "playbookId">,
  owner: string
): Promise<string | null> {
  if (!track.playbookId) return primaryWorkerPlaybookOf(track.id, owner);
  const visible = await scopedDb(
    AccessContext.agent({ userId: owner })
  ).findFirst<typeof playbooks.$inferSelect>(playbooks, {
    where: eq(playbooks.id, track.playbookId),
  });
  if (visible) return track.playbookId;
  logger.warn(
    { goalId: track.id, playbookId: track.playbookId, owner },
    "goal loop: the goal's playbook is not visible to the person asked — proposing the run without it"
  );
  return null;
}

/**
 * A goal with no method of its own (the goals-that-run model: a goal holds
 * WORKERS, never a `playbookId`) proposes its next run with its PRIMARY
 * worker's playbook (R11): a running worker before a paused one, then the
 * lowest playbook id, so the pick never changes between ticks. Read through
 * the ONE workers reader, as the person the run is proposed for (it sees only
 * playbooks they can see). No worker → no playbook, as before.
 */
export async function primaryWorkerPlaybookOf(
  goalId: string,
  owner: string
): Promise<string | null> {
  // `trackIds`: the loop already read the goal itself (it runs as the pod).
  const workers = await listEnabledWorkers({
    userId: owner,
    trackIds: [goalId],
  });
  const [primary] = [...workers].sort(
    (a, b) =>
      Number(a.state !== "running") - Number(b.state !== "running") ||
      a.playbookId.localeCompare(b.playbookId)
  );
  return primary?.playbookId ?? null;
}

/**
 * Tell the goal's owner the loop stopped — ONCE per stop
 * ({@link goalLoopStopGroupKey}): the reaper re-reads a stopped goal every
 * hour, and the ask must not repeat. An unread row is an item in the owner's
 * Needs you (the registry default). Through the one notification door; a
 * failure is logged, never thrown (the hold stands either way).
 */
export async function askOwnerLoopStopped(
  track: Pick<ProjectTrack, "id" | "name" | "userId">,
  workspaceId: string | null,
  stops: readonly GoalLoopStop[],
  criteria: readonly GoalCriterion[]
): Promise<void> {
  const owner = await goalOwnerToAsk(track);
  for (const stop of stops) {
    const groupKey = goalLoopStopGroupKey(track.id, stop);
    try {
      const [already] = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, owner),
            eq(notifications.type, GOAL_LOOP_STOPPED_TYPE),
            eq(notifications.groupKey, groupKey)
          )
        )
        .limit(1);
      if (already) continue;
      const criterion = criteria.find((c) => c.key === stop.key);
      await NotificationService.create({
        type: notificationType,
        userId: owner,
        workspaceId,
        sourceType: "track",
        // The GOAL is the destination: the owner grades, changes the
        // criterion, or switches the loop on again there.
        sourceId: track.id,
        groupKey,
        data: {
          trackId: track.id,
          trackName: track.name,
          criterionKey: stop.key,
          criterionStatement: criterion?.statement ?? stop.key,
          runs: stop.sessionIds.length,
          sessionIds: stop.sessionIds,
        },
      });
    } catch (err) {
      logger.error(
        { err, goalId: track.id, criterionKey: stop.key },
        "goal loop: could not ask the owner after a stop"
      );
    }
  }
}

/** Goals one sweep reads per page — it pages on until every goal is seen. */
export const GOAL_LOOP_SWEEP_PAGE = 200;

/**
 * The hourly re-check (the focus-session reaper's tick), then the pathway
 * re-plan's (`sweepPathwayReplans`): every ACTIVE goal
 * whose loop is on and that has criteria — an open run is `runGoalLoop`'s
 * own hold (`run_open`, the shared terminal-status rule), never re-spelled
 * here. Pages through them by id (code-core F5): ordered by `updated_at` and
 * capped, the same oldest goals came back every hour — `runGoalLoop` never
 * touches `updated_at` — and the rest were never re-checked. One goal's
 * failure never stops the others. Returns what it did, for the reaper's log.
 */
export async function sweepGoalLoops(
  opts: { pageSize?: number } = {}
): Promise<{
  checked: number;
  proposed: number;
  failed: number;
}> {
  let checked = 0;
  let proposed = 0;
  let failed = 0;
  const pageSize = opts.pageSize ?? GOAL_LOOP_SWEEP_PAGE;
  // THE COUNTS COME FIRST: a goal whose check was met since the last tick is
  // graded before its loop decides, or the loop would propose a run for work
  // the count is about to find done.
  // What was counted right may be wrong an hour later: open goals' counted
  // checks are measured again, and only a change is written. Its failure never
  // costs the loops below their report. The recount after it tells the owners
  // of both, in one notice.
  try {
    const { recheckGoalCounts } = await import("./goal-recheck.js");
    failed += (await recheckGoalCounts(undefined, false)).failed;
  } catch (err) {
    failed++;
    logger.error({ err }, "goal re-check failed; the next tick tries again");
  }
  // A run carries a counted check nobody graded: its first count is the pod's.
  try {
    const { countUngradedChecks } = await import("./goal-first-count.js");
    failed += (await countUngradedChecks()).failed;
  } catch (err) {
    failed++;
    logger.error({ err }, "goal first count failed; the next tick tries again");
  }
  // Goals graded while a goal's check counted one space only: counted again,
  // once each.
  try {
    const { recountGoalChecks } = await import("./goal-recount.js");
    await recountGoalChecks();
  } catch (err) {
    failed++;
    logger.error({ err }, "goal recount failed; the next tick tries again");
  }
  let after: string | null = null;
  for (;;) {
    const page: Array<{ id: string }> = await db
      .select({ id: projectTracks.id })
      .from(projectTracks)
      .where(
        and(
          eq(projectTracks.status, "active"),
          drizzleSql`(${projectTracks.loop} ->> 'on') = 'true'`,
          drizzleSql`jsonb_typeof(${projectTracks.criteria}) = 'array' AND jsonb_array_length(${projectTracks.criteria}) > 0`,
          after ? gt(projectTracks.id, after) : undefined
        )
      )
      .orderBy(projectTracks.id)
      .limit(pageSize);
    for (const g of page) {
      try {
        const r = await runGoalLoop(g.id);
        if (r.status === "proposed") proposed++;
      } catch (err) {
        failed++;
        logger.error({ err, goalId: g.id }, "goal loop sweep: one goal failed");
      }
    }
    checked += page.length;
    if (page.length < pageSize) break;
    after = page[page.length - 1]!.id;
  }
  // The pathway re-plan rides the same tick (P9): its net for an end no
  // event reached, and for a revision its budget or a pending one held.
  // Lazy: it imports this module (the shared count), never the reverse.
  const { sweepPathwayReplans } = await import("./pathway-replan.js");
  const pathways = await sweepPathwayReplans({ pageSize });
  return {
    checked: checked + pathways.checked,
    proposed: proposed + pathways.proposed,
    failed: failed + pathways.failed,
  };
}
