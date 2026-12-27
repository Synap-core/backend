/**
 * A CRON SLOT FIRES FROM ITS WAIT (R3 "time as events"), and only from it.
 *
 * Each active cron automation waits for its next slot as one Wait (origin
 * `schedule`, `@synap/database` `schedule-waits.ts`): the exact-time job the
 * waits door sends at `untilAt` evaluates it, the Wait ends `fired`, and its
 * `wait.fired` row is the slot's time fact on the log.
 *
 *  - {@link scheduleRunFlowWaitEffect}, the `run_flow` effect of a schedule
 *    Wait: judges whether the slot still stands, then fires it through THE run
 *    door with the slot's claim (`schedule:<automationId>:<slotMs>`), moves
 *    `nextRunAt` by compare-and-set and arms the next slot's Wait. It runs
 *    outside a transaction under the Wait's claim (the run door commits on its
 *    own and sends a job): a runner that dies is re-sent by the waits tick
 *    once the claim ran out, and the run door's claim keeps that second try
 *    from starting a second run.
 *  - {@link coverScheduleWaits}, the waits tick's `schedule` coverage pass,
 *    the net under a lost Wait: every active cron automation with no slot gets
 *    one, and every one whose slot has no waiting Wait gets that Wait.
 *
 * No catch-up: a slot missed while the pod was down runs once, late, and the
 * next is computed from now.
 */
import {
  and,
  asc,
  automations,
  db,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lt,
  drizzleSql,
  exists,
  not,
  armScheduleWait,
  sameScheduleSlot,
  scheduleWaitSlotOf,
  setAutomationStatus,
  syncScheduleWaits,
  uuidFromTextSql,
  waits,
  SCHEDULE_WAIT_ORIGIN,
} from "@synap/database";
import { getBoss } from "@synap/events";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { nextCronRunAtFor } from "@synap/shared-utils";
import {
  fireAutomationRun,
  type AutomationFireOutcome,
} from "../utils/automation-fire.js";
import {
  loadExpiredRuleIds,
  ruleIdOfAutomation,
} from "./automation-trigger-matcher.js";
import type { WaitEffectOutside } from "./waits.js";
import { judgeWaitNow } from "./waits-wake.js";

const logger = createLogger({ module: "automation-schedule-waits" });

/**
 * How long a firing holds its Wait (`claimWait`): the run door, one update
 * and one Wait take well under it; a runner that died is re-sent after it.
 */
const SCHEDULE_WAIT_LEASE_SECONDS = 120;

type AutomationRow = typeof automations.$inferSelect;

/** Why a slot no longer stands: the Wait's `superseded` code. */
export type ScheduleSlotGone =
  "automation_gone" | "not_active" | "not_cron" | "slot_moved" | "rule_expired";

export type ScheduleSlotStanding =
  | { stands: true; automation: AutomationRow }
  | { stands: false; why: ScheduleSlotGone };

/**
 * Does this slot still stand: the automation still active and cron, its
 * `nextRunAt` still this slot (to the millisecond: the column keeps
 * microseconds), its rule not expired (the matcher's own
 * predicate). Anything else ended or moved the slot first.
 */
async function scheduleSlotStanding(
  automation: AutomationRow | undefined,
  slot: Date,
  now: Date
): Promise<ScheduleSlotStanding> {
  if (!automation) return { stands: false, why: "automation_gone" };
  if (automation.status !== "active")
    return { stands: false, why: "not_active" };
  if (automation.triggerType !== "cron")
    return { stands: false, why: "not_cron" };
  if (!sameScheduleSlot(automation.nextRunAt, slot))
    return { stands: false, why: "slot_moved" };
  const ruleId = ruleIdOfAutomation(automation.metadata);
  if (
    ruleId &&
    (await loadExpiredRuleIds([automation.metadata], now)).has(ruleId)
  ) {
    return { stands: false, why: "rule_expired" };
  }
  return { stands: true, automation };
}

/**
 * ONE SLOT OF A CRON AUTOMATION: its run through THE run-creation door with
 * the slot's claim, then `nextRunAt` moved by compare-and-set on that slot and
 * the next slot's Wait armed, one commit. The caller has judged that the slot
 * is due and still stands.
 */
