/**
 * WHICH PLAYBOOKS CAN MOVE ONE CRITERION of a goal, and how each would start
 * from it. Suggestions only: a start is `playbooks.run` with
 * `goalCriterionKeys`, the one start door, with its own checks and approval.
 *
 * No ranking is invented here. In this order:
 *   declared   the goal's template names it for THIS criterion
 *              (`metadata.goal.movedBy`, by playbook name);
 *   goal       the playbook the goal's own next run follows (its method, else
 *              its primary worker's, as the goal loop picks it): the goal's,
 *              not named for this check;
 *   suggested  the ONE playbook matcher (`matchPlaybooks`, with the envelope of
 *              `synap_match_playbooks`) on the criterion's words, in its
 *              order, kept only when enough words match (`isStrongWordMatch`).
 *
 * Everything is on the READER's floor: a declared playbook they cannot see is
 * left out, never named. A method run as a goal (`scope: project`) is left
 * out: it does not run as a session.
 *
 * WHERE a start lands is the run door's answer, not one of this file:
 * `playbookRunRefusal` (home, pod-wide or shared) and its ladder
 * `resolvePlaybookRunWriteWorkspace`, with the door's own two access checks.
 */
import { TRPCError } from "@trpc/server";
import {
  ProfileResolutionService,
  and,
  drizzleSql,
  entities,
  eq,
  focusSessions,
  getDb,
  inArray,
  loadFacetSlugsBatch,
  or,
  playbooks,
  projects,
  sessionEvaluations,
  workspaces,
} from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import {
  computePlaybookScorecards,
  type PlaybookScorecard,
} from "@synap/jobs/utils/playbook-scorecard.js";
import { derivePackageSearchTokens } from "@synap/jobs/workers/package-search-tokens.js";
import { isStrongWordMatch } from "@synap-core/types/processes";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import { loadProjectSubjects } from "../../utils/project-subject.js";
import { assertWorkspaceUsable } from "../../trpc.js";
import { listMemberWorkspaces } from "../../utils/workspace-membership.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { queryCatalogCache } from "../capabilities/catalog-cache-query.js";
import { dedicatedSubjectId } from "../playbooks/pinned-subject.js";
import { playbookRunRefusal } from "../playbooks/playbook-lifecycle.js";
import { resolvePlaybookRunWriteWorkspace } from "../playbooks/resolve-playbook-name.js";
import { playbookDescriptionPreview } from "../playbooks/playbook-search-text.js";
import { readGoalCriteria } from "./goal-content.js";
import { primaryWorkerPlaybookOf } from "./goal-loop.js";
import {
  movedByOf,
  playbookNamed,
  playbooksNamedWhere,
} from "./goal-moved-by.js";
import { goalStartedFrom } from "./goal-template.js";
import { getTrack, type TrackActor } from "./tracks-service.js";

type Db = Awaited<ReturnType<typeof getDb>>;

/** Playbooks returned for one criterion. */
export const CRITERION_PLAYBOOKS_MAX = 5;

/**
 * Why a playbook cannot start from this goal, or `null` when it can:
 *   record     it works on a record this goal does not name: a start names
 *              one, of the kind `record` says when there is one to choose;
 *   no_space   nothing says which space it would run in (a pod-wide playbook,
 *              a project in no space);
 *   no_access  the reader may not write in the space it would run in.
 */
export type CriterionPlaybookBlock = "record" | "no_space" | "no_access";

/** The record a start must name: its kind, and where a new one is kept. */
export interface CriterionRecord {
  kind: string;
  /** `pod`: shared by every space. `workspace`: kept in the run's space. */
  scope: "pod" | "workspace";
  /** `kind` is a role: a record that exists can be given it. */
  role: boolean;
  /** For a role only some kinds may wear: those. */
  wornBy?: string[];
}

export interface CriterionPlaybook {
  id: string;
  name: string;
  /** When to use it, in its author's words. */
  description: string | null;
  why: "declared" | "goal" | "suggested";
  /**
   * The keys of the goal's checks it moves: those the goal names it for, and,
   * when it is the goal's own, those the goal names no playbook for.
   */
  moves: string[];
  /** Its declared params: what a start must answer. */
  params: unknown;
  /** The space a start from here lands in. */
  workspaceId: string | null;
  /** The record a start from here is about: the goal's subject, where it fits. */
  subjectId: string | null;
  blocked: CriterionPlaybookBlock | null;
  /**
   * With `blocked: "record"`: the kind of record a start can be given. `null`
   * when none can: the playbook is kept for one record, or this reader's
   * space has no such kind.
   */
  record: CriterionRecord | null;
  /**
   * The READER's own runs of it (sessions are owner-private): ended, and of
   * those the ones somebody or something graded, a goal's check included.
   */
  runs: { ended: number; checked: number };
}

