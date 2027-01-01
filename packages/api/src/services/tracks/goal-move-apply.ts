/**
 * MOVE A GOAL TO ANOTHER PROJECT (design 9aca6c10, decided 23 December 2026),
 * its undo, and the workers it leaves to rebuild.
 *
 * THE MOVE writes exactly the plan its person read (`goal-move-plan.ts`): the
 * caller hands back the preview's fingerprint, and it is computed again under
 * the move's lock. Anything else than the same goals, sessions and links is
 * refused, saying only that something changed.
 *
 * ONE TRANSACTION: the goals, their sessions and sub-sessions, those
 * sessions' rooms, waiting requests and needs-you items, the links cut, the
 * old project's main goal, the workers' keys, and the fact. The records stay
 * where they are filed. Past events are never rewritten.
 *
 * WORKERS run as automations, whose doors commit on their own. The
 * transaction re-keys each worker to the new project and PAUSES what runs it;
 * they are rebuilt after the commit, and only then run again. One that cannot
 * be rebuilt stays paused, is named to the person, and can be tried again
 * ({@link rebuildMovedWorkers}): never running in both projects, never
 * silently in none. What was paused is kept on the worker, not on the move:
 * a second move or an undo does not forget it.
 *
 * THE UNDO is the same move, back, plus the links the first one cut. What was
 * started in the goal since goes back with it: the person is told how much
 * first. A session someone filed in another goal of that project since stays
 * there, and the undo says so. It is refused only when something the move
 * touched left the project or was removed since.
 *
 * NOT SEEN, stated: a session filed in the goal by a write that read its
 * project before the move and commits after it keeps the old project. The
 * window is one request; the undo and a second move both carry it.
 */

import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  and,
  automations,
  channels,
  db,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  isNull,
  needsYouItems,
  notInArray,
  or,
  projects,
  projectTracks,
  proposals,
  setAutomationStatus,
  setSkillVersionContext,
  skills,
  undeliveredOwedData,
  uniqueViolationConstraint,
} from "@synap/database";
import {
  LIVE_PROJECT_TRACK_STATUSES,
  ProposalStatus,
  type ProjectTrack,
} from "@synap/database/schema";
import {
  eventsKeptForDays,
  GOAL_MOVE_RECORD_TYPE,
  readEvents,
} from "@synap/database/read-events";
import { DAY_MS } from "@synap-core/types/time";
import { dispatchOwed, oweEvent } from "@synap/events";
import { createLogger } from "@synap-core/core";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  rosterReadFor,
  sessionReadableWhere,
} from "../../access/session-visibility.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { visibleProposalIds } from "../../utils/proposal-visibility.js";
import { ownSessionRoomWhere } from "../focus-sessions/move-session-workspace.js";
import { dropEdgeIn, insertEdgeIn } from "../links/dependency-links.js";
import type { LinkWrite } from "../links/links-service.js";
import {
  applyPlaybookActivators,
  parseWorkerEnablementKey,
  workerEnablementKey,
} from "../playbooks/playbook-activators.js";
import { requestOfNobody } from "../proposals/approved-request.js";
import { listEnabledWorkers } from "../playbooks/workers.js";
import { mayEditProject } from "../projects/project-parent.js";
import { readRuleAutomationIds } from "../rules/lineage.js";
import {
  GOAL_MOVE_LEFT_OUT,
  goalMoveAccess,
  goalMoveCuts,
  goalMoveLeftEmpty,
  movingSessions,
  previewGoalMove,
  type GoalMoveBlocker,
  type GoalMoveCount,
  type GoalMoveCuts,
  type GoalMovePeople,
  type GoalMovePreview,
  type GoalMoveUnlisted,
} from "./goal-move.js";
import {
  goalTree,
  LEFT_PAUSED_KEY,
  movedWorkers,
  planGoalMove,
  subSessions,
  type CutLink,
  type GoalMovePlan,
  type MovedWorker,
  type MoveReader,
} from "./goal-move-plan.js";
import {
  getTrack,
  loadTrackForWrite,
  type ProposedOutcome,
  type TrackActor,
} from "./tracks-service.js";

const logger = createLogger({ module: "goal-move" });

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The refusal of a move whose preview no longer holds. It says no more. */
export const GOAL_MOVE_CHANGED_ERROR =
  "Something changed since you looked. Nothing was moved. Look at what would move again, then confirm.";
export const GOAL_MOVE_UNDO_PERSON_ERROR =
  "Only a person undoes a move. Ask them.";
export const GOAL_MOVE_UNDO_GONE_ERROR =
  "This move can no longer be undone: this pod has cleaned up its record. Move the goal back instead.";
export const GOAL_MOVE_NOTHING_TO_UNDO_ERROR = "This goal has no move to undo.";

const conflict = (message: string) =>
  new TRPCError({ code: "CONFLICT", message });
const badRequest = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

const some = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

// ── what a move leaves on the goal ──────────────────────────────────────────

/**
 * `project_tracks.metadata` keys. The goal says only that it moved, when and
 * where to: whoever gains it may not know the project it left, and its row is
 * copied into its events.
 */
const LAST_MOVE_KEY = "lastMove" as const;
/**
 * `focus_sessions.metadata` key: every move that carried the session and was
 * not undone. A list: a sub-goal moved out and back keeps its parent's.
 */
const SESSION_MOVES_KEY = "goalMoves" as const;

