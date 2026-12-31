/**
 * WHAT BELONGS TO THE JOB OF A GOAL, and is not filed in its project.
 *
 * A goal that opens its own project is about one record: a job. It lists and
 * counts only what is filed in that project, so a deliverable of the job left
 * in the project above is not seen, and "none is open" reads as met while one
 * is (findings fe896431, 676bb28c). A goal never counts upwards: whoever is in
 * a project sees nothing outside it. This names what is missing instead.
 *
 * ONE LIST, for the filing and for the check, so the check never asks for a
 * record nobody files.
 *
 *  - THE JOB is the subject of the goal's project (`utils/project-subject.ts`),
 *    read at each call: a corrected subject is followed. Only when it is of
 *    the kind the goal's template names: with a client as subject, every job of
 *    that client would be this one.
 *  - WHAT GOES ALONG is the template's list of kinds, kept on the goal when it
 *    starts; a goal that kept none reads its template's as it stands now. A kind
 *    that is not on it: nothing is ever missing.
 *  - A record belongs when its OWN link names the job: a property that holds
 *    it, or a relation from the record to it. One step: an invoice that names
 *    only a deliverable of the job does not.
 *  - OUTSIDE is filed in no project, or only in projects above the goal's. One
 *    filed in another project was put there on purpose (a job in phases).
 *  - ASKED FOR: a record whose filing INTO the goal's project waits for a yes is
 *    missing too, whatever it names, and before the job itself is known: the
 *    request already says that it belongs here.
 */
import {
  and,
  drizzleSql,
  entities,
  eq,
  getDb,
  inArray,
  isNull,
  links,
  listableEntityWhere,
  liveLinkWhere,
  liveRelationWhere,
  or,
  playbooks,
  profileSlugScopeCondition,
  ProposalStatus,
  projectTracks,
  proposals,
  relations,
} from "@synap/database";
import type { Playbook, ProjectTrack } from "@synap/database/schema";
import type { SQL } from "drizzle-orm";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  goalJobSchema,
  readGoalTemplate,
  type GoalJob,
} from "../../schemas/goal-template.js";
import {
  accessScopeWhere,
  BELONGS_TO_PROJECT,
} from "../../utils/project-scope.js";
import { loadProjectSubjects } from "../../utils/project-subject.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import { subjectKindSlugs } from "../playbooks/assert-subject-kind.js";
import { goalStartedFrom } from "./goal-template.js";

type Db = Awaited<ReturnType<typeof getDb>>;
type GoalOfJob = Pick<
  ProjectTrack,
  "projectId" | "metadata" | "playbookId" | "definitionSnapshot"
>;

/** The key of `project_tracks.metadata` a start keeps the template's `job` in. */
export const GOAL_JOB_KEY = "job" as const;

export interface JobRecords {
  /** The job; `null` = none is known, or this kind does not go along with it. */
  job: string | null;
  /**
   * There is a job, and the reader may not see it: what belongs to it cannot be
   * known, so nothing may be read as "none is missing". Its id and kind are not
   * said.
   */
  jobUnseen?: true;
  /**
   * Of this kind, belonging to the job, filed in the goal's project: the ids
   * the reader may read, and how many more there are (for the pod's own count
   * alone, as `unseen`).
   */
  filed: string[];
  filedUnseen: number;
  /**
   * Missing in the goal's project, and the reader may read them. `asked`: its
   * filing there waits for a yes. Also with no `job`: read this list, never
   * `job` alone.
   */
  outside: Array<{ id: string; status: string | null; asked?: true }>;
  /**
   * Missing too, and the reader may NOT read them, or not the request to file
   * them: a wait they cannot answer is not named. By status only, and for the
   * pod's own count alone: never handed to a page or a tool.
   */
  unseen: Array<{ status: string | null }>;
}

/**
 * Which kind the goal's job is and what goes along with it, or `null`. What the
 * goal kept always wins, an empty list too: that is not a goal that kept no
 * list, which reads its template's as this person may read it now. THROWS on a
 * failed read, and on a kept list that cannot be read.
 */