export interface MissingPlaybook {
  /**
   * Said only with where it is. `null` = it is nowhere this reader can act on:
   * it may be in a space they cannot see, so its name is not theirs either.
   */
  name: string | null;
  space: string | null;
  install: string | null;
}

export interface CriterionPlaybooks {
  criterionKey: string;
  playbooks: CriterionPlaybook[];
  /**
   * What the goal's template names for it and this reader cannot use, one row
   * each: no active playbook of that name is one they see.
   * `space`: where an archived one is that they may read. `install`: the space
   * of the catalog that brings it, when no space of this pod came from it.
   * Both `null`, and so the name too: not known, or not theirs to know.
   */
  missing: MissingPlaybook[];
  /**
   * The goal's subject (its project's), for a session started with no
   * playbook. That start is always open to who can read the goal: a session is
   * their own, placed in the goal's space only where they may write.
   */
  subjectId: string | null;
}

/** One row of the injected matcher (`matchPlaybooks`), as this file reads it. */
interface MatchedPlaybook {
  id: string;
  signals: ReadonlyArray<{ type: string; terms?: readonly string[] }>;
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

  const templateId = goalStartedFrom(track);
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
  const movedBy = movedByOf(template?.metadata);
  const names = Object.hasOwn(movedBy, criterion.key)
    ? [...movedBy[criterion.key]!]
    : [];
  const strong = matched.filter((m) => isStrongWordMatch(m.signals));
  const ids = [
    ...(runPlaybookId ? [runPlaybookId] : []),
    ...strong.map((m) => m.id),
  ];

  const named = names.length > 0 ? playbooksNamedWhere(names) : undefined;
  const byId = ids.length > 0 ? inArray(playbooks.id, ids) : undefined;
  const found =
    named || byId
      ? await scoped.findMany<Playbook>(playbooks, {
          where: and(
            inArray(playbooks.status, ["active", "archived"]),
            or(named, byId)
          ),
        })
      : [];
  const rows = found.filter((p) => p.status === "active");
  const ofName = (name: string) => playbookNamed(rows, name, home);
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
  add(ofId(runPlaybookId), "goal");
  for (const m of strong) add(ofId(m.id), "suggested");
  const moves = (row: Playbook, why: CriterionPlaybook["why"]): string[] =>
    why === "suggested"
      ? []
      : readGoalCriteria(track.criteria).flatMap(({ key }) => {
          const by = Object.hasOwn(movedBy, key) ? movedBy[key]! : [];
          const moved =
            by.length > 0
              ? by.some((name) => playbookNamed([row], name, home))
              : row.id === runPlaybookId;
          return moved ? [key] : [];
        });
  const lacking = names.filter((name) => !ofName(name));
  const spaces =
    lacking.length > 0 ? await listMemberWorkspaces(actor.userId) : [];
  const install = await spacesToInstall(db, lacking);
  const missing = lacking.map((name) => {
    const old = playbookNamed(found, name, home)?.workspaceId;
    const space = spaces.find((w) => w.id === old)?.name ?? null;
    const from = space ? null : (install.get(name) ?? null);
    return { name: space || from ? name : null, space, install: from };
  });
  const chosen = [...picked.values()].slice(0, CRITERION_PLAYBOOKS_MAX);

  const writable = new Map<string, Promise<boolean>>();
  const mayRunIn = (workspaceId: string): Promise<boolean> => {
    const asked =
      writable.get(workspaceId) ??
      passesRunFloor(db, actor.userId, workspaceId);
    writable.set(workspaceId, asked);
    return asked;
  };
  /**
   * The goal's own space where the run door takes the playbook there, else
   * where the door's ladder puts it; of the two, the first this person may
   * run in.
   */
  const landingOf = async (
    row: Playbook
  ): Promise<{ workspaceId: string | null; allowed: boolean }> => {
    const here =
      home && (await playbookRunRefusal(row, home, db)) === null ? home : null;
    const own = resolvePlaybookRunWriteWorkspace({
      playbookWorkspaceId: row.workspaceId,
      subjectWorkspaceId: aboutRow?.workspaceId ?? null,
    });
    for (const workspaceId of [here, own]) {
      if (workspaceId && (await mayRunIn(workspaceId)))
        return { workspaceId, allowed: true };
    }
    return { workspaceId: here ?? own, allowed: false };
  };
  const cards: Record<string, PlaybookScorecard> =
    chosen.length > 0
      ? await computePlaybookScorecards(db, {
          playbookIds: chosen.map((c) => c.row.id),
          userId: actor.userId,
        })
      : {};
  const graded = await gradedRuns(
    db,
    chosen.map((c) => c.row.id),
    actor.userId
  );
  const kindsOf = new ProfileResolutionService(db);
  const recordOf = async (
    kind: string,
    workspaceId: string
  ): Promise<CriterionRecord | null> => {
    const known = await kindsOf.resolveProfile(kind, actor.userId, workspaceId);
    if (!known) return null;
    return {
      kind,
      scope: known.entityScope === "workspace" ? "workspace" : "pod",
      role: known.profileKind === "role",
      ...(known.profileKind === "role" && known.applicableKinds?.length
        ? { wornBy: known.applicableKinds }
        : {}),
    };
  };
  // The run door takes a subject that is pod-wide or lives in the run's space.
  const fits = (workspaceId: string | null) =>
    aboutRow !== null &&
    aboutRow !== undefined &&
    (aboutRow.workspaceId === null || aboutRow.workspaceId === workspaceId);