interface LastMove {
  id: string;
  toId: string;
  at: string;
  /** The request it was approved from. */
  proposalId: string | null;
}

/**
 * What an undo puts back, as one event of its own beside the move's fact
 * ({@link GOAL_MOVE_RECORD_TYPE}): neither project's rows hold it, no general
 * read of the log returns it, and {@link readMoveRecord} gives it to a person
 * who may undo. It lives as long as the pod keeps its events.
 */
interface MoveRecord {
  id: string;
  fromId: string;
  goals: Array<{ id: string; name: string }>;
  /** Sessions and sub-sessions it carried, each marked with `id`. */
  sessions: number;
  cuts: CutLink[];
  mainGoalId: string | null;
}

type GoalMoveRecord = MoveRecord & { toId: string };

function lastMoveOf(track: Pick<ProjectTrack, "metadata">): LastMove | null {
  const raw = (track.metadata as Record<string, unknown> | null)?.[
    LAST_MOVE_KEY
  ];
  return raw && typeof raw === "object" ? (raw as LastMove) : null;
}

// ── the one write ───────────────────────────────────────────────────────────

const MOVE_LOCK_KEY = "goals:move";

/** One move at a time, and the goals held still while the plan is read again. */
async function lockMove(tx: Tx, goalIds: readonly string[]): Promise<void> {
  await tx.execute(
    drizzleSql`select pg_advisory_xact_lock(hashtext(${MOVE_LOCK_KEY}))`
  );
  await tx
    .select({ id: projectTracks.id })
    .from(projectTracks)
    .where(inArray(projectTracks.id, [...goalIds]))
    .orderBy(projectTracks.id)
    .for("update");
}

interface Applied {
  sessions: number;
  links: LinkWrite[];
}

/**
 * Write a plan: every row it names now sits in `plan.toId`. `carry` adds
 * sessions the plan does not reach (an undo's: what the move brought and was
 * taken out of the goal since). The sessions gain the mark of a move, or lose
 * the one of the move undone.
 */
async function applyPlan(
  tx: Tx,
  plan: GoalMovePlan,
  p: {
    userId: string;
    agentUserId?: string | null;
    proposalId?: string | null;
    mark: { add: string } | { remove: string };
    carry?: readonly string[];
    paused: ReadonlyMap<string, string[]>;
  }
): Promise<Applied> {
  const { fromId, toId, goalIds } = plan;
  const moving = movingSessions(plan, p.carry);
  const movingIds = tx
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(moving);

  await tx
    .update(projectTracks)
    .set({ projectId: toId, updatedAt: new Date() })
    .where(inArray(projectTracks.id, goalIds));

  // Rooms, requests and cards that carry the project of a session that moves.
  await tx
    .update(channels)
    .set({ projectId: toId })
    .where(
      and(
        eq(channels.projectId, fromId),
        inArray(
          channels.id,
          tx
            .select({ id: focusSessions.channelId })
            .from(focusSessions)
            .where(moving)
        ),
        ownSessionRoomWhere(movingIds)
      )
    );
  const aboutGoal = inArray(
    drizzleSql`${proposals.data}->'data'->>'trackId'`,
    goalIds
  );
  const waiting = and(
    eq(proposals.status, ProposalStatus.PENDING),
    or(
      inArray(proposals.sessionId, movingIds),
      and(
        eq(proposals.targetType, "track"),
        inArray(proposals.targetId, goalIds)
      ),
      aboutGoal
    )
  );
  // A request that files something in the goal names its project too: both
  // must agree when it is approved.
  await tx
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(${proposals.data}, '{data,projectId}', to_jsonb(${toId}::text))`,
    })
    .where(
      and(
        waiting,
        aboutGoal,
        drizzleSql`${proposals.data}->'data'->>'projectId' = ${fromId}`
      )
    );
  await tx
    .update(proposals)
    .set({ projectId: toId })
    .where(and(waiting, eq(proposals.projectId, fromId)));
  await tx
    .update(needsYouItems)
    .set({ projectId: toId })
    .where(
      and(
        eq(needsYouItems.projectId, fromId),
        or(
          inArray(needsYouItems.trackId, goalIds),
          inArray(needsYouItems.sessionId, movingIds)
        )
      )
    );

  const links: LinkWrite[] = [];
  for (const cut of plan.cuts) {
    links.push(
      await dropEdgeIn(tx, {
        edge: cut,
        userId: p.userId,
        reason: "The goal moved to another project",
        attribution: { agentUserId: p.agentUserId, proposalId: p.proposalId },
      })
    );
  }
  if (plan.mainGoalId) {
    await tx
      .update(projects)
      .set({ mainGoalId: null, updatedAt: new Date() })
      .where(
        and(eq(projects.id, fromId), eq(projects.mainGoalId, plan.mainGoalId))
      );
  }

  // Each worker now names the new project, and nothing runs it until it is
  // rebuilt from that key.
  if (plan.workers.length > 0) {
    await setSkillVersionContext(tx, {
      authorId: p.userId,
      ...(p.agentUserId ? { actorAgentId: p.agentUserId } : {}),
      ...(p.proposalId ? { proposalId: p.proposalId } : {}),
      reason: "Its goal moved to another project",
    });
  }
  for (const worker of plan.workers) {
    const parsed = parseWorkerEnablementKey(worker.key)!;
    const key = workerEnablementKey({ ...parsed, projectId: toId });
    await tx
      .update(skills)
      .set({
        // Its rule's scope names the project too, when it was given one. What
        // an earlier move left paused stays to run again.
        metadata: drizzleSql`jsonb_set(case when ${skills.metadata}->'rule'->'scope'->>'projectId' = ${fromId} then jsonb_set(${skills.metadata}, '{rule,scope,projectId}', to_jsonb(${toId}::text)) else ${skills.metadata} end, '{rule,seed,key}', to_jsonb(${key}::text)) || jsonb_build_object(${LEFT_PAUSED_KEY}::text, ${JSON.stringify(
          [
            ...new Set([
              ...(worker.leftPaused ?? []),
              ...(p.paused.get(worker.ruleId) ?? []),
            ]),
          ]
        )}::jsonb)`,
      })
      .where(eq(skills.id, worker.ruleId));
  }
  const paused = [...p.paused.values()].flat();
  if (paused.length > 0) {
    await setAutomationStatus(tx, {
      from: "active",
      to: "paused",
      where: inArray(automations.id, paused),
    });
  }

  const moved = await tx
    .update(focusSessions)
    .set({
      projectId: toId,
      metadata:
        "add" in p.mark
          ? drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) || jsonb_build_object(${SESSION_MOVES_KEY}::text, coalesce(${focusSessions.metadata}->${SESSION_MOVES_KEY}::text, '[]'::jsonb) || to_jsonb(${p.mark.add}::text))`
          : drizzleSql`case when ${focusSessions.metadata} ? ${SESSION_MOVES_KEY}::text then ${focusSessions.metadata} || jsonb_build_object(${SESSION_MOVES_KEY}::text, (${focusSessions.metadata}->${SESSION_MOVES_KEY}::text) - ${p.mark.remove}::text) else ${focusSessions.metadata} end`,
    })
    .where(moving)
    .returning({ id: focusSessions.id });
  return { sessions: moved.length, links };
}

