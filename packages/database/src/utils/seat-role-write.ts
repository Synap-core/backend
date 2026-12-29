/**
 * THE write of a seat's role (team roles, 0597): a seat's `role` (or a pod
 * seat's `pod_role`) and its `team_role_id` are written together, always, so
 * the role every existing check reads and the team role the seat points to
 * never disagree.
 *
 *  - `teamRoleId` given (a role id, or null): the seat points there. Only the
 *    team role door gives one (`GrantRoleRepository`).
 *  - `teamRoleId` left out (every other door: a change of member role, an
 *    invite that raises it, an ownership hand-over, the pod role's mirror):
 *    the seat keeps its team role while its role is unchanged, and points to
 *    none (the default row of its new role) once the role changes.
 *
 * Every `.set()` of a seat table that names `role` / `podRole`, and every
 * upsert of one, goes through these two; the tripwire
 * `packages/api/src/__tripwires__/seat-role-one-writer.test.ts` fails on any
 * other. An INSERT of a new seat needs neither: it points to no team role.
 */
import { sql, type SQL } from "drizzle-orm";
import { projectMembers } from "../schema/project-members.js";
import { podMembers, workspaceMembers } from "../schema/workspaces.js";

type SeatPointer = string | null | SQL;

function pointer(
  roleColumn: typeof workspaceMembers.role | typeof podMembers.podRole,
  teamRoleColumn:
    typeof workspaceMembers.teamRoleId | typeof podMembers.teamRoleId,
  role: string,
  teamRoleId: string | null | undefined
): SeatPointer {
  if (teamRoleId !== undefined) return teamRoleId;
  return sql`CASE WHEN ${roleColumn} = ${role} THEN ${teamRoleColumn} ELSE NULL END`;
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
      table.role as typeof workspaceMembers.role,
      table.teamRoleId as typeof workspaceMembers.teamRoleId,
      role,
      teamRoleId
    ),
  };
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
      teamRoleId
    ),
  };
}
