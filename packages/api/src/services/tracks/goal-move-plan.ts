/**
 * WHAT A GOAL'S MOVE TOUCHES (design 9aca6c10), as ids: the one derivation the
 * preview counts from and the move writes from, so the move does exactly what
 * the person read. Nothing here leaves the pod: a door gives numbers, names
 * the reader can see, and the FINGERPRINT.
 *
 * THE FINGERPRINT says WHAT would move and where: the goals, the sessions,
 * the sub-sessions, the links cut, the main goal, the workers. Never a status
 * or a count of activity: a session that merely progresses changes nothing,
 * or a busy goal could never move. It is one opaque value for every reader,
 * so a difference says "something changed", never what.
 */

import { createHash } from "node:crypto";
import {
  and,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  isNull,
  links,
  liveLinkWhere,
  notInArray,
  or,
  playbooks,
  projects,
  projectTracks,
  skills,
  uuidFromTextSql,
  type db,
  type SQL,
} from "@synap/database";
import {
  parseWorkerEnablementKey,
  workerSeedTemplate,
} from "../playbooks/playbook-activators.js";
import { hasWorkersWhere } from "../playbooks/workers.js";
import { RULE_CATEGORY } from "../rules/index.js";
import { pillarStillUsedSql } from "../links/dependency-links.js";

/** The pod db, or the move's open transaction. */
export type MoveReader = Pick<typeof db, "select" | "selectDistinct">;

export interface MovedGoal {
  id: string;
  name: string;
  status: string;
  criteria: unknown;
}

/** A link the move cuts, with what putting it back needs. */
export interface CutLink {
  fromType: "track";
  fromId: string;
  toType: "track" | "workspace";
  toId: string;
  linkType: "serves" | "advances";
  workspaceId: string | null;
  createdBy: string | null;
  metadata: Record<string, unknown>;
}

/** A worker enabled on a moved goal: its rule, and the playbook it runs. */
export interface MovedWorker {
  ruleId: string;
  playbookId: string;
  key: string;
  /** Listed as a worker: its playbook still declares one. */
  listed: boolean;
  /**
   * What an earlier move paused and nobody rebuilt yet, `null` when none did.
   * It sits on the worker's rule: whatever moves next, it is not forgotten.
   */
  leftPaused: string[] | null;
}

/** `skills.metadata` key of {@link MovedWorker.leftPaused}. */
export const LEFT_PAUSED_KEY = "pausedByMove" as const;

export interface GoalMovePlan {
  rootId: string;
  fromId: string;
  toId: string;
  goals: MovedGoal[];
  goalIds: string[];
  /** Sub-sessions of the goals' sessions that sit in the project, in no goal. */
  subSessionIds: string[];
  cuts: CutLink[];
  /** The old project's main goal is one of them. */
  mainGoalId: string | null;
  workers: MovedWorker[];
  fingerprint: string;
}

/** The goals and every goal of their project that serves one, at any depth. */
export async function goalTree(
  reader: MoveReader,
  projectId: string,
  roots: readonly string[]
): Promise<MovedGoal[]> {
  const columns = {
    id: projectTracks.id,
    name: projectTracks.name,
    status: projectTracks.status,
    criteria: projectTracks.criteria,
  };
  const found = new Map<string, MovedGoal>();
  let rows: MovedGoal[] = await reader
    .select(columns)
    .from(projectTracks)
    .where(
      and(
        inArray(projectTracks.id, [...roots]),
        eq(projectTracks.projectId, projectId)
      )
    );
  while (rows.length > 0) {
    const fresh = rows.filter((g) => !found.has(g.id));
    for (const g of fresh) found.set(g.id, g);
    if (fresh.length === 0) break;
    rows = await reader
      .select(columns)
      .from(links)
      .innerJoin(
        projectTracks,
        eq(projectTracks.id, uuidFromTextSql(drizzleSql`${links.fromId}`))
      )
      .where(
        and(
          liveLinkWhere(),
          eq(links.linkType, "serves"),
          eq(links.fromType, "track"),
          eq(links.toType, "track"),
          inArray(
            links.toId,
            fresh.map((g) => g.id)
          ),
          eq(projectTracks.projectId, projectId)
        )
      );
  }
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** The sessions filed in these goals. */
export const inGoals = (goalIds: readonly string[]): SQL =>
  inArray(focusSessions.trackId, [...goalIds]);

/**
 * The sub-sessions, at any depth, of these sessions that sit in the same
 * project and in no goal: they follow their parent. One filed in another goal
 * or another project was placed there, and stays.
 */
export async function subSessions(
  reader: MoveReader,
  projectId: string,
  roots: SQL
): Promise<string[]> {
  const found = new Set<string>();
  const childrenOf = (parents: SQL) =>
    reader
      .selectDistinct({ id: focusSessions.id })
      .from(links)
      .innerJoin(
        focusSessions,
        eq(focusSessions.id, uuidFromTextSql(drizzleSql`${links.fromId}`))
      )
      .where(
        and(
          liveLinkWhere(),
          eq(links.linkType, "spawned_from"),
          eq(links.fromType, "session"),
          eq(links.toType, "session"),
          parents,
          eq(focusSessions.projectId, projectId),
          isNull(focusSessions.trackId)
        )
      );
  let rows = await childrenOf(
    inArray(
      links.toId,
      reader
        .select({ id: drizzleSql<string>`${focusSessions.id}::text` })
        .from(focusSessions)
        .where(roots)
    )
  );
  while (rows.length > 0) {
    const fresh = rows.map((r) => r.id).filter((id) => !found.has(id));
    for (const id of fresh) found.add(id);
    if (fresh.length === 0) break;
    rows = await childrenOf(inArray(links.toId, fresh));
  }
  return [...found].sort();
}

/** The links of these goals that do not hold in the new project. */
async function cutLinks(
  reader: MoveReader,
  fromId: string,
  toId: string,
  goalIds: readonly string[]
): Promise<CutLink[]> {
  const used = await reader
    .select({ id: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "uses"),
        eq(links.fromType, "project"),
        eq(links.fromId, toId),
        eq(links.toType, "workspace")
      )
    );
  const keeps = new Set(used.map((r) => r.id));
  const rows = await reader
    .select({
      fromId: links.fromId,
      toType: links.toType,
      toId: links.toId,
      linkType: links.linkType,
      workspaceId: links.workspaceId,
      createdBy: links.createdBy,
      metadata: links.metadata,
    })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.fromType, "track"),
        inArray(links.fromId, [...goalIds]),
        or(
          // A goal and the goal it serves sit in one project.
          and(
            eq(links.linkType, "serves"),
            eq(links.toType, "track"),
            notInArray(links.toId, [...goalIds]),
            inArray(
              links.toId,
              reader
                .select({ id: drizzleSql<string>`${projectTracks.id}::text` })
                .from(projectTracks)
                .where(eq(projectTracks.projectId, fromId))
            )
          ),
          // A pillar is a space the project uses. One the old project dropped
          // is no pillar: nothing to cut.
          and(
            eq(links.linkType, "advances"),
            eq(links.toType, "workspace"),
            pillarStillUsedSql()
          )
        )
      )
    );
  return rows
    .filter((r) => r.linkType === "serves" || !keeps.has(r.toId))
    .map((r) => ({
      ...r,
      fromType: "track" as const,
      toType: r.toType as CutLink["toType"],
      linkType: r.linkType as CutLink["linkType"],
      workspaceId: r.workspaceId ?? null,
      createdBy: r.createdBy ?? null,
      metadata: (r.metadata as Record<string, unknown> | null) ?? {},
    }))
    .sort((a, b) =>
      `${a.fromId}${a.linkType}${a.toId}`.localeCompare(
        `${b.fromId}${b.linkType}${b.toId}`
      )
    );
}

