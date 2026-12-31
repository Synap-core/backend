/**
 * A PROJECT INSIDE A PROJECT (design e896d1aa, slice 1, founder 22 Dec 2026):
 * `sub-project --serves--> parent project`, the edge that joins a goal to its
 * parent goal, always `metadata.primary`: a project has ONE parent.
 *
 * Set with `parentProjectId` on the governed project create and update (tRPC,
 * Hub REST, MCP) and on nothing else: THE dependency door refuses the pair
 * (`PROJECT_PARENT_DOOR_ERROR`). It rides the project's own gate payload, so
 * an agent's change is ONE proposal.
 *
 * WHO: the person must be able to EDIT both projects. Checked before the gate
 * ({@link checkProjectParent}) and again when the approval replays, for the
 * approver too. Whoever edits the parent may take a sub-project out of it.
 *
 * SHAPE: no loop, at most `PROJECT_TREE_MAX_LEVELS` levels. Judged before the
 * gate, and again inside the write's transaction under one lock
 * ({@link setProjectParentIn}): two people moving projects at the same moment
 * cannot build a loop or a second parent.
 *
 * It grants NOTHING: no access rule reads it. A reader who cannot see one end
 * gets the same answer as when there is no link, and never its id.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  db,
  drizzleSql,
  eq,
  findProjectDedupCandidates,
  getDb,
  inArray,
  isNull,
  links,
  liveLinkWhere,
  or,
  projects,
  type SQL,
} from "@synap/database";
import {
  LINK_PRIMARY_KEY,
  PROJECT_TREE_MAX_LEVELS,
  SERVES_LINK_TYPE,
} from "@synap-core/types/connections";
import { AccessContext, scopedDb } from "../../access/index.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import {
  dropEdgeIn,
  insertEdgeIn,
  type DependencyEdgeInput,
  type LinkAttribution,
} from "../links/dependency-links.js";
import {
  deleteLinks,
  mergeLinkWrites,
  type LinkActor,
  type LinkExecutor,
  type LinkTransaction,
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

/**
 * The two fields as a read answers them. Always sent; typed optional because
 * a client also reads pods that predate them.
 */
export function familyFields(
  family: ProjectFamily | undefined
): Partial<ProjectFamily> {
  return { parent: family?.parent ?? null, children: family?.children ?? [] };
}

/** One answer for a parent that does not exist and one the caller cannot see. */
export const PARENT_PROJECT_NOT_FOUND_ERROR =
  "Parent project not found (synap_list_projects lists the projects you can see).";

/** The refusal for a parent the caller can only view. */
export const PARENT_PROJECT_VIEW_ONLY_ERROR =
  "You can view that project but not edit it, so you cannot put a project inside it.";

/** The refusal for a project placed under itself. */
export const PROJECT_SELF_PARENT_ERROR = "A project cannot be its own parent.";

/** The refusal for a project placed under one of its own sub-projects. */
export const PROJECT_CYCLE_ERROR =
  "This project cannot sit inside that one, because that one already sits inside it, directly or through other projects.";

/** The refusal for a project tree that would grow too deep. */
export const PROJECT_DEPTH_ERROR = `Projects nest at most ${PROJECT_TREE_MAX_LEVELS} levels deep, and this would go deeper. Pick a parent nearer the top.`;

/**
 * The refusal when what stands in the way is a project the caller cannot see:
 * it says neither that there is one nor which rule it meets.
 */
export const PROJECT_PLACE_REFUSED_ERROR =
  "This project cannot be put inside that one. Pick another parent.";

/** The refusal for an approver who cannot edit the parent (or see it). */
export const PARENT_PROJECT_APPROVER_ERROR =
  "This request changes where the project sits, and you cannot edit both projects. Someone who can has to approve it.";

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

const badRequest = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

type Reader = Pick<LinkExecutor, "select">;
/** An open transaction that can take the tree's lock. */
type TreeTransaction = LinkTransaction & Pick<typeof db, "execute">;

/**
 * These projects as the reader may see them, keyed by id: a project of theirs,
 * of a space they are in, or one they are a member of, inside the key's grant.
 */
