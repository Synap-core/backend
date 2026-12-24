/**
 * A CRON AUTOMATION'S SLOT IS A WAIT (W1-S5b, R3 "time as events"): an
 * active cron automation waits for its next slot as one Wait, so the slot
 * firing is a `wait.fired` fact on the log, on time (the exact-time job
 * `scheduleWaitDueJobs` sends at `untilAt`):
 *
 *   subject  the automation (`automation`, a Wait-only subject type);
 *   until    `{ date: <slot> }`, the instant `automations.next_run_at` holds
 *            (one millisecond later at midnight UTC, see `scheduleWaitInput`);
 *   then     `run_flow` with `{ automationId, slot }`: its run starts through
 *            the run door with THE claim the minute poll takes
 *            (`schedule:<automationId>:<slotMs>`), so the poll and the Wait
 *            firing one slot start one run (jobs
 *            `automation-schedule-waits.ts`, registered by apps/api);
 *   origin   `schedule`. No lapse.
 *
 * Whether the slot still stands (the automation still active and cron, its
 * `next_run_at` still this slot, its rule not expired) is judged when it
 * fires; a Wait that no longer stands ends `superseded`. The doors that move
 * the schedule also re-sync here ({@link syncScheduleWaits}), so an edit or a
 * pause ends the old Wait at once (`cancelled`) instead of at its slot.
 *
 * Every write is best effort and never throws: the minute poll still fires
 * every slot (S5c retires it), and the waits tick's coverage pass arms what
 * a door missed. Writes go through the one door (`waits-service.ts`).
 */
import { and, eq, inArray } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { waitUntilNeedsZone, type WaitEffect } from "@synap-core/types/waits";
import type * as schema from "../../schema/index.js";
import { automations } from "../../schema/automations.js";
import { waits } from "../../schema/waits.js";
import {
  cancelWait,
  createWait,
  type CreateWaitInput,
  type CreateWaitResult,
} from "./waits-service.js";

const logger = createLogger({ module: "schedule-waits" });

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The `origin` of a cron slot's Wait. */
export const SCHEDULE_WAIT_ORIGIN = "schedule";

/** One slot of one automation, as its Wait names it. */
export interface ScheduleWaitSlot {
  automationId: string;
  /** The owner (`automations.created_by`): the Wait's facts are theirs. */
  ownerId: string;
  workspaceId: string | null;
  /** The slot: `automations.next_run_at`. */
  slot: Date;
}

/** The Wait one slot makes. Pure. */
export function scheduleWaitInput(s: ScheduleWaitSlot): CreateWaitInput {
  const at = s.slot.toISOString();
  // THE ONE DATE RULE reads an instant at midnight UTC as a whole DAY, due at
  // the start of the OWNER's day (hours early east of UTC, late west of it).
  // Such a slot waits one millisecond later, so its date is always an
  // instant; the slot itself rides in `params` (what the standing check and
  // the claim read).
  const due = waitUntilNeedsZone({ date: at })
    ? new Date(s.slot.getTime() + 1).toISOString()
    : at;
  return {
    userId: s.ownerId,
    workspaceId: s.workspaceId,
    subjectType: "automation",
    subjectId: s.automationId,
    until: { date: due },
    then: {
      kind: "run_flow",
      params: { automationId: s.automationId, slot: at },
    },
    origin: SCHEDULE_WAIT_ORIGIN,
  };
}

/** The slot a schedule Wait's effect names, or null when it names none. */
export function scheduleWaitSlotOf(
  effect: Pick<WaitEffect, "params"> | null | undefined
): Date | null {
  const raw = effect?.params?.slot;
  if (typeof raw !== "string") return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * Arm one slot's Wait (idempotent: the one already waiting on that slot is
 * returned, `exists`). Never throws: a refused or failed arm is logged and
 * answered null (the poll and the coverage pass are the net). Inside a
 * caller's transaction it runs in its own savepoint, so a failure never
 * aborts the caller's write.
 */
