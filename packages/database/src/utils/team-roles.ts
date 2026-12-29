/**
 * THE read of a person's TEAM ROLE at a place, and of what it answers for an
 * act (0597; founder, 29 Dec 2026; design: pod document 0c7c93e2).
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
  answerWithin,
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
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { grantRoles } from "../schema/grant-roles.js";
import { projectMembers } from "../schema/project-members.js";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { projects } from "../schema/projects.js";
import { users } from "../schema/users.js";
import { relations } from "../schema/relations.js";
import { membershipHolderIds } from "./owner-person.js";
import { podRoleOf } from "./pod-role.js";

/** Where a role is asked: a project, a space, or neither (the pod). */
export interface TeamRolePlace {
  workspaceId?: string | null;
  projectId?: string | null;
  /**
   * Several projects at once: a record's projects (`belongs_to_project`). A
   * seat on any of them is nearer than the space; `roleAnswerOf` takes the
   * strictest of their answers.
   */
  projectIds?: readonly string[] | null;
}

/** A team role as the answer reads it. */
export interface TeamRoleView {
  /** The row; null only for a system row a pod does not have (pre-0597). */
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

/**
 * The nearest seats the person holds at the place: their seats on the place's
 * projects; else their space seat; else their pod seat; else none.
 *
 * A COPIED admin seat is not a seat of its own: a pod admin is copied into
 * every pod-visible space with their pod role (`materializePodAdminsIntoWorkspace`),
 * nobody invited them, and no role was given there. Such a seat (role owner or
 * admin equal to the person's pod role, no inviter, no team role) is skipped,
 * so the role given to them at the pod answers there too.
 */
async function nearestSeats(
  database: Database,
  personId: string,
  place: TeamRolePlace
): Promise<Seat[]> {
  const holders = membershipHolderIds(personId);
  const projectIds = [
    ...new Set(
      [place.projectId, ...(place.projectIds ?? [])].filter(
        (id): id is string => !!id
      )
    ),
  ];
  if (projectIds.length > 0) {
    const rows: Array<{ role: string; teamRoleId: string | null }> =
      await database
        .select({
          role: projectMembers.role,
          teamRoleId: projectMembers.teamRoleId,
        })
        .from(projectMembers)
        .where(
          and(
            inArray(projectMembers.projectId, projectIds),
            inArray(projectMembers.userId, holders)
          )
        );
    if (rows.length > 0)
      return rows.map((row) => ({ kind: "project" as const, ...row }));
  }
  const [pod]: Array<{ role: string; teamRoleId: string | null }> =
    await database
      .select({ role: podMembers.podRole, teamRoleId: podMembers.teamRoleId })
      .from(podMembers)
      .where(
        and(inArray(podMembers.userId, holders), isNull(podMembers.removedAt))
      )
      .limit(1);
  if (place.workspaceId) {
    const [row]: Array<{
      role: string;
      teamRoleId: string | null;
      invitedBy: string | null;
    }> = await database
      .select({
        role: workspaceMembers.role,
        teamRoleId: workspaceMembers.teamRoleId,
        invitedBy: workspaceMembers.invitedBy,
      })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, place.workspaceId),
          inArray(workspaceMembers.userId, holders)
        )
      )
      .limit(1);
    const copied =
      !!row &&
      !!pod &&
      (row.role === "owner" || row.role === "admin") &&
      !row.teamRoleId &&
      !row.invitedBy &&
      (await podRoleOf(personId, database)) === row.role;
    if (row && !copied)
      return [{ kind: "space", role: row.role, teamRoleId: row.teamRoleId }];
  }
  return pod ? [{ kind: "pod", ...pod }] : [];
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
  // A pod that has not run 0597 has no row: its answers are the defaults,
  // which are what the role checks already do.
  return row
    ? view(row, base)
    : { id: null, name: key, base, acts: {}, systemKey: key, permissions: [] };
}