export async function readVisibleProjectRefs(
  ids: readonly string[],
  userId: string,
  reader: Reader = db
): Promise<Map<string, ProjectRef>> {
  if (ids.length === 0) return new Map();
  const rows = await reader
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

/** May this person edit the project? (an editor of its space, or its owner) */
export async function mayEditProject(
  id: string,
  userId: string
): Promise<boolean> {
  const [row] = await db
    .select({ workspaceId: projects.workspaceId, ownerId: projects.userId })
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);
  if (!row) return false;
  try {
    await assertWorkspaceWrite(db, userId, row);
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/**
 * Among the projects `visible` selects, those this person can edit
 * ({@link mayEditProject}'s rule), as a condition: a page of them is full and
 * a search reaches every one. One read per space; a project in no space is its
 * owner's.
 */
export async function editableProjectsWhere(
  visible: SQL,
  userId: string
): Promise<SQL> {
  const owner = drizzleSql<
    string | null
  >`case when ${projects.workspaceId} is null then ${projects.userId} end`;
  const places = await db
    .selectDistinct({ workspaceId: projects.workspaceId, ownerId: owner })
    .from(projects)
    .where(visible);
  const spaces: string[] = [];
  const owners: string[] = [];
  for (const place of places) {
    try {
      await assertWorkspaceWrite(db, userId, place);
    } catch (err) {
      if (err instanceof TRPCError && err.code === "FORBIDDEN") continue;
      throw err;
    }
    if (place.workspaceId) spaces.push(place.workspaceId);
    else if (place.ownerId) owners.push(place.ownerId);
  }
  return or(
    inArray(projects.workspaceId, spaces),
    and(isNull(projects.workspaceId), inArray(projects.userId, owners))
  )!;
}

/** The live parent edges (`up`) or sub-project edges (`down`) of these projects. */
function edgesOf(reader: Reader, ids: string[], way: "up" | "down") {
  return reader
    .select({ childId: links.fromId, parentId: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "serves"),
        eq(links.fromType, "project"),
        eq(links.toType, "project"),
        inArray(way === "up" ? links.fromId : links.toId, ids)
      )
    );
}

/** A walk stops here: far past any legal tree, so an old loop cannot hang it. */
const MAX_WALK_LEVELS = 32;

/** The projects above or under `id`, level by level, `id` itself first. */
async function levelsOf(
  reader: Reader,
  id: string,
  way: "up" | "down",
  only?: ReadonlyMap<string, unknown>
): Promise<string[][]> {
  const seen = new Set<string>();
  const levels: string[][] = [];
  let level = [id];
  while (level.length > 0 && levels.length < MAX_WALK_LEVELS) {
    level.forEach((x) => seen.add(x));
    levels.push(level);
    const next = (await edgesOf(reader, level, way)).map((e) =>
      way === "up" ? e.parentId : e.childId
    );
    level = [...new Set(next)].filter(
      (x) => !seen.has(x) && (!only || only.has(x))
    );
  }
  return levels;
}

/**
 * What stops `childId` (`null` = not created yet), with everything under it,
 * from sitting under `parentId`; `null` = nothing. The whole tree counts, also
 * what the caller cannot see. The words name a rule only when the projects the
 * caller CAN see are enough to break it.
 */
async function treeProblem(
  reader: Reader,
  p: { parentId: string; childId: string | null; userId: string }
): Promise<string | null> {
  const { parentId, childId } = p;
  if (parentId === childId) return PROJECT_SELF_PARENT_ERROR;
  const judge = async (only?: ReadonlyMap<string, unknown>) => {
    const above = await levelsOf(reader, parentId, "up", only);
    if (childId && above.flat().includes(childId)) return PROJECT_CYCLE_ERROR;
    const below = childId
      ? await levelsOf(reader, childId, "down", only)
      : [[]];
    const problem =
      above.length + below.length > PROJECT_TREE_MAX_LEVELS
        ? PROJECT_DEPTH_ERROR
        : null;
    return { problem, ids: [...above, ...below].flat() };
  };
  const full = await judge();
  if (typeof full !== "string" && !full.problem) return null;
  const ids =
    typeof full === "string"
      ? (await levelsOf(reader, parentId, "up")).flat()
      : full.ids;
  const seen = await judge(await readVisibleProjectRefs(ids, p.userId, reader));
  return (
    (typeof seen === "string" ? seen : seen.problem) ??
    PROJECT_PLACE_REFUSED_ERROR
  );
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
  const { parentProjectId, projectId, userId } = p;
  const parent = (await readVisibleProjectRefs([parentProjectId], userId)).get(
    parentProjectId
  );
  if (!parent) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: PARENT_PROJECT_NOT_FOUND_ERROR,
    });
  }
  if (!(await mayEditProject(parentProjectId, userId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: PARENT_PROJECT_VIEW_ONLY_ERROR,
    });
  }
  if (projectId && !(await mayEditProject(projectId, userId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You can view this project but not edit it.",
    });
  }
  const problem = await treeProblem(db, {
    parentId: parentProjectId,
    childId: projectId ?? null,
    userId,
  });
  if (problem) throw badRequest(problem);
  return parent;
}

