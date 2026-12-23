/**
 * MOVE A GOAL TO ANOTHER PROJECT (design 9aca6c10): the PREVIEW, what the
 * person reads before their yes. It writes nothing.
 *
 * The goal keeps its id, so its sessions, checks and history come with it. Its
 * sub-goals move too: a goal and its parent sit in one project.
 *
 * WHO: a person who can edit both projects, the rule of a project's parent.
 *
 * It states FACTS, never a policy the founder has not decided:
 *   - `sessions.others` counts other people's sessions (an agent's are its
 *     person's), and `sessions.ownersWithoutAccess` their owners who cannot
 *     see the new project. Neither is a refusal here;
 *   - `recordsFiled` counts the records those sessions made that are filed in
 *     the old project. Whether they follow is not said.
 *
 * It names only what the reader can see. The totals count the rest too, and
 * say how many: `notVisible`. What it does not look at is in `leftOut`.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  drizzleSql,
  entities,
  eq,
  focusSessions,
  inArray,
  isNull,
  links,
  liveLinkWhere,
  or,
  personsOfOwners,
  projects,
  projectTracks,
  proposals,
  relations,
  trackParticipants,
  users,
  workspaces,
} from "@synap/database";
import {
  LIVE_PROJECT_TRACK_STATUSES,
  ProposalStatus,
  type ProjectTrack,
} from "@synap/database/schema";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { isUuid } from "@synap-core/types/property-render";
import { AccessContext, scopedDb } from "../../access/index.js";
import { projectVisibleWhere } from "../../access/project-visibility.js";
import {
  rosterReadFor,
  sessionReadableWhere,
} from "../../access/session-visibility.js";
import { BELONGS_TO_PROJECT } from "../../utils/project-scope.js";
import { listOutputsForSessions } from "../focus-sessions/session-outputs.js";
import { pillarStillUsedSql } from "../links/dependency-links.js";
import { listEnabledWorkers } from "../playbooks/workers.js";
import { mayEditProject } from "../projects/project-parent.js";
import { readGoalCriteria } from "./goal-content.js";
import { loadTrackForWrite, type TrackActor } from "./tracks-service.js";

export const GOAL_MOVE_SAME_PROJECT_ERROR =
  "This goal is already in that project.";
/** One answer for a project that does not exist and one the caller cannot see. */
export const GOAL_MOVE_PROJECT_NOT_FOUND_ERROR =
  "Project not found (synap_list_projects lists the projects you can see).";
export const GOAL_MOVE_VIEW_ONLY_ERROR =
  "You can view that project but not edit it, so you cannot move a goal into it.";

/** What the preview does not look at, in words, so its reader is told. */
export const GOAL_MOVE_LEFT_OUT = [
  "Blocks that read the old project, on this goal's Home, the old project's Home or in a document, are not listed: check them after the move.",
] as const;

interface Named {
  id: string;
  name: string;
}

/** Why the move cannot happen as things are. */
export type GoalMoveBlocker =
  /** A live goal of the new project holds the name: rename one first. */
  | { kind: "name_taken"; goal: Named }
  /** People with a seat on a moved goal who cannot see the new project. */
  | { kind: "seats_without_access"; people: number };

export interface GoalMovePreview {
  goal: Named;
  from: Named;
  to: Named;
  /** Its sub-goals, at any depth, that move with it. */
  subGoals: Named[];
  sessions: {
    total: number;
    open: number;
    /** Of `total`: those the reader cannot open. */
    notVisible: number;
    /** Of `total`: those of other people and their agents. */
    others: number;
    /** The people they belong to who cannot see the new project. */
    ownersWithoutAccess: number;
  };
  cut: {
    /** Goals that stay in the old project and that a moved goal serves. */
    parentGoals: Named[];
    /** Spaces a moved goal advances and the new project does not use. */
    spaces: { total: number; named: Named[] };
    /** A moved goal is the main goal of the old project: it will have none. */
    mainGoal: boolean;
  };
  /** Checks that name the old project: they keep counting there. */
  checksOnOldProject: Array<{ goalId: string; key: string; statement: string }>;
  /** Workers enabled on a moved goal, of playbooks the reader can see. */
  workers: number;
  /** Requests waiting for a yes that a moved goal or its sessions carry. */
  pendingRequests: number;
  /** Records those sessions made that are filed in the old project. */
  recordsFiled: {
    total: number;
    /** Of `total`: those the reader cannot open. */
    notVisible: number;
  };
  /** Surfaces attached to a moved goal. */
  homeSurfaces: number;
  people: {
    /** They see the old project and not the new one. */
    lose: number;
    /** They see the new project and not the old one. */
    gain: number;
  };
  /** Empty = nothing known stands in the way. */
  blockers: GoalMoveBlocker[];
  /** What this answer does not cover, in words. */
  leftOut: readonly string[];
}

const count = drizzleSql<number>`count(*)::int`;

