/**
 * THE SUB-PROJECT A GOAL TEMPLATE NEEDS (`metadata.goal.subProject`): the home
 * of the thing the goal makes. Starting the template opens it inside the
 * project the person chose, or puts the goal in the home that is already
 * there (founder, 23 December 2026: a home is opened once, a new wish is a new
 * goal in it).
 *
 * THE SAME HOME: the home records the template that opened it and the answers
 * used in its name (`projects.metadata.goalHome`). Same template and same
 * answers = the same home. A project that only has the same NAME is offered
 * too, never taken for it.
 *
 * NOTHING IS DECIDED SILENTLY: when a home may already be there, or a space
 * the goal needs is not usable, the start is refused in words that name the
 * choices, and starts once the caller passes one (`GoalHomeChoice`).
 * {@link readGoalHome} is the same reading, for a page to show first.
 *
 * TWO PEOPLE AT ONCE: the check is made again inside the project tree's lock
 * ({@link HomeJustOpenedError}); the second start goes into the first one's
 * home when that person may see it.
 *
 * ONE WRITE: the home (through the project door's own write: its lock, its
 * parent rules), the spaces it uses and the goal commit together, or nothing
 * does.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  drizzleSql,
  eq,
  EventRepository,
  getDb,
  holdEchoes,
  inArray,
  links,
  liveLinkWhere,
  normalizeProjectName,
  projects,
  sql,
  TrackRepository,
  trackParticipants,
  uuidFromTextSql,
  type CreateTrackInput,
} from "@synap/database";
import type { Playbook, ProjectTrack } from "@synap/database/schema";
import { dispatchOwed, oweEvent } from "@synap/events";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { readGoalTemplate } from "../../schemas/goal-template.js";
import { hydrateUsedWorkspaces } from "../../utils/project-workspace.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { insertLinks, type LinkInsert } from "../links/links-service.js";
import {
  writeGovernedProject,
  type CreateProjectGovernedInput,
} from "../projects/create-project.js";
import {
  assertNameFreeUnderParent,
  checkProjectParent,
  readProjectFamilies,
} from "../projects/project-parent.js";
import {
  goalHomeRecordSchema,
  type GoalHomeChoice,
  type GoalHomeOpening,
  type GoalHomeRecord,
} from "./goal-home-input.js";
import { GOAL_HOME_TAKE_BACK, spacesInWords } from "./goal-home-words.js";
import { goalHomeName } from "./goal-template.js";
import { resolveStageDomainWorkspace } from "./stage-domain.js";
import {
  personName,
  resolveGoalOwnerPerson,
} from "./track-participant-store.js";

type Db = Awaited<ReturnType<typeof getDb>>;

/** The key of `projects.metadata` that says which template opened a home. */
export const GOAL_HOME_KEY = "goalHome" as const;

export interface GoalHomeReading {
  /** The new home a start would open. */
  opens: { name: string; inside: { id: string; name: string } };
  /** Projects that are, or may be, its home already. */
  existing: Array<{
    id: string;
    name: string;
    /** Opened by this template for the same answers, or only the same name. */
    why: "same_home" | "same_name";
    /** `archived` or `completed`: putting the goal in it opens it again. */
    status: string;
    /** It has ended and this person cannot open it again: who can. */
    onlyReopenedBy?: string;
  }>;
  /** The chosen project IS this home: the goal goes in it. */
  isHome: boolean;
  /** The spaces the home will use. */
  spaces: Array<{ id: string; name: string }>;
  /** Spaces the goal needs and this person cannot use, in words. */
  unusableSpaces: string[];
  /** No one-step undo: what to do instead. */
  takeBack: string;
}

interface ChosenProject {
  id: string;
  name: string;
  workspaceId: string | null;
  metadata: unknown;
}

const badRequest = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });
const conflict = (message: string) =>
  new TRPCError({ code: "CONFLICT", message });

function recordOf(metadata: unknown): GoalHomeRecord | null {
  const parsed = goalHomeRecordSchema.safeParse(
    (metadata as Record<string, unknown> | null)?.[GOAL_HOME_KEY]
  );
  return parsed.success ? parsed.data : null;
}

