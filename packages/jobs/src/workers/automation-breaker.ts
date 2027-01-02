/**
 * The never-worked breaker — an automation that has NEVER succeeded stops
 * itself after N failures instead of failing forever in silence.
 *
 * WHY: `New Contact Enrichment` ran 541 times with 0 successes (267 in a single
 * day) on the founder's pod and nobody found out for days. Every failure was
 * recorded correctly; nothing ever concluded anything from the record.
 *
 * WHAT IT WRITES: `automations.status = 'error'` + a human `errorMessage`,
 * through {@link turnAutomationOff}. Deliberately `error`, NOT `paused`:
 *   • `paused` means "a human deliberately turned it off": writing it here
 *     would file a system verdict under a human's name.
 *   • Both statuses stop it firing (`automation-trigger-matcher` and
 *     `automation-schedule-waits` both require `status='active'`), and `error`
 *     is in the user-facing create/update enum, so re-enabling is the ordinary
 *     "set it back to Active" edit — no admin door needed.
 *
 * A silent disable is its own defect (Zapier's prior art: auto-disable AND mail
 * the owner): the move owes `automation.turned_off`, and a built-in rule sends
 * the `automation.broken` notification.
 */
import {
  db,
  eq,
  and,
  desc,
  inArray,
  automations,
  automationRuns,
  drizzleSql,
  setAutomationStatus,
} from "@synap/database";
import { oweEvent } from "@synap/events";
import { GOAL_WORKER_FAILURE_LIMIT } from "@synap-core/types/workers/health";
import type { AnyColumn, SQL } from "drizzle-orm";
import type { AutomationRunStatusValue } from "@synap-core/types/units";
import { logger } from "./automation-executor-logger.js";
import { commitOwedWrite } from "../utils/owed-write.js";
import { runFilingOfFlow } from "../utils/run-filing.js";

/**
 * THE POD TURNS AN AUTOMATION OFF: the only move to `error` (tripwire
 * `automation-status-one-writer`). It owes `automation.turned_off` in the
 * move's transaction, which tells its people
 * (`builtin:turned-off-automation-told`). A compare-and-set from `active`: a
 * person's pause, archive or fix wins, and false says so. Throws when the
 * write fails.
 */
export async function turnAutomationOff(input: {
  automationId: string;
  /** Why, as its author reads it. */
  errorMessage: string;
  /** What must still hold for the move. */
  where?: SQL;
}): Promise<boolean> {
  return commitOwedWrite(async (tx) => {
    const moved = await setAutomationStatus(tx, {
      id: input.automationId,
      from: "active",
      to: "error",
      set: { errorMessage: input.errorMessage },
      where: input.where,
    });
    if (moved.length === 0) return { result: false, owed: [] };
    const [row] = await tx
      .select({
        createdBy: automations.createdBy,
        workspaceId: automations.workspaceId,
      })
      .from(automations)
      .where(eq(automations.id, input.automationId))
      .limit(1);
    const owed = await oweEvent(tx, {
      subjectType: "automation",
      action: "turned_off",
      subjectId: input.automationId,
      userId: row!.createdBy,
      workspaceId: row!.workspaceId,
      data: { errorMessage: input.errorMessage },
      source: "system",
      delivery: "full",
    });
    return { result: true, owed: [owed] };
  });
}

/**
 * How many failures with ZERO successes before the automation turns itself off.
 *
 * 10, and the number is doing real work in both directions:
 *   • LOW ENOUGH to matter — the incident's automation fired ~267×/day, so 10
 *     caps a never-working flow at roughly one hour of noise instead of 541
 *     runs over weeks.
 *   • HIGH ENOUGH to survive a blip — a run only fails after the executor's own
 *     per-step retries are exhausted, so 10 run-level failures is already far
 *     past a transient IS restart or a network wobble.
 *
 * There is no TIME window on purpose. The `successCount === 0` floor is the
 * window: this can only ever trip on an automation that has never worked once —
 * a broken-on-arrival configuration, which is the entire class this incident is
 * in. A time window would instead let a slow-but-permanently-broken flow (one
 * failure an hour, forever) evade the breaker, which is the same invisibility
 * defect wearing a different hat.
 *
 * The OTHER half — an automation that succeeded once and then broke forever —
 * is {@link tripBrokeAfterWorkingBreaker} below: `successCount` is a lifetime
 * counter, so "consecutive failures since the last success" is read off the
 * run ledger instead (a bounded per-failure scan, no new column).
 */
