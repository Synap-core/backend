/**
 * THE RUN-CREATION DOOR of a matched automation: one run row, its
 * exactly-once claim, the daily cap, the caused-runs rate guard (P5), then
 * the one starter (`startAutomationRun`) and the stats. Every path that fires
 * an automation ON SOMETHING THAT HAPPENED comes here: the trigger matcher
 * (an event, an inbound webhook), a reaction's `run_flow` effect (R3) and a
 * cron tick (the slot that came due), so a run a rule or a clock started is
 * the same run an event started: same claim, same caps, same executor, same
 * governance.
 *
 * The run row, its claim and its job are ONE commit: a process that dies, or
 * a send that fails, leaves none of them, and the caller's retry fires it.
 *
 * Moved out of the matcher (`automation-trigger-matcher.ts`) unchanged; the
 * matcher still decides WHICH automations fire and in which space, and names
 * the claim (its event fingerprint). Do NOT hand-roll a second insertion
 * path.
 */
import {
  and,
  automationClaims,
  automationRuns,
  automations,
  db,
  drizzleSql,
  eq,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  AUTOMATION_SKIP_REASONS,
  CAUSED_RUN_RATE_WINDOW_MS,
  DAILY_CAP_WINDOW_MS,
  MAX_CAUSED_RUNS_PER_OBJECT,
  readMaxRunsPerDay,
} from "@synap-core/types/automations";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import {
  nextRunCause,
  rootRunCause,
  startAutomationRun,
  type AutomationStartSender,
} from "./automation-start.js";
import { sendIn } from "./send-in-transaction.js";
import { triggerIsUnverifiedSource } from "./observation-door.js";

const logger = createLogger({ module: "automation-fire" });

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * One rule's fires take turns before they count: a fire still open in another
 * transaction is invisible to the count, and two would pass one last place.
 */
async function takeTurn(tx: Tx, automationId: string): Promise<void> {
  await tx
    .select({ id: automations.id })
    .from(automations)
    .where(eq(automations.id, automationId))
    .for("no key update");
}

/**
 * Claim namespace for exactly-once event→automation fire (D5). A schedule
 * slot claims here too (`schedule:<automationId>:<slotMs>`).
 */
export const AUTOMATION_EVENT_CLAIM_NAMESPACE = "automation-event";

/**
 * DAILY CAP: how many runs of this automation the last rolling day that
 * actually RAN (anything but `skipped`), excluding the run being decided. A
 * malformed stored cap (the create/update doors refuse one, so only a
 * hand-edited row can carry it) is logged and ignored — the rule keeps firing
 * exactly as it did before caps existed.
 */
async function isOverDailyCap(
  tx: Tx,
  input: {
    automationId: string;
    triggerConfig: unknown;
    excludeRunId: string;
  }
): Promise<{ over: boolean; cap: number | null }> {
  const read = readMaxRunsPerDay(input.triggerConfig);
  if (!read.ok) {
    logger.warn(
      { automationId: input.automationId, error: read.error },
      "Ignoring malformed maxRunsPerDay on a stored automation"
    );
    return { over: false, cap: null };
  }
  if (read.value === null) return { over: false, cap: null };
  await takeTurn(tx, input.automationId);
  const since = new Date(Date.now() - DAILY_CAP_WINDOW_MS);
  const [row] = await tx
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.automationId, input.automationId),
        drizzleSql`${automationRuns.startedAt} >= ${since}`,
        drizzleSql`${automationRuns.status} <> 'skipped'`,
        drizzleSql`${automationRuns.id} <> ${input.excludeRunId}`
      )
    );
  return { over: (row?.n ?? 0) >= read.value, cap: read.value };
}

/**
 * CAUSED-RUNS RATE GUARD (P5, `MAX_CAUSED_RUNS_PER_OBJECT`): how many runs of
 * this rule on this object ran in the window, excluding the run being
 * decided. Asked only for an event a chain caused. Indexed reads
 * (`automation_runs_subject_entity_id_idx`).
 */
async function isOverCausedRunRate(
  tx: Tx,
  input: {
    automationId: string;
    subjectEntityId: string;
    excludeRunId: string;
  }
): Promise<{ over: boolean; runs: number }> {
  await takeTurn(tx, input.automationId);
  const since = new Date(Date.now() - CAUSED_RUN_RATE_WINDOW_MS);
  const [row] = await tx
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.subjectEntityId, input.subjectEntityId),
        eq(automationRuns.automationId, input.automationId),
        drizzleSql`${automationRuns.startedAt} >= ${since}`,
        drizzleSql`${automationRuns.status} <> 'skipped'`,
        drizzleSql`${automationRuns.id} <> ${input.excludeRunId}`
      )
    );
  const runs = row?.n ?? 0;
  return { over: runs >= MAX_CAUSED_RUNS_PER_OBJECT, runs };
}

