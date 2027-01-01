/**
 * THE read of a person's TEAM ROLE at a place, and of what it answers for an
 * act (0597; founder, 29 Dec 2026; design: pod document 0c7c93e2).
 *
 * A place is where a role is GIVEN: a project, a space or the pod. The nearest
 * seat the person holds wins (project, then space, then pod). A seat that
 * points to a role (`team_role_id`) holds that LIVE row; a seat that points to
 * none holds a default row (`defaultKeyOfSeat`).
 *
 * WAS A VIEWER CHOSEN (`isUnchosenViewer`)? Every seat made or changed since
 * team roles writes its role (`seat-role-write.ts`), so a viewer's seat that
 * points to none is one nobody chose. What it does until an owner answers for it
 * is one line, `UNCHOSEN_VIEWERS`.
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
  isTeamRoleSystemKey,
  namesSubject,
  NO_SPACE_ID,
  permits,
  roleAnswer,
  seatRoleOfBase,
  systemKeyOfSeatRole,
  systemRoleActs,
  systemRolePermissions,
  type MemberRole,
  type RoleAct,
  type RoleAnswer,
  type TeamRoleActs,
  type TeamRolePlaceKind,
  type TeamRoleSystemKey,
  type GrantRequest,
  type GrantScope,
  HIDDEN_FIELDS,
  isQualifiedGrantSubject,
  parsePermission,
  UNCHOSEN_VIEWERS,
  unchosenViewerKey,
} from "@synap-core/types/grants";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { unionAll, type AnyPgColumn } from "drizzle-orm/pg-core";
import { grantRoles } from "../schema/grant-roles.js";
import { automations } from "../schema/automations.js";
import { documents } from "../schema/documents.js";
import { entities } from "../schema/entities.js";
import { entityFacets } from "../schema/entity-facets.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { playbooks } from "../schema/playbooks.js";
import { views } from "../schema/views.js";
import { profiles } from "../schema/profiles.js";
import { projectMembers } from "../schema/project-members.js";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { projects } from "../schema/projects.js";
import { users } from "../schema/users.js";
import { liveRelationWhere, relations } from "../schema/relations.js";
import { membershipHolderIds } from "./owner-person.js";
import { GUEST_PROJECT_ROLE } from "./pod-membership.js";
import { podAdmins, podRoleOf } from "./pod-role.js";
import {
  heldPersonGrants,
  personGrantBuiltFor,
  personRolesChanged,
  sharedInRequest,
  runWithPersonGrant,
  runWithViewerMask,
  type ViewerMask,
  type PersonGrant,
} from "./request-write-context.js";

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
  /** What it holds (`heldPermissions`): a default row's from the code unless edited. */
  permissions: string[];
  /** A default row an owner or admin edited (`edited_at`); false otherwise. */
  edited: boolean;
}

/** The role a person holds at a place, and the seat it comes from. */
export interface HeldTeamRole {
  role: TeamRoleView;
  /** Which seat answered: the nearest the person holds. */
  seat: TeamRolePlaceKind;
  /** That seat's `role` column, as stored. */
  seatRole: string;
}

export type SeatRow = {
  kind: TeamRolePlaceKind;
  role: string;
  teamRoleId: string | null;
};

type Database = any;

/** Was this seat's role chosen, or is the seat from before team roles? */
export function wasChosen(seat: { teamRoleId: string | null }): boolean {
  return seat.teamRoleId !== null;
}

/**
 * A viewer's seat in a space or on a project, or an open invite for one, that
 * NOBODY CHOSE: from before team roles, and no owner has answered for it.
 */
export function isUnchosenViewer(seat: {
  role: string;
  teamRoleId: string | null;
}): boolean {
  return seat.role === "viewer" && !wasChosen(seat);
}

/** Such a seat, while the line says `as_before` (`UNCHOSEN_VIEWERS`). */
export const isAsBefore = (seat: SeatRow): boolean =>
  isUnchosenViewer(seat) && UNCHOSEN_VIEWERS.until === "as_before";

/**
 * The default row a seat holds when it points to no live role: the one of its
 * `role`, and for a viewer nobody chose the one `UNCHOSEN_VIEWERS` names.
 */
export function defaultKeyOfSeat(seat: SeatRow): TeamRoleSystemKey {
  return seat.kind !== "pod" && isUnchosenViewer(seat)
    ? unchosenViewerKey(seat.kind)
    : systemKeyOfSeatRole(seat.role, seat.kind);
}

/**
 * The shape of a COPIED admin seat (see `nearestSeats`): owner or admin, no
 * inviter, no team role. It is copied when that role also equals the
 * person's pod role (`podRoleOf`), read only for a seat of this shape. THE
 * test of it, for the role a person holds (`nearestSeats`) and for what they
 * read (`personGrantOf`).
 */
function mayBeCopiedSeat(row: {
  role: string;
  teamRoleId: string | null;
  invitedBy: string | null;
}): boolean {
  return (
    (row.role === "owner" || row.role === "admin") &&
    !row.teamRoleId &&
    !row.invitedBy
  );
}

/**
 * The nearest seats the person holds at the place: their seats on the place's
 * projects; else their space seat; else their pod seat; else none.
 *
 * A GUEST seat opens a project to somebody from outside; it is no role given
 * to somebody who is already here. It answers only for a person whom no other
 * seat reaches at the place, never in front of their space or pod seat.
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
): Promise<SeatRow[]> {
  const holders = membershipHolderIds(personId);
  const projectIds = [
    ...new Set(
      [place.projectId, ...(place.projectIds ?? [])].filter(
        (id): id is string => !!id
      )
    ),
  ];
  let guest: SeatRow[] = [];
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
    const seats = rows.map((row) => ({ kind: "project" as const, ...row }));
    const given = seats.filter((s) => s.role !== GUEST_PROJECT_ROLE);
    if (given.length > 0) return given;
    guest = seats;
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
      mayBeCopiedSeat(row) &&
      (await podRoleOf(personId, database)) === row.role;
    if (row && !copied)
      return [{ kind: "space", role: row.role, teamRoleId: row.teamRoleId }];
    // The copy says the pod role `podRoleOf` gives, whatever the pod seat's
    // own row says.
    if (row)
      return [{ kind: "pod", role: row.role, teamRoleId: pod!.teamRoleId }];
  }
  return pod ? [{ kind: "pod", ...pod }] : guest;
}

/**
 * An owner is never limited, by any seat nearer than theirs: the pod's owner,
 * and the owner of the space asked about. A project seat, a role given to
 * them, or a limit stored on a row never narrows what they may do. Asked
 * before the nearest seat is read.
 */