/** The goal and every goal of its project that serves it, at any depth. */
async function movedGoals(root: ProjectTrack): Promise<ProjectTrack[]> {
  const found = new Map([[root.id, root]]);
  let frontier = [root.id];
  while (frontier.length > 0) {
    const rows = await db
      .select({ goal: projectTracks })
      .from(links)
      .innerJoin(
        projectTracks,
        drizzleSql`${projectTracks.id}::text = ${links.fromId}`
      )
      .where(
        and(
          liveLinkWhere(),
          eq(links.linkType, "serves"),
          eq(links.fromType, "track"),
          eq(links.toType, "track"),
          inArray(links.toId, frontier),
          eq(projectTracks.projectId, root.projectId)
        )
      );
    frontier = [];
    for (const { goal } of rows) {
      if (found.has(goal.id)) continue;
      found.set(goal.id, goal as ProjectTrack);
      frontier.push(goal.id);
    }
  }
  return [...found.values()];
}

/** Which of `projectIds` this person can see: their own reach, no key's. */
async function seenBy(
  userId: string,
  projectIds: string[]
): Promise<Set<string>> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        inArray(projects.id, projectIds),
        projectVisibleWhere(AccessContext.operator({ userId }))
      )
    );
  return new Set(rows.map((r) => r.id));
}

/** Does `value` hold `id` as a string, at any depth? */
function names(value: unknown, id: string): boolean {
  if (value === id) return true;
  if (!value || typeof value !== "object") return false;
  return Object.values(value).some((v) => names(v, id));
}

/**
 * What would happen if this goal moved to that project. Refuses what the
 * caller may not do or see; what stands in the way of an allowed move is a
 * `blocker` in the answer. THROWS on a failed read, never a false zero.
 */