export const NEVER_WORKED_FAILURE_LIMIT = 10;

/**
 * The sentence the run reaper (`automation-run-reaper.ts`) writes on a run it
 * fails. Declared here, not in the reaper, because {@link RUN_NEVER_STARTED}
 * reads it and the reaper imports this file (a cycle would leave it unset).
 */
export const STALE_RUN_ERROR_MESSAGE =
  "Timed out: the run never finalized (worker died or hung). Auto-failed by the run reaper.";

/**
 * A run the REAPER failed while it was still waiting in the queue: the
 * reaper's sentence, no `definition_snapshot` (the executor stamps it the
 * first time it picks the run up, before any step: its own "first execution"
 * signal) and no step row. It sat past the stale window (a backlog, or a job
 * that was lost), which says nothing about the rule. It still counts as a
 * failure on the counters; the breakers leave it out.
 *
 * The reaper's sentence is load-bearing: a run can also end `failed` with no
 * snapshot and no step when the executor THROWS before the stamp (an
 * unparseable precondition, a failed principal resolution). That run is the
 * rule breaking, and the breakers must see it. A reaped run that DID start
 * (snapshot or steps) is a fault too.
 */
const RUN_NEVER_STARTED = drizzleSql`(${automationRuns.errorMessage} = ${STALE_RUN_ERROR_MESSAGE} AND ${automationRuns.definitionSnapshot} IS NULL AND NOT EXISTS (
  SELECT 1 FROM automation_step_runs s WHERE s.run_id = ${automationRuns.id}
))`;

/**
 * THE one predicate of "this failed run is the rule breaking", for all three
 * breakers: not a budget stop (`stop_reason = 'budget'`, founder F3: its
 * children only stopped at their budget) and not a run that never started
 * ({@link RUN_NEVER_STARTED}). The streak breakers read only runs that match
 * it; the never-worked breaker subtracts the failed runs that do not.
 */
const RUN_IS_A_FAULT = drizzleSql`(${automationRuns.stopReason} IS DISTINCT FROM 'budget' AND NOT ${RUN_NEVER_STARTED})`;

export interface BreakerCounters {
  status: string;
  successCount: number;
  failureCount: number;
}

/**
 * Pure predicate — kept separate from the write so it is testable without a DB.
 * Only an ACTIVE automation trips: a draft/paused/error/archived row is either
 * already off or already flagged, and re-writing it would re-arm the notifier's
 * cooldown on a row nobody re-enabled.
 */
export function shouldTripNeverWorkedBreaker(c: BreakerCounters): boolean {
  return (
    c.status === "active" &&
    c.successCount === 0 &&
    c.failureCount >= NEVER_WORKED_FAILURE_LIMIT
  );
}

/**
 * THE breaker sentence — in the runs ledger AND as the notification body. One
 * shape for both causes: what happened, where the cause is, what to do. The
 * object is a RULE and the verb is Resume, the words the Rules page uses.
 *
 * Never the last run's error text: that is run content, which follows its
 * reader's rights on the run, and this sentence is the whole space's.
 */
function turnedOffMessage(lead: string): string {
  return `Turned off automatically after ${lead}. Open its last run to see why, fix it, then resume the rule.`;
}

/** The sentence the user reads when a rule that never worked is turned off. */
export function breakerErrorMessage(failureCount: number): string {
  return turnedOffMessage(`${failureCount} failed runs and no successes`);
}