/** One fire: which automation, where, about what, claimed by which key. */
export interface AutomationFire {
  boss: AutomationStartSender;
  automationId: string;
  /**
   * The space the run runs in. Null only for a pod-wide automation's cron
   * tick (no event names a space); the matcher and `run_flow` refuse that
   * case themselves.
   */
  runWorkspaceId: string | null;
  /** What `{{trigger.*}}` reads in the steps. */
  triggerPayload: Record<string, unknown>;
  runSubjectEntityId: string | undefined;
  /** The automation's stored trigger config (its daily cap). */
  triggerConfig: unknown;
  /** The exactly-once key in {@link AUTOMATION_EVENT_CLAIM_NAMESPACE}. */
  claimKey: string;
  /**
   * The cause of what happened (null: nobody's chain, a person's own move).
   * The run is its next link (`nextRunCause`); a caused one takes P5.
   */
  cause: TransitionCause | null;
  /** Who the run runs as (`automation_runs.triggered_by`; a tick: nobody). */
  triggeredBy: string | null;
  /** The `events` row that fired it, when one did. */
  triggerEventId?: string;
  /**
   * A DURABLE event (`event_outbox`, plan E2) fires a rule once per fact, for
   * good: a run already opened by this automation for this event is the
   * answer (see below).
   */
  durable?: boolean;
  /**
   * A cron slot, not something that happened in a chain: the run roots its
   * own chain (`rootRunCause`).
   */
  tick?: boolean;
  /** The causal-chain producer (`ExecutionPayload.producerAgentUserId`). */
  producerAgentUserId: string | null;
  /** What the log names the fire by (the event type, the rule). */
  logContext: Record<string, unknown>;
}

export type AutomationFireOutcome =
  | { status: "started"; runId: string }
  | {
      status: "skipped";
      reason:
        | "durable_event_already_ran"
        | "claim_held"
        | "daily_cap"
        | "caused_run_rate";
      runId: string | null;
    };

export async function fireAutomationRun(
  f: AutomationFire
): Promise<AutomationFireOutcome> {
  const { automationId, triggerEventId, logContext } = f;

  // A DURABLE event fires a rule once per fact, for good: the claim below
  // dedupes two deliveries that race, but the executor releases a claim
  // when its run ends failed or blocked, and the owed delivery of the same
  // fact can arrive after that (durable-events plan E2, shadow). A run
  // already opened by this automation for this fact is the answer: no
  // second run, and no skipped one either.
  if (f.durable && triggerEventId) {
    const earlier = await db
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, automationId),
          eq(automationRuns.triggerEventId, triggerEventId)
        )
      );
    if (earlier.length > 0) {
      logger.info(
        { automationId, ...logContext, triggerEventId, runId: earlier[0]!.id },
        "Skipping automation fire — this durable event already opened a run"
      );
      return {
        status: "skipped",
        reason: "durable_event_already_ran",
        runId: null,
      };
    }
  }

  const outcome = await db.transaction((tx) => openRun(tx, f));

  // Update automation stats. `runCount` is the executor's: it counts a run
  // once, when it ends (ticket 85133a81 — counting the dispatch too doubled
  // every automation's runs).
  if (outcome.status === "started") {
    await db
      .update(automations)
      .set({
        lastRunAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(automations.id, automationId));
  }
  return outcome;
}