/** The workers enabled on these goals, of any playbook, seen or not. */
export async function movedWorkers(
  reader: MoveReader,
  goalIds: readonly string[]
): Promise<MovedWorker[]> {
  const seed = drizzleSql`${skills.metadata}->'rule'->'seed'`;
  const rows = await reader
    .select({
      ruleId: skills.id,
      playbookId: playbooks.id,
      key: drizzleSql<string>`${seed}->>'key'`,
      listed: drizzleSql<boolean>`${hasWorkersWhere()}`,
      leftPaused: drizzleSql<
        string[] | null
      >`${skills.metadata}->${LEFT_PAUSED_KEY}::text`,
    })
    .from(skills)
    .innerJoin(
      playbooks,
      eq(
        playbooks.id,
        uuidFromTextSql(
          drizzleSql`substring(${seed}->>'template' from ${`^${workerSeedTemplate("")}(.+)$`})`
        )
      )
    )
    .where(
      and(
        eq(skills.category, RULE_CATEGORY),
        inArray(drizzleSql`substring(${seed}->>'key' from '@track:([^@]+)')`, [
          ...goalIds,
        ])
      )
    );
  return rows
    .filter((r) => parseWorkerEnablementKey(r.key)?.trackId)
    .sort((a, b) => a.ruleId.localeCompare(b.ruleId));
}

/**
 * The plan of moving `goalIds` (with their sub-goals) from one project to
 * another, as the pod stands now. No access check: the caller's.
 */
export async function planGoalMove(
  reader: MoveReader,
  p: {
    rootId: string;
    goalIds: readonly string[];
    fromId: string;
    toId: string;
  }
): Promise<GoalMovePlan> {
  const goals = await goalTree(reader, p.fromId, p.goalIds);
  const goalIds = goals.map((g) => g.id);
  const subSessionIds = await subSessions(reader, p.fromId, inGoals(goalIds));
  const cuts = await cutLinks(reader, p.fromId, p.toId, goalIds);
  const workers = await movedWorkers(reader, goalIds);
  const [from] = await reader
    .select({ mainGoalId: projects.mainGoalId })
    .from(projects)
    .where(eq(projects.id, p.fromId))
    .limit(1);
  const mainGoalId =
    from?.mainGoalId && goalIds.includes(from.mainGoalId)
      ? from.mainGoalId
      : null;
  // The sessions by one hash the database makes: they are never loaded.
  const [sessions] = await reader
    .select({
      hash: drizzleSql<
        string | null
      >`md5(string_agg(${focusSessions.id}::text, ',' order by ${focusSessions.id}))`,
    })
    .from(focusSessions)
    .where(inGoals(goalIds));
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        p.rootId,
        p.fromId,
        p.toId,
        goalIds,
        sessions?.hash ?? null,
        subSessionIds,
        cuts.map((c) => [c.fromId, c.linkType, c.toId]),
        mainGoalId,
        workers.map((w) => w.ruleId),
      ])
    )
    .digest("hex");
  return {
    rootId: p.rootId,
    fromId: p.fromId,
    toId: p.toId,
    goals,
    goalIds,
    subSessionIds,
    cuts,
    mainGoalId,
    workers,
    fingerprint,
  };
}
