/**
 * THE writer of `automations.status` once an automation exists (tripwire
 * `automation-status-one-writer`). A compare-and-set: only rows standing in
 * one of `from` that `AUTOMATION_TRANSITIONS` lets reach `to` move, so a
 * concurrent pause, archive or fix is never overwritten. A row is BORN with
 * its status (`statusAtCreate`), which is not a move.
 *
 * A schedule fires only from its slot's Wait, so a moved cron automation's
 * Wait is re-synced here, in the move's own transaction: every door arms on
 * the way to active and disarms on the way out. A restarted schedule waits for
 * its NEXT slot: one that passed while it was off is dropped, never run late
 * because someone switched it back on.
 *
 * `error_message` says why the pod stopped it. Turning it on clears it, and so
 * does a pause of a live one that gives no reason: the page shows a paused
 * one's reason, never that of an earlier stop. Saving it again with the status
 * it has, or pausing one the pod had stopped, keeps the reason.
 */
import { and, eq, inArray, is, SQL, sql as drizzleSql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  AUTOMATION_TRANSITIONS,
  canTransition,
  type AutomationStatusValue,
} from "@synap-core/types/units";
import type * as schema from "../../schema/index.js";
import { automations } from "../../schema/automations.js";
import { syncScheduleWaits } from "../waits/schedule-waits.js";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** An automation's other columns, written in the same statement. */
export type AutomationColumnsPatch = Omit<
  PgUpdateSetSource<typeof automations>,
  "status" | "id"
>;

export interface SetAutomationStatusInput {
  id?: string;
  /** A set-based predicate, ANDed with `id` when both are given. */
  where?: SQL;
  /** The status(es) the caller read: the compare-and-set. */
  from: AutomationStatusValue | readonly AutomationStatusValue[];
  to: AutomationStatusValue;
  set?: AutomationColumnsPatch;
  /**
   * This pause is the playbook's, not a person's: mark it, so the playbook
   * coming back resumes it. Every other move clears the mark.
   */
  pausedWithPlaybook?: true;
}

/** `automations.metadata` key: paused because its playbook is not live. */
export const PAUSED_WITH_PLAYBOOK = "pausedWithPlaybook" as const;

/**
 * The metadata a move writes. The mark says who made the LAST move, so any
 * move drops it (a person's switch, whichever door it came through) and only
 * the playbook's own pause sets it.
 */
function movedMetadata(input: SetAutomationStatusInput): SQL {
  const given = input.set?.metadata;
  const base =
    given === undefined || given === null
      ? drizzleSql`${automations.metadata}`
      : is(given, SQL)
        ? given
        : drizzleSql`${JSON.stringify(given)}::jsonb`;
  // `-` refuses a jsonb that is no object (a stored null): left as it is.
  const unmarked = drizzleSql`case when jsonb_typeof(${base}) = 'object' then (${base}) - ${PAUSED_WITH_PLAYBOOK}::text else ${base} end`;
  return input.pausedWithPlaybook
    ? drizzleSql`coalesce(nullif(${base}, 'null'::jsonb), '{}'::jsonb) || jsonb_build_object(${PAUSED_WITH_PLAYBOOK}::text, true)`
    : unmarked;
}

/**
 * The slot a move to active keeps: none when it passed while the row was off
 * (the re-sync then plans the next one). A row already active keeps an overdue
 * slot: that one is late because the POD was off, and still runs once.
 */
const RESTARTED_SLOT = drizzleSql<Date | null>`case when ${automations.status} <> 'active' and ${automations.nextRunAt} <= now() then null else ${automations.nextRunAt} end`;

/** A row the move wrote. */
export interface MovedAutomation {
  id: string;
  name: string;
  status: AutomationStatusValue;
}

/** Moves the matching rows; returns the rows it wrote (none when they moved meanwhile). */
export async function setAutomationStatus(
  db: Db | Tx,
  input: SetAutomationStatusInput
): Promise<MovedAutomation[]> {
  if (!input.id && !input.where) {
    throw new Error("setAutomationStatus needs an id or a where");
  }
  const read: readonly AutomationStatusValue[] =
    typeof input.from === "string" ? [input.from] : input.from;
  const from = read.filter((s) =>
    canTransition(AUTOMATION_TRANSITIONS, s, input.to)
  );
  if (from.length === 0) return [];
  // A caller's transaction nests this one as a savepoint.
  return (db as Db).transaction(async (tx) => {
    const moved = await tx
      .update(automations)
      .set({
        updatedAt: new Date(),
        ...(input.to === "active" ? { nextRunAt: RESTARTED_SLOT } : {}),
        ...(input.to === "active"
          ? {
              errorMessage: drizzleSql`case when ${automations.status} = 'active' then ${automations.errorMessage} end`,
            }
          : {}),
        ...(input.to === "paused"
          ? {
              errorMessage: drizzleSql`case when ${automations.status} <> 'active' then ${automations.errorMessage} end`,
            }
          : {}),
        ...input.set,
        metadata: movedMetadata(input),
        status: input.to,
      })
      .where(
        and(
          input.id ? eq(automations.id, input.id) : undefined,
          input.where,
          inArray(automations.status, from)
        )
      )
      .returning({
        id: automations.id,
        name: automations.name,
        status: automations.status,
        triggerType: automations.triggerType,
      });
    for (const row of moved) {
      if (row.triggerType === "cron") await syncScheduleWaits(tx, row.id);
    }
    return moved.map(({ id, name, status }) => ({ id, name, status }));
  });
}