/** What runs each worker now: what a move pauses. Read before the move. */
async function runningNow(plan: GoalMovePlan): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const { ruleId } of plan.workers) {
    const ids = await readRuleAutomationIds(ruleId);
    if (ids.length === 0) continue;
    const active = await db
      .select({ id: automations.id })
      .from(automations)
      .where(
        and(inArray(automations.id, ids), eq(automations.status, "active"))
      );
    out.set(
      ruleId,
      active.map((a) => a.id)
    );
  }
  return out;
}

/** A name taken between the check and the write: the index is the arbiter. */
const nameTaken = (err: unknown): boolean =>
  uniqueViolationConstraint(err) === "uniq_project_tracks_live_name";

/** The move's fact: the goal changed project. Never where it was: whoever
 * gains the goal may not know that project exists. */
const moveFact = (
  tx: Tx,
  p: {
    rootId: string;
    toId: string;
    userId: string;
    agentUserId?: string | null;
    workspaceId: string | null;
    undone: boolean;
  }
) =>
  oweEvent(tx, {
    id: randomUUID(),
    at: new Date(),
    subjectType: "track",
    action: "update",
    subjectId: p.rootId,
    userId: p.userId,
    ...(p.agentUserId ? { agentUserId: p.agentUserId } : {}),
    workspaceId: p.workspaceId,
    data: {
      trackId: p.rootId,
      projectId: p.toId,
      moved: p.undone ? "back" : "here",
    },
    delivery: "full",
  });

// ── the workers, after ──────────────────────────────────────────────────────

/** A worker the move left paused, as its person may be told. */
export interface PausedWorker {
  /** `null` = of a playbook this person cannot open. */
  name: string | null;
  why: string;
}

const REBUILT = new Set(["updated", "unchanged", "reactivated"]);

/** A worker still to rebuild, and what to run again once it is. */
type LeftPaused = MovedWorker & { leftPaused: string[] };

const stillPaused = (workers: MovedWorker[]): LeftPaused[] =>
  workers.filter((w): w is LeftPaused => w.leftPaused !== null);

/** The workers of a goal and its sub-goals a move left paused. */
export async function rebuildWorkersOf(
  track: Pick<ProjectTrack, "id" | "projectId">,
  userId: string,
  ownerUserId?: string | null
): Promise<PausedWorker[]> {
  const goals = await goalTree(db, track.projectId, [track.id]);
  return rebuildMovedWorkers({
    goalIds: goals.map((g) => g.id),
    userId,
    ownerUserId,
  });
}

/**
 * Rebuild the workers a move left paused, from their new key, then let them
 * run. Safe to call again: it takes up what is still to do. Returns those
 * that stay paused, each with why.
 */
