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
  permits,
  roleAnswer,
  seatRoleOfBase,
  systemKeyOfSeatRole,
  type MemberRole,
  type RoleAct,
  type RoleAnswer,
  type TeamRoleActs,
  type TeamRolePlaceKind,
  type TeamRoleSystemKey,
  type GrantRequest,
} from "@synap-core/types/grants";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { grantRoles } from "../schema/grant-roles.js";
import { entities } from "../schema/entities.js";
import { profiles } from "../schema/profiles.js";
import { relations } from "../schema/relations.js";
import { projects } from "../schema/projects.js";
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

/**
 * Does the person hold a role a person made or a template shipped on any
 * seat (pod, space or project)? ONE read, so a person whose seats all hold
 * system rows is asked nothing more (`teamRoleWriteRefusal`). Whether such a
 * pointer is honoured is `teamRoleOf`'s to say: this only spares the reads.
 */
export async function holdsCustomTeamRole(
  database: Database,
  personId: string
): Promise<boolean> {
  const holders = membershipHolderIds(personId);
  const [row] = await database
    .select({ id: grantRoles.id })
    .from(grantRoles)
    .where(
      and(
        eq(grantRoles.forPeople, true),
        isNull(grantRoles.systemKey),
        sql`(exists (select 1 from ${workspaceMembers} where ${workspaceMembers.teamRoleId} = ${grantRoles.id} and ${workspaceMembers.userId} in ${holders})
          or exists (select 1 from ${projectMembers} where ${projectMembers.teamRoleId} = ${grantRoles.id} and ${projectMembers.userId} in ${holders})
          or exists (select 1 from ${podMembers} where ${podMembers.teamRoleId} = ${grantRoles.id} and ${podMembers.userId} in ${holders} and ${podMembers.removedAt} is null))`
      )
    )
    .limit(1);
  return !!row;
}

/** Does a role name this resource: `*`, or any permission on its subject? */
export function namesSubject(
  permissions: readonly string[],
  subject: string
): boolean {
  return permissions.some((p) => p === "*" || p.split(".")[0] === subject);
}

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
 * space, else the pod; the nearest seat the person holds there answers
 * (`teamRoleOf`). Only a role a person made or a template shipped is asked: a
 * system row answers as the seat's member role always has.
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
  }
): Promise<TeamRoleWriteRefusal | null> {
  if (!(await holdsCustomTeamRole(database, args.personId))) return null;
  const requests =
    typeof args.requests === "function" ? await args.requests() : args.requests;
  for (const req of requests) {
    const space =
      req.workspaceId === undefined ? {} : { workspaceId: req.workspaceId };
    const places: TeamRolePlace[] = req.projectIds?.length
      ? req.projectIds.map((projectId) => ({ ...space, projectId }))
      : [space];
    for (const place of places) {
      const held = await teamRoleOf(database, args.personId, place);
      if (!held || held.role.systemKey !== null || held.role.id === null)
        continue;
      // A resource the role does not name follows its base.
      if (!namesSubject(held.role.permissions, req.subject)) continue;
      const scope = { permissions: held.role.permissions };
      const actions = args.actions?.length ? args.actions : [req.action];
      if (actions.some((action) => permits(scope, { ...req, action })))
        continue;
      return {
        role: held.role.name,
        key: [req.subject, req.qualifier, req.action].filter(Boolean).join("."),
      };
    }
  }
  return null;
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
    .select({ slug: profiles.slug, type: entities.type })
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
        eq(relations.sourceEntityId, entityId)
      )
    );
  const projectIds = [
    ...new Set(filed.map((f) => f.id).filter((id): id is string => !!id)),
  ];
  return {
    ...request,
    qualifier: row.slug ?? row.type ?? request.qualifier,
    projectIds: projectIds.length ? projectIds : null,
  };
}
