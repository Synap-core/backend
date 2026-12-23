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
 *   - `sessions.others` counts other people's sessions, and
 *     `sessions.ownersWithoutAccess` their owners who cannot see the new
 *     project. Neither is a refusal here;
 *   - `recordsFiled` counts the records those sessions made that are filed in
 *     the old project. Whether they follow is not said.
 *
 * It names only what the reader can see: other people's sessions, the people
 * who lose or gain the goal and the spaces out of sight are numbers.
 *
 * NOT READ: which blocks of the goal's Home, or of a document, read the old
 * project. `homeSurfaces` only counts what is attached.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  artifacts,
  db,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  links,
  liveLinkWhere,
  or,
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
import { AccessContext, scopedDb } from "../../access/index.js";
import { projectVisibleWhere } from "../../access/project-visibility.js";
import { BELONGS_TO_PROJECT } from "../../utils/project-scope.js";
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
    /** Those of other people. */
    others: number;
    /** Their owners who cannot see the new project. */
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
  recordsFiled: number;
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

  const sessions = await db
    .select({
      userId: focusSessions.userId,
      total: count,
      open: drizzleSql<number>`(count(*) filter (where ${inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])}))::int`,
    })
    .from(focusSessions)
    .where(inArray(focusSessions.trackId, ids))
    .groupBy(focusSessions.userId);
  const sum = (rows: typeof sessions, key: "total" | "open") =>
    rows.reduce((n, r) => n + r[key], 0);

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
        eq(links.toType, "workspace")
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
  const sessionOwners = sessions
    .map((s) => s.userId)
    .filter((id) => id !== actor.userId);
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

  const sessionIdsOfGoals = db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(inArray(focusSessions.trackId, ids));
  const [requests] = await db
    .select({ n: count })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        or(
          inArray(proposals.sessionId, sessionIdsOfGoals),
          and(
            eq(proposals.targetType, "track"),
            inArray(proposals.targetId, ids)
          ),
          inArray(drizzleSql`${proposals.data}->'data'->>'trackId'`, ids)
        )
      )
    );
  const [records] = await db
    .select({
      n: drizzleSql<number>`count(distinct ${artifacts.refId})::int`,
    })
    .from(artifacts)
    .innerJoin(
      relations,
      and(
        drizzleSql`${relations.sourceEntityId}::text = ${artifacts.refId}`,
        eq(relations.type, BELONGS_TO_PROJECT),
        eq(relations.targetEntityId, fromId)
      )
    )
    .where(
      and(
        eq(artifacts.kind, "entity"),
        inArray(artifacts.sessionId, sessionIdsOfGoals)
      )
    );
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
      total: sum(sessions, "total"),
      open: sum(sessions, "open"),
      others: sum(
        sessions.filter((s) => s.userId !== actor.userId),
        "total"
      ),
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
    pendingRequests: requests?.n ?? 0,
    recordsFiled: records?.n ?? 0,
    homeSurfaces: surfaces?.n ?? 0,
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
  };
}
