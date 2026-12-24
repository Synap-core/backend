/**
 * MOVE A GOAL TO ANOTHER PROJECT (design 9aca6c10): the PREVIEW, what the
 * person reads before their yes. It writes nothing.
 *
 * The goal keeps its id, so its sessions, checks and history come with it. Its
 * sub-goals move too: a goal and its parent sit in one project.
 *
 * WHO: a person who can edit both projects, the rule of a project's parent.
 *
 * DECIDED (founder, 23 December 2026): every session of the goal moves with
 * it, other people's included; the records those sessions made stay in the old
 * project; the reader is told how many items they cannot open, never which.
 *   - `sessions.others` counts other people's sessions (an agent's are its
 *     person's), and `sessions.ownersWithoutAccess` their owners who cannot
 *     see the new project;
 *   - `recordsFiled` counts the records that stay behind.
 *
 * It names only what the reader can see. The totals count the rest too, and
 * say how many: `notVisible`. What it does not look at is in `leftOut`.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  artifacts,
  db,
  drizzleSql,
  entities,
  eq,
  focusSessions,
  inArray,
  isNull,
  links,
  listableEntityWhere,
  liveLinkWhere,
  notInArray,
  or,
  personsOfOwners,
  projects,
  projectTracks,
  proposals,
  relations,
  trackParticipants,
  users,
  uuidFromTextSql,
  type SQL,
} from "@synap/database";
import {
  LIVE_PROJECT_TRACK_STATUSES,
  ProposalStatus,
} from "@synap/database/schema";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { AccessContext, scopedDb } from "../../access/index.js";
import { canRead } from "../../access/door.js";
import { projectVisibleWhere } from "../../access/project-visibility.js";
import {
  rosterReadFor,
  sessionReadableWhere,
} from "../../access/session-visibility.js";
import { BELONGS_TO_PROJECT } from "../../utils/project-scope.js";
import { hydrateUsedWorkspaces } from "../../utils/project-workspace.js";
import { peopleSharingASpace } from "../messaging/room-people.js";
import { listWorkerViewsInReach } from "../playbooks/workers.js";
import { visibleProposalIds } from "../../utils/proposal-visibility.js";
import { callerPrincipal } from "../surfaces/frame-read.js";
import { mayEditProject } from "../projects/project-parent.js";
import { readGoalCriteria } from "./goal-content.js";
import { GOAL_HOME_KEY } from "./goal-home-input.js";
import { inGoals, planGoalMove, type GoalMovePlan } from "./goal-move-plan.js";
import { loadTrackForWrite, type TrackActor } from "./tracks-service.js";

export const GOAL_MOVE_SAME_PROJECT_ERROR =
  "This goal is already in that project.";
/** One answer for a project that does not exist and one the caller cannot see. */
export const GOAL_MOVE_PROJECT_NOT_FOUND_ERROR =
  "Project not found (synap_list_projects lists the projects you can see).";
export const GOAL_MOVE_VIEW_ONLY_ERROR =
  "You can view that project but not edit it, so you cannot move a goal into it.";

/** What the preview never looks at, in words, so its reader is told. */
export const GOAL_MOVE_BLOCKS_LEFT_OUT =
  "Blocks that read the old project, on this goal's Home, the old project's Home or in a document, are not listed: check them after the move.";

/** What this reader is not shown, in words: always the blocks, then counts. */
export function goalMoveLeftOut(unseen: {
  requests: number;
  workers: number;
}): string[] {
  const line = (n: number, one: string, many: string) =>
    n === 0
      ? []
      : [
          n === 1
            ? `1 ${one} moves with the goal and you cannot open it.`
            : `${n} ${many} move with the goal and you cannot open them.`,
        ];
  return [
    GOAL_MOVE_BLOCKS_LEFT_OUT,
    ...line(unseen.requests, "waiting request", "waiting requests"),
    ...line(unseen.workers, "worker", "workers"),
  ];
}

/** How many there are, and how many of those the reader cannot open. */
export interface GoalMoveCount {
  total: number;
  notVisible: number;
}

interface Named {
  id: string;
  name: string;
}

/** Why the move cannot happen as things are. */
export type GoalMoveBlocker =
  /** A live goal of the new project holds the name: rename one first. */
  | { kind: "name_taken"; goal: Named }
  /** People with a seat on a moved goal who cannot see the new project. */
  | { kind: "seats_without_access"; people: number }
  /** People whose sessions would move to a project they cannot see. */
  | { kind: "session_owners_without_access"; people: number };

/** The links a move cuts, as its reader may be told. */
export interface GoalMoveCuts {
  /** Goals that stay behind and that a moved goal serves. */
  parentGoals: Named[];
  /** Spaces a moved goal advances and the new project does not use. */
  spaces: { total: number; named: Named[] };
  /** A moved goal is the main goal of the project it leaves. */
  mainGoal: boolean;
}