/**
 * Trip the breaker if the counters say this automation has never worked.
 * `failureCount` counts every failed run. The ones that are not the rule
 * breaking ({@link RUN_IS_A_FAULT}: budget stops, founder F3, and runs that
 * never started) are subtracted, read off the ledger only once the raw
 * counters would trip, so a rule whose runs only ever stop at their budget,
 * or only ever wait out a queue backlog, is never turned off by it.
 * Non-throwing: a breaker write must never turn a recorded failure into a
 * crashed job.
 */
export async function tripNeverWorkedBreaker(input: {
  automationId: string;
  status: string;
  successCount: number;
  failureCount: number;
}): Promise<boolean> {
  if (!shouldTripNeverWorkedBreaker(input)) return false;

  try {
    const [notFaults] = await db
      .select({ runs: drizzleSql<number>`count(*)::int` })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, input.automationId),
          eq(automationRuns.status, "failed"),
          drizzleSql`NOT ${RUN_IS_A_FAULT}`
        )
      );
    const failureCount = input.failureCount - (notFaults?.runs ?? 0);
    if (!shouldTripNeverWorkedBreaker({ ...input, failureCount })) return false;

    // A concurrent human edit (pause, archive, or a fix that produced a
    // success) wins over this write.
    const turnedOff = await turnAutomationOff({
      automationId: input.automationId,
      errorMessage: breakerErrorMessage(failureCount),
      where: drizzleSql`COALESCE(${automations.successCount}, 0) = 0`,
    });
    if (!turnedOff) return false;

    logger.error(
      {
        automationId: input.automationId,
        failureCount,
        limit: NEVER_WORKED_FAILURE_LIMIT,
      },
      "Automation turned off by the never-worked breaker (0 successes)"
    );
    return true;
  } catch (err) {
    logger.warn(
      { err, automationId: input.automationId },
      "never-worked breaker write failed — automation left active"
    );
    return false;
  }
}

// ── The worked-then-broke breaker ───────────────────────────────────────────

/**
 * How many SETTLED runs in a row must fail before a rule that HAS worked turns
 * itself off. Same number as the never-worked limit, for the same reasons (a
 * run only fails after its per-step retries are spent, so 10 is far past a
 * blip), and so one sentence describes both breakers.
 */
export const CONSECUTIVE_FAILURE_LIMIT = 10;

/**
 * The statuses that SETTLE a run's verdict for this breaker. `skipped` (dedup,
 * daily cap, precondition) and `blocked_by_policy` (governance said no —
 * nothing broke) neither break nor heal the streak; `cancelled` is a person's
 * act. Only a real success resets it and only a real failure extends it: a
 * `failed` run that is not a fault ({@link RUN_IS_A_FAULT}: a budget stop, or
 * a run the reaper failed before it ever started) is left out of the streak.
 */
export const STREAK_STATUSES = ["completed", "failed"] as const;

/**
 * Pure predicate. Trips only an ACTIVE rule that has succeeded at least once
 * (the never-worked breaker owns `successCount === 0`) and whose newest
 * {@link CONSECUTIVE_FAILURE_LIMIT} settled runs — newest first — all failed.
 * Fewer settled runs than the limit never trips: "not enough evidence" is not
 * "broken".
 */
export function shouldTripBrokeAfterWorking(input: {
  status: string;
  successCount: number;
  /** Settled statuses ({@link STREAK_STATUSES}), newest first. */
  recentSettled: readonly string[];
}): boolean {
  if (input.status !== "active" || input.successCount === 0) return false;
  const window = input.recentSettled.slice(0, CONSECUTIVE_FAILURE_LIMIT);
  return (
    window.length >= CONSECUTIVE_FAILURE_LIMIT &&
    window.every((s) => s === "failed")
  );
}

/** The sentence the user reads when a rule that used to work is turned off. */
export function brokeAfterWorkingMessage(): string {
  return turnedOffMessage(
    `${CONSECUTIVE_FAILURE_LIMIT} failed runs in a row (it had worked before)`
  );
}

