/**
 * The `tell_other_rooms` effect (`builtin:edited-thing-told-in-its-rooms`,
 * `builtin:moved-thing-told-in-its-rooms`): a thing or a document changed, so
 * every other room that names it gets a line (`tell-other-rooms.ts`).
 *
 * Only queued here, one job per change (queue `tell-other-rooms`): asking who
 * may read it, room by room, must not hold the reactions queue. An act: the job
 * id comes from the fact, so a second delivery queues nothing more. A failed
 * send throws and the reactions job retries.
 */
import { factJobId, getBoss } from "@synap/events";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import type {
  PlannedAct,
  ReactionTrigger,
} from "@synap/jobs/utils/reactions.js";
import {
  isNamedInARoom,
  namedItemOf,
  roomsNaming,
} from "@synap/jobs/utils/rooms-naming.js";
import {
  TELL_OTHER_ROOMS_QUEUE,
  type TellOtherRoomsJob,
} from "@synap/jobs/workers/tell-other-rooms.js";

async function tellingOf(t: ReactionTrigger): Promise<PlannedAct[]> {
  const item = namedItemOf(t);
  // Read again: another rule may have queued this job.
  if (!item || !(await isNamedInARoom(item))) return [];
  return [
    {
      kind: "act",
      target: item,
      to: "tell_other_rooms",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: t.userId,
      detail: { factId: t.transitionId, sessionId: t.sessionId ?? null },
      say: {
        name: item.subjectType === "document" ? "a document" : "a thing",
        applied: "Told the other rooms that name it that it changed.",
      },
    },
  ];
}

/** Queue the telling of this change; false when it already was. */
async function enqueueTellOtherRooms(job: TellOtherRoomsJob): Promise<boolean> {
  // pg-boss answers null when a job with this id exists.
  return (
    (await getBoss().send(TELL_OTHER_ROOMS_QUEUE, job, {
      id: factJobId(job.factId, "tell_other_rooms", TELL_OTHER_ROOMS_QUEUE, 0),
    })) !== null
  );
}

export const tellOtherRoomsReactionEffect: ReactionEffect = {
  key: "tell_other_rooms",
  plan: tellingOf,
  planFact: tellingOf,
  async apply(write) {
    const item = namedItemOf(write.target);
    if (!item) return { status: "unchanged" };
    const sessionId = write.detail.sessionId as string | null;
    if ((await roomsNaming(item, sessionId)).length === 0) {
      return { status: "unchanged" };
    }
    const queued = await enqueueTellOtherRooms({
      ...item,
      factId: String(write.detail.factId),
      sessionId,
    });
    return queued
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