export async function previewGoalMove(input: {
  trackId: string;
  toProjectId: string;
  actor: TrackActor;
}): Promise<GoalMovePreview> {
  const { actor, toProjectId } = input;
  const { track } = await loadTrackForWrite(input.trackId, actor);
  const fromId = track.projectId;
  const scoped = scopedDb(AccessContext.from(actor));
  const refs = await db
    .select({
      id: projects.id,
      name: projects.name,
      mainGoalId: projects.mainGoalId,
    })
    .from(projects)
    .where(
      and(
        inArray(projects.id, [fromId, toProjectId]),
        scoped.predicate(projects)
      )
    );
  const from = refs.find((p) => p.id === fromId);
  const to = refs.find((p) => p.id === toProjectId);
  if (!from || !to) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: GOAL_MOVE_PROJECT_NOT_FOUND_ERROR,
    });
  }
  if (toProjectId === fromId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: GOAL_MOVE_SAME_PROJECT_ERROR,
    });
  }
  if (!(await mayEditProject(toProjectId, actor.userId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: GOAL_MOVE_VIEW_ONLY_ERROR,
    });
  }

  const moved = await movedGoals(track);
  const ids = moved.map((g) => g.id);
  const named = (g: Named): Named => ({ id: g.id, name: g.name });

  // Every session of the goals: only their number leaves this function.
  const sessions = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      status: focusSessions.status,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(inArray(focusSessions.trackId, ids));
  const [readableSessions] = await db
    .select({ n: count })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.trackId, ids),
        sessionReadableWhere({
          userId: actor.userId,
          roster: rosterReadFor(actor),
        })
      )
    );
  // An agent's session is its person's. An id that stands for nobody (an agent
  // with no owner) is not the reader's, and not a person who loses access.
  const personOf = await personsOfOwners(db, [
    actor.userId,
    ...sessions.map((s) => s.userId),
  ]);
  const me = personOf.get(actor.userId) ?? actor.userId;
  const othersSessions = sessions.filter(
    (s) => s.userId !== actor.userId && personOf.get(s.userId) !== me
  );
  const sessionOwners = [
    ...new Set(othersSessions.map((s) => personOf.get(s.userId))),
  ].filter((id): id is string => !!id);

  const served = await db
    .select({ id: projectTracks.id, name: projectTracks.name })
    .from(links)
    .innerJoin(
      projectTracks,
      drizzleSql`${projectTracks.id}::text = ${links.toId}`
    )
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "serves"),
        eq(links.fromType, "track"),
        eq(links.toType, "track"),
        inArray(links.fromId, ids),
        eq(projectTracks.projectId, fromId)
      )
    );
  const parentGoals = new Map(
    served.filter((g) => !ids.includes(g.id)).map((g) => [g.id, named(g)])
  );

  const usedByTarget = db
    .select({ id: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "uses"),
        eq(links.fromType, "project"),
        eq(links.fromId, toProjectId),
        eq(links.toType, "workspace")
      )
    );
  const advanced = await db
    .selectDistinct({ id: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "advances"),
        eq(links.fromType, "track"),
        inArray(links.fromId, ids),
        eq(links.toType, "workspace"),
        // A space the old project dropped is no pillar: nothing to cut.
        pillarStillUsedSql()
      )
    );
  const used = new Set((await usedByTarget).map((r) => r.id));
  const cutSpaces = advanced.map((r) => r.id).filter((id) => !used.has(id));
  const cutSpaceNames = cutSpaces.length
    ? await db
        .select({ id: workspaces.id, name: workspaces.name })
        .from(workspaces)
        .where(
          and(inArray(workspaces.id, cutSpaces), scoped.predicate(workspaces))
        )
    : [];

  const liveNames = moved.filter((g) =>
    LIVE_PROJECT_TRACK_STATUSES.some((s) => s === g.status)
  );
  const nameKey = (name: string) => name.trim().toLowerCase();
  const there = await db
    .select({ name: projectTracks.name })
    .from(projectTracks)
    .where(
      and(
        eq(projectTracks.projectId, toProjectId),
        inArray(projectTracks.status, [...LIVE_PROJECT_TRACK_STATUSES])
      )
    );
  const taken = new Set(there.map((g) => nameKey(g.name)));

  const seats = await db
    .selectDistinct({ id: trackParticipants.principalId })
    .from(trackParticipants)
    .where(
      and(
        inArray(trackParticipants.trackId, ids),
        eq(trackParticipants.principalKind, "person")
      )
    );
  const humans = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.userType, "human"));
  const reach = new Map<string, Set<string>>();
  // ponytail: one read per person of the pod; one set-based read if a pod ever
  // has hundreds.
  for (const id of new Set([
    ...humans.map((u) => u.id),
    ...seats.map((s) => s.id),
    ...sessionOwners,
  ])) {
    reach.set(id, await seenBy(id, [fromId, toProjectId]));
  }
  const without = (people: string[]) =>
    people.filter((id) => !reach.get(id)!.has(toProjectId)).length;
  const humanReach = humans.map((u) => reach.get(u.id)!);

  const [requests] = await db
    .select({ n: count })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        or(
          inArray(
            proposals.sessionId,
            sessions.map((s) => s.id)
          ),
          and(
            eq(proposals.targetType, "track"),
            inArray(proposals.targetId, ids)
          ),
          inArray(drizzleSql`${proposals.data}->'data'->>'trackId'`, ids)
        )
      )
    );
  // THE reader of what a session made (its `produced` links, its artifacts and
  // its delivered slots). It answers by session id: again, only numbers leave.
  const made = new Set(
    [...(await listOutputsForSessions(db, sessions)).values()]
      .flatMap((o) => o.outputs)
      .filter((o) => o.kind === "entity" && isUuid(o.refId))
      .map((o) => o.refId)
  );
  const filedHere = and(
    inArray(entities.id, [...made]),
    isNull(entities.deletedAt),
    inArray(
      entities.id,
      db
        .select({ id: relations.sourceEntityId })
        .from(relations)
        .where(
          and(
            eq(relations.type, BELONGS_TO_PROJECT),
            eq(relations.targetEntityId, fromId)
          )
        )
    )
  );
  const [records] = await db
    .select({ n: count })
    .from(entities)
    .where(filedHere);
  const [readableRecords] = await db
    .select({ n: count })
    .from(entities)
    .where(and(filedHere, scoped.predicate(entities)));
  const [surfaces] = await db
    .select({ n: count })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "attaches"),
        eq(links.fromType, "track"),
        inArray(links.fromId, ids)
      )
    );
  const workers = await listEnabledWorkers({
    userId: actor.userId,
    trackIds: ids,
  });

  const seatsWithout = without(seats.map((s) => s.id));
  return {
    goal: named(track),
    from: named(from),
    to: named(to),
    subGoals: moved.filter((g) => g.id !== track.id).map(named),
    sessions: {
      total: sessions.length,
      open: sessions.filter((s) =>
        OPEN_SESSION_STATUSES.some((open) => open === s.status)
      ).length,
      notVisible: sessions.length - readableSessions!.n,
      others: othersSessions.length,
      ownersWithoutAccess: without(sessionOwners),
    },
    cut: {
      parentGoals: [...parentGoals.values()],
      spaces: { total: cutSpaces.length, named: cutSpaceNames },
      mainGoal: from.mainGoalId !== null && ids.includes(from.mainGoalId),
    },
    checksOnOldProject: moved.flatMap((g) =>
      readGoalCriteria(g.criteria)
        .filter((c) => names(c.check.params, fromId))
        .map((c) => ({ goalId: g.id, key: c.key, statement: c.statement }))
    ),
    workers: workers.length,
    pendingRequests: requests!.n,
    recordsFiled: {
      total: records!.n,
      notVisible: records!.n - readableRecords!.n,
    },
    homeSurfaces: surfaces!.n,
    people: {
      lose: humanReach.filter((s) => s.has(fromId) && !s.has(toProjectId))
        .length,
      gain: humanReach.filter((s) => !s.has(fromId) && s.has(toProjectId))
        .length,
    },
    blockers: [
      ...liveNames
        .filter((g) => taken.has(nameKey(g.name)))
        .map((g) => ({ kind: "name_taken" as const, goal: named(g) })),
      ...(seatsWithout > 0
        ? [{ kind: "seats_without_access" as const, people: seatsWithout }]
        : []),
    ],
    leftOut: GOAL_MOVE_LEFT_OUT,
  };
}
