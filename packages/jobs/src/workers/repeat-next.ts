/**
 * Recurring items (time plan slice 11): the two WHENs that call the ONE
 * next-item door, `createNextOccurrence` (@synap/database).
 *
 *   REPEAT_NEXT_QUEUE           one item was closed (done or lost). Its
 *                               producer was the api's `repeat-next` reactor,
 *                               now the built-in rule
 *                               `builtin:closed-repeat-makes-next` (its
 *                               `create_next_occurrence` effect calls the door
 *                               itself). The worker stays to drain the jobs
 *                               queued before that change; remove it a
 *                               release later.
 *   REPEAT_PAST_DUE_SCAN_QUEUE  hourly: the repeating items still open after
 *                               their due date (`listLateRepeatCandidates`, a
 *                               bounded read of the dated index), each handed
 *                               to the same door with reason `past_due`.
 *
 * Exactly one next item is the door's and the database's job (unique index
 * 0523), so a retried or doubled job is harmless: it answers `exists`.
 * A created item is emitted to the reactors (`action: create`), as the
 * automation `entity_create` output does, so rules see it.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  eventRepository,
  createNextOccurrence,
  defaultRepeatNextDeps,
  listLateRepeatCandidates,
  type CreateNextOccurrenceResult,
} from "@synap/database";
import { emitSideEffects } from "@synap/events";
import type { RepeatNextJob } from "@synap-core/types/repeat";

/** One item's next item (payload `RepeatNextJob`); drained, no producer left (see the header). */
export const REPEAT_NEXT_QUEUE = "repeat.next";

/** The hourly sweep for late repeating items. */
export const REPEAT_PAST_DUE_SCAN_QUEUE = "repeat.past-due-scan";

/** Every hour at :07 (off the top of the hour, where other crons sit). */
export const REPEAT_PAST_DUE_SCAN_CRON = "7 * * * *";

const logger = createLogger({ module: "repeat-next" });

/**
 * A next item that was made is told to the reactors (`action: create`), so
 * rules see it. Shared with the `create_next_occurrence` effect (api).
 */
export async function announceNextOccurrence(
  result: CreateNextOccurrenceResult
): Promise<void> {
  if (result.status !== "created") return;
  await emitSideEffects({
    subjectType: "entity",
    action: "create",
    subjectId: result.nextId,
    userId: result.created.userId,
    workspaceId: result.created.workspaceId,
    data: {
      profileSlug: result.created.profileSlug,
      createdProperties: result.created.propertyKeys,
    },
  });
}

/** One item's next item. */
export async function handleRepeatNext(
  job: RepeatNextJob
): Promise<CreateNextOccurrenceResult | null> {
  if (!job?.entityId) return null;
  const closedAt = job.closedAt ? new Date(job.closedAt) : undefined;
  const result = await createNextOccurrence(
    {
      entityId: job.entityId,
      reason: job.reason === "past_due" ? "past_due" : "closed",
      ...(closedAt && !Number.isNaN(closedAt.getTime()) ? { closedAt } : {}),
    },
    defaultRepeatNextDeps(db, eventRepository)
  );
  if (result.status === "created") {
    logger.info(
      { entityId: job.entityId, nextId: result.nextId, due: result.due },
      "repeat: next item made"
    );
  }
  await announceNextOccurrence(result);
  return result;
}

/** The hourly sweep: each late repeating item through the same door. */
export async function handleRepeatPastDueScan(now: Date = new Date()): Promise<{
  candidates: number;
  created: number;
  failed: number;
}> {
  const ids = await listLateRepeatCandidates(db, now);
  const deps = defaultRepeatNextDeps(db, eventRepository);
  let created = 0;
  let failed = 0;
  for (const entityId of ids) {
    try {
      const result = await createNextOccurrence(
        { entityId, reason: "past_due", now },
        deps
      );
      if (result.status === "created") created += 1;
      await announceNextOccurrence(result);
    } catch (err) {
      // One item failing never stops the sweep; it is looked at again next hour.
      failed += 1;
      logger.error({ err, entityId }, "repeat: past-due next item FAILED");
    }
  }
  if (ids.length > 0) {
    logger.info(
      { candidates: ids.length, created, failed },
      "repeat: past-due sweep"
    );
  }
  return { candidates: ids.length, created, failed };
}