/**
 * Trip the breaker on a rule that worked and then broke. Writes the same
 * `status = 'error'` + `errorMessage` as the never-worked breaker, so the SAME
 * `automation.broken` notification tells the owner — one mechanism, two
 * causes. Reads at most {@link CONSECUTIVE_FAILURE_LIMIT} ledger rows, and
 * only after a failure on a rule that has a success on record. Non-throwing.
 */
export async function tripBrokeAfterWorkingBreaker(input: {
  automationId: string;
  status: string;
  successCount: number;
}): Promise<boolean> {
  if (input.status !== "active" || input.successCount === 0) return false;
  try {
    const recent = await db
      .select({ status: automationRuns.status })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, input.automationId),
          inArray(automationRuns.status, [...STREAK_STATUSES]),
          RUN_IS_A_FAULT
        )
      )
      .orderBy(desc(automationRuns.startedAt), desc(automationRuns.id))
      .limit(CONSECUTIVE_FAILURE_LIMIT);
    if (
      !shouldTripBrokeAfterWorking({
        status: input.status,
        successCount: input.successCount,
        recentSettled: recent.map((r) => r.status),
      })
    ) {
      return false;
    }
    // A concurrent human edit (pause, archive) wins over this write.
    const turnedOff = await turnAutomationOff({
      automationId: input.automationId,
      errorMessage: brokeAfterWorkingMessage(),
    });
    if (!turnedOff) return false;
    logger.error(
      {
        automationId: input.automationId,
        limit: CONSECUTIVE_FAILURE_LIMIT,
      },
      "Automation turned off by the worked-then-broke breaker (consecutive failures)"
    );
    return true;
  } catch (err) {
    logger.warn(
      { err, automationId: input.automationId },
      "worked-then-broke breaker read/write failed — automation left active"
    );
    return false;
  }
}

// ── The goal worker breaker (goals that run, decision 7) ────────────────────

/**
 * Pure predicate. A worker that runs for a GOAL (its `playbook_run` node is
 * filed in one, `runFilingOfFlow`) is turned off after
 * {@link GOAL_WORKER_FAILURE_LIMIT} settled runs in a row failed — sooner
 * than any other rule ({@link CONSECUTIVE_FAILURE_LIMIT}), whether or not it
 * ever worked: a goal runs on its own, and three failures nobody sees is the
 * silence the goal exists to end. The streak is the worked-then-broke
 * breaker's ({@link STREAK_STATUSES}, budget stops left out); fewer settled
 * runs than the limit never trips.
 */
export function shouldTripGoalWorker(input: {
  status: string;
  /** Settled statuses ({@link STREAK_STATUSES}), newest first. */
  recentSettled: readonly string[];
}): boolean {
  if (input.status !== "active") return false;
  const window = input.recentSettled.slice(0, GOAL_WORKER_FAILURE_LIMIT);
  return (
    window.length >= GOAL_WORKER_FAILURE_LIMIT &&
    window.every((s) => s === "failed")
  );
}

/** The sentence the user reads when a goal's worker is turned off. */
export function goalWorkerOffMessage(): string {
  return turnedOffMessage(
    `${GOAL_WORKER_FAILURE_LIMIT} failed runs in a row (it runs for a goal)`
  );
}

/**
 * Trip the goal worker breaker: same `status = 'error'` + sentence as the
 * other two (one mechanism, one `automation.broken` notification), read only
 * after a failure. Reads the automation's flow (is it a goal's worker?) and at
 * most {@link GOAL_WORKER_FAILURE_LIMIT} ledger rows. Non-throwing.
 */
