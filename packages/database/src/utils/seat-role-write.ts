/**
 * THE write of a seat's role (team roles, 0597): a seat's `role` (or a pod
 * seat's `pod_role`) and its `team_role_id` are written together, always, so
 * the role every existing check reads and the team role the seat points to
 * never disagree.
 *
 * EVERY SEAT WRITTEN HERE SAYS ITS ROLE WAS CHOSEN: with no role named, it
 * points to the default row of its `role`. A viewer's seat that points to none
 * is one nobody chose (`isUnchosenViewer`, `team-roles.ts`), so a new seat never
 * leaves it out; the one an open invite from before makes stays unchosen. Three point to none all the same, and read the same chosen or
 * not: a space's owner and admin (a pod admin's seat is COPIED into a space in
 * that shape), a project's guest, and the pod's own seats.
 *
 *  - `teamRoleId` a role's id: the seat points there. Only the team role door
 *    gives one (`GrantRoleRepository`).
 *  - `teamRoleId` null: a member role was given; the seat points to its row.
 *  - `teamRoleId` left out (an invite that raises a role, an ownership
 *    hand-over, the pod role's mirror): the seat keeps what it points to while
 *    its role is unchanged, and points to the row of its new role otherwise.
 *
 * Every `.set()` of a seat table that names `role` / `podRole`, and every
 * upsert of one, goes through these two; the tripwire
 * `packages/api/src/__tripwires__/seat-role-one-writer.test.ts` fails on any
 * other. Every INSERT of a seat takes its role from `newSpaceSeat` /
 * `newProjectSeat`; the same tripwire fails on one that does not.
 */
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { grantRoles } from "../schema/grant-roles.js";
import { projectMembers } from "../schema/project-members.js";
import { invites, podMembers, workspaceMembers } from "../schema/workspaces.js";

type SeatPointer = string | null | SQL;

/** The id of a default row, read where the seat is written. */
const rowOf = (key: string): SQL =>
  sql`(SELECT ${grantRoles.id} FROM ${grantRoles} WHERE ${grantRoles.systemKey} = ${key})`;

/** The default row a role given on a seat points to; null for the three above. */
function chosenRow(kind: "space" | "project", role: string): SQL | null {
  const chosen =
    kind === "space"
      ? role === "editor" || role === "viewer"
      : role === "owner" || role === "editor" || role === "viewer";
  if (!chosen) return null;
  return rowOf(role);
}

/** A NEW seat in a space: its role, and the row that says it was chosen. */
export function newSpaceSeat<R extends string>(
  role: R
): { role: R; teamRoleId: SQL | null } {
  return { role, teamRoleId: chosenRow("space", role) };
}

/**
 * A NEW seat on a project (see {@link newSpaceSeat}). `member` is what somebody
 * added with no role chosen gets: a viewer's seat that holds the Member row.
 */
export function newProjectSeat<R extends string>(
  role: R
): { role: Exclude<R, "member"> | "viewer"; teamRoleId: SQL | null } {
  if (role === "member") return { role: "viewer", teamRoleId: rowOf("member") };
  return {
    role: role as Exclude<R, "member">,
    teamRoleId: chosenRow("project", role),
  };
}

function pointer(
  roleColumn: AnyPgColumn,
  teamRoleColumn: AnyPgColumn,
  role: string,
  teamRoleId: string | null | undefined,
  row: SQL | null
): SeatPointer {
  if (teamRoleId !== undefined) return teamRoleId ?? row;
  return sql`CASE WHEN ${roleColumn} = ${role} THEN ${teamRoleColumn} ELSE ${row} END`;
}

/** The `.set()` of a space or project seat's role (see the head). */
export function seatRoleWrite(
  table: typeof workspaceMembers | typeof projectMembers,
  role: string,
  teamRoleId?: string | null
): { role: string; teamRoleId: SeatPointer } {
  return {
    role,
    teamRoleId: pointer(
      table.role,
      table.teamRoleId,
      role,
      teamRoleId,
      chosenRow(table === projectMembers ? "project" : "space", role)
    ),
  };
}

/**
 * Write the Member role on every viewer's seat, in a space or on a project,
 * and every invite to a space or the pod, whose role nobody chose: what the
 * line `UNCHOSEN_VIEWERS` asks for when it says `members`. Again: writes nothing.
 */
export async function writeMemberWhereNobodyChose(
  database: any
): Promise<void> {
  const teamRoleId = rowOf("member");
  for (const table of [workspaceMembers, projectMembers] as const)
    await database
      .update(table)
      .set({ teamRoleId })
      .where(and(eq(table.role, "viewer"), isNull(table.teamRoleId)));
  await database
    .update(invites)
    .set({ teamRoleId })
    .where(
      and(
        eq(invites.role, "viewer"),
        isNull(invites.teamRoleId),
        inArray(invites.type, ["workspace", "pod"])
      )
    );
}

/** The `.set()` of a pod seat's role (see the head). */
export function podSeatRoleWrite(
  podRole: string,
  teamRoleId?: string | null
): { podRole: string; teamRoleId: SeatPointer } {
  return {
    podRole,
    teamRoleId: pointer(
      podMembers.podRole,
      podMembers.teamRoleId,
      podRole,
      teamRoleId,
      null
    ),
  };
}