/**
 * The APPROVER of a proposal that names a parent must be able to edit both
 * projects too: the replay runs as the project's owner, whose access says
 * nothing about theirs.
 */
export async function assertMayApproveParent(p: {
  parentProjectId: string;
  projectId?: string;
  userId: string;
}): Promise<void> {
  const visible = await readVisibleProjectRefs([p.parentProjectId], p.userId);
  if (
    visible.has(p.parentProjectId) &&
    (await mayEditProject(p.parentProjectId, p.userId)) &&
    (!p.projectId || (await mayEditProject(p.projectId, p.userId)))
  ) {
    return;
  }
  throw new TRPCError({
    code: "FORBIDDEN",
    message: PARENT_PROJECT_APPROVER_ERROR,
  });
}

/** The parent of this project, when this person can see and edit that parent. */
export async function editableParentOf(
  projectId: string,
  userId: string
): Promise<{ id: string; workspaceId: string | null } | null> {
  const ids = (await edgesOf(db, [projectId], "up")).map((e) => e.parentId);
  const visible = await readVisibleProjectRefs(ids, userId);
  for (const id of visible.keys()) {
    if (!(await mayEditProject(id, userId))) continue;
    const [row] = await db
      .select({ id: projects.id, workspaceId: projects.workspaceId })
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1);
    if (row) return row;
  }
  return null;
}

/**
 * The reason code of a refused name (`data.reasonCode`): a project of that
 * name is there already, outside the parent asked for, or (a goal's new home)
 * under it. The caller gives the new one another name.
 */
export const PROJECT_NAME_TAKEN = "PROJECT_NAME_TAKEN";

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
  const parents = await edgesOf(db, [exact.id], "up");
  if (parents.some((e) => e.parentId === p.parent.id)) return;
  throw new TRPCError({
    code: "CONFLICT",
    // A page says "that name is taken" by this code, never by the words.
    cause: { reasonCode: PROJECT_NAME_TAKEN },
    message: `You already have a project named "${exact.name}" (${exact.id}) that is not inside "${p.parent.name}". Give the new one its full name, like "${p.parent.name}: ${p.name}", or move the existing one by updating it with this parentProjectId.`,
  });
}

/**
 * One lock for every change of where a project sits, held to the end of the
 * transaction. Pod-wide, not per tree: a move joins two trees, and two moves
 * in opposite directions would each hold a different tree's lock.
 *
 * TAKEN FIRST. A door whose transaction also writes a project's row (create,
 * update, delete, purge) calls {@link lockProjectTree} before its first write,
 * so every door takes the tree, then the row: two of them never wait on each
 * other. An update takes it only when the parent is in the patch.
 */
export const PROJECT_TREE_LOCK_KEY = "projects:tree";

export const lockProjectTree = (tx: TreeTransaction) =>
  tx.execute(
    drizzleSql`select pg_advisory_xact_lock(hashtext(${PROJECT_TREE_LOCK_KEY}))`
  );

/**
 * Set (or with `null` clear) a project's parent in the caller's transaction,
 * the project's own write being ALREADY authorized. The tree is read and
 * judged under the lock, then the new parent takes the old one's place: a
 * refusal or a failed write rolls the caller's whole change back. The caller
 * runs `afterCommit` once it commits. THROWS on refusal.
 */