async function holdsOwnerSeat(
  database: Database,
  personId: string,
  place: TeamRolePlace
): Promise<boolean> {
  const holders = membershipHolderIds(personId);
  const [pod]: Array<{ role: string }> = await database
    .select({ role: podMembers.podRole })
    .from(podMembers)
    .where(
      and(inArray(podMembers.userId, holders), isNull(podMembers.removedAt))
    )
    .limit(1);
  if (pod?.role === "owner") return true;
  if (!place.workspaceId) return false;
  const [space]: Array<{ role: string }> = await database
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, place.workspaceId),
        inArray(workspaceMembers.userId, holders)
      )
    )
    .limit(1);
  return space?.role === "owner";
}

type RoleRow = {
  id: string;
  name: string;
  base: string | null;
  acts: TeamRoleActs | null;
  systemKey: string | null;
  permissions: string[];
  forPeople: boolean;
  createdAt: Date | null;
  editedAt: Date | null;
};

const roleColumns = {
  id: grantRoles.id,
  name: grantRoles.name,
  base: grantRoles.base,
  acts: grantRoles.acts,
  systemKey: grantRoles.systemKey,
  permissions: grantRoles.permissions,
  forPeople: grantRoles.forPeople,
  createdAt: grantRoles.createdAt,
  editedAt: grantRoles.editedAt,
};

/**
 * THE permissions a role holds. A DEFAULT row nobody edited (`edited_at`
 * NULL) holds its member role's as the code says today
 * (`systemRolePermissions`), whatever its stored copy says: a permission the
 * code adds reaches every untouched default row, with no migration, and never
 * makes one look edited. An edited default row, and every other role, holds
 * what it stores. The Owner row is never edited.
 */
export function heldPermissions(row: {
  systemKey: string | null;
  createdAt?: Date | string | null;
  editedAt: Date | string | null;
  permissions: readonly string[];
}): string[] {
  const key = row.systemKey;
  if (key && isTeamRoleSystemKey(key) && !isEditedDefault(row))
    return systemRolePermissions(key);
  return [...row.permissions];
}

function view(row: RoleRow, base: MemberRole): TeamRoleView {
  return {
    id: row.id,
    name: row.name,
    base,
    acts: row.acts ?? {},
    systemKey: (row.systemKey as TeamRoleSystemKey | null) ?? null,
    permissions: heldPermissions(row),
    edited: isEditedDefault(row),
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
  // A pod that has not run 0597 has no row: its answers are the defaults and
  // what the seed would say (`systemRoleActs`).
  return row
    ? view(row, base)
    : {
        id: null,
        name: key,
        base,
        acts: systemRoleActs(key),
        systemKey: key,
        permissions: systemRolePermissions(key),
        edited: false,
      };
}

/**
 * The role a seat holds through its live pointer, or null when it holds none
 * (no pointer, a role for keys, or a seat no longer at the role's base: see
 * the head). THE test, for enforcement (`roleOfSeat`) and the access reading
 * (`rolesOfSeats`).
 */
function pointedRoleOfSeat(
  seat: SeatRow,
  pointed: RoleRow | undefined
): HeldTeamRole | null {
  const base = pointed?.base as MemberRole | null | undefined;
  if (
    !pointed ||
    !pointed.forPeople ||
    !base ||
    seatRoleOfBase(base, seat.kind) !== seat.role
  )
    return null;
  return { role: view(pointed, base), seat: seat.kind, seatRole: seat.role };
}

/** The role a seat holds: its live pointer, else its role's default row. */
async function roleOfSeat(
  database: Database,
  seat: SeatRow
): Promise<HeldTeamRole> {
  const [pointed]: RoleRow[] = seat.teamRoleId
    ? await database
        .select(roleColumns)
        .from(grantRoles)
        .where(eq(grantRoles.id, seat.teamRoleId))
        .limit(1)
    : [];
  return (
    pointedRoleOfSeat(seat, pointed) ?? {
      role: await systemTeamRole(database, defaultKeyOfSeat(seat)),
      seat: seat.kind,
      seatRole: seat.role,
    }
  );
}

/**
 * The role each of `seats` holds, as `roleOfSeat` answers it, in the order
 * given, from ONE read of the roles they point at (and one per default row
 * used). For a reading that lists many people.
 */
export async function rolesOfSeats(
  database: Database,
  seats: readonly SeatRow[]
): Promise<HeldTeamRole[]> {
  const ids = [
    ...new Set(seats.flatMap((s) => (s.teamRoleId ? [s.teamRoleId] : []))),
  ];
  const rows: RoleRow[] = ids.length
    ? await database
        .select(roleColumns)
        .from(grantRoles)
        .where(inArray(grantRoles.id, ids))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const systems = new Map<TeamRoleSystemKey, TeamRoleView>();
  const held: HeldTeamRole[] = [];
  for (const seat of seats) {
    const pointed = seat.teamRoleId ? byId.get(seat.teamRoleId) : undefined;
    const viaPointer = pointedRoleOfSeat(seat, pointed);
    if (viaPointer) {
      held.push(viaPointer);
      continue;
    }
    const key = defaultKeyOfSeat(seat);
    let role = systems.get(key);
    if (!role) {
      role = await systemTeamRole(database, key);
      systems.set(key, role);
    }
    held.push({ role, seat: seat.kind, seatRole: seat.role });
  }
  return held;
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

/** Can the role limit its holder: made for people, or an edited default row? */
export const mayNarrow = (role: TeamRoleView): boolean =>
  role.systemKey === null || isEditedDefault(role);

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
  if (await holdsOwnerSeat(database, personId, place))
    return {
      answer: "goes_ahead",
      role: await systemTeamRole(database, "owner"),
      seat: place.workspaceId ? "space" : "pod",
    };
  const near = await nearestSeats(database, personId, place);
  const roles = [];
  // A guest's seat is no role given, and a project's viewer nobody chose limits
  // nothing while the line says `as_before`.
  for (const seat of near)
    if (
      seat.kind !== "project" ||
      (seat.role !== GUEST_PROJECT_ROLE && !isAsBefore(seat))
    )
      roles.push(await roleOfSeat(database, seat));
  // A role on a project only limits further: the seat in the space, or at the
  // pod, answers too, a default one included. Only a plain pod member's does
  // not: with no seat in the space, there the project's is the one they hold.
  if (near.some((seat) => seat.kind === "project")) {
    const beneath = await teamRoleOf(database, personId, {
      workspaceId: place.workspaceId,
    });
    const plainMember =
      roles.length > 0 &&
      beneath?.seat === "pod" &&
      beneath.role.systemKey === "member" &&
      !mayNarrow(beneath.role);
    if (beneath && !plainMember) roles.push(beneath);
  }
  let held: TeamRoleAnswer | null = null;
  for (const { role, seat } of roles) {
    const answer = roleAnswer(role, act);
    // Several: the strictest answers.
    if (!held || !answerWithin(held.answer, answer))
      held = { answer, role, seat };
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
        eq(relations.sourceEntityId, entityId),
        liveRelationWhere()
      )
    );
  return rows.flatMap((r) => (r.projectId ? [r.projectId] : []));
}