  return {
    criterionKey: criterion.key,
    playbooks: await Promise.all(
      chosen.map(async ({ row, why }) => {
        const { workspaceId, allowed } = await landingOf(row);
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
        // A person who may not start there is told that, never asked for a
        // record first.
        const blocked: CriterionPlaybookBlock | null = !workspaceId
          ? "no_space"
          : !allowed
            ? "no_access"
            : (takes !== null || only !== null) && subjectId === null
              ? "record"
              : null;
        return {
          id: row.id,
          name: row.name,
          description: playbookDescriptionPreview(row.description) ?? null,
          why,
          moves: moves(row, why),
          params: row.params,
          workspaceId,
          subjectId,
          blocked,
          record:
            blocked === "record" && takes !== null && only === null
              ? await recordOf(takes, workspaceId!)
              : null,
          runs: {
            ended: card?.runs.closed ?? 0,
            checked: graded.get(row.id) ?? 0,
          },
        };
      })
    ),
    missing,
    subjectId: about?.entityId ?? null,
  };
}

/**
 * The run door's access checks as a question: a member of a space in use, who
 * may write there. A refusal is `false`, a failed read throws.
 */
async function passesRunFloor(
  db: Db,
  userId: string,
  workspaceId: string
): Promise<boolean> {
  try {
    await assertWorkspaceUsable(userId, workspaceId);
    await assertWorkspaceWrite(db, userId, { workspaceId });
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/**
 * How many of the reader's ended runs of each playbook carry a grade. The
 * scorecard's own count leaves a goal's checks out (they are not the
 * playbook's); here a run that passed one WAS checked.
 */
async function gradedRuns(
  db: Db,
  playbookIds: string[],
  userId: string
): Promise<Map<string, number>> {
  if (playbookIds.length === 0) return new Map();
  const rows = await db
    .select({
      playbookId: focusSessions.playbookId,
      n: drizzleSql<number>`count(distinct ${focusSessions.id})::int`,
    })
    .from(focusSessions)
    .innerJoin(
      sessionEvaluations,
      eq(sessionEvaluations.sessionId, focusSessions.id)
    )
    .where(
      and(
        inArray(focusSessions.playbookId, playbookIds),
        eq(focusSessions.userId, userId),
        eq(focusSessions.status, "closed")
      )
    )
    .groupBy(focusSessions.playbookId);
  return new Map(rows.map((r) => [r.playbookId!, r.n]));
}

/**
 * Which space of the official catalog brings a playbook this pod does not
 * have. The pod's catalog copy holds no definition of a space, but the publish
 * writes each of its playbooks' names among its tags, as that one deriver
 * writes a tag. A name of one word is not looked up (any text gives such a tag), nor is one two spaces
 * carry, or one whose space is on this pod already: then it is here, and not
 * this reader's.
 */
async function spacesToInstall(
  db: Db,
  names: readonly string[]
): Promise<Map<string, string>> {
  const asked = names.filter((name) => /\s/.test(name.trim()));
  if (asked.length === 0) return new Map();
  const [catalog, installed] = await Promise.all([
    queryCatalogCache({ kind: "template" }),
    db.select({ slug: workspaces.packageSlug }).from(workspaces),
  ]);
  const here = new Set(installed.map((w) => w.slug));
  return new Map(
    asked.flatMap((name): Array<[string, string]> => {
      const [tag = ""] = derivePackageSearchTokens({ meta: { tags: [name] } });
      const from = catalog.filter((c) => c.tags?.includes(tag));
      const [one] = from;
      return from.length === 1 && !here.has(one!.slug)
        ? [[name, one!.name]]
        : [];
    })
  );
}