async function rebuildMovedWorkers(p: {
  goalIds: string[];
  userId: string;
  /**
   * Whose what it makes is, when not `userId`'s: an approved move's person.
   * `null` = the request records nobody: nothing is made, the workers wait.
   */
  ownerUserId?: string | null;
}): Promise<PausedWorker[]> {
  const todo = stillPaused(await movedWorkers(db, p.goalIds));
  if (todo.length === 0) return [];

  if (p.ownerUserId === null) {
    const names = await workerNames(todo, p.userId);
    return todo.map((w) => ({
      name: names.get(w.ruleId) ?? null,
      why: "this request does not say whose it is",
    }));
  }

  const left: Array<LeftPaused & { why: string }> = [];
  for (const playbookId of new Set(todo.map((w) => w.playbookId))) {
    const mine = todo.filter((w) => w.playbookId === playbookId);
    let why = "it could not be rebuilt";
    let outcomes: Awaited<
      ReturnType<typeof applyPlaybookActivators>
    >["outcomes"] = [];
    try {
      outcomes = (
        await applyPlaybookActivators({
          playbookId,
          userId: p.userId,
          ...(p.ownerUserId ? { ownerUserId: p.ownerUserId } : {}),
        })
      ).outcomes;
    } catch (err) {
      logger.error(
        { err, playbookId },
        "a moved goal's worker was not rebuilt"
      );
      why = "its playbook could not be read";
    }
    for (const worker of mine) {
      const outcome = outcomes.find((o) => o.ruleId === worker.ruleId);
      // Turned off by a person: nothing to run.
      const off = outcome?.status === "owner_choice";
      if (!off && (!outcome || !REBUILT.has(outcome.status))) {
        left.push({
          ...worker,
          why:
            outcome?.status === "denied"
              ? "you may not change it"
              : (outcome?.reason ?? why),
        });
        continue;
      }
      if (!off && worker.leftPaused.length > 0) {
        await setAutomationStatus(db, {
          from: "paused",
          to: "active",
          where: inArray(automations.id, worker.leftPaused),
        });
      }
      await db
        .update(skills)
        .set({
          metadata: drizzleSql`${skills.metadata} - ${LEFT_PAUSED_KEY}::text`,
        })
        .where(eq(skills.id, worker.ruleId));
    }
  }

  const names = await workerNames(left, p.userId);
  return left.map((w) => ({ name: names.get(w.ruleId) ?? null, why: w.why }));
}

/** Their names, for the workers this person can open. */
async function workerNames(
  workers: ReadonlyArray<Pick<MovedWorker, "playbookId">>,
  userId: string
): Promise<Map<string, string>> {
  if (workers.length === 0) return new Map();
  const seen = await listEnabledWorkers({
    userId,
    playbookIds: [...new Set(workers.map((w) => w.playbookId))],
  });
  return new Map(seen.map((w) => [w.ruleId, w.playbookName]));
}

/** The rebuild after a move: a failure is told, never undoes the move. */
async function rebuildAfter(
  plan: GoalMovePlan,
  userId: string,
  ownerUserId?: string | null
): Promise<PausedWorker[]> {
  if (plan.workers.length === 0) return [];
  try {
    return await rebuildMovedWorkers({
      goalIds: plan.goalIds,
      userId,
      ownerUserId,
    });
  } catch (err) {
    logger.error(
      { err, trackId: plan.rootId },
      "a moved goal's workers were not rebuilt"
    );
    return Array.from({ length: plan.workers.length }, () => ({
      name: null,
      why: "it could not be rebuilt",
    }));
  }
}

// ── the move ────────────────────────────────────────────────────────────────

/**
 * The preview in one line, for the person who reviews an agent's request. It
 * names no project: `goal-move-words.ts` says the new one to who sees it.
 */
export function goalMoveSays(p: GoalMovePreview): string {
  const moves = [
    some(p.sessions.total, "job"),
    ...(p.subSessions.total > 0
      ? [some(p.subSessions.total, "smaller job")]
      : []),
    ...(p.subGoals.length > 0 ? [some(p.subGoals.length, "smaller goal")] : []),
    ...(p.workers.total > 0 ? [some(p.workers.total, "worker")] : []),
  ].join(", ");
  const cuts = p.cut.parentGoals.length + p.cut.spaces.total;
  return [
    `With ${moves}.`,
    `${some(p.recordsFiled.total, "record")} stay${p.recordsFiled.total === 1 ? "s" : ""} where ${p.recordsFiled.total === 1 ? "it is" : "they are"}.`,
    ...(cuts > 0 ? [`${some(cuts, "link")} cut.`] : []),
    ...(p.checksOnOldProject.length > 0
      ? [
          `${some(p.checksOnOldProject.length, "check")} still count${p.checksOnOldProject.length === 1 ? "s" : ""} in the old project.`,
        ]
      : []),
    ...(p.people.lose > 0
      ? [`${some(p.people.lose, "person", "people")} will no longer see it.`]
      : []),
    ...(p.leftEmpty ? [p.leftEmpty] : []),
  ].join(" ");
}

const blockersInWords = (blockers: GoalMoveBlocker[], to: string): string[] =>
  blockers.map((b) =>
    b.kind === "name_taken"
      ? `"${to}" already has a goal named "${b.goal.name.trim()}": rename one first`
      : b.kind === "seats_without_access"
        ? `${some(b.people, "person", "people")} with a seat on the goal cannot see "${to}"`
        : `${some(b.people, "person", "people")} whose jobs would move cannot see "${to}"`
  );

export interface GoalMoved {
  status: "moved";
  sessions: number;
  goals: number;
  /** Workers that stay paused until rebuilt: `tracks.rebuildWorkers`. */
  pausedWorkers: PausedWorker[];
  /** An undo's: sessions that stay in the goal they were filed in since. */
  stayed: number;
  /** The sub-project it left has no goal any more: what to do. */
  leftEmpty: string | null;
}

/**
 * The move a request asked for, when an approval already wrote it and could
 * not close the request: what is left is to say so. `null` = not done.
 */