async function fireScheduledSlot(
  automation: AutomationRow,
  slot: Date,
  now: Date
): Promise<{ fired: AutomationFireOutcome; nextRunAt: Date | null }> {
  const triggerConfig = automation.triggerConfig as Record<string, unknown>;
  // `scheduledAt` is the moment the run was DUE, never the clock: an
  // appointment shows it to a person ("your Monday 9am review").
  //
  // No subject: a clock is about no entity. A `per_entity` automation's parent
  // run goes to the per-type feed and its children carry their own subject.
  const fired = await fireAutomationRun({
    boss: getBoss(),
    automationId: automation.id,
    // Null for a pod-wide automation.
    runWorkspaceId: automation.workspaceId,
    triggerPayload: {
      type: "cron",
      expression: triggerConfig?.expression as string,
      scheduledAt: slot.toISOString(),
    },
    runSubjectEntityId: undefined,
    triggerConfig,
    claimKey: `schedule:${automation.id}:${slot.getTime()}`,
    cause: null,
    tick: true,
    triggeredBy: null,
    producerAgentUserId: null,
    logContext: { scheduledAt: slot.toISOString() },
  });

  // No catch-up: the next slot is the one after now. Never before the slot
  // itself: the exact-time job may run a few ms ahead of it by this clock,
  // and the slot must not come back as its own next.
  const nextRunAt = nextCronRunAtFor(
    triggerConfig,
    new Date(Math.max(now.getTime(), slot.getTime() + 1))
  );
  const stands = await db.transaction(async (tx) => {
    const moved = await tx
      .update(automations)
      .set({ nextRunAt, updatedAt: new Date() })
      .where(
        and(
          eq(automations.id, automation.id),
          // A millisecond window, not `eq`: the column keeps microseconds,
          // a JS Date does not.
          gte(automations.nextRunAt, slot),
          lt(automations.nextRunAt, new Date(slot.getTime() + 1))
        )
      )
      .returning({ id: automations.id });
    // Not moved: a door gave the row another slot meanwhile, and armed it.
    if (moved.length === 0 || !nextRunAt) return null;
    await armScheduleWait(tx, {
      automationId: automation.id,
      ownerId: automation.createdBy,
      workspaceId: automation.workspaceId ?? null,
      slot: nextRunAt,
    });
    return nextRunAt;
  });
  return { fired, nextRunAt: stands };
}

/**
 * THE `run_flow` EFFECT OF A SCHEDULE WAIT (registered by apps/api,
 * `registerWaitEffect("run_flow", …)`). A slot that no longer stands is
 * `lost` (the Wait ends `superseded` with the reason, nothing runs); one that
 * stands fires. A slot whose claim an earlier try already took, or that the
 * daily cap refused, still ends the Wait `fired`: the slot came and was
 * handled, its `skipped` run row is the record.
 */
export const scheduleRunFlowWaitEffect: WaitEffectOutside = {
  origins: [SCHEDULE_WAIT_ORIGIN],
  leaseSeconds: SCHEDULE_WAIT_LEASE_SECONDS,
  async run({ effect, now }) {
    const automationId = effect.params?.automationId;
    const slot = scheduleWaitSlotOf(effect);
    if (typeof automationId !== "string" || !isUuid(automationId) || !slot) {
      return { status: "lost", outcomeCode: "malformed" };
    }
    const [automation] = await db
      .select()
      .from(automations)
      .where(eq(automations.id, automationId))
      .limit(1);
    const standing = await scheduleSlotStanding(automation, slot, now);
    if (!standing.stands) {
      return { status: "lost", outcomeCode: standing.why };
    }
    const handled = await fireScheduledSlot(standing.automation, slot, now);
    logger.info(
      {
        automationId,
        slot: slot.toISOString(),
        outcome: handled.fired,
        nextRunAt: handled.nextRunAt?.toISOString() ?? null,
      },
      "Cron automation slot fired from its Wait"
    );
    return handled.fired.status === "started"
      ? { status: "applied" }
      : { status: "applied", outcomeCode: handled.fired.reason };
  },
};

/**
 * Active cron automations with NO slot (a row a replica or a restore brought,
 * a trigger turned into a schedule): invisible to the Wait query below. Each is
 * given its next slot from now and that slot's Wait; one whose schedule cannot
 * be read is parked in `error`, where its author sees why (`activate` takes it
 * back once fixed), rather than read again by every tick.
 */