export async function armScheduleWait(
  db: Db | Tx,
  s: ScheduleWaitSlot,
  now: Date = new Date()
): Promise<CreateWaitResult | null> {
  try {
    const r = await createWait(db, scheduleWaitInput(s), now);
    if (r.status === "invalid") {
      logger.warn(
        { automationId: s.automationId, message: r.message },
        "schedule wait: its slot could not be armed (the poll still fires it)"
      );
    }
    return r;
  } catch (err) {
    logger.warn(
      { err, automationId: s.automationId },
      "schedule wait: arming failed (the poll and the coverage pass are the net)"
    );
    return null;
  }
}

/** A waiting schedule Wait of one automation: its id and the slot it waits for. */
export interface WaitingScheduleWait {
  id: string;
  automationId: string;
  slot: Date | null;
}

/** The waiting schedule Waits of these automations (the subject index). */
export async function waitingScheduleWaits(
  db: Db | Tx,
  automationIds: readonly string[]
): Promise<WaitingScheduleWait[]> {
  const ids = [...new Set(automationIds)];
  if (ids.length === 0) return [];
  const rows = await (db as Db)
    .select({ id: waits.id, subjectId: waits.subjectId, then: waits.then })
    .from(waits)
    .where(
      and(
        eq(waits.state, "waiting"),
        eq(waits.subjectType, "automation"),
        inArray(waits.subjectId, ids),
        eq(waits.origin, SCHEDULE_WAIT_ORIGIN)
      )
    );
  return rows.map((r) => ({
    id: r.id,
    automationId: r.subjectId,
    slot: scheduleWaitSlotOf(r.then),
  }));
}

/** Two slots are one when they fall in the same millisecond (`next_run_at` keeps microseconds). */
export function sameScheduleSlot(a: Date | null, b: Date | null): boolean {
  return a != null && b != null && a.getTime() === b.getTime();
}

/**
 * RE-SYNC one automation's slot Wait after a door moved its schedule or its
 * status (create, activate, edit, pause, archive): read the row as it now
 * stands; an active cron row with a slot gets that slot's Wait, and every
 * other waiting schedule Wait of it ends `cancelled` (`schedule_moved` when
 * another slot replaced it, `schedule_stopped` when nothing is scheduled).
 * Never throws (logged): the Wait's own standing check, when it fires, and
 * the coverage pass are the net under a sync that failed.
 */
export async function syncScheduleWaits(
  db: Db | Tx,
  automationId: string,
  now: Date = new Date()
): Promise<void> {
  if (!isUuid(automationId)) return;
  if (automationId) return; // NEGCTL-C
  try {
    // Its own transaction (a savepoint inside a caller's): a failed read or
    // write never aborts the caller's.
    await (db as Db).transaction((tx) => syncInTx(tx, automationId, now));
  } catch (err) {
    logger.warn(
      { err, automationId },
      "schedule wait: re-sync failed (its standing check and the coverage pass are the net)"
    );
  }
}

async function syncInTx(
  db: Tx,
  automationId: string,
  now: Date
): Promise<void> {
  const [row] = await db
    .select({
      id: automations.id,
      status: automations.status,
      triggerType: automations.triggerType,
      nextRunAt: automations.nextRunAt,
      createdBy: automations.createdBy,
      workspaceId: automations.workspaceId,
    })
    .from(automations)
    .where(eq(automations.id, automationId))
    .limit(1);
  const slot =
    row?.status === "active" && row.triggerType === "cron"
      ? (row.nextRunAt ?? null)
      : null;
  for (const w of await waitingScheduleWaits(db, [automationId])) {
    if (slot && sameScheduleSlot(w.slot, slot)) continue;
    await cancelWait(
      db,
      {
        id: w.id,
        outcomeCode: slot ? "schedule_moved" : "schedule_stopped",
      },
      now
    );
  }
  if (row && slot) {
    await armScheduleWait(
      db,
      {
        automationId: row.id,
        ownerId: row.createdBy,
        workspaceId: row.workspaceId ?? null,
        slot,
      },
      now
    );
  }
}