/** Same template, same answers (case and spaces aside). */
function sameHome(a: GoalHomeRecord | null, b: GoalHomeRecord): boolean {
  if (!a || a.playbookId !== b.playbookId) return false;
  const keys = new Set([...Object.keys(a.answers), ...Object.keys(b.answers)]);
  return [...keys].every(
    (k) =>
      normalizeProjectName(a.answers[k] ?? "") ===
      normalizeProjectName(b.answers[k] ?? "")
  );
}

/** Only its owner changes a project's status. Their name, unless it is you. */
async function otherOwner(
  ownerId: string,
  userId: string
): Promise<string | null> {
  if (ownerId === userId) return null;
  return (await personName(ownerId)) ?? "its owner";
}

/**
 * The sub-projects of `parentId` that are, or may be, this home, as this
 * person sees them: open ones first, then the ended ones.
 */
async function existingHomes(
  db: Db,
  parentId: string,
  name: string,
  record: GoalHomeRecord,
  userId: string
): Promise<GoalHomeReading["existing"]> {
  const children =
    (await readProjectFamilies([parentId], userId)).get(parentId)?.children ??
    [];
  if (children.length === 0) return [];
  const rows = await db
    .select({
      id: projects.id,
      metadata: projects.metadata,
      ownerId: projects.userId,
    })
    .from(projects)
    .where(
      inArray(
        projects.id,
        children.map((c) => c.id)
      )
    );
  const stored = new Map(rows.map((r) => [r.id, r]));
  const found: GoalHomeReading["existing"] = [];
  for (const { id, name: childName, status } of children) {
    const row = stored.get(id);
    const why = sameHome(recordOf(row?.metadata), record)
      ? "same_home"
      : normalizeProjectName(childName) === normalizeProjectName(name)
        ? "same_name"
        : null;
    if (!why) continue;
    const other =
      status !== "active" && row ? await otherOwner(row.ownerId, userId) : null;
    found.push({
      id,
      name: childName,
      why,
      status,
      ...(other ? { onlyReopenedBy: other } : {}),
    });
  }
  const rank = (h: (typeof found)[number]) =>
    (h.status === "active" ? 0 : 2) + (h.why === "same_home" ? 0 : 1);
  return found.sort((a, b) => rank(a) - rank(b));
}

/**
 * Every sub-project of `parentId`, seen by this person or not: what is looked
 * at again under the lock. Never leaves the start.
 */
const subProjectsOf = (reader: Pick<Db, "select">, parentId: string) =>
  reader
    .select({
      id: projects.id,
      name: projects.name,
      status: projects.status,
      metadata: projects.metadata,
    })
    .from(links)
    .innerJoin(
      projects,
      eq(projects.id, uuidFromTextSql(drizzleSql`${links.fromId}`))
    )
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "serves"),
        eq(links.fromType, "project"),
        eq(links.toType, "project"),
        eq(links.toId, parentId)
      )
    );

const knownIn = async (db: Db, parentId: string): Promise<string[]> =>
  (await subProjectsOf(db, parentId)).map((p) => p.id);

/**
 * Someone opened this very home between the check and the lock, or (`null`) a
 * project that only took its name, which a goal is never put in unasked.
 */
export class HomeJustOpenedError extends Error {
  constructor(readonly projectId: string | null) {
    super("this home was opened meanwhile");
    this.name = "HomeJustOpenedError";
  }
}

const UNUSABLE_WHY = {
  no_workspace: "it is not installed, or you cannot see it",
  not_a_domain_home: "it cannot hold a project's work",
  no_write_access: "you cannot edit it",
} as const;

function wantedHome(template: Pick<Playbook, "metadata">) {
  const read = readGoalTemplate(template.metadata);
  return "goal" in read ? read.goal?.subProject : undefined;
}

/**
 * The home this start is about, or `null` when the template needs none. Reads
 * only. The answers are the start's, already checked against the template.
 */
