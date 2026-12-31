/**
 * The `count_goal` effect (`builtin:approved-change-is-counted`): a person
 * approved what a run filed in a goal proposed, so the goal's counted checks
 * are measured again shortly after (`@synap/jobs` `goal-count-worker`, which
 * runs `recheckGoal`). Nothing for a proposal with no session, a session in no
 * goal, a goal that is over, one that counts nothing, or a
 * personal request when somebody else reads the goal.
 */
import {
  db,
  eq,
  focusSessions,
  personalRequestDataSql,
  personalRequestOwner,
  personOfOwner,
  projectTracks,
  proposals,
} from "@synap/database";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { LIVE_TRACK_STATUSES } from "@synap-core/types/units";
import { readGoalCriteria } from "../tracks/goal-content.js";
import { goalCountOf } from "../tracks/goal-count-reader.js";
import { readBySomebodyElse } from "../../utils/read-by-all.js";
import { enqueueGoalCount } from "../tracks/goal-recheck.js";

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
        targetType: proposals.targetType,
        proposalType: proposals.proposalType,
        subjectUserId: proposals.subjectUserId,
        workspaceId: proposals.workspaceId,
        createdBy: proposals.createdBy,
        data: personalRequestDataSql(),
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
    // A personal request is its person's: it moves nothing anybody else sees.
    const owner = personalRequestOwner(row);
    if (owner !== undefined) {
      const person = owner && (await personOfOwner(db, owner));
      if (!person || (await readBySomebodyElse("track", row.trackId, person)))
        return [];
    }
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
    await enqueueGoalCount(
      write.target.subjectId,
      String(write.detail.factId),
      String(write.detail.reactionId)
    );
    return { status: "applied", transitionIds: [] };
  },
};
