/**
 * Recurring items (time plan slice 11): the CLOSE half of "create the next
 * one when due". When an item's own lifecycle moves INTO a `done` or `lost`
 * category (from any other), and the item carries a `repeat`, ONE job is
 * enqueued: `REPEAT_NEXT_QUEUE` (@synap/jobs `workers/repeat-next.ts`), whose
 * worker calls the one next-item door `createNextOccurrence`.
 *
 * THE SEAM: the status door's transition (`entity.transition.completed`,
 * fanned out with `action: 'transition'`), the same seam the decision-ask
 * reactor reads. A role's move is not the item's close (`role` set): skipped.
 *
 * IDEMPOTENT by construction, not by this reactor: a redelivered transition,
 * a close racing the past-due sweep or two workers all reach the door, and
 * the unique index of migration 0523 lets exactly one next item exist.
 *
 * DOES NOT CATCH. A failed enqueue is a failed delivery: the transition
 * outbox records it and the sweeper delivers it again (`fanOutSideEffects`
 * reports it per reactor), so a lost close never silently loses a next item.
 */

import { createLogger } from "@synap-core/core";
import { registerReactor, type Reactor } from "@synap/events";
import { db, entities, and, eq, isNull, drizzleSql } from "@synap/database";
import { REPEAT_PROPERTY, type RepeatNextJob } from "@synap-core/types/repeat";
import { REPEAT_NEXT_QUEUE } from "@synap/jobs/workers/repeat-next.js";

const logger = createLogger({ module: "repeat-reactor" });

const CLOSED = new Set(["done", "lost"]);

/** True for the item's own move into a closed category from an open one. */
export function isRepeatClose(
  data: Record<string, unknown> | undefined
): boolean {
  if (!data) return false;
  if (data.role !== null && data.role !== undefined) return false;
  const to = typeof data.category === "string" ? data.category : null;
  const from = typeof data.fromCategory === "string" ? data.fromCategory : null;
  return to !== null && CLOSED.has(to) && (from === null || !CLOSED.has(from));
}

export const repeatNextReactor: Reactor = {
  id: "repeat-next",
  match: (payload) =>
    payload.subjectType === "entity" &&
    payload.action === "transition" &&
    isRepeatClose(payload.data),
  async handler(payload, deps) {
    // One primary-key read: only an item that carries a rule costs a job.
    const [row] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.id, payload.subjectId),
          isNull(entities.deletedAt),
          drizzleSql`${entities.properties} ? ${REPEAT_PROPERTY}`
        )
      )
      .limit(1);
    if (!row) return;
    // When the close happened (a backdated move says so), else when recorded.
    const recordedAt = payload.data?.occurredAt ?? payload.data?.recordedAt;
    const job: RepeatNextJob = {
      entityId: row.id,
      reason: "closed",
      ...(typeof recordedAt === "string" ? { closedAt: recordedAt } : {}),
    };
    // No singletonKey: a duplicate job is harmless (the door answers
    // `exists`), and a dedup window could drop a wanted close.
    await deps.boss.send(REPEAT_NEXT_QUEUE, job);
    logger.debug({ entityId: row.id }, "repeat: next item queued on close");
  },
};

let registered = false;

/** Register the reactor. Called once at API boot (background starters). */
export function registerRepeatNextReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(repeatNextReactor);
  logger.info("Registered repeat-next reactor");
}
