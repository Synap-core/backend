/**
 * WHICH PLAYBOOKS CAN MOVE ONE CRITERION of a goal, and how each would start
 * from it. Suggestions only: a start is `playbooks.run` with
 * `goalCriterionKeys`, the one start door, with its own checks and approval.
 *
 * No ranking is invented here. In this order:
 *   declared   the goal's template names it for this criterion
 *              (`metadata.goal.movedBy`, by playbook name), then the playbook
 *              the goal's own next run follows (its method, else its primary
 *              worker's, as the goal loop picks it);
 *   suggested  the ONE playbook matcher (`matchPlaybooks`, with the envelope of
 *              `synap_match_playbooks`) on the criterion's words, in its
 *              order, kept only when enough words match (`isStrongWordMatch`).
 *
 * Everything is on the READER's floor: a declared playbook they cannot see is
 * left out, never named. A method run as a goal (`scope: project`) is left
 * out: it does not run as a session.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  entities,
  eq,
  getDb,
  inArray,
  loadFacetSlugsBatch,
  or,
  playbooks,
  projects,
} from "@synap/database";
import type { Playbook, ProjectTrack } from "@synap/database/schema";
import {
  computePlaybookScorecards,
  type PlaybookScorecard,
} from "@synap/jobs/utils/playbook-scorecard.js";
import { isStrongWordMatch } from "@synap-core/types/processes";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import { loadProjectSubjects } from "../../utils/project-subject.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { dedicatedSubjectId } from "../playbooks/pinned-subject.js";
import { playbookDescriptionPreview } from "../playbooks/playbook-search-text.js";
import { readGoalCriteria } from "./goal-content.js";
import { primaryWorkerPlaybookOf } from "./goal-loop.js";
import { getTrack, type TrackActor } from "./tracks-service.js";

/** Playbooks returned for one criterion. */
export const CRITERION_PLAYBOOKS_MAX = 5;

export interface CriterionPlaybook {
  id: string;
  name: string;
  /** When to use it, in its author's words. */
  description: string | null;
  why: "declared" | "suggested";
  /** Its declared params: what a start must answer. */
  params: unknown;
  /** The space a start from here lands in. */
  workspaceId: string | null;
  /** The record a start from here is about: the goal's subject, where it fits. */
  subjectId: string | null;
  /** `false` = it works on a record this goal does not name: open it to pick one. */
  startsHere: boolean;
  /** The reader may write in the space it lands in. */
  mayStart: boolean;
  /** The READER's own runs of it (sessions are owner-private). */
  runs: { ended: number; checked: number };
}

export interface CriterionPlaybooks {
  criterionKey: string;
  playbooks: CriterionPlaybook[];
  /** The goal's subject (its project's), for a session started with no playbook. */
  subjectId: string | null;
  /** The reader may start work in the goal's own space. */
  mayStart: boolean;
}

/** One row of the injected matcher (`matchPlaybooks`), as this file reads it. */
interface MatchedPlaybook {
  id: string;
  signals: ReadonlyArray<{ type: string; terms?: readonly string[] }>;
}

/** The names a goal template says move `key`; anything unreadable names none. */
export function movedByNames(metadata: unknown, key: string): string[] {
  const movedBy = (
    metadata as { goal?: { movedBy?: Record<string, unknown> } } | null
  )?.goal?.movedBy;
  const names =
    movedBy && typeof movedBy === "object" && Object.hasOwn(movedBy, key)
      ? movedBy[key]
      : null;
  return Array.isArray(names)
    ? names.filter((n): n is string => typeof n === "string" && n.trim() !== "")
    : [];
}

/** The playbook a goal was started from: its method, or its template's pin. */
function startedFrom(
  track: Pick<ProjectTrack, "playbookId" | "definitionSnapshot">
): string | null {
  const pinned = (track.definitionSnapshot as { playbookId?: unknown } | null)
    ?.playbookId;
  return track.playbookId ?? (typeof pinned === "string" ? pinned : null);
}

