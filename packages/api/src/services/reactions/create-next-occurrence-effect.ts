/**
 * The `create_next_occurrence` effect (an explicit-target effect): a
 * repeating thing that was closed gets its ONE next item through THE
 * next-item door (`createNextOccurrence`, @synap/database). Built-in rule
 * `builtin:closed-repeat-makes-next` (`@synap/jobs` reactions) applies it on
 * the thing's own move into done or lost from an open category; it replaces
 * the `repeat-next` reactor that hung off the status door's event and queued
 * a `REPEAT_NEXT_QUEUE` job.
 *
 * An ACT (`kind: "act"`): it makes an item and moves no status, so D3 never
 * applies and the same act twice on one target is one write.
 *
 * RE-READ, NEVER TRUSTED. The plan reads the thing again: it must still
 * exist, still carry a `repeat`, and still stand closed (a thing reopened
 * since its close plans nothing). The door re-checks all of it at the apply.
 *
 * EXACTLY ONE NEXT ITEM is the door's (the unique index of 0523), not this
 * effect's: a redelivered move, a retried job or the past-due sweep racing
 * the close all reach the door, and the loser answers `exists`, which is
 * `unchanged` here. A made item is announced to the reactors (`action:
 * create`) by the same helper the past-due sweep uses.
 *
 * WHEN IT CLOSED: the move's `occurredAt` (a backdated close says so), the
 * date the door counts the next slot from for a rule that repeats from the
 * close.
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import {
  and,
  createNextOccurrence,
  db,
  defaultRepeatNextDeps,
  drizzleSql,
  entities,
  eq,
  eventRepository,
  isNull,
  type CreateNextOccurrenceResult,
} from "@synap/database";
import { REPEAT_PROPERTY } from "@synap-core/types/repeat";
import {
  targetedReactionEffect,
  type ReactionEffectOutcome,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { announceNextOccurrence } from "@synap/jobs/workers/repeat-next.js";

const CLOSED = ["done", "lost"];

/** What the door's answer means for the rule's log. Pure. */
export function outcomeOfNextOccurrence(
  result: CreateNextOccurrenceResult
): ReactionEffectOutcome {
  switch (result.status) {
    case "created":
      return { status: "applied", transitionIds: [] };
    case "exists":
      return { status: "unchanged" };
    case "skipped":
      // Gone, its rule removed, or reopened between the plan and the apply:
      // a person's change since the close wins.
      if (
        result.reason === "not_found" ||
        result.reason === "no_repeat" ||
        result.reason === "not_closed"
      ) {
        return { status: "moved_meanwhile", detail: result.reason };
      }
      // The door's own no (the series ended, no due date, an invalid rule,
      // the previous item still open): said in the log, never retried.
      return {
        status: "refused",
        detail: result.detail
          ? `${result.reason}: ${result.detail}`
          : result.reason,
      };
  }
}

export const nextItemEffect: TargetedEffect<"create_next_occurrence"> = {
  key: "create_next_occurrence",
  async planFor(target) {
    // Only a thing repeats.
    if (target.subjectType !== "entity") return null;
    const [row] = await db
      .select({
        userId: entities.userId,
        workspaceId: entities.workspaceId,
        title: entities.title,
        statusCategory: entities.statusCategory,
      })
      .from(entities)
      .where(
        and(
          eq(entities.id, target.subjectId),
          isNull(entities.deletedAt),
          drizzleSql`${entities.properties} ? ${REPEAT_PROPERTY}`
        )
      )
      .limit(1);
    if (!row || !row.statusCategory || !CLOSED.includes(row.statusCategory)) {
      return null;
    }
    const name = row.title?.trim() || null;
    return {
      kind: "act",
      target,
      to: "create_next_occurrence",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: row.userId,
      detail: { workspaceId: row.workspaceId },
      say: {
        name: name ?? "",
        applied: name
          ? `Made the next “${name}”.`
          : "Made its next occurrence.",
      },
    };
  },
  async apply(write, ctx) {
    const closedAt = new Date(ctx.transition.occurredAt);
    const result = await createNextOccurrence(
      {
        entityId: write.target.subjectId,
        reason: "closed",
        ...(Number.isNaN(closedAt.getTime()) ? {} : { closedAt }),
      },
      defaultRepeatNextDeps(db, eventRepository)
    );
    await announceNextOccurrence(result);
    return outcomeOfNextOccurrence(result);
  },
};

export const createNextOccurrenceReactionEffect =
  targetedReactionEffect(nextItemEffect);