/** Who sees the work before and after, of all the people of the pod. */
export interface GoalMovePeople {
  /** They see the project it leaves and not the one it goes to. */
  lose: number;
  /** The names of those among them who share a space with the reader. */
  loseNamed: string[];
  /** They see the project it goes to and not the one it leaves. */
  gain: number;
}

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
    /**
     * The people they and the sub-sessions belong to who cannot see the new
     * project.
     */
    ownersWithoutAccess: number;
  };
  /**
   * Sub-sessions of those sessions that sit in the project, in no goal: they
   * follow their parent.
   */
  subSessions: GoalMoveCount & { open: number };
  cut: GoalMoveCuts;
  /** Checks that name the old project: they keep counting there. */
  checksOnOldProject: Array<{ goalId: string; key: string; statement: string }>;
  /** Workers enabled on a moved goal. */
  workers: GoalMoveCount;
  /** Requests waiting for a yes that a moved goal or its sessions carry. */
  pendingRequests: GoalMoveCount;
  /** Records those sessions made that are filed in the old project. */
  recordsFiled: GoalMoveCount;
  /** Surfaces attached to a moved goal. */
  homeSurfaces: number;
  people: GoalMovePeople;
  /**
   * The project it leaves was opened by a goal template and is left with no
   * goal: said, with what to do. `null` = not the case.
   */
  leftEmpty: string | null;
  /** Empty = nothing known stands in the way. */
  blockers: GoalMoveBlocker[];
  /** What this answer does not cover, in words. */
  leftOut: string[];
  /**
   * What would move and where, as one opaque value: the move takes it back,
   * and is refused when it is no longer true (`goal-move-plan.ts`).
   */
  fingerprint: string;
}

const count = drizzleSql<number>`count(*)::int`;

/** A session a probe key made is internal: it moves, and is not counted. */
const notProbeSession = drizzleSql`coalesce((${focusSessions.metadata}->>'probe')::boolean, false) = false`;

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

/** The sessions a plan moves. */
export const movingSessions = (
  plan: Pick<GoalMovePlan, "goalIds" | "subSessionIds">,
  also: readonly string[] = []
): SQL =>
  or(
    inGoals(plan.goalIds),
    inArray(focusSessions.id, [...plan.subSessionIds, ...also])
  )!;

/** The links `plan` cuts, named for who may see what they name. */
export async function goalMoveCuts(
  plan: GoalMovePlan,
  actor: TrackActor,
  keyWorkspaceId: string | null | undefined
): Promise<GoalMoveCuts> {
  const cutTo = (toType: "track" | "workspace") => [
    ...new Set(plan.cuts.filter((c) => c.toType === toType).map((c) => c.toId)),
  ];
  const parentGoals = await db
    .select({ id: projectTracks.id, name: projectTracks.name })
    .from(projectTracks)
    .where(inArray(projectTracks.id, cutTo("track")));
  const spaces = cutTo("workspace");
  // Named by the project pages' own reader (the spaces this person sees), for
  // the spaces the calling key reaches: that reader does not know the key.
  const principal = callerPrincipal({
    userId: actor.userId,
    agentUserId: actor.agentUserId,
    keyWorkspaceId,
  });
  const reached: string[] = [];
  for (const id of spaces) {
    if (await canRead(principal, { workspace: id })) reached.push(id);
  }
  return {
    parentGoals,
    spaces: {
      total: spaces.length,
      named: (await hydrateUsedWorkspaces(db, reached, actor.userId)).map(
        (w) => ({ id: w.id, name: w.name })
      ),
    },
    mainGoal: plan.mainGoalId !== null,
  };
}

/**
 * Who gains and who loses sight of the work, and the people a move would shut
 * out of their own: those with a seat on a moved goal, and those whose
 * sessions move, sub-sessions included. An agent's session is its person's;
 * an id that stands for nobody is not a person who loses access.
 */