export async function finishedMove(
  track: ProjectTrack,
  proposalId: string,
  userId: string,
  ownerUserId?: string | null
): Promise<Pick<GoalMoved, "status" | "pausedWorkers"> | null> {
  const last = lastMoveOf(track);
  if (last?.proposalId !== proposalId || last.toId !== track.projectId)
    return null;
  return {
    status: "moved",
    pausedWorkers: await rebuildWorkersOf(track, userId, ownerUserId),
  };
}

export async function moveGoal(input: {
  trackId: string;
  toProjectId: string;
  /** The preview's, as the person read it. */
  fingerprint: string;
  actor: TrackActor;
  keyWorkspaceId?: string | null;
  /** Set only by the approval replay: the gate was passed there. */
  approval?: {
    proposalId: string;
    agentUserId: string | null;
    /** The request's own person: whose the workers rebuilt are. */
    personId: string | null;
  };
}): Promise<GoalMoved | ProposedOutcome> {
  const { actor, toProjectId, trackId } = input;
  const preview = await previewGoalMove(input);
  if (preview.fingerprint !== input.fingerprint) {
    throw conflict(GOAL_MOVE_CHANGED_ERROR);
  }
  if (preview.blockers.length > 0) {
    throw badRequest(
      `This goal cannot move: ${blockersInWords(preview.blockers, preview.to.name).join("; ")}.`
    );
  }
  // Its workers would be nobody's: refused before anything moves.
  if (input.approval?.personId === null && preview.workers.total > 0)
    throw requestOfNobody();
  const { track, project } = await loadTrackForWrite(trackId, actor);

  if (!input.approval) {
    const perm = await checkPermissionOrPropose({
      userId: actor.userId,
      agentUserId: actor.agentUserId ?? undefined,
      sessionId: actor.sessionId ?? undefined,
      workspaceId: project.workspaceId ?? undefined,
      projectId: project.id,
      subjectType: "track",
      action: "update",
      source: actor.source,
      reasoning: actor.reasoning,
      // Where work lives is the person's call: an agent only asks.
      ...(actor.agentUserId ? { forcePropose: true } : {}),
      data: {
        id: track.id,
        name: track.name,
        move: {
          toProjectId,
          fingerprint: input.fingerprint,
          says: goalMoveSays(preview),
        },
      },
    });
    if ("denied" in perm && perm.denied) {
      throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
    }
    if ("proposalId" in perm) {
      return {
        status: "proposed",
        proposalId: perm.proposalId,
        proposalType: perm.proposalType,
        message: "Moving the goal waits for a person's yes.",
        reviewUrl: perm.reviewUrl,
      };
    }
  }

  const agentUserId = input.approval?.agentUserId ?? actor.agentUserId ?? null;
  const read = (reader: MoveReader) =>
    planGoalMove(reader, {
      rootId: track.id,
      goalIds: [track.id],
      fromId: project.id,
      toId: toProjectId,
    });
  const before = await read(db);
  const paused = await runningNow(before);
  const moveId = randomUUID();

  const done = await db
    .transaction(async (tx) => {
      await lockMove(tx, before.goalIds);
      const plan = await read(tx);
      if (plan.fingerprint !== input.fingerprint) {
        throw conflict(GOAL_MOVE_CHANGED_ERROR);
      }
      const applied = await applyPlan(tx, plan, {
        userId: actor.userId,
        agentUserId,
        proposalId: input.approval?.proposalId,
        mark: { add: moveId },
        paused,
      });
      const last: LastMove = {
        id: moveId,
        toId: plan.toId,
        at: new Date().toISOString(),
        proposalId: input.approval?.proposalId ?? null,
      };
      const record: MoveRecord = {
        id: moveId,
        fromId: plan.fromId,
        goals: plan.goals.map((g) => ({ id: g.id, name: g.name })),
        sessions: applied.sessions,
        cuts: plan.cuts,
        mainGoalId: plan.mainGoalId,
      };
      const recorded = await oweEvent(tx, {
        id: moveId,
        at: new Date(last.at),
        type: GOAL_MOVE_RECORD_TYPE,
        subjectType: "track",
        action: "move",
        subjectId: track.id,
        userId: actor.userId,
        data: { ...record },
        source: "system",
        delivery: "log",
      });
      await tx
        .update(projectTracks)
        .set({
          metadata: drizzleSql`coalesce(${projectTracks.metadata}, '{}'::jsonb) || ${JSON.stringify(
            { [LAST_MOVE_KEY]: last, movedAt: last.at }
          )}::jsonb`,
        })
        .where(eq(projectTracks.id, track.id));
      const fact = await moveFact(tx, {
        rootId: track.id,
        toId: plan.toId,
        userId: actor.userId,
        agentUserId,
        workspaceId: project.workspaceId,
        undone: false,
      });
      return { ...applied, owed: [recorded, fact], plan };
    })
    .catch((err: unknown) => {
      if (nameTaken(err)) throw conflict(GOAL_MOVE_CHANGED_ERROR);
      throw err;
    });
  for (const write of done.links) await write.afterCommit();
  await dispatchOwed(done.owed);
  return {
    status: "moved",
    goals: done.plan.goals.length,
    sessions: done.sessions,
    pausedWorkers: await rebuildAfter(
      done.plan,
      actor.userId,
      input.approval?.personId
    ),
    stayed: 0,
    leftEmpty: preview.leftEmpty,
  };
}

// ── the undo ────────────────────────────────────────────────────────────────