/** The rows a write changes by id, by grant subject, and the space they sit in. */
const placedRows = () =>
  ({
    document: { id: documents.id, space: documents.workspaceId },
    view: { id: views.id, space: views.workspaceId },
    session: { id: focusSessions.id, space: focusSessions.workspaceId },
    automation: { id: automations.id, space: automations.workspaceId },
    playbook: { id: playbooks.id, space: playbooks.workspaceId },
    project: { id: projects.id, space: projects.workspaceId },
    facet: { id: entityFacets.id, space: entityFacets.workspaceId },
  }) as const;

/**
 * The space a stored row sits in, read from the row itself whatever a door
 * names: null in no space, undefined when there is no such row (or its subject
 * is not one read here). A record is read with its kind and its home
 * (`recordRoleRequest`, api `storedEntity`).
 */
export async function storedSpaceOf(
  database: Database,
  subject: string,
  id: string
): Promise<string | null | undefined> {
  const rows = placedRows();
  if (!Object.hasOwn(rows, subject)) return undefined;
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    return undefined;
  const row = rows[subject as keyof typeof rows];
  const [found]: Array<{ space: string | null }> = await database
    .select({ space: row.space })
    .from(row.id.table)
    .where(eq(row.id, id))
    .limit(1);
  return found ? (found.space ?? null) : undefined;
}

/**
 * The space whose role answers for a stored record: its own, or its home when
 * it sits in none. Null for one in no space and homed nowhere (the pod's role
 * answers), undefined when there is no such record.
 */
export async function answeringSpaceOfRecord(
  database: Database,
  entityId: string
): Promise<string | null | undefined> {
  const [row]: Array<{ space: string | null; home: string | null }> =
    await database
      .select({ space: entities.workspaceId, home: entities.homeWorkspaceId })
      .from(entities)
      .where(eq(entities.id, entityId))
      .limit(1);
  return row ? (row.space ?? row.home) : undefined;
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
  const byRole = (col: AnyPgColumn) =>
    filter.roleId ? eq(col, filter.roleId) : isNotNull(col);
  const byUser = (col: AnyPgColumn) =>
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
        and(byRole(projectMembers.teamRoleId), byUser(projectMembers.userId))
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
          byRole(podMembers.teamRoleId),
          byUser(podMembers.userId),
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
              inArray(projectMembers.userId, membershipHolderIds(userId))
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
    .where(inArray(projectMembers.userId, membershipHolderIds(userId)))
    .orderBy(asc(projects.name));
}

/**
 * Did an owner or admin edit this default row? Their explicit mark
 * (`edited_at`, set by `GrantRoleRepository.update`), never a comparison of
 * the stored copy with the code: the code's defaults grow, an untouched row
 * does not change. A mark as old as the row itself is no edit: 0607 marked a
 * row whose seed it did not know with the row's own last write, and one nobody
 * touched was last written when it was made. Read here, so every pod answers
 * the same however far an update of it went, with no row changed. An owner or admin edits a default row only within its
 * member role (it can only narrow), so an edited row narrows its holders. The
 * Owner row is locked: never edited, never narrowing.
 */
export function isEditedDefault(role: {
  systemKey: string | null;
  createdAt?: Date | string | null;
  editedAt?: Date | string | null;
  edited?: boolean;
}): boolean {
  const key = role.systemKey;
  if (!key || !isTeamRoleSystemKey(key) || key === "owner") return false;
  if (role.edited !== undefined) return role.edited;
  if (!role.editedAt) return false;
  return (
    !role.createdAt ||
    new Date(role.editedAt).getTime() > new Date(role.createdAt).getTime()
  );
}

/**
 * The default rows an owner or admin has edited (`isEditedDefault`), by key,
 * with their stored permissions. ONE read of the five rows: empty on a pod
 * that never edited one, which is what spares every other read.
 */
async function editedDefaults(
  database: Database
): Promise<Map<TeamRoleSystemKey, string[]>> {
  const rows: Array<{
    systemKey: string | null;
    permissions: string[];
    createdAt: Date | null;
    editedAt: Date | null;
  }> = await database
    .select({
      systemKey: grantRoles.systemKey,
      permissions: grantRoles.permissions,
      createdAt: grantRoles.createdAt,
      editedAt: grantRoles.editedAt,
    })
    .from(grantRoles)
    .where(
      and(isNotNull(grantRoles.systemKey), isNotNull(grantRoles.editedAt))
    );
  return new Map(
    rows
      .filter(isEditedDefault)
      .map((r) => [r.systemKey as TeamRoleSystemKey, r.permissions] as const)
  );
}

/**
 * May any role limit this person, and does any hide a field: the FIRST question
 * of every read and write, in one statement for as many people as are asked.
 *  - narrows: a default row is edited (`isEditedDefault`: it then holds every
 *    seat of its role), or a seat of theirs points to a role a person made. A
 *    pointer to an unedited default row narrows nothing, so it is not one.
 *  - hides: some role hides a field. Not asked while the switch is off.
 *  - onProject: they hold a seat on some project, whose role may answer for
 *    changing things there. Asked with the rest, so a person with none costs
 *    nothing more.
 * Both false is the common case and ends there. An id with no row is answered
 * "both": the long way then decides. A failed read THROWS.
 */
export interface PersonRoleProbe {
  readonly narrows: boolean;
  readonly hides: boolean;
  readonly onProject: boolean;
}

const ASK_THE_SEATS: PersonRoleProbe = {
  narrows: true,
  hides: true,
  onProject: true,
};