export async function goalMoveAccess(p: {
  fromId: string;
  toId: string;
  goalIds: string[];
  sessions: SQL;
  reader: { userId: string; keyWorkspaceId?: string | null };
}): Promise<{
  people: GoalMovePeople;
  ownersWithout: number;
  blockers: GoalMoveBlocker[];
}> {
  const { fromId, toId } = p;
  const seats = await db
    .selectDistinct({ id: trackParticipants.principalId })
    .from(trackParticipants)
    .where(
      and(
        inArray(trackParticipants.trackId, p.goalIds),
        eq(trackParticipants.principalKind, "person")
      )
    );
  const owners = await db
    .selectDistinct({ id: focusSessions.userId })
    .from(focusSessions)
    .where(and(p.sessions, notProbeSession));
  const personOf = await personsOfOwners(
    db,
    owners.map((o) => o.id)
  );
  const sessionOwners = [
    ...new Set(owners.map((o) => personOf.get(o.id))),
  ].filter((id): id is string => !!id);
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
    reach.set(id, await seenBy(id, [fromId, toId]));
  }
  const without = (people: string[]) =>
    people.filter((id) => !reach.get(id)!.has(toId)).length;
  const humanReach = humans.map((u) => reach.get(u.id)!);
  const losing = humans
    .map((u) => u.id)
    .filter((id) => reach.get(id)!.has(fromId) && !reach.get(id)!.has(toId));
  const loseNamed = (
    await peopleSharingASpace(
      p.reader.userId,
      losing,
      p.reader.keyWorkspaceId ?? undefined
    )
  )
    .flatMap((u) => (u.name?.trim() ? [u.name.trim()] : []))
    .sort((a, b) => a.localeCompare(b));
  const seatsWithout = without(seats.map((s) => s.id));
  const ownersWithout = without(sessionOwners);
  return {
    people: {
      lose: losing.length,
      loseNamed,
      gain: humanReach.filter((s) => !s.has(fromId) && s.has(toId)).length,
    },
    ownersWithout,
    blockers: [
      ...(seatsWithout > 0
        ? [{ kind: "seats_without_access" as const, people: seatsWithout }]
        : []),
      ...(ownersWithout > 0
        ? [
            {
              kind: "session_owners_without_access" as const,
              people: ownersWithout,
            },
          ]
        : []),
    ],
  };
}

export const GOAL_MOVE_LEFT_EMPTY =
  "The sub-project it leaves was opened for a goal and has none left: archive it if you no longer need it.";

