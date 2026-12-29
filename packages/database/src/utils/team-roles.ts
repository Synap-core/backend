/**
 * THE read of a person's TEAM ROLE at a place, and of what it answers for an
 * act (0595; founder, 29 Dec 2026; design: pod document 0c7c93e2).
 *
 * A place is where a role is GIVEN: a project, a space or the pod. The nearest
 * seat the person holds wins (project, then space, then pod). A seat that
 * points to a role (`team_role_id`) holds that LIVE row; a seat that points to
 * none holds the system row of its `role` (`systemKeyOfSeatRole`).
 *
 * A pointer is honoured only while the seat's `role` is the role's base in the
 * words of its place (`seatRoleOfBase`): the door that gives a role writes
 * both. A door that changes the seat's role without the pointer (an older
 * door, or a promotion) leaves a stale pointer: the seat then holds the system
 * row of its new role. So the seat's role, which every existing check reads,
 * and the team role never disagree.
 *
 * An answer is the role's own, else its base's default (`roleAnswer`,
 * `@synap-core/types/grants`); an owner is never limited. A role means the
 * same everywhere: there are no per-place answers.
 *
 * The person is asked, never the AI acting for them (an agent is checked
 * through its person: `membershipHolderIds`). A read that fails THROWS; it is
 * never a default. Nothing is cached: a change counts from the next read.
 */
import {
  baseOfSystemKey,
  roleAnswer,
  seatRoleOfBase,
  systemKeyOfSeatRole,
  type MemberRole,
  type RoleAct,
  type RoleAnswer,
  type TeamRoleActs,
  type TeamRolePlaceKind,
  type TeamRoleSystemKey,
} from "@synap-core/types/grants";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { grantRoles } from "../schema/grant-roles.js";
import { projectMembers } from "../schema/project-members.js";
import { podMembers, workspaceMembers } from "../schema/workspaces.js";
import { membershipHolderIds } from "./owner-person.js";

/** Where a role is asked: a project, a space, or neither (the pod). */
export interface TeamRolePlace {
  workspaceId?: string | null;
  projectId?: string | null;
}

/** A team role as the answer reads it. */
export interface TeamRoleView {
  /** The row; null only for a system row a pod does not have (pre-0595). */
  id: string | null;
  name: string;
  base: MemberRole;
  acts: TeamRoleActs;
  systemKey: TeamRoleSystemKey | null;
  permissions: string[];
}

/** The role a person holds at a place, and the seat it comes from. */
export interface HeldTeamRole {
  role: TeamRoleView;
  /** Which seat answered: the nearest the person holds. */
  seat: TeamRolePlaceKind;
  /** That seat's `role` column, as stored. */
  seatRole: string;
}

type Seat = {
  kind: TeamRolePlaceKind;
  role: string;
  teamRoleId: string | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
type Database = any;

/** The nearest seat the person holds at the place, or null. */
async function nearestSeat(
  database: Database,
  personId: string,
  place: TeamRolePlace
): Promise<Seat | null> {
  const holders = membershipHolderIds(personId);
  if (place.projectId) {
    const [row] = await database
      .select({
        role: projectMembers.role,
        teamRoleId: projectMembers.teamRoleId,
      })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, place.projectId),
          inArray(projectMembers.userId, holders)
        )
      )
      .limit(1);
    if (row) return { kind: "project", ...row };
  }
  if (place.workspaceId) {
    const [row] = await database
      .select({
        role: workspaceMembers.role,
        teamRoleId: workspaceMembers.teamRoleId,
      })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, place.workspaceId),
          inArray(workspaceMembers.userId, holders)
        )
      )
      .limit(1);
    if (row) return { kind: "space", ...row };
  }
  const [row] = await database
    .select({ role: podMembers.podRole, teamRoleId: podMembers.teamRoleId })
    .from(podMembers)
    .where(
      and(inArray(podMembers.userId, holders), isNull(podMembers.removedAt))
    )
    .limit(1);
  return row ? { kind: "pod", ...row } : null;
}

type RoleRow = {
  id: string;
  name: string;
  base: string | null;
  acts: TeamRoleActs | null;
  systemKey: string | null;
  permissions: string[];
  forPeople: boolean;
};

const roleColumns = {
  id: grantRoles.id,
  name: grantRoles.name,
  base: grantRoles.base,
  acts: grantRoles.acts,
  systemKey: grantRoles.systemKey,
  permissions: grantRoles.permissions,
  forPeople: grantRoles.forPeople,
};

function view(row: RoleRow, base: MemberRole): TeamRoleView {
  return {
    id: row.id,
    name: row.name,
    base,
    acts: row.acts ?? {},
    systemKey: (row.systemKey as TeamRoleSystemKey | null) ?? null,
    permissions: row.permissions,
  };
}

/** The system row of a key, read from the pod (defaults when it has none). */
export async function systemTeamRole(
  database: Database,
  key: TeamRoleSystemKey
): Promise<TeamRoleView> {
  const [row]: RoleRow[] = await database
    .select(roleColumns)
    .from(grantRoles)
    .where(eq(grantRoles.systemKey, key))
    .limit(1);
  const base = baseOfSystemKey(key);
  // A pod that has not run 0595 has no row: its answers are the defaults,
  // which are what the role checks already do.
  return row
    ? view(row, base)
    : { id: null, name: key, base, acts: {}, systemKey: key, permissions: [] };
}

/**
 * The team role a person holds at a place: the nearest seat's (project, then
 * space, then pod), or null when they hold no seat there at all.
 */
export async function teamRoleOf(
  database: Database,
  personId: string,
  place: TeamRolePlace
): Promise<HeldTeamRole | null> {
  const seat = await nearestSeat(database, personId, place);
  if (!seat) return null;
  if (seat.teamRoleId) {
    const [row]: RoleRow[] = await database
      .select(roleColumns)
      .from(grantRoles)
      .where(
        and(eq(grantRoles.id, seat.teamRoleId), eq(grantRoles.forPeople, true))
      )
      .limit(1);
    const base = row?.base as MemberRole | null | undefined;
    // Honoured only while the seat's role is the role's base (see the head).
    if (row && base && seatRoleOfBase(base, seat.kind) === seat.role)
      return { role: view(row, base), seat: seat.kind, seatRole: seat.role };
  }
  return {
    role: await systemTeamRole(
      database,
      systemKeyOfSeatRole(seat.role, seat.kind)
    ),
    seat: seat.kind,
    seatRole: seat.role,
  };
}

/** What a person's team role answers for an act at a place. */
export interface TeamRoleAnswer {
  answer: RoleAnswer;
  /** The role that answered. */
  role: TeamRoleView;
  seat: TeamRolePlaceKind;
}

/**
 * What the person's team role at the place answers for `act`: its own answer,
 * else its base's default; an owner goes ahead. Null when they hold no seat
 * there (then their reach decides alone).
 *
 * Call it with the act written as a literal: the tripwire
 * `answered-acts-have-a-check.test.ts` reads `roleAnswerOf(<db>, "<act>"`.
 */
export async function roleAnswerOf(
  database: Database,
  act: RoleAct,
  personId: string,
  place: TeamRolePlace
): Promise<TeamRoleAnswer | null> {
  const held = await teamRoleOf(database, personId, place);
  if (!held) return null;
  return {
    answer: roleAnswer(held.role, act),
    role: held.role,
    seat: held.seat,
  };
}