export async function personRoleProbes(
  database: Database,
  personIds: readonly string[]
): Promise<Map<string, PersonRoleProbe>> {
  const ids = [...new Set(personIds)];
  const out = new Map<string, PersonRoleProbe>();
  if (ids.length === 0) return out;
  const holders = membershipHolderIds(users.id);
  const custom = sql`select 1 from ${grantRoles} where ${grantRoles.systemKey} is null and ${grantRoles.id} =`;
  // Nested `sql`: a top-level column of a selected template loses its table.
  const pointed = sql`${sql`(exists (select 1 from ${workspaceMembers} where ${workspaceMembers.userId} in ${holders} and exists (${custom} ${workspaceMembers.teamRoleId}))
    or exists (select 1 from ${projectMembers} where ${projectMembers.userId} in ${holders} and exists (${custom} ${projectMembers.teamRoleId}))
    or exists (select 1 from ${podMembers} where ${podMembers.userId} in ${holders} and ${podMembers.removedAt} is null and exists (${custom} ${podMembers.teamRoleId})))`}`;
  const edited = sql`${sql`exists (select 1 from ${grantRoles} where ${grantRoles.systemKey} is not null and ${grantRoles.systemKey} <> 'owner' and ${grantRoles.editedAt} > ${grantRoles.createdAt})`}`;
  const hides = HIDDEN_FIELDS.enabled
    ? sql`${sql`exists (select 1 from ${grantRoles} where ${grantRoles.forPeople} and coalesce(cardinality(${grantRoles.cannotSee}), 0) > 0)`}`
    : sql`${sql`false`}`;
  const onProject = sql`${sql`exists (select 1 from ${projectMembers} where ${projectMembers.userId} in ${holders})`}`;
  const rows: Array<{
    id: string;
    pointed: boolean;
    edited: boolean;
    hides: boolean;
    onProject: boolean;
  }> = await database
    .select({ id: users.id, pointed, edited, hides, onProject })
    .from(users)
    .where(inArray(users.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) {
    const r = byId.get(id);
    out.set(
      id,
      r
        ? {
            narrows: r.pointed || r.edited,
            hides: r.hides,
            onProject: r.onProject,
          }
        : ASK_THE_SEATS
    );
  }
  return out;
}

export async function personRoleProbe(
  database: Database,
  personId: string
): Promise<PersonRoleProbe> {
  return (await personRoleProbes(database, [personId])).get(personId)!;
}

/** May a role narrow what this person writes? (`personRoleProbe`) */
export async function mayHoldNarrowingRole(
  database: Database,
  personId: string
): Promise<boolean> {
  return (await personRoleProbe(database, personId)).narrows;
}

/**
 * Of `personIds`, those a role may narrow: the others read and write as they
 * always have, so nothing more need be read for them. ONE read for them all.
 * For a check that asks for many readers at once.
 */
export async function seatedWithARole(
  database: Database,
  personIds: readonly string[]
): Promise<Set<string>> {
  const probes = await personRoleProbes(database, personIds);
  return new Set([...probes].filter(([, p]) => p.narrows).map(([id]) => id));
}

/** Does a role name this resource? One definition, with what follows from it. */
export { namesSubject };

/** What a team role refused: the role's name and the permission it lacks. */
export interface TeamRoleWriteRefusal {
  role: string;
  key: string;
}

/**
 * THE write check of a team role (design 0c7c93e2, step 4): may the person
 * make these requests, by the role they hold where each one lands?
 *
 * A request is the key grammar's, derived by the door from the stored row
 * (its kind, its space, the projects it is filed in), exactly as a key's
 * grant is asked. Where it lands: each project it is filed in, else its
 * space (its home space when it sits in none), else the pod; the nearest seat the person holds there answers
 * (`teamRoleOf`). Only a role that can narrow is asked: one a person made or a
 * template shipped, or a default row an owner or admin edited (bounded by its
 * seed); an unedited default row answers as the seat's member role always has.
 *
 * A role narrows only along what it NAMES (founder, 29 Dec 2026): a role that
 * names a resource (any permission on its subject: `entity.job.update` names
 * records, `document.read` names documents; `*` names all) is asked for every
 * write on it, and a write it does not list is refused, as for a key; a
 * resource it does not name (channels, sessions, messages, views, ... for a
 * role that names only records) follows the role's BASE, which the seat's
 * member role already enforced (`teamRoleBase`).
 *
 * `actions`: the spellings any one of which permits the request (a door
 * folded onto update is also permitted by its own name, `grantRequestKeys`);
 * default the request's own. The person is asked, never the AI acting for
 * them: pass the person, or the agent (its person's seats answer,
 * `membershipHolderIds`). Null when allowed. A failed read THROWS.
 */
export async function teamRoleWriteRefusal(
  database: Database,
  args: {
    personId: string;
    /** The requests, or how to read them: read only once a custom role is held. */
    requests:
      readonly GrantRequest[] | (() => Promise<readonly GrantRequest[]>);
    actions?: readonly string[];
    /** The caller's probe of this write, when it already asked (never a shared one). */
    probe?: PersonRoleProbe;
  }
): Promise<TeamRoleWriteRefusal | null> {
  const probe = args.probe ?? (await personRoleProbe(database, args.personId));
  if (!probe.narrows) return null;
  const requests =
    typeof args.requests === "function" ? await args.requests() : args.requests;
  for (const req of requests) {
    const space =
      req.workspaceId === undefined ? {} : { workspaceId: req.workspaceId };
    // Its space (else the pod), AND each project it is filed in: a role on a
    // project limits further, it never answers in front of the space's.
    const places: TeamRolePlace[] = [
      space,
      ...(req.projectIds ?? []).map((projectId) => ({ ...space, projectId })),
    ];
    for (const place of places) {
      if (await holdsOwnerSeat(database, args.personId, place)) continue;
      const held = await teamRoleOf(database, args.personId, place);
      // In no space, a pod seat with no role chosen follows the narrowest of
      // the roles chosen on their other seats, as what they read does.
      if (
        req.workspaceId === null &&
        !place.projectId &&
        (!held || held.seat === "pod") &&
        !(held && held.role.id !== null && mayNarrow(held.role))
      ) {
        const grant = await personGrantOf(database, args.personId, probe);
        const names = grant?.podFollowsSeats;
        if (grant && names && names.length > 0) {
          const key = [req.subject, req.qualifier, req.action]
            .filter(Boolean)
            .join(".");
          const refusal = { role: names.join(", "), key };
          if (
            namesSubject(
              grant.noSpacePermissions ?? grant.podPermissions,
              req.subject
            ) &&
            !(args.actions?.length ? args.actions : [req.action]).some(
              (action) =>
                permits(
                  {
                    permissions:
                      grant.noSpacePermissions ?? grant.podPermissions,
                  },
                  { ...req, action }
                )
            )
          )
            return refusal;
        }
      }
      if (!held || held.role.id === null) continue;
      // A default row narrows only once edited: unedited, it answers as the
      // seat's member role always has.
      if (held.role.systemKey !== null && !isEditedDefault(held.role)) continue;
      // A resource the role does not name follows its base.
      if (!namesSubject(held.role.permissions, req.subject)) continue;
      const scope = { permissions: held.role.permissions };
      const actions = args.actions?.length ? args.actions : [req.action];
      if (actions.some((action) => permits(scope, { ...req, action }))) {
        // Nobody changes what they do not read.
        if (
          !CHANGED_ONCE_READ.has(req.subject) ||
          !isChange(req.action) ||
          permits(scope, { ...req, action: "read" })
        )
          continue;
        return {
          role: held.role.name,
          key: [req.subject, req.qualifier, "read"].filter(Boolean).join("."),
        };
      }
      return {
        role: held.role.name,
        key: [req.subject, req.qualifier, req.action].filter(Boolean).join("."),
      };
    }
  }
  return null;
}

/** The rows a person changes only when they read them. */
const CHANGED_ONCE_READ: ReadonlySet<string> = new Set([
  "entity",
  "facet",
  "document",
  "view",
  "session",
  "automation",
  "playbook",
  "project",
]);

/** Does this action change a stored row? Making one, or running one, does not. */
export function isChange(action: string): boolean {
  return action !== "create" && action !== "run" && action !== "read";
}

/** What somebody whose team role does not allow a write is told. */
export function teamRoleRefusalSentence(refusal: TeamRoleWriteRefusal): string {
  return `Your role "${refusal.role}" does not allow "${refusal.key}" here. The pod's owners and admins can change what your role may do in Permissions.`;
}

/**
 * The request a write on a RECORD makes of a team role, for a door that has
 * no key grant to derive it from (the automation door): its kind, space and
 * projects are the STORED row's (`data.id` / `data.entityId`), a new record's
 * are where it lands. The gate derives the same from the same row
 * (`grantRequestsForWrite`).
 */
export async function recordRoleRequest(
  database: Database,
  write: {
    action: string;
    workspaceId: string | null;
    data?: Record<string, unknown> | null;
    /** The kind the door says, when no row is stored. */
    kind?: string | null;
  }
): Promise<GrantRequest> {
  const data = write.data ?? {};
  const str = (v: unknown) =>
    typeof v === "string" && v.length > 0 ? v : undefined;
  const entityId =
    write.action === "create"
      ? undefined
      : (str(data.id) ?? str(data.entityId));
  const landsIn = str(data.projectId);
  const request: GrantRequest = {
    subject: "entity",
    qualifier:
      str(data.profileSlug) ?? str(write.kind) ?? str(data.type) ?? null,
    action: write.action,
    workspaceId: write.workspaceId,
    entityId: entityId ?? null,
    projectIds: landsIn ? [landsIn] : null,
  };
  if (!entityId) return request;
  const [row] = await database
    .select({
      slug: profiles.slug,
      type: entities.type,
      workspaceId: entities.workspaceId,
      home: entities.homeWorkspaceId,
    })
    .from(entities)
    .leftJoin(profiles, eq(entities.profileId, profiles.id))
    .where(eq(entities.id, entityId))
    .limit(1);
  if (!row) return request;
  const filed: { id: string | null }[] = await database
    .select({ id: relations.targetEntityId })
    .from(relations)
    .innerJoin(projects, eq(projects.id, relations.targetEntityId))
    .where(
      and(
        eq(relations.type, "belongs_to_project"),
        eq(relations.sourceEntityId, entityId),
        liveRelationWhere()
      )
    );
  const projectIds = [
    ...new Set(filed.map((f) => f.id).filter((id): id is string => !!id)),
  ];
  return {
    ...request,
    qualifier: row.slug ?? row.type ?? request.qualifier,
    // Where it sits, whatever space the door names.
    workspaceId: row.workspaceId ?? row.home,
    projectIds: projectIds.length ? projectIds : null,
  };
}

// ═══ What a person READS (team roles, step 3) ═══════════════════════════════

type PlacedSeat = {
  kind: TeamRolePlaceKind;
  /** The space or project id; null for the pod seat. */
  placeId: string | null;
  role: string;
  teamRoleId: string | null;
};

/**
 * The permissions a seat reads with: its honoured role's when that role is
 * one a person made or a template shipped, or the stored permissions of the
 * default row it holds once an owner or admin edited it (`editedDefaults`;
 * bounded by the seed, so it only narrows); else null (an unedited default
 * row, or a pointer the seat no longer honours: see the head). An unedited
 * default row narrows no read: its permissions are its member role's, which
 * the role checks enforce.
 */
function customPermissionsOf(
  seat: PlacedSeat,
  rolesById: ReadonlyMap<string, RoleRow>,
  edited: ReadonlyMap<TeamRoleSystemKey, string[]>
): string[] | null {
  const row = seat.teamRoleId ? rolesById.get(seat.teamRoleId) : undefined;
  const base = row?.base as MemberRole | null | undefined;
  const honoured =
    !!row &&
    row.forPeople &&
    !!base &&
    seatRoleOfBase(base, seat.kind) === seat.role;
  if (honoured && !row!.systemKey) return row!.permissions;
  // A default row: the one it points to (Member on a space's viewer seat),
  // else the one of its role; it narrows only once edited.
  const key =
    honoured && row!.systemKey && isTeamRoleSystemKey(row!.systemKey)
      ? row!.systemKey
      : defaultKeyOfSeat(seat);
  return edited.get(key) ?? null;
}

/** The seats one person holds, by place. */
interface PlacedSeats {
  podSeat: PlacedSeat | null;
  spaceSeats: PlacedSeat[];
  projectSeats: PlacedSeat[];
  /** Guest seats, with the space of their project. */
  guestSeats: Array<{ seat: PlacedSeat; workspaceId: string | null }>;
}

type SpaceRow = Omit<PlacedSeat, "kind"> & { invitedBy: string | null };
type ProjectRow = Omit<PlacedSeat, "kind"> & { workspaceId: string | null };
type PodRow = { role: string; teamRoleId: string | null };
/** A row, with whose it is. */
type Of<T> = T & { person: string };

/**
 * One read for several people: the same statement for each, joined, so each
 * row says whose it is and who holds a person's seats keeps its one reading
 * (`membershipHolderIds`).
 */
async function forEachPerson<T>(
  personIds: readonly string[],
  read: (personId: string) => unknown
): Promise<Of<T>[]> {
  const [first, second, ...rest] = personIds.map(read) as any[];
  if (!first) return [];
  return (second
    ? unionAll(first, second, ...rest)
    : first) as unknown as Promise<Of<T>[]>;
}

/**
 * Every seat each person holds, by place: their space seats (a COPIED admin
 * seat left out: the role given at the pod answers there, as it does in
 * `nearestSeats`), their project seats and their pod seat. THE read of a
 * person's seats for what they read (`personGrantsOf`) and what they never
 * see (`viewerMaskOf`): three statements, however many people.
 * `podRoles`: the pod's owner and admins among them, as `podRoleOf` says.
 */
async function placedSeatsOf(
  database: Database,
  personIds: readonly string[],
  podRoles: ReadonlyMap<string, string | null>
): Promise<Map<string, PlacedSeats>> {
  const whose = (personId: string) => sql<string>`${personId}::text`;
  const [spaceRows, projectRows, podRows] = await Promise.all([
    forEachPerson<SpaceRow>(personIds, (id) =>
      database
        .select({
          person: whose(id),
          placeId: workspaceMembers.workspaceId,
          role: workspaceMembers.role,
          teamRoleId: workspaceMembers.teamRoleId,
          invitedBy: workspaceMembers.invitedBy,
        })
        .from(workspaceMembers)
        .where(inArray(workspaceMembers.userId, membershipHolderIds(id)))
    ),
    forEachPerson<ProjectRow>(personIds, (id) =>
      database
        .select({
          person: whose(id),
          placeId: projectMembers.projectId,
          role: projectMembers.role,
          teamRoleId: projectMembers.teamRoleId,
          workspaceId: projects.workspaceId,
        })
        .from(projectMembers)
        .leftJoin(projects, eq(projects.id, projectMembers.projectId))
        .where(inArray(projectMembers.userId, membershipHolderIds(id)))
    ),
    forEachPerson<PodRow>(personIds, (id) =>
      database
        .select({
          person: whose(id),
          role: podMembers.podRole,
          teamRoleId: podMembers.teamRoleId,
        })
        .from(podMembers)
        .where(
          and(
            inArray(podMembers.userId, membershipHolderIds(id)),
            isNull(podMembers.removedAt)
          )
        )
        .limit(1)
    ),
  ]);
  return new Map(
    personIds.map((id) => [
      id,
      seatsFrom(
        podRows.find((r) => r.person === id),
        spaceRows.filter((r) => r.person === id),
        projectRows.filter((r) => r.person === id),
        podRoles.get(id) ?? null
      ),
    ])
  );
}

/** One person's seats from their rows. */
function seatsFrom(
  pod: PodRow | undefined,
  spaceRows: SpaceRow[],
  projectRows: ProjectRow[],
  podRole: string | null
): PlacedSeats {
  const podSeat: PlacedSeat | null = pod
    ? { kind: "pod", placeId: null, role: pod.role, teamRoleId: pod.teamRoleId }
    : null;
  // A copied admin seat is not a seat of its own: the role given at the pod
  // reads there, as it answers there (`nearestSeats`). Such a space counts as
  // one where the person holds no seat.
  const spaceSeats: PlacedSeat[] = spaceRows
    .filter(
      (r: SpaceRow) => !(podSeat && mayBeCopiedSeat(r) && podRole === r.role)
    )
    .map(({ placeId, role, teamRoleId }: SpaceRow) => ({
      kind: "space" as const,
      placeId,
      role,
      teamRoleId,
    }));
  // A guest seat answers only where no other seat of theirs does
  // (`nearestSeats`): never for somebody with a pod seat; otherwise the place
  // of each ROW says it, so they are kept apart.
  type PlacedProject = {
    guest: boolean;
    workspaceId: string | null;
    seat: PlacedSeat;
  };
  const placed: PlacedProject[] = projectRows.map((r: ProjectRow) => ({
    guest: r.role === GUEST_PROJECT_ROLE,
    workspaceId: r.workspaceId,
    seat: {
      kind: "project" as const,
      placeId: r.placeId,
      role: r.role,
      teamRoleId: r.teamRoleId,
    } satisfies PlacedSeat,
  }));
  const projectSeats: PlacedSeat[] = placed.flatMap((p) =>
    p.guest ? [] : [p.seat]
  );
  const guestSeats = podSeat ? [] : placed.filter((p) => p.guest);
  return { podSeat, spaceSeats, projectSeats, guestSeats };
}

/**
 * The grant a person READS under, from the team roles they hold (design: pod
 * document 0c7c93e2, step 3), or null when it narrows nothing:
 *  - every role they hold is an unedited default row (no seat points to a
 *    role a person made, and no default row they hold was narrowed by an owner
 *    or admin): no behaviour change for a pod without team roles;
 *  - they own the pod: an owner is never limited, so never locked out.
 *
 * One scope per place a role is held at, the nearest seat winning:
 *  - a space seat → its role's permissions in that space;
 *  - the pod seat → its role's permissions at the pod place (rows in no space)
 *    and in every space where the person holds no seat of their own;
 *  - a project seat → its role's permissions in that project.
 * A system row reads `*` at its place (the floor decides there, as before).
 * How the scopes combine is the read clause's (`personKeyReadClause`, api
 * `access/grant-read.ts`): the nearest place answers for a row, as it does for
 * a write on it (`teamRoleWriteRefusal`).
 *
 * Read once at a request's entry door; a read that fails THROWS.
 */
export async function personGrantOf(
  database: Database,
  personId: string,
  asked?: PersonRoleProbe
): Promise<PersonGrant | null> {
  const grants = await personGrantsOf(
    database,
    [personId],
    asked && new Map([[personId, asked]])
  );
  return grants.get(personId)!;
}

/**
 * `personGrantOf` for several people at once: what a live message needs of
 * everybody who holds a role. The same number of statements for one person as
 * for many; only the first when no role narrows any of them.
 */
export async function personGrantsOf(
  database: Database,
  personIds: readonly string[],
  asked?: ReadonlyMap<string, PersonRoleProbe>
): Promise<Map<string, PersonGrant | null>> {
  const ids = [...new Set(personIds)];
  // The common case first, in one statement.
  const probes = asked ?? (await personRoleProbes(database, ids));
  const out = new Map<string, PersonGrant | null>(ids.map((id) => [id, null]));
  const narrowed = ids.filter((id) => probes.get(id)!.narrows);
  if (narrowed.length === 0) return out;
  const edited = await editedDefaults(database);

  // An owner is never limited (the Owner row has nothing to narrow). The pod
  // role's one reader says who owns the pod, as everywhere else.
  const podRoles = new Map<string, string | null>(
    narrowed.length === 1
      ? [[narrowed[0], await podRoleOf(narrowed[0], database)]]
      : (await podAdmins(database)).admins.map((a) => [a.userId, a.role])
  );
  const limited = narrowed.filter((id) => podRoles.get(id) !== "owner");
  const seatsOf = await placedSeatsOf(database, limited, podRoles);

  const roleIds = [
    ...new Set(
      [...seatsOf.values()]
        .flatMap(allSeats)
        .map((s) => s.teamRoleId)
        .filter((id): id is string => !!id)
    ),
  ];
  const roleRows: RoleRow[] =
    roleIds.length === 0
      ? []
      : await database
          .select(roleColumns)
          .from(grantRoles)
          .where(inArray(grantRoles.id, roleIds));
  const rolesById = new Map(roleRows.map((r) => [r.id, r]));
  // Read once, and only when somebody's grant is built.
  let spaces: Promise<string[]> | undefined;
  const allSpaces = () =>
    (spaces ??= database
      .select({ id: workspaces.id })
      .from(workspaces)
      .then((rows: Array<{ id: string }>) => rows.map((r) => r.id)));

  for (const personId of limited) {
    const seats = seatsOf.get(personId)!;
    const permissionsAt = new Map(
      allSeats(seats).map(
        (s) => [s, customPermissionsOf(s, rolesById, edited)] as const
      )
    );
    if ([...permissionsAt.values()].every((p) => p === null)) continue;
    out.set(
      personId,
      grantFrom(
        personId,
        seats,
        permissionsAt,
        await allSpaces(),
        (seat) => {
          const row = seat.teamRoleId
            ? rolesById.get(seat.teamRoleId)
            : undefined;
          return row?.name ?? defaultKeyOfSeat(seat);
        },
        podRoles.get(personId) ?? null
      )
    );
  }
  return out;
}

/** Every seat of theirs that answers somewhere. */
function allSeats(p: PlacedSeats): PlacedSeat[] {
  return [
    ...p.spaceSeats,
    ...p.projectSeats,
    ...p.guestSeats.map((g) => g.seat),
    ...(p.podSeat ? [p.podSeat] : []),
  ];
}

/**
 * What several roles' permissions allow together: a role limits only along
 * what it NAMES, so a subject is limited by each role that names it, by what
 * those roles all allow (a pattern one covers is kept as the narrower). A
 * subject they name with nothing in common is spelled `<subject>.*.none` (or
 * `<subject>.none`): it names the subject and allows no action, so it reads
 * and writes nothing there. That is NOT an empty list, which names nothing and
 * limits nothing; the answer is one list, the value carries it. A role that
 * allows everything (`*`) limits nothing and takes no part.
 */
export function narrowestOf(lists: readonly (readonly string[])[]): string[] {
  const limiting = lists.filter((l) => l.length > 0 && !l.includes("*"));
  if (limiting.length === 0) return ["*"];
  const covers = (p: string, q: string) => {
    const x = parsePermission(p);
    const y = parsePermission(q);
    return (
      x.length <= y.length && x.every((seg, i) => seg === "*" || seg === y[i])
    );
  };
  const subjects = new Set(
    limiting.flatMap((l) => l.map((p) => parsePermission(p)[0]!))
  );
  const out = new Set<string>();
  for (const subject of subjects) {
    const naming = limiting
      .map((l) => l.filter((p) => parsePermission(p)[0] === subject))
      .filter((l) => l.length > 0);
    let common = naming[0]!;
    for (const next of naming.slice(1)) {
      const both = new Set<string>();
      for (const p of common)
        for (const q of next) {
          if (covers(p, q)) both.add(q);
          else if (covers(q, p)) both.add(p);
        }
      common = [...both];
    }
    if (common.length > 0) common.forEach((p) => out.add(p));
    else
      out.add(
        isQualifiedGrantSubject(subject)
          ? `${subject}.*.none`
          : `${subject}.none`
      );
  }
  return [...out];
}

/** One person's grant from their seats and what each one reads with. */
function grantFrom(
  personId: string,
  { podSeat, spaceSeats, projectSeats, guestSeats }: PlacedSeats,
  permissionsAt: ReadonlyMap<PlacedSeat, string[] | null>,
  spaceIds: readonly string[],
  roleNameAt: (seat: PlacedSeat) => string,
  /** Their role at the pod: an owner's or an admin's seat decides by itself. */
  podRole: string | null
): PersonGrant {
  const guests = guestSeats.map((g) => g.seat);
  const readsWith = (s: PlacedSeat | null): readonly string[] =>
    (s && permissionsAt.get(s)) ?? ["*"];

  // A pod seat holding no chosen role (the default Member) leaves a record in
  // NO SPACE to the narrowest of the roles chosen on their other seats, space
  // and project seats alike: somebody invited only to a project with a limited
  // role is limited. A space where they hold no seat stays the pod seat's own.
  const chosenAt = (s: PlacedSeat) => permissionsAt.get(s) ?? null;
  const podChosen = podSeat ? chosenAt(podSeat) : null;
  const elsewhereSeats =
    podChosen || podRole === "owner" || podRole === "admin"
      ? []
      : // An empty list names nothing and limits nothing: it takes no part.
        [...spaceSeats, ...projectSeats].filter(
          (s) => (chosenAt(s)?.length ?? 0) > 0
        );
  const podFollowsSeats = elsewhereSeats.map(roleNameAt);
  const podPermissions: readonly string[] = readsWith(podSeat);
  const noSpacePermissions: readonly string[] =
    elsewhereSeats.length > 0
      ? narrowestOf(elsewhereSeats.map((s) => chosenAt(s)!))
      : podPermissions;
  const seated = new Set(spaceSeats.map((s) => s.placeId!));
  const unseated = spaceIds.filter((id) => !seated.has(id));

  // Spaces read with the same permissions share one scope (a smaller clause).
  const spacesByPermissions = new Map<
    string,
    { p: readonly string[]; ids: string[] }
  >();
  const addSpaces = (p: readonly string[], ids: readonly string[]) => {
    if (ids.length === 0) return;
    const key = JSON.stringify([...p].sort());
    const entry = spacesByPermissions.get(key) ?? { p, ids: [] };
    entry.ids.push(...ids);
    spacesByPermissions.set(key, entry);
  };
  for (const s of spaceSeats) addSpaces(readsWith(s), [s.placeId!]);
  addSpaces(podPermissions, unseated);

  const scopes: GrantScope[] = [
    { permissions: noSpacePermissions, workspaceIds: [NO_SPACE_ID] },
    ...[...spacesByPermissions.values()].map(({ p, ids }) => ({
      permissions: p,
      workspaceIds: ids,
    })),
    ...projectSeats.map((s) => ({
      permissions: readsWith(s),
      projectIds: [s.placeId!],
    })),
  ];
  return {
    personId,
    grant: { scopes, clientId: null },
    podPermissions,
    ...(elsewhereSeats.length > 0
      ? { podFollowsSeats, noSpacePermissions }
      : {}),
    seatedSpaceIds: [...seated],
    guestScopes: guests.map((s) => ({
      permissions: readsWith(s),
      projectIds: [s.placeId!],
    })),
    ownedSpaceIds: spaceSeats
      .filter((s) => s.role === "owner")
      .map((s) => s.placeId!),
  };
}

// ═══ What a person never SEES (team roles, step 5: hidden fields) ═══════════

/**
 * Every `kind.field` some team role of the pod hides: what search text and AI
 * recall leave out for everyone, since an index cannot be read per viewer.
 */
export async function fieldsHiddenByAnyRole(
  database: Database
): Promise<Set<string>> {
  if (!HIDDEN_FIELDS.enabled) return new Set();
  const rows: Array<{ cannotSee: string[] | null }> = await database
    .select({ cannotSee: grantRoles.cannotSee })
    .from(grantRoles)
    .where(
      and(
        eq(grantRoles.forPeople, true),
        sql`coalesce(cardinality(${grantRoles.cannotSee}), 0) > 0`
      )
    );
  return new Set(rows.flatMap((r) => r.cannotSee ?? []));
}

/**
 * What a person NEVER sees (design: pod document 0c7c93e2, "Hidden fields"),
 * by place, the nearest seat winning as `teamRoleOf` reads it: a project
 * seat, else their space seat, else their pod seat. A seat holds its honoured
 * role (a pointer while the seat's role is the role's base), else the system
 * row of its role: an edited default row hides too. An owner is never limited.
 *
 * Null when nothing is hidden from them anywhere: the switch is off (no read),
 * no role of the pod hides a field (the probe), they own the pod, or none of their
 * seats' roles hides one. Then no answer is masked: no behaviour change.
 *
 * Read once with the person grant (`withPersonGrantOf`); a read that fails
 * THROWS, it never reads as "nothing hidden".
 */
export async function viewerMaskOf(
  database: Database,
  personId: string,
  asked?: PersonRoleProbe
): Promise<ViewerMask | null> {
  // Switched off (`HIDDEN_FIELDS.enabled`): stored values stay, none applies.
  if (!HIDDEN_FIELDS.enabled) return null;
  if (!(asked ?? (await personRoleProbe(database, personId))).hides)
    return null;
  // An owner is never limited, read as `personGrantOf` reads it.
  const podRole = await podRoleOf(personId, database);
  if (podRole === "owner") return null;
  const { podSeat, spaceSeats, projectSeats, guestSeats } = (
    await placedSeatsOf(database, [personId], new Map([[personId, podRole]]))
  ).get(personId)!;
  const roles: Array<{
    id: string;
    systemKey: string | null;
    base: string | null;
    cannotSee: string[] | null;
  }> = await database
    .select({
      id: grantRoles.id,
      systemKey: grantRoles.systemKey,
      base: grantRoles.base,
      cannotSee: grantRoles.cannotSee,
    })
    .from(grantRoles)
    .where(eq(grantRoles.forPeople, true));
  const byId = new Map(roles.map((r) => [r.id, r]));
  const bySystemKey = new Map(
    roles.filter((r) => r.systemKey).map((r) => [r.systemKey!, r])
  );
  const hiddenAt = (seat: PlacedSeat): ReadonlySet<string> => {
    const pointed = seat.teamRoleId ? byId.get(seat.teamRoleId) : undefined;
    const honoured =
      pointed?.base &&
      seatRoleOfBase(pointed.base as MemberRole, seat.kind) === seat.role
        ? pointed
        : bySystemKey.get(systemKeyOfSeatRole(seat.role, seat.kind));
    // The Owner row is never limited, whatever it stores.
    if (!honoured || honoured.systemKey === "owner") return new Set();
    return new Set(honoured.cannotSee ?? []);
  };
  const pod = podSeat ? hiddenAt(podSeat) : new Set<string>();
  const spaces = new Map(spaceSeats.map((s) => [s.placeId!, hiddenAt(s)]));
  // A guest seat hides nothing from a member of the project's own space.
  const guests = guestSeats
    .filter((g) => !(g.workspaceId && spaces.has(g.workspaceId)))
    .map((g) => g.seat);
  const projects = new Map(
    [...projectSeats, ...guests].map((s) => [s.placeId!, hiddenAt(s)])
  );
  const any = new Set([
    ...pod,
    ...[...spaces.values()].flatMap((s) => [...s]),
    ...[...projects.values()].flatMap((s) => [...s]),
  ]);
  return any.size === 0 ? null : { personId, pod, spaces, projects, any };
}

/**
 * After a role or a seat changed: read again the grant of every person this
 * request acts for, so what it reads next follows the change. Each entry keeps
 * its own person (a door that asks for somebody else enters theirs). Outside a
 * request nothing is held, and nothing is read. Call it once the write has
 * committed. A failed read THROWS, as at the entry.
 */
export async function renewPersonGrants(database: Database): Promise<void> {
  // First: what a request shares from before this change is no longer used.
  personRolesChanged();
  const grants = new Map<string, PersonGrant | undefined>();
  for (const held of heldPersonGrants()) {
    if (!grants.has(held.personId))
      grants.set(
        held.personId,
        (await personGrantOf(database, held.personId)) ?? undefined
      );
    held.grant = grants.get(held.personId);
  }
}

/**
 * Run `fn` with the person's read grant in force (`personGrantOf`), built once
 * for this async context: a nested entry for the same person reads nothing
 * again. The ONE entry for every door and every background run that acts
 * for a person (the API's request doors, a replayed write, an import, an
 * automation run, the realtime room check). A failed read THROWS: a person
 * whose roles could not be read is never read as unlimited.
 */
export async function withPersonGrantOf<T>(
  database: Database,
  personId: string | null | undefined,
  fn: () => T | Promise<T>,
  shared: {
    /** The request: the procedures of one batch read a person's roles once. */
    readonly request?: object | null;
  } = {}
): Promise<T> {
  if (!personId || personGrantBuiltFor() === personId) return fn();
  const read = async () => {
    const probe = await personRoleProbe(database, personId);
    return Promise.all([
      personGrantOf(database, personId, probe),
      viewerMaskOf(database, personId, probe),
    ]);
  };
  const [personGrant, viewerMask] = await (shared.request
    ? sharedInRequest(shared.request, personId, read)
    : read());
  return runWithPersonGrant(personId, personGrant, () =>
    runWithViewerMask(viewerMask, fn)
  );
}

/** Run `fn` under one person's own roles (`personGrantsForEach`). */
export type EnterPerson = <T>(
  personId: string,
  fn: () => T | Promise<T>
) => Promise<T>;

/**
 * `withPersonGrantOf` for several people, what they all hold read at once
 * (`personGrantsOf`): `enter(person, fn)` runs `fn` under that person's own
 * roles. For what is judged for everybody in one go, a live message first.
 * Nothing is kept once the caller drops `enter`.
 */
export async function personGrantsForEach(
  database: Database,
  personIds: readonly string[]
): Promise<EnterPerson> {
  const probes = await personRoleProbes(database, personIds);
  const grants = await personGrantsOf(database, personIds, probes);
  const masks = new Map(
    await Promise.all(
      [...grants.keys()].map(
        async (id) =>
          [id, await viewerMaskOf(database, id, probes.get(id))] as const
      )
    )
  );
  return async <T>(personId: string, fn: () => T | Promise<T>): Promise<T> =>
    runWithPersonGrant(personId, grants.get(personId)!, () =>
      runWithViewerMask(masks.get(personId)!, fn)
    );
}