/** The role a seat holds: its live pointer, else its role's default row. */
async function roleOfSeat(
  database: Database,
  seat: Seat
): Promise<HeldTeamRole> {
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

/**
 * The team role a person holds at a place: the nearest seat's (project, then
 * space, then pod), or null when they hold no seat there at all. With several
 * project seats, the first; `roleAnswerOf` asks them all.
 */
export async function teamRoleOf(
  database: Database,
  personId: string,
  place: TeamRolePlace
): Promise<HeldTeamRole | null> {
  const [seat] = await nearestSeats(database, personId, place);
  return seat ? roleOfSeat(database, seat) : null;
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
  const seats = await nearestSeats(database, personId, place);
  let held: TeamRoleAnswer | null = null;
  for (const seat of seats) {
    const { role } = await roleOfSeat(database, seat);
    const answer = roleAnswer(role, act);
    // Several project seats: the strictest answers.
    if (!held || !answerWithin(held.answer, answer))
      held = { answer, role, seat: seat.kind };
  }
  return held;
}

/**
 * The projects a record belongs to (`belongs_to_project` edges): the places
 * nearer than its space where a person may hold a seat.
 */
export async function projectIdsOfRecord(
  database: Database,
  entityId: string
): Promise<string[]> {
  const rows: Array<{ projectId: string | null }> = await database
    .select({ projectId: relations.targetEntityId })
    .from(relations)
    .where(
      and(
        eq(relations.type, "belongs_to_project"),
        eq(relations.sourceEntityId, entityId)
      )
    );
  return rows.flatMap((r) => (r.projectId ? [r.projectId] : []));
}

// ---------------------------------------------------------------------------
// Reads for pod admin's Roles page (PR 6 of the series): who holds a role,
// what one seat holds, a person's project seats. A space seat's pointer is
// already on `workspaces.listMembers` (`teamRoleId`).
// ---------------------------------------------------------------------------

/** Where a seat is: the pod, a space or a project, with its name. */
export type SeatPlace =
  | { kind: "pod" }
  | { kind: "space"; workspaceId: string; name: string | null }
  | { kind: "project"; projectId: string; name: string | null };

/** A seat that points to a team role. */
export interface TeamRoleHolder {
  roleId: string;
  userId: string;
  userName: string | null;
  at: SeatPlace;
  /** The seat's role column (the role's base, in the words of the place). */
  seatRole: string;
}

/**
 * The seats that point to a team role, every role or one (`roleId`), every
 * person or one (`userId`). A seat that holds a default row points to none
 * and is not listed: who holds Editor by default is the member lists' answer.
 */
export async function teamRoleHolders(
  database: Database,
  filter: { roleId?: string | null; userId?: string | null } = {}
): Promise<TeamRoleHolder[]> {
  const byRole = (col: typeof workspaceMembers.teamRoleId) =>
    filter.roleId ? eq(col, filter.roleId) : isNotNull(col);
  const byUser = (col: typeof workspaceMembers.userId) =>
    filter.userId ? eq(col, filter.userId) : undefined;
  const [spaceSeats, projectSeats, podSeats] = await Promise.all([
    database
      .select({
        roleId: workspaceMembers.teamRoleId,
        userId: workspaceMembers.userId,
        userName: users.name,
        seatRole: workspaceMembers.role,
        placeId: workspaceMembers.workspaceId,
        placeName: workspaces.name,
      })
      .from(workspaceMembers)
      .leftJoin(users, eq(users.id, workspaceMembers.userId))
      .leftJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          byRole(workspaceMembers.teamRoleId),
          byUser(workspaceMembers.userId)
        )
      ),
    database
      .select({
        roleId: projectMembers.teamRoleId,
        userId: projectMembers.userId,
        userName: users.name,
        seatRole: projectMembers.role,
        placeId: projectMembers.projectId,
        placeName: projects.name,
      })
      .from(projectMembers)
      .leftJoin(users, eq(users.id, projectMembers.userId))
      .leftJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(
        and(
          byRole(
            projectMembers.teamRoleId as typeof workspaceMembers.teamRoleId
          ),
          byUser(projectMembers.userId as typeof workspaceMembers.userId)
        )
      ),
    database
      .select({
        roleId: podMembers.teamRoleId,
        userId: podMembers.userId,
        userName: users.name,
        seatRole: podMembers.podRole,
      })
      .from(podMembers)
      .leftJoin(users, eq(users.id, podMembers.userId))
      .where(
        and(
          byRole(podMembers.teamRoleId as typeof workspaceMembers.teamRoleId),
          byUser(podMembers.userId as typeof workspaceMembers.userId),
          isNull(podMembers.removedAt)
        )
      ),
  ]);
  type Row = {
    roleId: string | null;
    userId: string;
    userName: string | null;
    seatRole: string;
    placeId?: string;
    placeName?: string | null;
  };
  const out: TeamRoleHolder[] = [];
  for (const r of podSeats as Row[])
    out.push({ ...hold(r), at: { kind: "pod" } });
  for (const r of spaceSeats as Row[])
    out.push({
      ...hold(r),
      at: { kind: "space", workspaceId: r.placeId!, name: r.placeName ?? null },
    });
  for (const r of projectSeats as Row[])
    out.push({
      ...hold(r),
      at: { kind: "project", projectId: r.placeId!, name: r.placeName ?? null },
    });
  return out;

  function hold(r: Row) {
    return {
      roleId: r.roleId!,
      userId: r.userId,
      userName: r.userName,
      seatRole: r.seatRole,
    };
  }
}

/** What ONE seat holds: its role column, its pointer, and the role it holds. */
export interface SeatTeamRole {
  seatRole: string;
  /** The live pointer, or null (the seat holds its role's default row). */
  teamRoleId: string | null;
  role: TeamRoleView;
}

/**
 * What a person's seat at the pod, or on one project, holds; null when they
 * hold no such seat. Exactly that seat, never a nearer or farther one.
 */
export async function seatTeamRole(
  database: Database,
  userId: string,
  at: { kind: "pod" } | { kind: "project"; projectId: string }
): Promise<SeatTeamRole | null> {
  const [row]: Array<{ role: string; teamRoleId: string | null }> =
    at.kind === "pod"
      ? await database
          .select({
            role: podMembers.podRole,
            teamRoleId: podMembers.teamRoleId,
          })
          .from(podMembers)
          .where(
            and(eq(podMembers.userId, userId), isNull(podMembers.removedAt))
          )
          .limit(1)
      : await database
          .select({
            role: projectMembers.role,
            teamRoleId: projectMembers.teamRoleId,
          })
          .from(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, at.projectId),
              eq(projectMembers.userId, userId)
            )
          )
          .limit(1);
  if (!row) return null;
  const held = await roleOfSeat(database, { kind: at.kind, ...row });
  return {
    seatRole: row.role,
    teamRoleId: held.role.systemKey ? null : row.teamRoleId,
    role: held.role,
  };
}

/** A person's seat on a project. */
export interface ProjectSeat {
  projectId: string;
  projectName: string | null;
  workspaceId: string | null;
  seatRole: string;
  teamRoleId: string | null;
}

/** Every project seat a person holds, by project name. */
export async function projectSeatsOf(
  database: Database,
  userId: string
): Promise<ProjectSeat[]> {
  return database
    .select({
      projectId: projectMembers.projectId,
      projectName: projects.name,
      workspaceId: projects.workspaceId,
      seatRole: projectMembers.role,
      teamRoleId: projectMembers.teamRoleId,
    })
    .from(projectMembers)
    .leftJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(eq(projectMembers.userId, userId))
    .orderBy(asc(projects.name));
}
