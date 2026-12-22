/**
 * A PROJECT INSIDE A PROJECT (design e896d1aa, slice 1, founder 22 Dec 2026):
 * `sub-project --serves--> parent project`, the edge that joins a goal to its
 * parent goal, always `metadata.primary`: a project has ONE parent.
 *
 * Set with `parentProjectId` on the governed project create and update (tRPC,
 * Hub REST, MCP) and on nothing else: the governed link doors refuse the pair
 * (`PROJECT_PARENT_DOOR_ERROR`). It rides the project's own gate payload, so
 * an agent's change is ONE proposal, and it is checked before the gate AND
 * when the approval replays through the same door. The rules live in THE
 * dependency door (`links/dependency-links.ts`): both ends visible, the child
 * writable, no loop, at most `PROJECT_TREE_MAX_LEVELS` levels.
 *
 * It grants NOTHING: no access rule reads it. A reader who cannot see one end
 * gets the same answer as when there is no link.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  db,
  eq,
  findProjectDedupCandidates,
  getDb,
  inArray,
  links,
  liveLinkWhere,
  or,
  projects,
} from "@synap/database";
import {
  LINK_PRIMARY_KEY,
  SERVES_LINK_TYPE,
} from "@synap-core/types/connections";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  dropDependencyEdge,
  projectTreeTooDeep,
  PROJECT_DEPTH_ERROR,
  replaceDependencyEdges,
  validateDependencyEdge,
  type DependencyEdgeInput,
  type LinkAttribution,
} from "../links/dependency-links.js";
import {
  deleteLinks,
  type LinkActor,
  type LinkExecutor,
  type LinkWrite,
} from "../links/links-service.js";

/** A project as its parent or its sub-projects name it. */
export interface ProjectRef {
  id: string;
  name: string;
  status: string;
}

/** Where a project sits, as the reader may see it. */
export interface ProjectFamily {
  /** Its parent; `null` = none, or one the reader cannot see. */
  parent: ProjectRef | null;
  /** Its direct sub-projects the reader can see, by name. */
  children: ProjectRef[];
}

/** One answer for a parent that does not exist and one the caller cannot see. */
export const PARENT_PROJECT_NOT_FOUND_ERROR =
  "Parent project not found (synap_list_projects lists the projects you can see).";

const parentEdge = (
  projectId: string,
  parentProjectId: string
): DependencyEdgeInput => ({
  fromType: "project",
  fromId: projectId,
  toType: "project",
  toId: parentProjectId,
  linkType: SERVES_LINK_TYPE,
});

const refuse = (refusal: { httpStatus: number; error: string }): never => {
  throw new TRPCError({
    code:
      refusal.httpStatus === 404
        ? "NOT_FOUND"
        : refusal.httpStatus === 403
          ? "FORBIDDEN"
          : "BAD_REQUEST",
    message: refusal.error,
  });
};

/**
 * These projects as the reader may see them, keyed by id: a project of theirs,
 * of a space they are in, or one they are a member of, inside the key's grant.
 */
export async function readVisibleProjectRefs(
  ids: readonly string[],
  userId: string
): Promise<Map<string, ProjectRef>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: projects.id, name: projects.name, status: projects.status })
    .from(projects)
    .where(
      and(
        inArray(projects.id, [...new Set(ids)]),
        scopedDb(AccessContext.operator({ userId })).predicate(projects)
      )
    )
    .orderBy(asc(projects.name), asc(projects.id));
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * The checks a parent gets BEFORE anything is written: before the gate (no
 * proposal is filed for what could not apply), and again on the replay.
 * `projectId` is absent when the project is not created yet.
 */
export async function checkProjectParent(p: {
  parentProjectId: string;
  projectId?: string;
  userId: string;
}): Promise<ProjectRef> {
  const parent = (
    await readVisibleProjectRefs([p.parentProjectId], p.userId)
  ).get(p.parentProjectId);
  if (!parent) {
    return refuse({ httpStatus: 404, error: PARENT_PROJECT_NOT_FOUND_ERROR });
  }
  if (p.projectId) {
    const valid = await validateDependencyEdge(
      parentEdge(p.projectId, p.parentProjectId),
      p.userId
    );
    if (!valid.ok) refuse(valid);
  } else if (await projectTreeTooDeep(p.parentProjectId, null)) {
    refuse({ httpStatus: 400, error: PROJECT_DEPTH_ERROR });
  }
  return parent;
}

/** The stored parent ids of a project (one; more only if a race wrote two). */
async function storedParentIds(projectId: string): Promise<string[]> {
  const rows = await db
    .select({ toId: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "serves"),
        eq(links.fromType, "project"),
        eq(links.toType, "project"),
        eq(links.fromId, projectId)
      )
    );
  return rows.map((r) => r.toId);
}