/** Is the project a goal leaves a template's home with nothing left in it? */
export async function goalMoveLeftEmpty(
  projectId: string,
  goalIds: string[],
  sessions: SQL
): Promise<string | null> {
  const [project] = await db
    .select({ status: projects.status, metadata: projects.metadata })
    .from(projects)
    .where(eq(projects.id, projectId));
  const metadata = project?.metadata as Record<string, unknown> | null;
  if (project?.status !== "active" || !metadata?.[GOAL_HOME_KEY]) return null;
  const [goal] = await db
    .select({ id: projectTracks.id })
    .from(projectTracks)
    .where(
      and(
        eq(projectTracks.projectId, projectId),
        notInArray(projectTracks.id, goalIds)
      )
    )
    .limit(1);
  if (goal) return null;
  const [session] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.projectId, projectId),
        notProbeSession,
        drizzleSql`not coalesce((${sessions}), false)`
      )
    )
    .limit(1);
  return session ? null : GOAL_MOVE_LEFT_EMPTY;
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
  /** The one space the calling key is bound to, when it is bound. */
  keyWorkspaceId?: string | null;
}): Promise<GoalMovePreview> {
  const { actor, toProjectId } = input;
  const { track } = await loadTrackForWrite(input.trackId, actor);
  const fromId = track.projectId;
  const scoped = scopedDb(AccessContext.from(actor));
  const refs = await db
    .select({
      id: projects.id,
      name: projects.name,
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

  const plan = await planGoalMove(db, {
    rootId: track.id,
    goalIds: [track.id],
    fromId,
    toId: toProjectId,
  });
  const moved = plan.goals;
  const ids = plan.goalIds;
  const reader = { userId: actor.userId, roster: rosterReadFor(actor) };
  // A key bound to one space opens what is in that space only.
  const boundTo = input.keyWorkspaceId ?? undefined;
  const named = (g: Named): Named => ({ id: g.id, name: g.name });

  // Every session of the goals, counted per owner: never loaded.
  const sessions = await db
    .select({
      userId: focusSessions.userId,
      total: count,
      open: drizzleSql<number>`(count(*) filter (where ${inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])}))::int`,
    })
    .from(focusSessions)
    .where(and(inGoals(ids), notProbeSession))
    .groupBy(focusSessions.userId);
  const sum = (rows: typeof sessions, key: "total" | "open") =>
    rows.reduce((n, r) => n + r[key], 0);
  const sessionTotal = sum(sessions, "total");
  const [readableSessions] = await db
    .select({ n: count })
    .from(focusSessions)
    .where(
      and(
        inGoals(ids),
        notProbeSession,
        sessionReadableWhere({ ...reader, lens: boundTo })
      )
    );
  const [subs] = await db
    .select({
      total: count,
      open: drizzleSql<number>`(count(*) filter (where ${inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])}))::int`,
      visible: drizzleSql<number>`(count(*) filter (where ${sessionReadableWhere({ ...reader, lens: boundTo })}))::int`,
    })
    .from(focusSessions)
    .where(and(inArray(focusSessions.id, plan.subSessionIds), notProbeSession));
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

  const moving = movingSessions(plan);
  const access = await goalMoveAccess({
    fromId,
    toId: toProjectId,
    goalIds: ids,
    sessions: moving,
    reader: { userId: actor.userId, keyWorkspaceId: input.keyWorkspaceId },
  });

  const theirSessions = db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(and(moving, notProbeSession));
  const waiting = and(
    eq(proposals.status, ProposalStatus.PENDING),
    or(
      inArray(proposals.sessionId, theirSessions),
      and(eq(proposals.targetType, "track"), inArray(proposals.targetId, ids)),
      inArray(drizzleSql`${proposals.data}->'data'->>'trackId'`, ids)
    )
  );
  const [requests] = await db
    .select({ n: count })
    .from(proposals)
    .where(waiting);
  // The key's reach in SQL, then THE rule of who may see a request.
  const reachedRequests = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        waiting,
        scoped.predicate(proposals),
        boundTo ? eq(proposals.workspaceId, boundTo) : undefined
      )
    );
  const visibleRequests = await visibleProposalIds(
    reachedRequests.map((r) => r.id),
    actor.userId
  );
  // What the sessions made, as the shared reader of a session's outputs
  // (`joinSessionOutputs`) has it: the artifacts and the `produced` links. A
  // delivered slot only names one of those. Counted in the database: a goal's
  // records have no bound.
  const filedHere = and(
    // As the project's own page counts them: no probe row, its own demo rows.
    listableEntityWhere({ projectLens: fromId }),
    or(
      inArray(
        entities.id,
        db
          .select({ id: uuidFromTextSql(drizzleSql`${artifacts.refId}`) })
          .from(artifacts)
          .where(
            and(
              eq(artifacts.kind, "entity"),
              inArray(artifacts.sessionId, theirSessions)
            )
          )
      ),
      inArray(
        entities.id,
        db
          .select({ id: uuidFromTextSql(drizzleSql`${links.toId}`) })
          .from(links)
          .where(
            and(
              liveLinkWhere(),
              eq(links.fromType, "session"),
              eq(links.linkType, "produced"),
              eq(links.toType, "entity"),
              inArray(
                links.fromId,
                db
                  .select({ id: drizzleSql<string>`${focusSessions.id}::text` })
                  .from(focusSessions)
                  .where(moving)
              )
            )
          )
      )
    ),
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
    .where(
      and(
        filedHere,
        scoped.predicate(entities),
        boundTo ? eq(entities.workspaceId, boundTo) : undefined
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
  const { items: visibleWorkers } = await listWorkerViewsInReach(
    { userId: actor.userId, trackIds: ids },
    (workspaceId) => !boundTo || workspaceId === boundTo
  );
  const listedWorkers = plan.workers.filter((w) => w.listed).length;
  const unseen = {
    requests: requests!.n - visibleRequests.size,
    workers: listedWorkers - visibleWorkers.length,
  };

  return {
    goal: named(track),
    from: named(from),
    to: named(to),
    subGoals: moved.filter((g) => g.id !== track.id).map(named),
    sessions: {
      total: sessionTotal,
      open: sum(sessions, "open"),
      notVisible: sessionTotal - readableSessions!.n,
      others: sum(othersSessions, "total"),
      ownersWithoutAccess: access.ownersWithout,
    },
    subSessions: {
      total: subs!.total,
      open: subs!.open,
      notVisible: subs!.total - subs!.visible,
    },
    cut: await goalMoveCuts(plan, actor, input.keyWorkspaceId),
    checksOnOldProject: moved.flatMap((g) =>
      readGoalCriteria(g.criteria)
        .filter((c) => names(c.check.params, fromId))
        .map((c) => ({ goalId: g.id, key: c.key, statement: c.statement }))
    ),
    workers: { total: listedWorkers, notVisible: unseen.workers },
    pendingRequests: { total: requests!.n, notVisible: unseen.requests },
    recordsFiled: {
      total: records!.n,
      notVisible: records!.n - readableRecords!.n,
    },
    homeSurfaces: surfaces!.n,
    people: access.people,
    leftEmpty: await goalMoveLeftEmpty(fromId, ids, moving),
    blockers: [
      ...liveNames
        .filter((g) => taken.has(nameKey(g.name)))
        .map((g) => ({ kind: "name_taken" as const, goal: named(g) })),
      ...access.blockers,
    ],
    leftOut: goalMoveLeftOut(unseen),
    fingerprint: plan.fingerprint,
  };
}