export async function tripGoalWorkerBreaker(input: {
  automationId: string;
  status: string;
}): Promise<boolean> {
  if (input.status !== "active") return false;
  try {
    const [row] = await db
      .select({ flow: automations.flowDefinition })
      .from(automations)
      .where(eq(automations.id, input.automationId))
      .limit(1);
    const flow = row?.flow as
      { nodes?: Array<{ type?: string; data?: unknown }> } | null | undefined;
    if (!runFilingOfFlow({ nodes: flow?.nodes ?? [] }).trackId) return false;
    const recent = await db
      .select({ status: automationRuns.status })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, input.automationId),
          inArray(automationRuns.status, [...STREAK_STATUSES]),
          RUN_IS_A_FAULT
        )
      )
      .orderBy(desc(automationRuns.startedAt), desc(automationRuns.id))
      .limit(GOAL_WORKER_FAILURE_LIMIT);
    if (
      !shouldTripGoalWorker({
        status: input.status,
        recentSettled: recent.map((r) => r.status),
      })
    ) {
      return false;
    }
    const turnedOff = await turnAutomationOff({
      automationId: input.automationId,
      errorMessage: goalWorkerOffMessage(),
    });
    if (!turnedOff) return false;
    logger.error(
      { automationId: input.automationId, limit: GOAL_WORKER_FAILURE_LIMIT },
      "Automation turned off by the goal worker breaker (consecutive failures)"
    );
    return true;
  } catch (err) {
    logger.warn(
      { err, automationId: input.automationId },
      "goal worker breaker read/write failed — automation left active"
    );
    return false;
  }
}

// ── Settling a run: the ONE counter door ────────────────────────────────────

/**
 * How a run's verdict counts on its rule's `run_count` / `success_count` /
 * `failure_count`, the counters the breakers above read.
 *   • `success`: run +1, success +1.
 *   • `failure`: run +1, failure +1, then the three breakers (unless the run
 *     carries `stop_reason = 'budget'`: a budget stop is not a fault, founder
 *     F3; the parent re-settle has always skipped the breakers for it). The
 *     breakers read the ledger through {@link RUN_IS_A_FAULT}, so a run that
 *     never started counts here and never trips them.
 *   • `ran`: run +1 only. It ended and nothing broke.
 *   • `none`: no counter. The run did not end, or did nothing.
 */
export type RunCounterClass = "success" | "failure" | "ran" | "none";

/**
 * THE TABLE: every way a run ends, and how it counts. A run is counted ONCE,
 * by the writer whose terminal write landed (each writer is guarded on the
 * run still being live, so the executor and the reaper never both count it);
 * a later re-settle moves it between classes
 * ({@link settleAutomationRunCounters} with `previousStatus`).
 *
 * | ends as           | written by                                        | class   |
 * |-------------------|---------------------------------------------------|---------|
 * | completed         | executor finish; executor, a flow with no nodes   | success |
 * | failed            | executor finish (a step failed)                   | failure |
 * | failed            | executor throw (cycle, setup-window infra error)  | failure |
 * | failed            | reaper (orphan past 45 min: worker died or hung)  | failure |
 * | failed            | reaper, a run that never started (queue backlog)  | failure, no breaker |
 * | failed            | parent re-settle (a child playbook run failed)    | failure |
 * | failed + budget   | parent re-settle (children stopped at budget)     | failure, no breaker |
 * | blocked_by_policy | executor finish or throw (a governance block, or  | ran     |
 * |                   | a workflow guard: "nothing to move")              |         |
 * | blocked_by_policy | executor finish (a step of an unverified run was  | ran     |
 * |                   | held, `node-effects.ts`)                          |         |
 * | blocked_by_policy | executor: the owner left the space (rule paused)  | ran     |
 * | skipped           | executor (its THEN found nothing), matcher daily  | none    |
 * |                   | cap and claim skips, worker backlog release       |         |
 * | waiting_on_you    | reaper parks it: NOT an end. It settles later, by | none    |
 * |                   | the executor's finish or the reaper's fail sweep  |         |
 * | cancelled         | a person's act (no writer today)                  | none    |
 * | running           | not an end                                        | none    |
 *
 * A deliberate guard is never a failure: `blocked_by_policy` neither adds to
 * `failure_count` nor feeds a breaker (rule 3640f738 was turned off by ten
 * "nothing to move" guard blocks). A skip never consumes the daily cap.
 */