async function goalJobOf(
  goal: GoalOfJob,
  readerUserId: string
): Promise<GoalJob | null> {
  const kept = (goal.metadata as Record<string, unknown> | null)?.[
    GOAL_JOB_KEY
  ];
  if (kept !== undefined && kept !== null) return goalJobSchema.parse(kept);
  const templateId = goalStartedFrom(goal);
  if (!templateId) return null;
  const template = await scopedDb(
    AccessContext.agent({ userId: readerUserId })
  ).findFirst<Pick<Playbook, "metadata">>(playbooks, {
    where: eq(playbooks.id, templateId),
    columns: { metadata: true },
  });
  const read = readGoalTemplate(template?.metadata);
  return ("goal" in read && read.goal?.job) || null;
}

/** The projects this one sits in, directly or through others. */
async function projectsAbove(db: Db, projectId: string): Promise<Set<string>> {
  const above = new Set<string>();
  let below = [projectId];
  while (below.length > 0) {
    const edges = await db
      .select({ id: links.toId })
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          eq(links.linkType, "serves"),
          eq(links.fromType, "project"),
          eq(links.toType, "project"),
          inArray(links.fromId, below)
        )
      );
    below = edges
      .map((e) => e.id)
      .filter((id) => id !== projectId && !above.has(id));
    for (const id of below) above.add(id);
  }
  return above;
}

/** The goal's job, when this kind goes along with it; else none. */
async function jobFor(
  db: Db,
  goal: GoalOfJob,
  p: { profileSlug: string; readerUserId: string }
): Promise<Pick<JobRecords, "job" | "jobUnseen">> {
  const rule = await goalJobOf(goal, p.readerUserId);
  if (!rule?.along.includes(p.profileSlug)) return { job: null };
  const subject = (
    await loadProjectSubjects(db, [goal.projectId], p.readerUserId)
  ).get(goal.projectId);
  if (!subject) {
    // None, or one the reader may not see: two different answers.
    const [bound] = await db
      .select({ id: links.id })
      .from(links)
      .innerJoin(entities, eq(links.toId, drizzleSql`${entities.id}::text`))
      .where(
        and(
          liveLinkWhere(),
          eq(links.fromType, "project"),
          eq(links.fromId, goal.projectId),
          eq(links.toType, "entity"),
          eq(links.linkType, "targets"),
          isNull(entities.deletedAt)
        )
      )
      .limit(1);
    return bound ? { job: null, jobUnseen: true } : { job: null };
  }
  const kinds = await subjectKindSlugs({
    subjectId: subject.entityId,
    userId: p.readerUserId,
    workspaceId: null,
  });
  return { job: kinds?.includes(rule.kind) ? subject.entityId : null };
}

/** An entity whose own link names this job: a relation from it, or a property. */
const namesJob = (job: string) => drizzleSql`(
  EXISTS (
    SELECT 1 FROM relations names_job
    WHERE names_job.source_entity_id = ${entities.id}
      AND names_job.target_entity_id = ${job}::uuid
      AND names_job.state = 'active' AND names_job.replaced_by_link_id IS NULL
  )
  OR EXISTS (
    SELECT 1 FROM jsonb_each(
      CASE WHEN jsonb_typeof(${entities.properties}) = 'object'
        THEN ${entities.properties} ELSE '{}'::jsonb END
    ) held
    WHERE held.value = to_jsonb(${job}::text)
      OR held.value @> jsonb_build_array(${job}::text)
  )
)`;

/**
 * The records whose filing into this project waits for a person's yes, and
 * whether the reader may see that request. One refused or withdrawn is not
 * pending any more, so it is gone at once.
 */
async function askedInto(
  db: Db,
  projectId: string,
  readerUserId: string
): Promise<Map<string, boolean>> {
  const seen = scopedDb(
    AccessContext.agent({ userId: readerUserId })
  ).predicate(proposals);
  const rows = await db
    .select({
      // The ids alone, never the whole payload (`scripts/ci/read-patterns.mjs`).
      // As the approval reads them: a nested `data` speaks alone, ids or none.
      entityIds: drizzleSql<unknown>`(CASE WHEN jsonb_typeof(${proposals.data} -> 'data') IS NOT NULL AND jsonb_typeof(${proposals.data} -> 'data') <> 'null' THEN ${proposals.data} -> 'data' -> 'entityIds' ELSE ${proposals.data} -> 'entityIds' END)`,
      seen: drizzleSql<boolean>`coalesce(${seen ?? drizzleSql`true`}, false)`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "project"),
        eq(proposals.targetId, projectId),
        eq(proposals.proposalType, "file_entities"),
        eq(proposals.status, ProposalStatus.PENDING)
      )
    );
  const asked = new Map<string, boolean>();
  // The payload its approval replays (`executors/project-filing.ts`).
  for (const { entityIds, seen } of rows) {
    for (const id of Array.isArray(entityIds) ? entityIds : [])
      if (typeof id === "string") asked.set(id, seen || asked.get(id) === true);
  }
  return asked;
}

