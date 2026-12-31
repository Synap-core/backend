/**
 * A project's OWN board, who may draw on it and who may delete it (founder,
 * 24 Dec 2026, decision 8e10d5f2: "Project board: members edit, only the
 * owner deletes"; the same day: "the owner" is the PROJECT's owner and its
 * admins, not whoever opened the board first).
 *
 * The board is the project's scoped whiteboard
 * (`services/whiteboards/scoped-board.ts`): pod-wide, filed in the project,
 * exposed to it. Exposure alone stays READ-only; this is the one widening,
 * and it reaches the board's CONTENT only (its live room, its content writes,
 * the place door). Rename, re-scope and metadata keep the view's own write
 * floor (the person who opened it). Delete follows the project's roles
 * (the "manage" level), never the row's owner.
 *
 * "Members" are the roles whose base writes (owner, admin, editor), as for a
 * project's documents: a `viewer` or `guest` reads.
 *
 * Only `@synap/database` here: the realtime server bundles the document floor
 * that imports this.
 */

import {
  db,
  and,
  eq,
  inArray,
  projects,
  membershipHolderIds,
  roleAnswerOf,
  teamRoleOf,
  users,
  agentRoleCap,
  type UserRole,
} from "@synap/database";

/**
 * What a project seat may do, by the BASE of the team role it holds
 * (`teamRoleOf`: the seat's role, or the role it points to, in the words of
 * its base: owner, admin, editor or viewer). There is no list of seat roles
 * here: a custom role sits on a base, and the base decides.
 *  - "write": change the project's content (documents, its board);
 *  - "manage": delete the project's board.
 */
export type ProjectSeatLevel = "write" | "manage";

// No admin seat is given on a project any more (`seatRoleOfBase`); one that
// exists goes on writing and managing.
const BASES_AT_LEVEL: Record<ProjectSeatLevel, readonly string[]> = {
  write: ["owner", "admin", "editor"],
  manage: ["owner", "admin"],
};

/** The view columns that decide whether a row is a project's own board. */
export interface ProjectBoardFacts {
  type: string;
  workspaceId: string | null;
  projectId?: string | null;
  exposedAt?: Date | null;
  metadata?: unknown;
}

/** Is this view a project's own board (not any other exposed object)? */
export function isProjectBoard(
  view: ProjectBoardFacts
): view is ProjectBoardFacts & { projectId: string } {
  const meta = view.metadata as Record<string, unknown> | null | undefined;
  return (
    view.type === "whiteboard" &&
    view.workspaceId === null &&
    !!view.projectId &&
    !!view.exposedAt &&
    meta?.scopedSurface === true &&
    // A desktop session's surface is scoped too, and is not the project's.
    !meta.sessionId
  );
}

/**
 * Does the seat `userId` holds in this space, or on this project, only let
 * them view ("never" for `record.change`)? A project then gives them no more:
 * who holds a seat in the space needs that seat to write too. Who holds none
 * there keeps what the project gives (a seat at the pod is not one).
 */
export async function onlyViewsAt(
  userId: string,
  place: { workspaceId: string | null; projectId?: string }
): Promise<boolean> {
  const said = await roleAnswerOf(db, "record.change", userId, place);
  return said?.answer === "never" && said.seat !== "pod";
}

/**
 * Does `userId` hold a team role at `level` in project `projectId`? Only the
 * PROJECT seat counts (`teamRoleOf` falls back to the space and the pod, which
 * must not widen a project), and never past a seat in the project's
 * space that only views (`onlyViewsAt`), except for an owner of the project,
 * who is never limited there. The project's own owner (`projects.user_id`)
 * holds "owner" whether or not a member row names them: making a project
 * writes no `project_members` row for its maker.
 */
export async function holdsProjectRole(
  userId: string,
  projectId: string,
  level: ProjectSeatLevel
): Promise<boolean> {
  // An AI acts through its person's seat, at most as an editor: it writes,
  // it never manages (`agentRoleCap`, as `getMembership` caps it).
  const [who] = await db
    .select({ type: users.userType })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const cap = (role: string): string =>
    who?.type === "agent" ? agentRoleCap(role as UserRole) : role;
  const held = await teamRoleOf(db, userId, { projectId });
  if (
    held?.seat === "project" &&
    BASES_AT_LEVEL[level].includes(cap(held.role.base))
  ) {
    // An owner is never limited; anybody else needs their seat in the space.
    if (held.role.base === "owner") return true;
    const [project] = await db
      .select({ workspaceId: projects.workspaceId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (
      !(await onlyViewsAt(userId, {
        workspaceId: project?.workspaceId ?? null,
        projectId,
      }))
    )
      return true;
  }
  const [owned] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.id, projectId),
        inArray(projects.userId, membershipHolderIds(userId))
      )
    )
    .limit(1);
  return Boolean(owned) && BASES_AT_LEVEL[level].includes(cap("owner"));
}

/** Does `userId` hold a role at `level` in the project this board belongs to? */
async function holdsBoardProjectRole(
  userId: string,
  view: ProjectBoardFacts,
  level: ProjectSeatLevel
): Promise<boolean> {
  if (!isProjectBoard(view)) return false;
  return holdsProjectRole(userId, view.projectId, level);
}

/** May `userId` draw on this view because it is their project's board? */
export function isProjectBoardEditor(
  userId: string,
  view: ProjectBoardFacts
): Promise<boolean> {
  return holdsBoardProjectRole(userId, view, "write");
}

/** May `userId` delete this view because they own or admin its project? */
export function isProjectBoardManager(
  userId: string,
  view: ProjectBoardFacts
): Promise<boolean> {
  return holdsBoardProjectRole(userId, view, "manage");
}