export function runCounterClass(
  status: AutomationRunStatusValue
): RunCounterClass {
  switch (status) {
    case "completed":
      return "success";
    case "failed":
      return "failure";
    case "blocked_by_policy":
      return "ran";
    case "skipped":
    case "waiting_on_you":
    case "cancelled":
    case "running":
      return "none";
    default: {
      // A new run status must be classified here: the build stops otherwise.
      const unclassified: never = status;
      return unclassified;
    }
  }
}

/**
 * Settle a run's verdict on its rule's counters and run the breakers: THE
 * one door for every run end path ({@link runCounterClass} holds the table).
 * Call it only after YOUR terminal write on the run row landed.
 *
 * `previousStatus` is for a re-settle (the parent re-settle): the run was
 * already counted under that verdict, so only the difference moves (a
 * `completed` parent turned `failed` moves one success to one failure, the
 * run count unchanged; `failed` to `failed` moves nothing and only runs the
 * breakers, for a budget stop that became a fault).
 *
 * Non-throwing, like the breakers: the run's verdict is already recorded, and
 * a counter write that fails must not turn it into a crashed job. A failure
 * is logged at error level.
 */
export async function settleAutomationRunCounters(input: {
  automationId: string;
  /** The verdict now on the run row. */
  status: AutomationRunStatusValue;
  /** A re-settle: the verdict the run was already counted under. */
  previousStatus?: AutomationRunStatusValue;
  stopReason?: string | null;
}): Promise<void> {
  const to = runCounterClass(input.status);
  const from = input.previousStatus
    ? runCounterClass(input.previousStatus)
    : "none";
  const moved = (c: RunCounterClass) =>
    (to === c ? 1 : 0) - (from === c ? 1 : 0);
  const dRun = (to !== "none" ? 1 : 0) - (from !== "none" ? 1 : 0);
  const dSuccess = moved("success");
  const dFailure = moved("failure");
  const counts = dRun !== 0 || dSuccess !== 0 || dFailure !== 0;
  const breakers = to === "failure" && input.stopReason !== "budget";
  if (!counts && !breakers) return;

  const bump = (column: AnyColumn, by: number) =>
    drizzleSql`GREATEST(COALESCE(${column}, 0) + ${by}::int, 0)`;
  const counters = {
    status: automations.status,
    successCount: automations.successCount,
    failureCount: automations.failureCount,
  };
  try {
    const [stats] = counts
      ? await db
          .update(automations)
          .set({
            ...(dRun !== 0
              ? { runCount: bump(automations.runCount, dRun) }
              : {}),
            ...(dSuccess !== 0
              ? { successCount: bump(automations.successCount, dSuccess) }
              : {}),
            ...(dFailure !== 0
              ? { failureCount: bump(automations.failureCount, dFailure) }
              : {}),
            // A first settle is the run's end; a re-settle is not a new run.
            ...(input.previousStatus ? {} : { lastRunAt: new Date() }),
            updatedAt: new Date(),
          })
          .where(eq(automations.id, input.automationId))
          .returning(counters)
      : await db
          .select(counters)
          .from(automations)
          .where(eq(automations.id, input.automationId))
          .limit(1);
    if (!stats || !breakers) return;

    await tripNeverWorkedBreaker({
      automationId: input.automationId,
      status: stats.status,
      successCount: stats.successCount ?? 0,
      failureCount: stats.failureCount ?? 0,
    });
    // …and its other half: a rule that HAS worked and now fails every time.
    await tripBrokeAfterWorkingBreaker({
      automationId: input.automationId,
      status: stats.status,
      successCount: stats.successCount ?? 0,
    });
    // A goal's worker stops sooner: 3 failures in a row (decision 7).
    await tripGoalWorkerBreaker({
      automationId: input.automationId,
      status: stats.status,
    });
  } catch (err) {
    logger.error(
      { err, automationId: input.automationId, status: input.status },
      "Could not settle the run on its rule's counters: the run's verdict stands, its counters and breakers did not see it"
    );
  }
}