/** THROWS on a failed read: "nothing is missing" is never a guess. */
export async function jobRecords(p: {
  goalId: string;
  /** The kind asked about. */
  profileSlug: string;
  readerUserId: string;
  /**
   * A check's own filters, compiled (`kindFiltersWhere`): a readable record
   * outside that does not match them is not one the check would count, so it
   * is not missing for it. What the reader may not read is kept whole.
   */
  narrow?: SQL | null;
}): Promise<JobRecords> {
  const db = await getDb();
  const [goal] = await db
    .select({
      projectId: projectTracks.projectId,
      metadata: projectTracks.metadata,
      playbookId: projectTracks.playbookId,
      definitionSnapshot: projectTracks.definitionSnapshot,
    })
    .from(projectTracks)
    .where(eq(projectTracks.id, p.goalId))
    .limit(1);
  if (!goal) throw new Error(`goal ${p.goalId} is not there`);
  const { projectId } = goal;
  const asked = await askedInto(db, projectId, p.readerUserId);
  const known = await jobFor(db, goal, p);
  const { job } = known;
  const out: JobRecords = {
    ...known,
    filed: [],
    filedUnseen: 0,
    outside: [],
    unseen: [],
  };
  if (!job && asked.size === 0) return out;

  const ofKind = await profileSlugScopeCondition(
    db,
    p.profileSlug,
    await resolveFacetVisibilityScope(p.readerUserId, undefined)
  );
  const rows = await db
    .select({ id: entities.id, status: entities.status })
    .from(entities)
    .where(
      and(
        ofKind,
        isNull(entities.deletedAt),
        // As the goal's board lists them once filed: never a probe row.
        listableEntityWhere({ projectLens: projectId }),
        or(
          asked.size > 0 ? inArray(entities.id, [...asked.keys()]) : undefined,
          job ? namesJob(job) : undefined
        )
      )
    );
  if (rows.length === 0) return out;

  const ids = rows.map((r) => r.id);
  const readable = new Set(
    (
      await db
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            inArray(entities.id, ids),
            accessScopeWhere({
              workspaceIdColumn: entities.workspaceId,
              entityIdColumn: entities.id,
              ownerColumn: entities.userId,
              userId: p.readerUserId,
              facetLens: true,
            })
          )
        )
    ).map((r) => r.id)
  );
  const filings = await db
    .select({
      id: relations.sourceEntityId,
      projectId: relations.targetEntityId,
    })
    .from(relations)
    .where(
      and(
        eq(relations.type, BELONGS_TO_PROJECT),
        inArray(relations.sourceEntityId, ids),
        liveRelationWhere()
      )
    );
  const above = await projectsAbove(db, projectId);
  for (const row of rows) {
    // A filing that names no project files it nowhere.
    const in_ = filings.flatMap((f) =>
      f.id === row.id && f.projectId ? [f.projectId] : []
    );
    if (in_.includes(projectId)) {
      if (readable.has(row.id)) out.filed.push(row.id);
      else out.filedUnseen++;
    } else if (asked.has(row.id) || in_.every((id) => above.has(id))) {
      if (readable.has(row.id) && asked.get(row.id) !== false)
        out.outside.push({
          id: row.id,
          status: row.status,
          ...(asked.has(row.id) ? { asked: true as const } : {}),
        });
      else out.unseen.push({ status: row.status });
    }
  }
  if (p.narrow && out.outside.length > 0) {
    const matching = new Set(
      (
        await db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              inArray(
                entities.id,
                out.outside.map((r) => r.id)
              ),
              p.narrow
            )
          )
      ).map((r) => r.id)
    );
    out.outside = out.outside.filter((r) => matching.has(r.id));
  }
  return out;
}
