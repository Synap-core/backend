/**
 * The `count_goal` effect (`builtin:approved-change-is-counted`): a person
 * approved what a run filed in a goal proposed, so the goal's counted checks
 * are measured again shortly after (`@synap/jobs` `goal-count-worker`, which
 * runs `recheckGoal`). Nothing for a proposal with no session, a session in no
 * goal, a goal that is over, or one that counts nothing.
 *
 * The job id comes from the approval's fact, so a second delivery queues
 * nothing more.
 */
import {
  db,
  eq,
  focusSessions,
  projectTracks,
  proposals,
} from "@synap/database";
import { factJobId, getBoss } from "@synap/events";
import {
  GOAL_COUNT_DELAY_SECONDS,
  GOAL_COUNT_QUEUE,
  type GoalCountJobData,
} from "@synap/jobs/workers/goal-count-worker.js";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { LIVE_TRACK_STATUSES } from "@synap-core/types/units";
import { readGoalCriteria } from "../tracks/goal-content.js";
import { goalCountOf } from "../tracks/goal-count-reader.js";

export const countGoalReactionEffect: ReactionEffect = {
  key: "count_goal",
  // A fact rule only: a move asks for nothing.
  async plan() {
    return [];
  },
  async planFact(fact, reaction) {
    const [row] = await db
      .select({
        ownerUserId: focusSessions.userId,
        trackId: projectTracks.id,
        name: projectTracks.name,
        status: projectTracks.status,
        criteria: projectTracks.criteria,
      })
      .from(proposals)
      .innerJoin(focusSessions, eq(focusSessions.id, proposals.sessionId))
      .innerJoin(projectTracks, eq(projectTracks.id, focusSessions.trackId))
      .where(eq(proposals.id, fact.subjectId))
      .limit(1);
    if (!row) return [];
    if (!(LIVE_TRACK_STATUSES as readonly string[]).includes(row.status))
      return [];
    const counts = readGoalCriteria(row.criteria).some(
      (c) => goalCountOf(c.check)?.trackId === row.trackId
    );
    if (!counts) return [];
    return [
      {
        kind: "act",
        target: { subjectType: "track", subjectId: row.trackId },
        to: "count_goal",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: row.ownerUserId,
        detail: { factId: fact.transitionId, reactionId: reaction.id },
        say: {
          name: row.name,
          applied: `Asked for the checks of “${row.name}” to be counted again.`,
        },
      },
    ];
  },
  async apply(write) {
    await getBoss().send(
      GOAL_COUNT_QUEUE,
      { trackId: write.target.subjectId } satisfies GoalCountJobData,
      {
        id: factJobId(
          String(write.detail.factId),
          String(write.detail.reactionId),
          GOAL_COUNT_QUEUE,
          0
        ),
        startAfter: GOAL_COUNT_DELAY_SECONDS,
        retryLimit: 3,
        retryDelay: 60,
      }
    );
    return { status: "applied", transitionIds: [] };
  },
};
