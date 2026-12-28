/**
 * The `roll_up` effect of the reactions reactor (pod default 1, "roll up along
 * `part_of`"): a thing moved into done or lost → every parent a declared
 * relation links it to → when every NON-lost part of that parent is done and at
 * least one is (decision D5), the parent moves to the declared status (else its
 * next one) through THE thing's door (`moveStatus`), as the `system`, with the
 * reaction's `cause`.
 *
 *   - Every level works: the parent's move is itself a transition, which
 *     rolls up its own parent when the declaration chains (`chains: true`),
 *     down to the reactor's depth cap.
 *   - A person's move wins: the write is a compare-and-set from the status
 *     the plan read (`expectedFrom`), and a miss is skipped `moved_meanwhile`.
 *   - D3: a move into done or lost is PROPOSED (`propose`, the pod files an
 *     `entity/transition` for the parent's owner) unless the declaration
 *     opts out (`terminal: "apply"`). Its approval replays the move with the
 *     same `cause` (`executors/entity-transition.ts`).
 *
 * The parts are read by THE parts reader (`readPartsRollups`, beside the
 * other roll-ups in `status-rollup.ts`), which `statusOf`'s "3 of 5 done"
 * reads too. The decision itself is pure (`rollupProgress`,
 * `@synap-core/types/relations`).
 *
 * ALONG `spawned_for` (R5b, `builtin:lane-delivers-to-parent`): a session
 * closed done → the ONE output of its parent it was spawned for → met by the
 * lane's own delivery of that key, through the done door of a child's
 * delivery (`satisfyStageSlotsFromChild`, with the rule's `cause`). The plan
 * and the write are the lane's own (`focus-sessions/lane-rollup.ts`); a miss
 * is said in its log, as the reactor it replaced did. The rule applies it
 * (`terminal: "apply"`): a lane's delivery is never proposed.
 *
 * Its door lives here, in @synap/api, so apps/api fills the effect's slot in
 * @synap/jobs at boot (`registerReactionEffect`).
 */
import {
  and,
  db,
  entities,
  eq,
  isNull,
  relations,
  resolveStatusMoveTarget,
} from "@synap/database";
import {
  findLifecycleOption,
  lifecycleOptionLabel,
} from "@synap-core/types/lifecycle";
import { rollupTarget } from "@synap-core/types/relations";
import type {
  ReactionEffect,
  ReactionEffectOutcome,
} from "@synap/jobs/utils/reaction-effects.js";
import type {
  PlannedWrite,
  ReactionDeclaration,
} from "@synap/jobs/utils/reactions.js";
import { moveStatus, type MoveStatusResult } from "../lifecycle/move-status.js";
import { readPartsRollups } from "../status/status-rollup.js";
import {
  applyLaneRollup,
  logRollupMiss,
  planLaneRollup,
  type LaneRollupWrite,
} from "../focus-sessions/lane-rollup.js";

/** The pod's mark on a proposal a reaction filed (`proposals.created_by`). */
export const REACTION_PROPOSAL_AUTHOR = "system:reactions" as const;

type RelationVia = Extract<ReactionDeclaration["via"], { link: "relation" }>;

function relationOf(r: ReactionDeclaration): RelationVia | null {
  return r.via.link === "relation" ? r.via : null;
}

/**
 * The parents the moved thing is a part of, through the declared pair, and
 * only in the space the rule belongs to (`reactionRuleScope`: its relation's
 * space, else the pod). A rule declared in one space never moves a record of
 * another: the relation is matched by its slug, which any space may reuse.
 */
async function parentsOf(
  childId: string,
  via: RelationVia,
  ruleWorkspaceId: string | null
) {
  const childCol =
    via.parent === "target"
      ? relations.sourceEntityId
      : relations.targetEntityId;
  const parentCol =
    via.parent === "target"
      ? relations.targetEntityId
      : relations.sourceEntityId;
  const parentProfile =
    via.parent === "target" ? via.targetProfileId : via.sourceProfileId;
  return db
    .selectDistinct({
      id: entities.id,
      title: entities.title,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
    })
    .from(relations)
    .innerJoin(entities, eq(entities.id, parentCol))
    .where(
      and(
        eq(relations.type, via.relation),
        eq(childCol, childId),
        eq(entities.profileId, parentProfile),
        isNull(entities.deletedAt),
        ruleWorkspaceId ? eq(entities.workspaceId, ruleWorkspaceId) : undefined
      )
    );
}

/** What the door said → the reactor's outcome. A refusal is never thrown. */
function outcomeOf(
  r: MoveStatusResult,
  write: PlannedWrite
): ReactionEffectOutcome {
  switch (r.status) {
    case "moved":
      return { status: "applied", transitionIds: [r.transition.transitionId] };
    case "unchanged":
      return { status: "unchanged" };
    case "conflict":
      return {
        status: "moved_meanwhile",
        detail: `It is no longer ${write.expectedFrom ?? "unset"}: it was moved to ${r.actual ?? "none"} meanwhile.`,
      };
    case "proposed":
      return { status: "proposed", proposalId: r.proposalId };
    case "denied":
      return { status: "refused", detail: r.reason };
    case "refused":
      return { status: "refused", detail: r.reason };
  }
}