export async function readGoalHome(p: {
  template: Pick<Playbook, "id" | "name" | "params" | "metadata">;
  answers: Record<string, unknown>;
  project: ChosenProject;
  userId: string;
}): Promise<(GoalHomeReading & { record: GoalHomeRecord }) | null> {
  const { template, project, userId } = p;
  const wanted = wantedHome(template);
  if (!wanted) return null;
  const db = await getDb();
  const { name, answers } = goalHomeName(template, p.answers, project.name);
  const record = { playbookId: template.id, answers };

  const spaceIds: string[] = [];
  const unusableSpaces: string[] = [];
  for (const slug of new Set(wanted.uses ?? [])) {
    const space = await resolveStageDomainWorkspace(db, {
      slug,
      projectId: project.id,
      userId,
    });
    if (space.resolved) spaceIds.push(space.workspaceId);
    else
      unusableSpaces.push(
        `${humanizeToken(slug)} (${UNUSABLE_WHY[space.reason]})`
      );
  }
  return {
    record,
    opens: { name, inside: { id: project.id, name: project.name } },
    existing: await existingHomes(db, project.id, name, record, userId),
    isHome: sameHome(recordOf(project.metadata), record),
    spaces: (
      await hydrateUsedWorkspaces(db, [...new Set(spaceIds)], userId)
    ).map((s) => ({ id: s.id, name: s.name })),
    unusableSpaces,
    takeBack: GOAL_HOME_TAKE_BACK,
  };
}

/** Where the goal goes: a project that exists, or a home to open with it. */
export type GoalHomePlan =
  | {
      kind: "existing";
      projectId: string;
      name: string;
      /** It had ended: it opens again with the goal. */
      reopen: boolean;
    }
  | {
      kind: "open";
      opening: GoalHomeOpening;
      /**
       * The sub-projects there were BEFORE any check was made: what is not
       * among them under the lock was opened meanwhile, whether or not a
       * check then saw it.
       */
      known: string[];
    };

/**
 * Settle the home of a start: the caller's choice, or a refusal that names
 * what there is to choose. `null` = the template needs no home, or the chosen
 * project is that home.
 */
export async function planGoalHome(p: {
  template: Pick<Playbook, "id" | "name" | "params" | "metadata">;
  answers: Record<string, unknown>;
  project: ChosenProject;
  choice: GoalHomeChoice | undefined;
  userId: string;
}): Promise<GoalHomePlan | null> {
  const { choice, project, template, userId } = p;
  const known = wantedHome(template)
    ? await knownIn(await getDb(), project.id)
    : [];
  const home = await readGoalHome(p);
  if (!home) {
    if (choice) {
      throw badRequest(
        `"${template.name}" opens no sub-project: leave out home.`
      );
    }
    return null;
  }
  if (home.unusableSpaces.length > 0 && !choice?.withoutSpaces) {
    throw badRequest(
      `This goal needs spaces you cannot use: ${home.unusableSpaces.join("; ")}. Nothing was started. Get access or install them, or start without them (home.withoutSpaces: true).`
    );
  }
  if (choice?.projectId) {
    const chosen = home.existing.find((h) => h.id === choice.projectId);
    if (!chosen) {
      throw badRequest(
        `That project is not a home of "${home.opens.name}" in "${project.name}". Leave out home.projectId to see the choices.`
      );
    }
    if (chosen.onlyReopenedBy) {
      throw conflict(cannotReopen(chosen.name, chosen.onlyReopenedBy));
    }
    return {
      kind: "existing",
      projectId: chosen.id,
      name: chosen.name,
      reopen: chosen.status !== "active",
    };
  }
  if (home.isHome && !choice?.open) return null;
  if (home.existing.length > 0 && !choice?.open) {
    const list = home.existing
      .map(
        (h) =>
          `"${h.name}" (${[
            h.id,
            ...(h.why === "same_name" ? ["only the same name"] : []),
            ...(h.status === "active" ? [] : [h.status]),
            ...(h.onlyReopenedBy
              ? [`only ${h.onlyReopenedBy} can open it again`]
              : []),
          ].join(", ")})`
      )
      .join(", ");
    const usable = home.existing.filter((h) => !h.onlyReopenedBy);
    const into =
      usable.length > 0
        ? `put the goal in ${usable.length < home.existing.length ? "one they can use" : "it"} (home.projectId${usable.some((h) => h.status !== "active") ? ", which opens an ended one again" : ""}), or `
        : "";
    throw conflict(
      `A home may already be there: ${list}. Nothing was started. Ask the person: ${into}open a new one (home.open: true, with a home.name of its own).`
    );
  }
  const name = choice?.name ?? home.opens.name;
  const taken = home.existing.find(
    (h) =>
      h.status === "active" &&
      normalizeProjectName(h.name) === normalizeProjectName(name)
  );
  if (taken) {
    throw conflict(
      `"${taken.name}" has that name already. Give the new home its own (home.name).`
    );
  }
  const parent = await checkProjectParent({
    parentProjectId: project.id,
    userId,
  });
  await assertNameFreeUnderParent({ name, parent, userId });
  return {
    kind: "open",
    opening: {
      name,
      record: home.record,
      spaceIds: home.spaces.map((s) => s.id),
      besides: home.existing.map((h) => h.id),
    },
    known,
  };
}