/** `null` = no such goal for this reader. An unknown key throws NOT_FOUND. */
export async function readCriterionPlaybooks(input: {
  trackId: string;
  criterionKey: string;
  actor: TrackActor;
  /** The ONE matcher, passed in: it lives in the playbooks router. */
  match: (args: {
    intentText: string;
    workspaceId: string | null;
    projectId: string;
    subject: { entityId: string; profileSlug: string | null } | null;
  }) => Promise<readonly MatchedPlaybook[]>;
}): Promise<CriterionPlaybooks | null> {
  const { actor } = input;
  const track = await getTrack(input.trackId, actor);
  if (!track) return null;
  const criterion = readGoalCriteria(track.criteria).find(
    (c) => c.key === input.criterionKey
  );
  if (!criterion) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `This goal has no criterion "${input.criterionKey}".`,
    });
  }

  const db = await getDb();
  const scoped = scopedDb(AccessContext.from(actor));
  const [project, subjects] = await Promise.all([
    scoped.findFirst<{ workspaceId: string | null }>(projects, {
      where: eq(projects.id, track.projectId),
      columns: { workspaceId: true },
    }),
    loadProjectSubjects(db, [track.projectId], actor.userId),
  ]);
  const home = project?.workspaceId ?? null;
  const about = subjects.get(track.projectId) ?? null;
  const [aboutRow, facets] = about
    ? await Promise.all([
        scoped.findFirst<{ workspaceId: string | null }>(entities, {
          where: eq(entities.id, about.entityId),
          columns: { workspaceId: true },
        }),
        loadFacetSlugsBatch(db, [about.entityId], {
          userId: actor.userId,
          workspaceId: home,
        }),
      ])
    : [null, null];
  const kinds = new Set([
    ...(about?.profileSlug ? [about.profileSlug] : []),
    ...(about ? (facets?.get(about.entityId) ?? []) : []),
  ]);

  const templateId = startedFrom(track);
  const [template, runPlaybookId, matched] = await Promise.all([
    templateId
      ? scoped.findFirst<Playbook>(playbooks, {
          where: eq(playbooks.id, templateId),
        })
      : null,
    track.playbookId ?? primaryWorkerPlaybookOf(track.id, actor.userId),
    input.match({
      intentText: criterion.statement,
      workspaceId: home,
      projectId: track.projectId,
      subject: about
        ? { entityId: about.entityId, profileSlug: about.profileSlug }
        : null,
    }),
  ]);
  const names = movedByNames(template?.metadata, criterion.key);
  const strong = matched.filter((m) => isStrongWordMatch(m.signals));
  const ids = [
    ...(runPlaybookId ? [runPlaybookId] : []),
    ...strong.map((m) => m.id),
  ];

  const named = names.length > 0 ? inArray(playbooks.name, names) : undefined;
  const byId = ids.length > 0 ? inArray(playbooks.id, ids) : undefined;
  const rows =
    named || byId
      ? await scoped.findMany<Playbook>(playbooks, {
          where: and(eq(playbooks.status, "active"), or(named, byId)),
        })
      : [];
  // A name can be held in several spaces: the goal's own space first, then a
  // pod-wide one.
  const near = (p: Playbook) =>
    p.workspaceId === home ? 0 : p.workspaceId === null ? 1 : 2;
  const ofName = (name: string) =>
    rows
      .filter((p) => p.name === name)
      .sort((a, b) => near(a) - near(b) || a.id.localeCompare(b.id))[0];
  const ofId = (id: string | null) => rows.find((p) => p.id === id);
  const picked = new Map<
    string,
    { row: Playbook; why: CriterionPlaybook["why"] }
  >();
  const add = (row: Playbook | undefined, why: CriterionPlaybook["why"]) => {
    if (row && row.scope !== "project" && !picked.has(row.id)) {
      picked.set(row.id, { row, why });
    }
  };
  for (const name of names) add(ofName(name), "declared");
  add(ofId(runPlaybookId), "declared");
  for (const m of strong) add(ofId(m.id), "suggested");
  const chosen = [...picked.values()].slice(0, CRITERION_PLAYBOOKS_MAX);

  const writable = new Map<string, Promise<boolean>>();
  const mayWrite = (workspaceId: string | null): Promise<boolean> => {
    if (!workspaceId) return Promise.resolve(false);
    const asked =
      writable.get(workspaceId) ?? canWrite(db, actor.userId, workspaceId);
    writable.set(workspaceId, asked);
    return asked;
  };
  const cards: Record<string, PlaybookScorecard> =
    chosen.length > 0
      ? await computePlaybookScorecards(db, {
          playbookIds: chosen.map((c) => c.row.id),
          userId: actor.userId,
        })
      : {};
  // The run door takes a subject that is pod-wide or lives in the run's space.
  const fits = (workspaceId: string | null) =>
    aboutRow !== null &&
    aboutRow !== undefined &&
    (aboutRow.workspaceId === null || aboutRow.workspaceId === workspaceId);

  return {
    criterionKey: criterion.key,
    playbooks: await Promise.all(
      chosen.map(async ({ row, why }) => {
        const workspaceId = row.workspaceId ?? home;
        const takes =
          (row.subjectProfile as { profileSlug?: string } | null)
            ?.profileSlug ?? null;
        // One playbook can be kept for ONE record: any other is refused.
        const only = dedicatedSubjectId(row.subjectProfile);
        const subjectId =
          about &&
          fits(workspaceId) &&
          (takes === null || kinds.has(takes)) &&
          (only === null || only === about.entityId.toLowerCase())
            ? about.entityId
            : null;
        const card = cards[row.id];
        return {
          id: row.id,
          name: row.name,
          description: playbookDescriptionPreview(row.description) ?? null,
          why,
          params: row.params,
          workspaceId,
          subjectId,
          startsHere:
            workspaceId !== null &&
            ((takes === null && only === null) || subjectId !== null),
          mayStart: await mayWrite(workspaceId),
          runs: {
            ended: card?.runs.closed ?? 0,
            checked: card?.runs.evaluated ?? 0,
          },
        };
      })
    ),
    subjectId: about?.entityId ?? null,
    mayStart: home ? await mayWrite(home) : true,
  };
}

/** The write floor as a question: a refusal is `false`, a failed read throws. */
async function canWrite(
  db: Awaited<ReturnType<typeof getDb>>,
  userId: string,
  workspaceId: string
): Promise<boolean> {
  try {
    await assertWorkspaceWrite(db, userId, { workspaceId });
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}
