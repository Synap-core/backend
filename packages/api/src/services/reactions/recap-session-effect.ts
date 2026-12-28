/**
 * The `recap_session` effect (`builtin:ended-event-gets-its-recap`): a session
 * that reached its `post` stage gets ONE recap job (queue `session-recap`,
 * `session-recap/run-session-recap.ts`). An act: the job id comes from the
 * fact, so a second delivery queues nothing more. A failed send throws, so
 * the reactions job retries it.
 *
 * Only queued here: the recap asks the AI, which must not hold the reactions
 * queue.
 */
import { factJobId, getBoss } from "@synap/events";
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import {
  SESSION_RECAP_QUEUE,
  type SessionRecapJob,
} from "@synap/jobs/workers/session-recap.js";
import { readEffectTarget } from "./effect-targets.js";

/** Queue the recap of this session for this fact; false when it already was. */
export async function enqueueSessionRecap(
  job: SessionRecapJob,
  factId: string
): Promise<boolean> {
  // pg-boss answers null when a job with this id exists.
  return (
    (await getBoss().send(SESSION_RECAP_QUEUE, job, {
      id: factJobId(factId, "recap_session", SESSION_RECAP_QUEUE, 0),
    })) !== null
  );
}

const recapSessionEffect: TargetedEffect<"recap_session"> = {
  key: "recap_session",
  async planFor(target, _params, source) {
    if (target.subjectType !== "focus_session") return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    return {
      kind: "act",
      target,
      to: "recap_session",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: {
        factId: source.transition.transitionId,
        // Who moved it: the recap reads and posts as them.
        userId: source.transition.userId,
        workspaceId: source.transition.workspaceId ?? null,
      },
      say: {
        name: facts.name ?? "",
        applied: `Asked for the recap of “${facts.name ?? "it"}”.`,
      },
    };
  },
  async apply(write) {
    const queued = await enqueueSessionRecap(
      {
        sessionId: write.target.subjectId,
        userId: String(write.detail.userId),
        workspaceId: write.detail.workspaceId as string | null,
      },
      String(write.detail.factId)
    );
    return queued
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const recapSessionReactionEffect =
  targetedReactionEffect(recapSessionEffect);
