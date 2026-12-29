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
  NO_SPACE_ID,
  roleAnswer,
  seatRoleOfBase,
  systemKeyOfSeatRole,
  type MemberRole,
  type RoleAct,
  type RoleAnswer,
  type TeamRoleActs,
  type TeamRolePlaceKind,
  type TeamRoleSystemKey,
  type GrantScope,
} from "@synap-core/types/grants";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { grantRoles } from "../schema/grant-roles.js";
import { projectMembers } from "../schema/project-members.js";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { membershipHolderIds } from "./owner-person.js";
import {
  personGrantBuiltFor,
  runWithPersonGrant,
  type PersonGrant,
} from "./request-write-context.js";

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
 * one a person made or a template shipped, else null (a system row, or a
 * pointer the seat no longer honours: see the head). A system row narrows no
 * read: its permissions are its member role's, which the role checks enforce.
 */
function customPermissionsOf(
  seat: PlacedSeat,
  rolesById: ReadonlyMap<string, RoleRow>
): string[] | null {
  if (!seat.teamRoleId) return null;
  const row = rolesById.get(seat.teamRoleId);
  const base = row?.base as MemberRole | null | undefined;
  if (!row || !row.forPeople || row.systemKey || !base) return null;
  if (seatRoleOfBase(base, seat.kind) !== seat.role) return null;
  return row.permissions;
}

/**
 * The grant a person READS under, from the team roles they hold (design: pod
 * document 0c7c93e2, step 3), or null when it narrows nothing:
 *  - every role they hold is a system row (no seat points to a role a person
 *    made): no behaviour change for a pod without team roles;
 *  - they own the pod: an owner is never limited, so never locked out.
 *
 * One scope per place a role is held at, the nearest seat winning:
 *  - a space seat → its role's permissions in that space;
 *  - the pod seat → its role's permissions at the pod place (rows in no space)
 *    and in every space where the person holds no seat of their own;
 *  - a project seat → its role's permissions in that project.
 * A system row reads `*` at its place (the floor decides there, as before).
 * Scopes are OR'd (`keyGrantReadClause`), so a project role reaches what is
 * in its project beside what the space role reads; a project role that NARROWS
 * inside a wider space role is a later step (plan step 8).
 *
 * Read once at a request's entry door; a read that fails THROWS.
 */
export async function personGrantOf(
  database: Database,
  personId: string
): Promise<PersonGrant | null> {
  const holders = membershipHolderIds(personId);
  // The common case first: no seat points to any role at all.
  const pointed = await Promise.all([
    database
      .select({ id: workspaceMembers.teamRoleId })
      .from(workspaceMembers)
      .where(
        and(
          inArray(workspaceMembers.userId, holders),
          isNotNull(workspaceMembers.teamRoleId)
        )
      )
      .limit(1),
    database
      .select({ id: projectMembers.teamRoleId })
      .from(projectMembers)
      .where(
        and(
          inArray(projectMembers.userId, holders),
          isNotNull(projectMembers.teamRoleId)
        )
      )
      .limit(1),
    database
      .select({ id: podMembers.teamRoleId })
      .from(podMembers)
      .where(
        and(
          inArray(podMembers.userId, holders),
          isNull(podMembers.removedAt),
          isNotNull(podMembers.teamRoleId)
        )
      )
      .limit(1),
  ]);
  if (pointed.every((rows: unknown[]) => rows.length === 0)) return null;

  const [spaceRows, projectRows, podRows] = await Promise.all([
    database
      .select({
        placeId: workspaceMembers.workspaceId,
        role: workspaceMembers.role,
        teamRoleId: workspaceMembers.teamRoleId,
      })
      .from(workspaceMembers)
      .where(inArray(workspaceMembers.userId, holders)),
    database
      .select({
        placeId: projectMembers.projectId,
        role: projectMembers.role,
        teamRoleId: projectMembers.teamRoleId,
      })
      .from(projectMembers)
      .where(inArray(projectMembers.userId, holders)),
    database
      .select({ role: podMembers.podRole, teamRoleId: podMembers.teamRoleId })
      .from(podMembers)
      .where(
        and(inArray(podMembers.userId, holders), isNull(podMembers.removedAt))
      )
      .limit(1),
  ]);
  const podSeat: PlacedSeat | null = podRows[0]
    ? { kind: "pod", placeId: null, ...podRows[0] }
    : null;
  // An owner is never limited (the Owner row has nothing to narrow).
  if (podSeat?.role === "owner") return null;
  const spaceSeats: PlacedSeat[] = spaceRows.map(
    (r: Omit<PlacedSeat, "kind">) => ({ kind: "space", ...r })
  );
  const projectSeats: PlacedSeat[] = projectRows.map(
    (r: Omit<PlacedSeat, "kind">) => ({ kind: "project", ...r })
  );
  const seats = [...spaceSeats, ...projectSeats, ...(podSeat ? [podSeat] : [])];

  const roleIds = [
    ...new Set(
      seats.map((s) => s.teamRoleId).filter((id): id is string => !!id)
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
  const permissionsAt = new Map(
    seats.map((s) => [s, customPermissionsOf(s, rolesById)] as const)
  );
  if ([...permissionsAt.values()].every((p) => p === null)) return null;
  const readsWith = (s: PlacedSeat | null): readonly string[] =>
    (s && permissionsAt.get(s)) ?? ["*"];

  const podPermissions = readsWith(podSeat);
  const seated = new Set(spaceSeats.map((s) => s.placeId!));
  const unseated: string[] = (
    await database.select({ id: workspaces.id }).from(workspaces)
  )
    .map((r: { id: string }) => r.id)
    .filter((id: string) => !seated.has(id));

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
    { permissions: podPermissions, workspaceIds: [NO_SPACE_ID] },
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
  };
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
  fn: () => T | Promise<T>
): Promise<T> {
  if (!personId || personGrantBuiltFor() === personId) return fn();
  const personGrant = await personGrantOf(database, personId);
  return runWithPersonGrant(personId, personGrant, fn);
}