/** A lane's write, as its plan put it on the write (`detail.lane`). */
function laneOf(write: PlannedWrite): LaneRollupWrite | null {
  const lane = (write.detail as { lane?: LaneRollupWrite }).lane;
  return lane ?? null;
}

/** A closed lane → the parent output it was spawned for (R5b). */
async function planLane(sessionId: string): Promise<PlannedWrite[]> {
  const plan = await planLaneRollup(sessionId);
  if (plan.status !== "planned") {
    logRollupMiss(sessionId, plan);
    return [];
  }
  const lane: LaneRollupWrite = {
    childSessionId: plan.childSessionId,
    parentSessionId: plan.parentSessionId,
    ownerUserId: plan.ownerUserId,
    key: plan.key,
    parentLabel: plan.parentLabel,
    childLabel: plan.childLabel,
    expectedFrom: plan.expectedFrom,
    crossSpace: plan.crossSpace,
  };
  const name = lane.parentLabel?.trim() || lane.key;
  return [
    {
      target: {
        subjectType: "slot",
        subjectId: `${lane.parentSessionId}/${lane.key}`,
      },
      to: "done",
      toCategory: "done",
      expectedFrom: lane.expectedFrom,
      ownerUserId: lane.ownerUserId,
      detail: { lane },
      say: {
        name,
        applied: `Met \u201c${name}\u201d: the session started for it delivered it.`,
      },
    },
  ];
}

export const rollUpReactionEffect: ReactionEffect = {
  key: "roll_up",
  async plan(t, reaction) {
    if (reaction.do.effect !== "roll_up") return [];
    if (reaction.via.link === "spawned_for") {
      return t.subjectType === "focus_session" ? planLane(t.subjectId) : [];
    }
    const via = relationOf(reaction);
    if (t.subjectType !== "entity" || !via) return [];
    const declaredTo = reaction.do.to;
    const parents = await parentsOf(
      t.subjectId,
      via,
      reaction.declaredOn?.workspaceId ?? null
    );
    if (parents.length === 0) return [];
    // The roll-up decides on EVERY part (server code: no reader floor).
    const parts = await readPartsRollups({
      parentIds: parents.map((p) => p.id),
      relation: via.relation,
      parentEnd: via.parent,
      viewer: null,
    });
    const writes: PlannedWrite[] = [];
    for (const parent of parents) {
      const progress = parts.get(parent.id)?.progress;
      if (!progress?.ready) continue;
      const resolved = await resolveStatusMoveTarget(db, {
        entityId: parent.id,
      });
      if (!resolved.ok) continue;
      const { target } = resolved;
      const to = rollupTarget({
        options: target.lifecycle.options,
        current: target.current,
        ...(declaredTo ? { to: declaredTo } : {}),
      });
      if (!to || to === target.current) continue;
      const option = findLifecycleOption(target.lifecycle, to);
      if (!option) continue;
      const toCategory = option.category;
      const name = parent.title?.trim() || "Untitled";
      writes.push({
        target: { subjectType: "entity", subjectId: parent.id },
        to,
        toCategory,
        expectedFrom: target.current,
        ownerUserId: parent.userId,
        detail: {
          entityId: parent.id,
          workspaceId: parent.workspaceId,
          done: progress.done,
          of: progress.of,
          lost: progress.lost,
        },
        say: {
          name,
          applied: `Moved \u201c${name}\u201d to ${lifecycleOptionLabel(option)}: every part of it is done.`,
        },
      });
    }
    return writes;
  },
  async apply(write, ctx) {
    const lane = laneOf(write);
    if (lane) {
      switch (await applyLaneRollup(lane, ctx.cause)) {
        case "met":
          return { status: "applied", transitionIds: [] };
        case "already":
          return { status: "unchanged" };
        case "left":
          return {
            status: "moved_meanwhile",
            detail:
              "the parent's output no longer takes the lane's delivery (met another way, retired, or the person's)",
          };
      }
    }
    const d = write.detail as { entityId: string; workspaceId: string | null };
    const r = await moveStatus({
      entityId: d.entityId,
      expectedFrom: write.expectedFrom,
      to: write.to,
      actor: { kind: "system", userId: write.ownerUserId },
      reason: `"${ctx.reaction.title}": every part is done.`,
      workspaceId: d.workspaceId,
      cause: ctx.cause,
    });
    return outcomeOf(r, write);
  },
  async propose(write, ctx) {
    // A lane's rule applies (`terminal: "apply"`): its delivery is evidence
    // the parent asked for, never a closing move to ask about.
    if (laneOf(write)) {
      return {
        status: "refused",
        detail: "a lane's delivery is met, never proposed",
      };
    }
    const d = write.detail as { entityId: string; workspaceId: string | null };
    const r = await moveStatus({
      entityId: d.entityId,
      expectedFrom: write.expectedFrom,
      to: write.to,
      actor: { kind: "system", userId: write.ownerUserId },
      reason: `"${ctx.reaction.title}": every part is done, so it can move to ${write.to}.`,
      workspaceId: d.workspaceId,
      cause: ctx.cause,
      proposeAs: REACTION_PROPOSAL_AUTHOR,
    });
    return outcomeOf(r, write);
  },
};