export interface GoalMoveUndoPreview {
  to: { id: string; name: string };
  goals: number;
  sessions: number;
  /** Started in the goal since the move: it goes back too. */
  newWork: { goals: number; sessions: number };
  /**
   * Sessions someone filed in another goal of the project since, with their
   * sub-sessions: they stay there. Named for who may open them.
   */
  staying: GoalMoveCount & { named: Array<{ id: string; name: string }> };
  /** Links made since the move that do not hold in the old project. */
  cut: GoalMoveCuts;
  /** Who sees the work now and will not, and the other way round. */
  people: GoalMovePeople;
  /** The sub-project it leaves has no goal any more: what to do. */
  leftEmpty: string | null;
  /** Why it cannot be undone, each in words. Empty = it can. */
  refusals: string[];
  /** Workers the move left paused, still to rebuild. */
  pausedWorkers: number;
  /** What this answer does not cover. */
  leftOut: GoalMoveUnlisted[];
  fingerprint: string;
}

/** Sessions the move carried, wherever they are now. */
const carriedBy = (moveId: string) =>
  drizzleSql`coalesce(${focusSessions.metadata}->${SESSION_MOVES_KEY}::text, '[]'::jsonb) @> to_jsonb(${moveId}::text)`;

/** What the move touched that was itself moved or removed since, in words. */
async function touchedSince(
  reader: MoveReader,
  record: GoalMoveRecord,
  actor: TrackActor
): Promise<string[]> {
  const out: string[] = [];
  const goals = await reader
    .select({ id: projectTracks.id, projectId: projectTracks.projectId })
    .from(projectTracks)
    .where(
      inArray(
        projectTracks.id,
        record.goals.map((g) => g.id)
      )
    );
  const at = new Map(goals.map((g) => [g.id, g.projectId]));
  for (const g of record.goals) {
    if (!at.has(g.id)) out.push(`The goal "${g.name}" was removed since.`);
    else if (at.get(g.id) !== record.toId)
      out.push(`The goal "${g.name}" was moved since.`);
  }

  const elsewhere = and(
    carriedBy(record.id),
    drizzleSql`${focusSessions.projectId} is distinct from ${record.toId}`
  );
  const [sessions] = await reader
    .select({
      kept: drizzleSql<number>`count(*)::int`,
      moved: drizzleSql<number>`(count(*) filter (where ${elsewhere}))::int`,
    })
    .from(focusSessions)
    .where(carriedBy(record.id));
  const named = await reader
    .select({ title: focusSessions.title, goal: focusSessions.goal })
    .from(focusSessions)
    .where(
      and(
        elsewhere,
        sessionReadableWhere({
          userId: actor.userId,
          roster: rosterReadFor(actor),
        })
      )
    );
  for (const s of named) {
    out.push(`The job "${s.title ?? s.goal}" was moved since.`);
  }
  const unnamed = sessions!.moved - named.length;
  if (unnamed > 0) {
    out.push(
      `${some(unnamed, "job")} you cannot open ${unnamed === 1 ? "was" : "were"} moved since.`
    );
  }
  const removed = record.sessions - sessions!.kept;
  if (removed > 0) {
    out.push(
      `${some(removed, "job")} ${removed === 1 ? "was" : "were"} removed since.`
    );
  }

  // The goals its goals served: a link can only go back to one still there.
  const served = [
    ...new Set(
      record.cuts.filter((c) => c.toType === "track").map((c) => c.toId)
    ),
  ];
  const still = await reader
    .select({ id: projectTracks.id })
    .from(projectTracks)
    .where(
      and(
        inArray(projectTracks.id, served),
        eq(projectTracks.projectId, record.fromId)
      )
    );
  const lost = served.length - still.length;
  if (lost > 0) {
    out.push(
      `${some(lost, "goal")} it served ${lost === 1 ? "was" : "were"} moved or removed since.`
    );
  }
  return out;
}

/** What the move kept for its undo: still owed, or in the log. */
async function readMoveRecord(last: LastMove): Promise<MoveRecord | null> {
  const owed = await undeliveredOwedData(db, last.id);
  if (owed) return owed as unknown as MoveRecord;
  const [kept] = await readEvents(
    { types: [GOAL_MOVE_RECORD_TYPE], since: new Date(last.at) },
    (ev) =>
      db
        .select({ record: ev.c.data })
        .from(ev.from)
        .where(and(ev.where, eq(ev.c.id, last.id)))
        .limit(1)
  );
  return kept ? (kept.record as MoveRecord) : null;
}

/** The goal, its last move, and the right to undo it. */
async function loadUndo(trackId: string, actor: TrackActor) {
  if (actor.agentUserId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: GOAL_MOVE_UNDO_PERSON_ERROR,
    });
  }
  const { track, project } = await loadTrackForWrite(trackId, actor);
  const last = lastMoveOf(track);
  if (!last || last.toId !== track.projectId) {
    throw badRequest(GOAL_MOVE_NOTHING_TO_UNDO_ERROR);
  }
  const kept = await readMoveRecord(last);
  if (!kept) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: GOAL_MOVE_UNDO_GONE_ERROR,
    });
  }
  const record: GoalMoveRecord = {
    ...kept,
    toId: last.toId,
  };
  const [back] = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(
      and(
        eq(projects.id, record.fromId),
        scopedDb(AccessContext.from(actor)).predicate(projects)
      )
    )
    .limit(1);
  if (!back || !(await mayEditProject(back.id, actor.userId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "You cannot edit the project this goal came from, so you cannot undo its move.",
    });
  }
  return { track, project, record, back, at: new Date(last.at) };
}