/** The run, its claim, the guards and the job, in the caller's transaction. */
async function openRun(
  tx: Tx,
  f: AutomationFire
): Promise<AutomationFireOutcome> {
  const {
    automationId,
    runWorkspaceId,
    triggerPayload,
    runSubjectEntityId,
    triggerConfig,
    claimKey,
    cause,
    triggerEventId,
    producerAgentUserId,
    logContext,
  } = f;

  // D5 event fingerprint: claim before side effects (enqueue). owner_run_id
  // FK requires a run row first — insert run, then claim; loser marks the
  // run skipped and does NOT enqueue. Unique index on automation_claims is
  // the concurrency boundary (namespace=automation-event): a second fire waits
  // here for the first one's commit, then loses the claim, or takes it when
  // the first one rolled back.
  const [run] = await tx
    .insert(automationRuns)
    .values({
      automationId,
      workspaceId: runWorkspaceId,
      subjectEntityId: runSubjectEntityId,
      triggeredBy: f.triggeredBy,
      triggerEventId,
      triggerPayload,
      status: "running",
    })
    .returning({ id: automationRuns.id });

  const [claimed] = await tx
    .insert(automationClaims)
    .values({
      workspaceId: runWorkspaceId,
      namespace: AUTOMATION_EVENT_CLAIM_NAMESPACE,
      claimKey,
      ownerRunId: run.id,
    })
    .onConflictDoNothing()
    .returning({ id: automationClaims.id });

  if (!claimed) {
    await tx
      .update(automationRuns)
      .set({
        status: "skipped",
        errorMessage: AUTOMATION_SKIP_REASONS.eventClaimAlreadyHeld,
        completedAt: new Date(),
      })
      .where(eq(automationRuns.id, run.id));
    logger.info(
      { automationId, ...logContext, claimKey, runId: run.id },
      "Skipping automation fire — event fingerprint claim already held"
    );
    return { status: "skipped", reason: "claim_held", runId: run.id };
  }

  // ── Daily cap ──────────────────────────────────────────────────────────
  // After the claim, so a duplicate delivery reads "claim already held"
  // rather than consuming the cap; the capped run row IS the record (the
  // Rules trace shows "Daily cap reached").
  const cap = await isOverDailyCap(tx, {
    automationId,
    triggerConfig,
    excludeRunId: run.id,
  });
  if (cap.over) {
    await tx
      .update(automationRuns)
      .set({
        status: "skipped",
        errorMessage: AUTOMATION_SKIP_REASONS.dailyCapReached,
        completedAt: new Date(),
      })
      .where(eq(automationRuns.id, run.id));
    logger.info(
      { automationId, ...logContext, runId: run.id, maxRunsPerDay: cap.cap },
      "Skipping automation fire — daily cap reached"
    );
    return { status: "skipped", reason: "daily_cap", runId: run.id };
  }

  // ── Caused-runs rate guard (P5) ───────────────────────────────────────
  // An event a chain caused (an automation's write, a reaction's move, an
  // agent's write in a session an automation started) starts at most
  // MAX_CAUSED_RUNS_PER_OBJECT runs of one rule on one object per window.
  // A person's own events are never limited here. After the claim, like
  // the daily cap; the skipped run row is the record.
  if (cause && runSubjectEntityId) {
    const rate = await isOverCausedRunRate(tx, {
      automationId,
      subjectEntityId: runSubjectEntityId,
      excludeRunId: run.id,
    });
    if (rate.over) {
      await tx
        .update(automationRuns)
        .set({
          status: "skipped",
          errorMessage: AUTOMATION_SKIP_REASONS.causedRunRateReached,
          completedAt: new Date(),
        })
        .where(eq(automationRuns.id, run.id));
      logger.info(
        {
          automationId,
          ...logContext,
          runId: run.id,
          subjectEntityId: runSubjectEntityId,
          chainId: cause.chainId,
          runs: rate.runs,
        },
        "Skipping automation fire — caused-runs rate reached on this object"
      );
      return { status: "skipped", reason: "caused_run_rate", runId: run.id };
    }
  }

  // ── Enqueue execution, through the one starter ───────────────────────
  // The run is the next link of the event's chain: one deeper, same chain,
  // this automation added to the self-cycle list.
  await startAutomationRun(
    f.boss,
    {
      runId: run.id,
      automationId,
      workspaceId: runWorkspaceId,
      cause: f.tick
        ? rootRunCause(run.id, automationId)
        : nextRunCause(
            cause,
            run.id,
            automationId,
            triggerIsUnverifiedSource(triggerPayload)
          ),
      // Provenance ride-along: NOT read by the depth/cycle guard, only carried
      // so the playbook_run step can stamp it on the spawned session and
      // back-stamp `events.session_id`. Omitted when there is no event row.
      ...(triggerEventId ? { runContext: { triggerEventId } } : {}),
      // Carry the causal-chain producer so the executor governs THEN-actions
      // against the agent that fired this trigger (closing the confused-deputy
      // hole). `null` for a run with no agent producer (manual/webhook/human).
      producerAgentUserId: producerAgentUserId ?? null,
    },
    { db: sendIn(tx) }
  );
  return { status: "started", runId: run.id };
}