/** The home a goal's request carries: ids, put in words for each reader. */
export function goalHomePayload(plan: GoalHomePlan): Record<string, unknown> {
  return plan.kind === "existing"
    ? { existing: { projectId: plan.projectId, reopen: plan.reopen } }
    : { opens: plan.opening };
}

/**
 * The same checks again when a request is approved, as the approver: a home
 * opened since, a name taken, a space they cannot edit. What they read is what
 * is written, or nothing is.
 */
export async function recheckGoalHome(p: {
  opening: GoalHomeOpening;
  project: ChosenProject;
  userId: string;
}): Promise<GoalHomePlan> {
  const { opening, project, userId } = p;
  const db = await getDb();
  const known = await knownIn(db, project.id);
  const parent = await checkProjectParent({
    parentProjectId: project.id,
    userId,
  });
  const since = (
    await existingHomes(db, project.id, opening.name, opening.record, userId)
  ).find((h) => !opening.besides.includes(h.id));
  if (since) {
    throw conflict(
      `"${since.name}" was opened since this was asked. Nothing was started. Reject this, then start the goal in it.`
    );
  }
  await assertNameFreeUnderParent({ name: opening.name, parent, userId });
  const locked: string[] = [];
  for (const id of opening.spaceIds) {
    try {
      await assertWorkspaceWrite(db, userId, { workspaceId: id });
    } catch (err) {
      if (!(err instanceof TRPCError && err.code === "FORBIDDEN")) throw err;
      locked.push(id);
    }
  }
  if (locked.length > 0) {
    const seen = await hydrateUsedWorkspaces(db, locked, userId);
    throw conflict(
      `This home uses spaces you cannot edit: ${spacesInWords(
        seen.map((s) => `"${s.name}"`),
        locked.length - seen.length
      )}. Nothing was started. Someone who can has to approve it.`
    );
  }
  return {
    kind: "open",
    opening,
    known,
  };
}

const cannotReopen = (name: string, who: string) =>
  `Only ${who} can open "${name}" again. Nothing was started. Ask them to, or open a new one.`;

/**
 * Does this approved home still have to open again? Refused, with who can,
 * when the approver may not do it.
 */
export async function recheckReopen(
  home: { id: string; name: string },
  userId: string
): Promise<boolean> {
  const db = await getDb();
  const [row] = await db
    .select({ status: projects.status, ownerId: projects.userId })
    .from(projects)
    .where(eq(projects.id, home.id));
  if (!row || row.status === "active") return false;
  const other = await otherOwner(row.ownerId, userId);
  if (other) throw conflict(cannotReopen(home.name, other));
  return true;
}

/**
 * Open an ended home again, through the project's own governed door, as
 * whoever starts the goal: they must be allowed to.
 */
export async function reopenHome(
  projectId: string,
  userId: string
): Promise<void> {
  const { updateProjectGoverned } =
    await import("../projects/update-project.js");
  const done = await updateProjectGoverned({
    id: projectId,
    userId,
    status: "active",
  });
  if (done.status !== "updated") {
    throw conflict(
      "Opening this home again waits for a yes of its own. Nothing was started. Open it first, then start the goal in it."
    );
  }
}