interface UndoPlan extends GoalMovePlan {
  /** Sessions the move brought that no moved goal holds now: they go back. */
  carried: string[];
  /** Those filed in another goal since, with their sub-sessions: they stay. */
  staying: string[];
}

async function planUndo(
  reader: MoveReader,
  record: GoalMoveRecord,
  rootId: string
): Promise<UndoPlan> {
  const plan = await planGoalMove(reader, {
    rootId,
    goalIds: record.goals.map((g) => g.id),
    fromId: record.toId,
    toId: record.fromId,
  });
  const loose = await reader
    .select({ id: focusSessions.id, trackId: focusSessions.trackId })
    .from(focusSessions)
    .where(
      and(
        carriedBy(record.id),
        eq(focusSessions.projectId, record.toId),
        or(
          isNull(focusSessions.trackId),
          notInArray(focusSessions.trackId, plan.goalIds)
        )
      )
    );
  const refiled = loose.filter((s) => s.trackId).map((s) => s.id);
  const staying = [
    ...refiled,
    ...(await subSessions(
      reader,
      record.toId,
      inArray(focusSessions.id, refiled)
    )),
  ].sort();
  const known = new Set([...staying, ...plan.subSessionIds]);
  const carried = loose
    .map((s) => s.id)
    .filter((id) => !known.has(id))
    .sort();
  return {
    ...plan,
    carried,
    staying,
    fingerprint: createHash("sha256")
      .update(JSON.stringify([plan.fingerprint, carried, staying]))
      .digest("hex"),
  };
}

/** What undoing the goal's last move would do, and what stands in the way. */
export async function previewUndoGoalMove(input: {
  trackId: string;
  actor: TrackActor;
  /** The one space the calling key is bound to, when it is bound. */
  keyWorkspaceId?: string | null;
}): Promise<GoalMoveUndoPreview> {
  const { actor } = input;
  const { track, record, back } = await loadUndo(input.trackId, actor);
  const plan = await planUndo(db, record, track.id);
  const moving = movingSessions(plan, plan.carried);
  const [sessions] = await db
    .select({
      total: drizzleSql<number>`count(*)::int`,
      fresh: drizzleSql<number>`(count(*) filter (where not ${carriedBy(record.id)}))::int`,
    })
    .from(focusSessions)
    .where(moving);
  const stayingSeen = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
    })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.id, plan.staying),
        sessionReadableWhere({
          userId: actor.userId,
          roster: rosterReadFor(actor),
          lens: input.keyWorkspaceId ?? undefined,
        })
      )
    );
  const access = await goalMoveAccess({
    fromId: record.toId,
    toId: record.fromId,
    goalIds: plan.goalIds,
    sessions: moving,
    reader: { userId: actor.userId, keyWorkspaceId: input.keyWorkspaceId },
  });
  const liveNames = plan.goals
    .filter((g) => LIVE_PROJECT_TRACK_STATUSES.some((s) => s === g.status))
    .map((g) => g.name.trim().toLowerCase());
  const taken = await db
    .select({ name: projectTracks.name })
    .from(projectTracks)
    .where(
      and(
        eq(projectTracks.projectId, record.fromId),
        inArray(projectTracks.status, [...LIVE_PROJECT_TRACK_STATUSES]),
        inArray(drizzleSql`lower(btrim(${projectTracks.name}))`, liveNames)
      )
    );
  return {
    to: back,
    goals: plan.goals.length,
    sessions: sessions!.total,
    newWork: {
      goals: plan.goals.length - record.goals.length,
      sessions: sessions!.fresh,
    },
    refusals: [
      ...(await touchedSince(db, record, actor)),
      ...taken.map(
        (g) =>
          `"${back.name}" now has a goal named "${g.name}": rename one first.`
      ),
      ...blockersInWords(access.blockers, back.name).map((b) => `${b}.`),
    ],
    staying: {
      total: plan.staying.length,
      notVisible: plan.staying.length - stayingSeen.length,
      named: stayingSeen.map((s) => ({ id: s.id, name: s.title ?? s.goal })),
    },
    cut: await goalMoveCuts(plan, actor, input.keyWorkspaceId),
    people: access.people,
    leftEmpty: await goalMoveLeftEmpty(record.toId, plan.goalIds, moving),
    pausedWorkers: stillPaused(plan.workers).length,
    leftOut: GOAL_MOVE_LEFT_OUT,
    fingerprint: plan.fingerprint,
  };
}

/** What a goal's page says of its last move. */
export interface GoalMoveState {
  /**
   * `yes`: this person may take the last move back. `gone`: they could have,
   * but this pod has cleaned up its record. `no`: nothing to undo, or not
   * theirs to.
   */
  undo: "yes" | "gone" | "no";
  /** ISO-8601: how long they can, on a pod that cleans up its events. */
  undoUntil: string | null;
  /** Workers a move left paused; `null` = one they cannot open. */
  pausedWorkers: Array<string | null>;
}

