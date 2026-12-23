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
 * ONE WRITE: the home (through the project door's own write: its lock, its
 * parent rules), the spaces it uses and the goal commit together, or nothing
 * does.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  EventRepository,
  getDb,
  holdEchoes,
  inArray,
  normalizeProjectName,
  projects,
  sql,
  TrackRepository,
  trackParticipants,
  type CreateTrackInput,
} from "@synap/database";
import type { Playbook, ProjectTrack } from "@synap/database/schema";
import { dispatchOwed, oweEvent } from "@synap/events";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { readGoalTemplate } from "../../schemas/goal-template.js";
import { hydrateUsedWorkspaces } from "../../utils/project-workspace.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { createLink, type LinkWriter } from "../links/links-service.js";
import {
  writeGovernedProject,
  type CreateProjectGovernedInput,
} from "../projects/create-project.js";
import {
  assertNameFreeUnderParent,
  checkProjectParent,
  readProjectFamilies,
} from "../projects/project-parent.js";
import { goalHomeName } from "./goal-template.js";
import { resolveStageDomainWorkspace } from "./stage-domain.js";
import { resolveGoalOwnerPerson } from "./track-participant-store.js";

type Db = Awaited<ReturnType<typeof getDb>>;

/** The key of `projects.metadata` that says which template opened a home. */
export const GOAL_HOME_KEY = "goalHome" as const;

const goalHomeRecordSchema = z.object({
  /** The goal template (a playbook) that opened it. */
  playbookId: z.string().min(1),
  /** The answers its name was made with, by param. */
  answers: z.record(z.string(), z.string()),
});
export type GoalHomeRecord = z.infer<typeof goalHomeRecordSchema>;

/** What a caller says about the home, at a start. */
export const goalHomeChoiceSchema = z
  .object({
    /** Put the goal in this home, one the start offered. */
    projectId: z.string().uuid().optional(),
    /** Open a new home although one may be there. */
    open: z.literal(true).optional(),
    /** The new home's name, when the template's is taken. */
    name: z.string().trim().min(1).max(200).optional(),
    /** Start although a space the goal needs cannot be used. */
    withoutSpaces: z.literal(true).optional(),
  })
  .strict()
  .refine((c) => !(c.projectId && (c.open || c.name)), {
    message: "Pass projectId, or open (with a name), not both.",
  });
export type GoalHomeChoice = z.infer<typeof goalHomeChoiceSchema>;

const spaceRef = z.object({ id: z.string(), name: z.string() });

/** The home an approved start opens, exactly as the person read it. */
const goalHomeOpeningSchema = z.object({
  name: z.string().min(1),
  record: goalHomeRecordSchema,
  spaces: z.array(spaceRef),
  /** The homes the asker was shown and chose to leave. */
  besides: z.array(z.string()),
});
export type GoalHomeOpening = z.infer<typeof goalHomeOpeningSchema>;

export interface GoalHomeReading {
  /** The new home a start would open. */
  opens: { name: string; inside: { id: string; name: string } };
  /** Projects that are, or may be, its home already. */
  existing: Array<{
    id: string;
    name: string;
    /** Opened by this template for the same answers, or only the same name. */
    why: "same_home" | "same_name";
  }>;
  /** The chosen project IS this home: the goal goes in it. */
  isHome: boolean;
  /** The spaces the home will use. */
  spaces: Array<{ id: string; name: string }>;
  /** Spaces the goal needs and this person cannot use, in words. */
  unusableSpaces: string[];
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

/** The active sub-projects of `parentId` that are, or may be, this home. */
async function existingHomes(
  db: Db,
  parentId: string,
  name: string,
  record: GoalHomeRecord,
  userId: string
): Promise<GoalHomeReading["existing"]> {
  const children = (
    (await readProjectFamilies([parentId], userId)).get(parentId)?.children ??
    []
  ).filter((c) => c.status === "active");
  if (children.length === 0) return [];
  const rows = await db
    .select({ id: projects.id, metadata: projects.metadata })
    .from(projects)
    .where(
      inArray(
        projects.id,
        children.map((c) => c.id)
      )
    );
  const stored = new Map(rows.map((r) => [r.id, r.metadata]));
  const found: GoalHomeReading["existing"] = [];
  for (const { id, name: childName } of children) {
    if (sameHome(recordOf(stored.get(id)), record)) {
      found.push({ id, name: childName, why: "same_home" });
    } else if (normalizeProjectName(childName) === normalizeProjectName(name)) {
      found.push({ id, name: childName, why: "same_name" });
    }
  }
  return found.sort((a, b) => a.why.localeCompare(b.why));
}

const UNUSABLE_WHY = {
  no_workspace: "it is not installed, or you cannot see it",
  not_a_domain_home: "it cannot hold a project's work",
  no_write_access: "you cannot edit it",
} as const;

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
  const read = readGoalTemplate(template.metadata);
  const wanted = "goal" in read ? read.goal?.subProject : undefined;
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
  };
}

