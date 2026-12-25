/**
 * A CRON SLOT FIRES FROM ITS WAIT (W1-S5b, R3 "time as events").
 *
 * Each active cron automation waits for its next slot as one Wait (origin
 * `schedule`, `@synap/database` `schedule-waits.ts`): the exact-time job the
 * waits door sends at `untilAt` evaluates it, the Wait ends `fired`, and its
 * `wait.fired` row is the slot's time fact on the log.
 *
 *  - {@link scheduleRunFlowWaitEffect}, the `run_flow` effect of a schedule
 *    Wait: judges whether the slot still stands, then fires it through
 *    `fireScheduledSlot`, the minute poll's own path: THE run door with THE
 *    claim (`schedule:<automationId>:<slotMs>`), the compare-and-set on
 *    `nextRunAt`, and the next slot's Wait. The poll and the Wait firing one
 *    slot start one run. It runs outside a transaction under the Wait's
 *    claim (the run door commits on its own and sends a job): a runner that
 *    dies is re-sent by the waits tick once the claim ran out, and the run
 *    door's claim keeps that second try from starting a second run.
 *  - {@link coverScheduleWaits}, the waits tick's `schedule` coverage pass:
 *    every active cron automation whose current slot has no waiting Wait
 *    gets one (rows from before S5b, a door that moved the schedule without
 *    re-syncing it).
 *
 * The minute poll (`automation-cron-scheduler.ts`) still fires every slot:
 * it stays one release as the net, S5c retires it. No catch-up either way: a
 * slot missed while the pod was down runs once, the next is computed from now.
 */
import {
  and,
  asc,
  automations,
  db,
  eq,
  gt,
  isNotNull,
  drizzleSql,
  exists,
  not,
  armScheduleWait,
  sameScheduleSlot,
  scheduleWaitSlotOf,
  uuidFromTextSql,
  waits,
  SCHEDULE_WAIT_ORIGIN,
} from "@synap/database";
import { getBoss } from "@synap/events";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { fireScheduledSlot } from "./automation-cron-scheduler.js";
import {
  loadExpiredRuleIds,
  ruleIdOfAutomation,
} from "./automation-trigger-matcher.js";
import type { WaitEffectOutside } from "./waits.js";

const logger = createLogger({ module: "automation-schedule-waits" });

/**
 * How long a firing holds its Wait (`claimWait`): the run door, one update
 * and one Wait take well under it; a runner that died is re-sent after it.
 */
export const SCHEDULE_WAIT_LEASE_SECONDS = 120;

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
 * microseconds), its rule not expired (the predicate the poll and the
 * matcher share). Anything else ended or moved the slot first.
 */
export async function scheduleSlotStanding(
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
 * THE `run_flow` EFFECT OF A SCHEDULE WAIT (registered by apps/api,
 * `registerWaitEffect("run_flow", …)`). A slot that no longer stands is
 * `lost` (the Wait ends `superseded` with the reason, nothing runs); one that
 * stands fires through the poll's path. A slot the poll already took (the
 * claim was held) or the daily cap refused still ends the Wait `fired`: the
 * slot came and was handled, its `skipped` run row is the record.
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
    const handled = await fireScheduledSlot({
      boss: getBoss(),
      automation: standing.automation,
      slot,
      now,
      via: "wait",
    });
    logger.info(
      {
        automationId,
        slot: slot.toISOString(),
        outcome: handled.fired,
        moved: handled.moved,
        nextRunAt: handled.nextRunAt?.toISOString() ?? null,
      },
      "Cron automation slot fired from its Wait"
    );
    return handled.fired.status === "started"
      ? { status: "applied" }
      : { status: "applied", outcomeCode: handled.fired.reason };
  },
};

/** Automations read per page of the coverage pass (keyset on `id`). */
const COVER_PAGE = 500;

/**
 * THE `schedule` COVERAGE PASS (registered by apps/api on the waits tick):
 * every active cron automation with a slot, whose rule has not expired, and
 * that has no waiting Wait on THAT slot, gets one. A waiting Wait on another
 * slot does not count (it ends `superseded` when it comes). The query reads
 * only the automations lacking that Wait, so a pass costs what is missing,
 * not the number of automations. Idempotent: a second pass finds nothing.
 * `checked` counts the automations found lacking a Wait.
 */
export async function coverScheduleWaits(
  now: Date = new Date()
): Promise<{ checked: number; armed: number }> {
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
      if (r?.status === "created") armed += 1;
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