export async function setProjectParentIn(
  tx: TreeTransaction,
  p: {
    projectId: string;
    parentProjectId: string | null;
    userId: string;
    attribution?: LinkAttribution;
  }
): Promise<LinkWrite> {
  const { projectId, parentProjectId, userId, attribution } = p;
  await lockProjectTree(tx);
  if (parentProjectId) {
    // Deleted since the checks: a delete takes the same lock.
    const [parent] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, parentProjectId))
      .limit(1);
    if (!parent) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: PARENT_PROJECT_NOT_FOUND_ERROR,
      });
    }
    const problem = await treeProblem(tx, {
      parentId: parentProjectId,
      childId: projectId,
      userId,
    });
    if (problem) throw badRequest(problem);
  }
  const writes: LinkWrite[] = [];
  for (const { parentId } of await edgesOf(tx, [projectId], "up")) {
    if (parentId === parentProjectId) continue;
    writes.push(
      await dropEdgeIn(tx, {
        edge: parentEdge(projectId, parentId),
        userId,
        reason: "No longer the project's parent",
        attribution,
      })
    );
  }
  if (parentProjectId) {
    writes.push(
      await insertEdgeIn(tx, {
        edge: parentEdge(projectId, parentProjectId),
        // NO space: the row and its events name the parent, and a member of
        // the sub-project's space may not see that one.
        workspaceId: null,
        createdBy: userId,
        metadata: { [LINK_PRIMARY_KEY]: true },
        attribution,
      })
    );
  }
  return mergeLinkWrites(...writes);
}

/**
 * A project is going: its link to its parent and its sub-projects' links to it
 * go in the same transaction. The sub-projects stay, with no parent. The
 * caller runs `afterCommit` once its transaction commits.
 */
export async function removeProjectParentLinks(
  tx: TreeTransaction,
  projectId: string,
  actor: LinkActor
): Promise<LinkWrite> {
  await lockProjectTree(tx);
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

/** The payload key a project proposal names its parent under. */
const PARENT_KEY = "parentProjectId";

/** Every parent id named anywhere in a proposal's payload or history. */
function parentIdsIn(value: unknown, out: Set<string>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) return value.forEach((v) => parentIdsIn(v, out));
  for (const [k, v] of Object.entries(value)) {
    if (k === PARENT_KEY && typeof v === "string") out.add(v);
    else parentIdsIn(v, out);
  }
}

/** `value` without the parent ids that `keep` does not hold. */
function withoutParentIds(
  value: unknown,
  keep: ReadonlyMap<string, unknown>
): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => withoutParentIds(v, keep));
  return Object.fromEntries(
    Object.entries(value).flatMap(([k, v]) =>
      k === PARENT_KEY && typeof v === "string" && !keep.has(v)
        ? []
        : [[k, withoutParentIds(v, keep)]]
    )
  );
}

/**
 * REDACT AT READ (called by `redactUnreadableSessionTargets`, the one function
 * every proposal read door runs its rows through): a project proposal's parent
 * is left out of the payload and of every past version for a reader who cannot
 * see that project. A row that names no hidden parent comes back as it is.
 */
export async function withoutHiddenParents<
  R extends { targetType: string; data: unknown; revisionHistory?: unknown },
>(rows: R[], userId: string): Promise<R[]> {
  const ids = new Set<string>();
  for (const r of rows) {
    if (r.targetType === "project")
      parentIdsIn([r.data, r.revisionHistory], ids);
  }
  if (ids.size === 0) return rows;
  const visible = await readVisibleProjectRefs([...ids], userId);
  return rows.map((r) => {
    if (r.targetType !== "project") return r;
    const named = new Set<string>();
    parentIdsIn([r.data, r.revisionHistory], named);
    if ([...named].every((id) => visible.has(id))) return r;
    return {
      ...r,
      data: withoutParentIds(r.data, visible),
      ...("revisionHistory" in r
        ? { revisionHistory: withoutParentIds(r.revisionHistory, visible) }
        : {}),
    };
  });
}

/**
 * A reviewer who cannot see the parent sends back a payload without it. That
 * is not a decision to drop it: put it back. One who sees it may drop it.
 */
export async function keepHiddenParent(p: {
  before: unknown;
  after: Record<string, unknown>;
  actorId: string | null | undefined;
  reader: Reader;
}): Promise<void> {
  const inner = (v: unknown) =>
    (v as { data?: Record<string, unknown> } | null)?.data;
  const stored = inner(p.before)?.[PARENT_KEY];
  const next = inner(p.after);
  if (typeof stored !== "string" || !next || PARENT_KEY in next) return;
  const seen = p.actorId
    ? await readVisibleProjectRefs([stored], p.actorId, p.reader)
    : new Map();
  if (!seen.has(stored)) next[PARENT_KEY] = stored;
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