/** Where the goal goes: a project that exists, or a home to open with it. */
export type GoalHomePlan =
  | { kind: "existing"; projectId: string; name: string }
  | { kind: "open"; opening: GoalHomeOpening };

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
    return { kind: "existing", projectId: chosen.id, name: chosen.name };
  }
  if (home.isHome && !choice?.open) return null;
  if (home.existing.length > 0 && !choice?.open) {
    const list = home.existing
      .map(
        (h) =>
          `"${h.name}" (${h.id}${h.why === "same_name" ? ", only the same name" : ""})`
      )
      .join(", ");
    throw conflict(
      `A home may already be there: ${list}. Nothing was started. Ask the person: put the goal in it (home.projectId), or open a new one (home.open: true, with a home.name of its own).`
    );
  }
  const name = choice?.name ?? home.opens.name;
  const taken = home.existing.find(
    (h) => normalizeProjectName(h.name) === normalizeProjectName(name)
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
      spaces: home.spaces,
      besides: home.existing.map((h) => h.id),
    },
  };
}

/** The home a goal's request carries: what its reviewer reads and approves. */
export function goalHomePayload(
  plan: GoalHomePlan,
  inside: { name: string }
): Record<string, unknown> {
  if (plan.kind === "existing") {
    return {
      says: `Goes into the existing home "${plan.name}".`,
      existing: { projectId: plan.projectId, name: plan.name },
    };
  }
  const { name, spaces } = plan.opening;
  return {
    says: `Opens the sub-project "${name}" in "${inside.name}", and the goal goes in it.${
      spaces.length > 0
        ? ` It uses ${spaces.map((s) => s.name).join(", ")}.`
        : ""
    }`,
    opens: plan.opening,
  };
}

/**
 * The home an approved request opens, or `null` when it opens none.
 * Unreadable is refused, never read as "no home".
 */
export function approvedGoalHome(raw: unknown): GoalHomeOpening | null {
  const opens = (raw as { opens?: unknown } | null | undefined)?.opens;
  if (opens === undefined || opens === null) return null;
  const parsed = goalHomeOpeningSchema.safeParse(opens);
  if (parsed.success) return parsed.data;
  throw conflict(
    "This request's record of the sub-project it opens cannot be read. Nothing was started. Reject it, then start the goal again."
  );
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
}): Promise<void> {
  const { opening, project, userId } = p;
  const db = await getDb();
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
  for (const space of opening.spaces) {
    try {
      await assertWorkspaceWrite(db, userId, { workspaceId: space.id });
    } catch (err) {
      if (!(err instanceof TRPCError && err.code === "FORBIDDEN")) throw err;
      throw conflict(
        `You cannot edit "${space.name}", a space this home uses. Nothing was started. Someone who can has to approve it.`
      );
    }
  }
}

/**
 * Open the home and start the goal in it: ONE transaction, the project door's
 * (`writeGovernedProject`). The caller has cleared governance and the checks
 * above. Any failure leaves neither.
 */
export async function openHomeWithGoal(p: {
  opening: GoalHomeOpening;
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
  door: CreateProjectGovernedInput["door"];
}): Promise<{ track: ProjectTrack; projectId: string }> {
  const { opening, parent, userId, fact } = p;
  const db = await getDb();
  const owner = await resolveGoalOwnerPerson(userId, userId);
  const echoes = holdEchoes(new EventRepository(sql));
  const spaces = new Set([
    ...(parent.workspaceId ? [parent.workspaceId] : []),
    ...opening.spaces.map((s) => s.id),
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
    within: async (tx, home) => {
      const link = (toType: "workspace" | "playbook", toId: string) =>
        createLink(
          {
            workspaceId: toType === "workspace" ? toId : parent.workspaceId,
            fromType: "project",
            fromId: home.id,
            toType,
            toId,
            linkType: toType === "workspace" ? "uses" : "instantiated_from",
          },
          tx as unknown as LinkWriter
        );
      for (const id of spaces) await link("workspace", id);
      if (p.playbookId) await link("playbook", p.playbookId);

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
      return { track, owed };
    },
  });
  if (written.status === "deduped") {
    throw conflict(
      `You already have a project named "${written.row.name}". Nothing was started. Give the new home its own name (home.name).`
    );
  }
  await echoes.flush();
  const { track, owed } = written.within!;
  await dispatchOwed(owed);
  return { track, projectId: written.projectId };
}