/**
 * Open the home and start the goal in it: ONE transaction, the project door's
 * (`writeGovernedProject`). The caller has cleared governance and the checks
 * above. Any failure leaves neither.
 */
export async function openHomeWithGoal(p: {
  opening: GoalHomeOpening;
  /** The sub-projects there were before the checks ({@link GoalHomePlan}). */
  known: readonly string[];
  parent: ChosenProject;
  track: Omit<CreateTrackInput, "projectId">;
  /** The template, for the home's `instantiated_from` edge. */
  playbookId: string | null;
  /** The goal's fact, shared by its echo and its owed delivery. */
  fact: { id: string; at: Date };
  factData: Record<string, unknown>;
  userId: string;
  agentUserId?: string | null;
  sessionId?: string | null;
  /** The request this start was approved from. */
  proposalId?: string | null;
  door: CreateProjectGovernedInput["door"];
}): Promise<{ track: ProjectTrack; projectId: string }> {
  const { opening, parent, userId, fact } = p;
  const db = await getDb();
  const owner = await resolveGoalOwnerPerson(userId, userId);
  const echoes = holdEchoes(new EventRepository(sql));
  const spaces = new Set([
    ...(parent.workspaceId ? [parent.workspaceId] : []),
    ...opening.spaceIds,
  ]);

  const written = await writeGovernedProject(db, {
    userId,
    agentUserId: p.agentUserId ?? undefined,
    workspaceId: parent.workspaceId,
    door: p.door,
    name: opening.name,
    metadata: { [GOAL_HOME_KEY]: opening.record },
    parentProjectId: parent.id,
    sessionId: p.sessionId,
    // The checks above ran before the lock: look once more, now that nobody
    // else can open one. Two people starting together make ONE home.
    underLock: async (tx) => {
      const since = (await subProjectsOf(tx, parent.id)).filter(
        (c) => !p.known.includes(c.id)
      );
      const home = since.find((c) =>
        sameHome(recordOf(c.metadata), opening.record)
      );
      if (home) throw new HomeJustOpenedError(home.id);
      const name = normalizeProjectName(opening.name);
      if (
        since.some(
          (c) => c.status === "active" && normalizeProjectName(c.name) === name
        )
      ) {
        throw new HomeJustOpenedError(null);
      }
    },
    within: async (tx, home) => {
      const edge = (
        linkType: "uses" | "instantiated_from",
        toType: "workspace" | "playbook",
        toId: string
      ): LinkInsert => ({
        workspaceId: toType === "workspace" ? toId : parent.workspaceId,
        fromType: "project",
        fromId: home.id,
        toType,
        toId,
        linkType,
      });
      const edges = await insertLinks(
        tx,
        [
          ...[...spaces].map((id) => edge("uses", "workspace", id)),
          ...(p.playbookId
            ? [edge("instantiated_from", "playbook", p.playbookId)]
            : []),
        ],
        {
          userId,
          agentUserId: p.agentUserId,
          sessionId: p.sessionId,
          proposalId: p.proposalId,
        }
      );
      const { track, created } = await new TrackRepository(
        tx,
        echoes.repo
      ).createOrGet({ ...p.track, projectId: home.id }, userId, fact);
      if (!created) throw new Error("a new home already held the goal's name");
      await tx.insert(trackParticipants).values({
        trackId: track.id,
        principalKind: "person",
        principalId: owner,
        role: "owner",
        decidedBy: owner,
      });
      const owed = await oweEvent(tx, {
        id: fact.id,
        at: fact.at,
        subjectType: "track",
        action: "create",
        subjectId: track.id,
        userId,
        workspaceId: parent.workspaceId,
        data: { ...p.factData, trackId: track.id, projectId: home.id },
        delivery: "full",
      });
      return { track, owed, edges };
    },
  });
  if (written.status === "deduped") {
    throw conflict(
      `You already have a project named "${written.row.name}". Nothing was started. Give the new home its own name (home.name).`
    );
  }
  await echoes.flush();
  const { track, owed, edges } = written.within!;
  await edges.afterCommit();
  await dispatchOwed(owed);
  return { track, projectId: written.projectId };
}
