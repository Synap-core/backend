/**
 * WHO MAY DO WHAT IN A SPACE: the person's seat, and what the team role it
 * holds answers (0597; founder, 29 Dec 2026). There is no second table: what
 * a member role may do is its default row's answers (`defaultRoleAnswer`,
 * `@synap-core/types/grants`), and a row the pod edited answers instead.
 *
 * 1. A seat in the space (an agent: its person's, `membershipHolderIds`).
 * 2. What the role the nearest seat holds answers for the act
 *    (`roleAnswerOf`): only "goes ahead" allows it here. "Asks first" is
 *    for a door that can ask (the gate files a request); every other door
 *    refuses it.
 */

import {
  defaultRoleAnswer,
  stricterAnswer,
  type RoleAct,
  type RoleAnswer,
} from "@synap-core/types/grants";
import { membershipHolderIds } from "./owner-person.js";
import { isAsBefore, roleAnswerOf } from "./team-roles.js";

// ============================================================================
// Types
// ============================================================================

export type UserRole = "owner" | "admin" | "editor" | "viewer";
export type ContextType = "workspace" | "project";

export interface MembershipContext {
  type: ContextType;
  id: string; // workspaceId or projectId
  userId: string;
}

// ============================================================================
// Dynamic Membership Check (Works for both Workspace & Project)
// ============================================================================

/**
 * The highest role an agent acts with through its person's membership: it may
 * write, never manage, invite or delete as an owner or admin would.
 */
export function agentRoleCap(role: UserRole): UserRole {
  return role === "owner" || role === "admin" ? "editor" : role;
}

/** A row found through another user's membership is an agent's: capped. */
function roleOfRow(
  member: { role: string; userId: string },
  userId: string
): UserRole {
  const role = member.role as UserRole;
  return member.userId === userId ? role : agentRoleCap(role);
}

/** The seat `userId` holds in a space: its own, or (an agent) its person's. */
async function workspaceSeat(
  db: any,
  workspaceId: string,
  userId: string
): Promise<
  { role: string; userId: string; teamRoleId: string | null } | undefined
> {
  return db.query.workspaceMembers.findFirst({
    where: (members: any, { eq, and, inArray }: any) =>
      and(
        eq(members.workspaceId, workspaceId),
        inArray(members.userId, membershipHolderIds(userId))
      ),
  });
}

/**
 * Generic membership check - works for both workspaces and projects. An agent
 * holds no membership: it is checked through its person's
 * (`membershipHolderIds`), at most as an editor.
 */
export async function getMembership(
  db: any,
  context: MembershipContext
): Promise<{ role: UserRole } | null> {
  if (context.type === "workspace") {
    const member = await workspaceSeat(db, context.id, context.userId);
    return member ? { role: roleOfRow(member, context.userId) } : null;
  }

  if (context.type === "project") {
    const member = await db.query.projectMembers.findFirst({
      where: (members: any, { eq, and, inArray }: any) =>
        and(
          eq(members.projectId, context.id),
          inArray(members.userId, membershipHolderIds(context.userId))
        ),
    });

    return member ? { role: roleOfRow(member, context.userId) } : null;
  }

  return null;
}

/**
 * Check workspace membership specifically
 */
export async function getWorkspaceMembership(
  db: any,
  workspaceId: string,
  userId: string
): Promise<{ role: UserRole } | null> {
  return getMembership(db, {
    type: "workspace",
    id: workspaceId,
    userId,
  });
}

/**
 * Check project membership (for any of the given project IDs)
 */
export async function getProjectMembership(
  db: any,
  projectIds: string[],
  userId: string
): Promise<{ role: UserRole; projectId: string } | null> {
  if (!projectIds || projectIds.length === 0) {
    return null;
  }

  // Check if user is member of ANY of the projects
  const member = await db.query.projectMembers.findFirst({
    where: (members: any, { and, inArray }: any) =>
      and(
        inArray(members.projectId, projectIds),
        inArray(members.userId, membershipHolderIds(userId))
      ),
  });

  return member
    ? { role: roleOfRow(member, userId), projectId: member.projectId }
    : null;
}

// ============================================================================
// The one role check
// ============================================================================

/**
 * The reason given to somebody who holds no seat in the space; the gate
 * compares it (`WORKSPACE_MEMBERSHIP_MISS`, api `permission-check.ts`).
 */
const WORKSPACE_MEMBERSHIP_MISS = "User is not a member of this workspace";

export interface TeamRoleCheck {
  db: any; // Database instance
  /** The person (an agent's person when `asAgent`). */
  userId: string;
  /** The space; none is refused (there is no role to ask). */
  workspaceId: string | null | undefined;
  /**
   * The act asked (`ACT_OF_PERMISSION` names the act of an old level); null
   * to ask only for a seat: reading, which every seat may.
   */
  act: RoleAct | null;
  /** An agent acts through `userId` (its person): never past an editor. */
  asAgent?: boolean;
}

export interface TeamRoleCheckResult {
  allowed: boolean;
  reason?: string;
  /** The seat's member role (an agent's, capped at editor). */
  role?: UserRole;
  /** What the role answered; absent for a seat-only ask or no seat. */
  answer?: RoleAnswer;
}

/**
 * THE role check of a space: may `userId` do `act` in `workspaceId`? A seat
 * there first; then the answer of the team role the nearest seat holds (its
 * own, else its base's default; an owner goes ahead). Allowed only when it
 * goes ahead.
 *
 * An agent is asked through its person and never goes further than its
 * person's answer, nor than an editor's default (`agentRoleCap`): the
 * stricter of the two answers.
 *
 * A failed read THROWS: it is never a refusal or an allowance.
 */
export async function teamRoleAllows(
  check: TeamRoleCheck
): Promise<TeamRoleCheckResult> {
  const { db, userId, workspaceId } = check;
  if (!workspaceId)
    return { allowed: false, reason: "No workspace context provided" };
  const seat = await workspaceSeat(db, workspaceId, userId);
  if (!seat) return { allowed: false, reason: WORKSPACE_MEMBERSHIP_MISS };
  // An agent id given as `userId` holds its person's seat: an agent too.
  const asAgent = !!check.asAgent || seat.userId !== userId;
  const seatRole = seat.role as UserRole;
  const role = asAgent ? agentRoleCap(seatRole) : seatRole;
  // A viewer nobody chose, while the line says `as_before`: a session they
  // start is filed for review, as any change of theirs (`UNCHOSEN_VIEWERS`).
  const act =
    check.act === "session.start" &&
    isAsBefore({ kind: "space", role: seat.role, teamRoleId: seat.teamRoleId })
      ? "record.change"
      : check.act;
  if (act === null) return { allowed: true, role };

  let answer: RoleAnswer;
  if (seatRole === "owner" && !asAgent) {
    // An owner is never limited (`roleAnswer`): no row to read.
    answer = "goes_ahead";
  } else {
    const held = await roleAnswerOf(db, act, userId, { workspaceId });
    // The seat was found above: no answer is a disagreement, never a right.
    if (!held) return { allowed: false, reason: WORKSPACE_MEMBERSHIP_MISS };
    answer = asAgent
      ? stricterAnswer(held.answer, defaultRoleAnswer("editor", act))
      : held.answer;
  }
  return answer === "goes_ahead"
    ? { allowed: true, role, answer }
    : {
        allowed: false,
        role,
        answer,
        reason: `Insufficient workspace permissions (role: ${role})`,
      };
}