async function scheduleUnslottedAutomations(now: Date): Promise<void> {
  const unscheduled = await db
    .select({ id: automations.id, triggerConfig: automations.triggerConfig })
    .from(automations)
    .where(
      and(
        eq(automations.status, "active"),
        eq(automations.triggerType, "cron"),
        isNull(automations.nextRunAt)
      )
    );
  for (const automation of unscheduled) {
    if (nextCronRunAtFor(automation.triggerConfig, now)) {
      await syncScheduleWaits(db, automation.id, now);
      continue;
    }
    const triggerConfig = automation.triggerConfig as Record<string, unknown>;
    const expression = triggerConfig?.expression as string | undefined;
    const timezone = triggerConfig?.timezone as string | undefined;
    await setAutomationStatus(db, {
      id: automation.id,
      from: "active",
      to: "error",
      set: {
        errorMessage: expression
          ? `Unparseable cron schedule: "${expression}"${timezone ? ` in time zone "${timezone}"` : ""}. Only 5-field cron (minute hour day-of-month month day-of-week) in an IANA time zone is supported.`
          : "Cron automation has no trigger expression (triggerConfig.expression is missing).",
      },
      // A row fixed since the read above holds a slot: left as it is.
      where: isNull(automations.nextRunAt),
    });
    logger.warn(
      { automationId: automation.id, expression },
      "Active cron automation has no usable schedule: marked status=error"
    );
  }
}

/** Automations read per page of the coverage pass (keyset on `id`). */
const COVER_PAGE = 500;

/**
 * THE `schedule` COVERAGE PASS (registered by apps/api on the waits tick):
 * every active cron automation with a slot, whose rule has not expired, and
 * that has no waiting Wait on THAT slot, gets one. A waiting Wait on another
 * slot does not count (it ends `superseded` when it comes). A slot already
 * past is judged at once, not by the next tick. The query reads
 * only the automations lacking that Wait, so a pass costs what is missing,
 * not the number of automations. Idempotent: a second pass finds nothing.
 * `checked` counts the automations found lacking a Wait.
 */
export async function coverScheduleWaits(
  now: Date = new Date()
): Promise<{ checked: number; armed: number }> {
  // A repair that fails must not keep the others from their Wait.
  try {
    await scheduleUnslottedAutomations(now);
  } catch (err) {
    logger.error({ err }, "schedule coverage: rows with no slot not repaired");
  }
  let checked = 0;
  let armed = 0;
  let after: string | null = null;
  for (;;) {
    const page: Array<
      Pick<AutomationRow, "id" | "createdBy" | "workspaceId" | "metadata"> & {
        nextRunAt: Date;
      }
    > = await db
      .select({
        id: automations.id,
        createdBy: automations.createdBy,
        workspaceId: automations.workspaceId,
        // Typed non-null: the query below keeps only rows with a slot.
        nextRunAt: drizzleSql<Date>`${automations.nextRunAt}`.mapWith(
          automations.nextRunAt
        ),
        metadata: automations.metadata,
      })
      .from(automations)
      .where(
        and(
          eq(automations.status, "active"),
          eq(automations.triggerType, "cron"),
          isNotNull(automations.nextRunAt),
          // No waiting schedule Wait on this slot. The Wait's slot is the ISO
          // text `scheduleWaitInput` wrote (millisecond, UTC); its subject id
          // is text, so the text side is read as a uuid (never the key cast).
          not(
            exists(
              db
                .select({ one: drizzleSql`1` })
                .from(waits)
                .where(
                  and(
                    eq(waits.state, "waiting"),
                    eq(waits.subjectType, "automation"),
                    eq(waits.origin, SCHEDULE_WAIT_ORIGIN),
                    drizzleSql`${automations.id} = ${uuidFromTextSql(drizzleSql`${waits.subjectId}`)}`,
                    drizzleSql`${waits.then}->'params'->>'slot' = to_char(${automations.nextRunAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
                  )
                )
            )
          ),
          after ? gt(automations.id, after) : undefined
        )
      )
      .orderBy(asc(automations.id))
      .limit(COVER_PAGE);
    if (page.length === 0) break;
    checked += page.length;
    const expired = await loadExpiredRuleIds(
      page.map((a) => a.metadata),
      now
    );
    const live = page.filter((a) => {
      const ruleId = ruleIdOfAutomation(a.metadata);
      return !(ruleId && expired.has(ruleId));
    });
    for (const a of live) {
      const r = await armScheduleWait(
        db,
        {
          automationId: a.id,
          ownerId: a.createdBy,
          workspaceId: a.workspaceId ?? null,
          slot: a.nextRunAt,
        },
        now
      );
      if (r?.status !== "created") continue;
      armed += 1;
      if (r.wait.untilAt && r.wait.untilAt.getTime() <= now.getTime()) {
        await judgeWaitNow(r.wait.id);
      }
    }
    if (page.length < COVER_PAGE) break;
    after = page[page.length - 1]!.id;
  }
  if (armed > 0) {
    logger.info(
      { checked, armed },
      "schedule coverage: armed missing slot Waits"
    );
  }
  return { checked, armed };
}