/**
 * A project's name is its identity: creating a second one of the same name
 * reuses the first. With a parent asked for, that is right only when the
 * first one already sits under that parent. Anything else is refused: reusing
 * it would answer "done" while the parent asked for was ignored, or move a
 * project nobody named.
 */
export async function assertNameFreeUnderParent(p: {
  name: string;
  parent: ProjectRef;
  userId: string;
}): Promise<void> {
  const { exact } = await findProjectDedupCandidates(await getDb(), {
    userId: p.userId,
    name: p.name,
  });
  if (!exact) return;
  if ((await storedParentIds(exact.id)).includes(p.parent.id)) return;
  throw new TRPCError({
    code: "CONFLICT",
    message: `You already have a project named "${exact.name}" (${exact.id}) that is not inside "${p.parent.name}". Give the new one its full name, like "${p.parent.name}: ${p.name}", or move the existing one by updating it with this parentProjectId.`,
  });
}

/**
 * Set (or with `null` clear) a project's parent, the project's own write being
 * ALREADY authorized. The new parent takes the old one's place in one
 * transaction, checked first: a refusal or a failed write leaves the project
 * where it was. THROWS on either.
 */
export async function applyProjectParent(p: {
  projectId: string;
  parentProjectId: string | null;
  userId: string;
  attribution?: LinkAttribution;
}): Promise<void> {
  const { projectId, parentProjectId, userId, attribution } = p;
  if (parentProjectId) {
    await checkProjectParent({ parentProjectId, projectId, userId });
  }
  const reason = "No longer the project's parent";
  const drop = (await storedParentIds(projectId))
    .filter((id) => id !== parentProjectId)
    .map((id) => parentEdge(projectId, id));
  if (!parentProjectId) {
    for (const edge of drop) {
      await dropDependencyEdge({ edge, userId, reason, attribution });
    }
    return;
  }
  await replaceDependencyEdges({
    drop,
    edge: parentEdge(projectId, parentProjectId),
    // No space, as the door stamps this pair (`validateDependencyEdge`).
    workspaceId: null,
    userId,
    metadata: { [LINK_PRIMARY_KEY]: true },
    reason,
    attribution,
  });
}

/**
 * A project is going: its link to its parent and its sub-projects' links to it
 * go in the same transaction. The sub-projects stay, with no parent. The
 * caller runs `afterCommit` once its transaction commits.
 */
export function removeProjectParentLinks(
  tx: LinkExecutor,
  projectId: string,
  actor: LinkActor
): Promise<LinkWrite> {
  return deleteLinks(
    tx,
    {
      where: and(
        eq(links.linkType, "serves"),
        eq(links.fromType, "project"),
        eq(links.toType, "project"),
        or(eq(links.fromId, projectId), eq(links.toId, projectId))
      )!,
    },
    { actor, reason: "purge" }
  );
}

/**
 * The parent and the direct sub-projects of each project of a PAGE, in two
 * reads. An end the reader cannot see is left out, exactly as if there were
 * no link. THROWS on a failed read.
 */
export async function readProjectFamilies(
  projectIds: readonly string[],
  userId: string
): Promise<Map<string, ProjectFamily>> {
  const out = new Map<string, ProjectFamily>(
    projectIds.map((id) => [id, { parent: null, children: [] }])
  );
  if (projectIds.length === 0) return out;
  const ids = [...projectIds];
  const edges = await db
    .select({ childId: links.fromId, parentId: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "serves"),
        eq(links.fromType, "project"),
        eq(links.toType, "project"),
        or(inArray(links.fromId, ids), inArray(links.toId, ids))
      )
    );
  if (edges.length === 0) return out;
  const visible = await readVisibleProjectRefs(
    edges.flatMap((e) => [e.childId, e.parentId]),
    userId
  );
  const parentOf = new Map(edges.map((e) => [e.childId, e.parentId]));
  for (const [id, family] of out) {
    family.parent = visible.get(parentOf.get(id) ?? "") ?? null;
  }
  // `visible` is in name order, so each list of children is too.
  const parentsOfChild = new Map<string, string[]>();
  for (const e of edges) {
    parentsOfChild.set(e.childId, [
      ...(parentsOfChild.get(e.childId) ?? []),
      e.parentId,
    ]);
  }
  for (const ref of visible.values()) {
    for (const parentId of parentsOfChild.get(ref.id) ?? []) {
      out.get(parentId)?.children.push(ref);
    }
  }
  return out;
}