export async function readGoalMoveState(input: {
  trackId: string;
  actor: TrackActor;
}): Promise<GoalMoveState> {
  const { actor, trackId } = input;
  const { undo, at } = await loadUndo(trackId, actor).then(
    (u) => ({ undo: "yes" as const, at: u.at }),
    (err: unknown) => {
      const code = err instanceof TRPCError ? err.code : null;
      if (code === "PRECONDITION_FAILED")
        return { undo: "gone" as const, at: null };
      // Nothing to undo, or not theirs to undo. Any other failure is one.
      if (code === "FORBIDDEN" || code === "BAD_REQUEST")
        return { undo: "no" as const, at: null };
      throw err;
    }
  );
  const days = at ? await eventsKeptForDays(db) : null;
  const track = await getTrack(trackId, actor);
  if (!track) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Goal not found" });
  }
  const goals = await goalTree(db, track.projectId, [track.id]);
  const paused = stillPaused(
    await movedWorkers(
      db,
      goals.map((g) => g.id)
    )
  );
  const names = await workerNames(paused, actor.userId);
  return {
    undo,
    undoUntil:
      at && days !== null
        ? new Date(at.getTime() + days * DAY_MS).toISOString()
        : null,
    pausedWorkers: paused.map((w) => names.get(w.ruleId) ?? null),
  };
}

/**
 * The preview behind an agent's request, read as its reviewer: what a yes
 * would do now. `asAsked` is false when it changed since, so a yes is refused.
 * THROWS what the reviewer may not see or do, as the move itself would.
 */
export async function previewRequestedMove(input: {
  proposalId: string;
  actor: TrackActor;
  keyWorkspaceId?: string | null;
}): Promise<{ preview: GoalMovePreview; asAsked: boolean }> {
  const { actor, proposalId } = input;
  const notFound = () =>
    new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
  // A decision on ONE request: a request nobody read is read first, so the
  // person who decides it is not told it does not exist.
  if (
    !(
      await visibleProposalIds([proposalId], actor.userId, { readFirst: true })
    ).has(proposalId)
  )
    throw notFound();
  const [row] = await db
    .select({
      targetId: proposals.targetId,
      targetType: proposals.targetType,
      move: drizzleSql<unknown>`${proposals.data}->'data'->'move'`,
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  const move = row?.move as Record<string, unknown> | null | undefined;
  if (
    row?.targetType !== "track" ||
    !row.targetId ||
    typeof move?.toProjectId !== "string"
  )
    throw notFound();
  const preview = await previewGoalMove({
    trackId: row.targetId,
    toProjectId: move.toProjectId,
    actor,
    keyWorkspaceId: input.keyWorkspaceId,
  });
  return { preview, asAsked: preview.fingerprint === move.fingerprint };
}

/** Take the goal's last move back, as {@link previewUndoGoalMove} said. */
export async function undoGoalMove(input: {
  trackId: string;
  /** The undo preview's. */
  fingerprint: string;
  actor: TrackActor;
  keyWorkspaceId?: string | null;
}): Promise<GoalMoved> {
  const { actor } = input;
  const { track, project, record } = await loadUndo(input.trackId, actor);
  const preview = await previewUndoGoalMove(input);
  if (preview.refusals.length > 0) {
    throw badRequest(
      `This move cannot be undone. ${preview.refusals.join(" ")}`
    );
  }
  if (preview.fingerprint !== input.fingerprint) {
    throw conflict(GOAL_MOVE_CHANGED_ERROR);
  }
  const before = await planUndo(db, record, track.id);
  const paused = await runningNow(before);

  const done = await db
    .transaction(async (tx) => {
      await lockMove(tx, before.goalIds);
      const plan = await planUndo(tx, record, track.id);
      if (
        plan.fingerprint !== input.fingerprint ||
        (await touchedSince(tx, record, actor)).length > 0
      ) {
        throw conflict(GOAL_MOVE_CHANGED_ERROR);
      }
      const applied = await applyPlan(tx, plan, {
        userId: actor.userId,
        mark: { remove: record.id },
        carry: plan.carried,
        paused,
      });
      for (const cut of record.cuts) {
        applied.links.push(
          await insertEdgeIn(tx, {
            edge: cut,
            workspaceId: cut.workspaceId,
            createdBy: cut.createdBy ?? actor.userId,
            metadata: cut.metadata,
          })
        );
      }
      if (record.mainGoalId) {
        // Unless the project was given another one since: that one stands.
        await tx
          .update(projects)
          .set({ mainGoalId: record.mainGoalId, updatedAt: new Date() })
          .where(
            and(eq(projects.id, record.fromId), isNull(projects.mainGoalId))
          );
      }
      await tx
        .update(projectTracks)
        .set({
          metadata: drizzleSql`(${projectTracks.metadata} - ${LAST_MOVE_KEY}::text) || jsonb_build_object('movedAt', ${new Date().toISOString()}::text)`,
        })
        .where(eq(projectTracks.id, track.id));
      const owed = await moveFact(tx, {
        rootId: track.id,
        toId: plan.toId,
        userId: actor.userId,
        workspaceId: project.workspaceId,
        undone: true,
      });
      return { ...applied, owed, plan };
    })
    .catch((err: unknown) => {
      if (nameTaken(err)) throw conflict(GOAL_MOVE_CHANGED_ERROR);
      throw err;
    });
  for (const write of done.links) await write.afterCommit();
  await dispatchOwed(done.owed);
  return {
    status: "moved",
    goals: done.plan.goals.length,
    sessions: done.sessions,
    pausedWorkers: await rebuildAfter(done.plan, actor.userId),
    stayed: preview.staying.total,
    leftEmpty: preview.leftEmpty,
  };
}
