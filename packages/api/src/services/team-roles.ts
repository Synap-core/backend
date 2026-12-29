/**
 * THE checks for making, changing and GIVING a team role (0597; founder, 29
 * Dec 2026; design: pod document 0c7c93e2). The writes themselves go through
 * the one write door, `GrantRoleRepository`.
 *
 *  - Only a PERSON makes, changes or gives one: an agent key never does (a
 *    role a person later gives must say what a person last saw it say).
 *  - Making and changing one: the pod's owners and admins (`assertPodAdmin`;
 *    founder default, changeable later).
 *  - Giving one on a seat: whoever manages that place. A space: its owners
 *    and admins, never on someone above them, never the last owner
 *    (`assertMayManageMember`, the guard of `updateMemberRole`). A project:
 *    its owner, or an owner or admin of its space (`assertAnchorAdmin`). The
 *    pod: a pod admin. Pod admins themselves are made in the pod-admin space,
 *    by the pod's owner: no team role is given there.
 *  - NOBODY makes or gives a role wider than their own at that place: every
 *    permission within theirs (`permissionWithin`), every answer no looser
 *    than theirs (`answerWithin`), its base not above their seat
 *    (`podAdminRoleOutranks`). An owner is never limited.
 */
import {
  db,
  eq,
  GrantRoleRepository,
  isPodAdminSpace,
  podRoleOf,
  systemTeamRole,
  teamRoleOf,
  TeamRoleRefusal,
  type TeamRolePlace,
  type TeamRoleSeat,
} from "@synap/database";
import {
  projects,
  users,
  workspaces,
  type GrantRoleRecord,
} from "@synap/database/schema";
import {
  ANSWERED_ROLE_ACTS,
  answerWithin,
  permissionWithin,
  roleAnswer,
  seatRoleOfBase,
  type MemberRole,
  type TeamRoleActs,
} from "@synap-core/types/grants";
import { TRPCError } from "@trpc/server";
import { assertPodAdmin } from "../trpc.js";
import {
  assertMayManageMember,
  podAdminRoleOutranks,
} from "../utils/workspace-role.js";
import { assertAnchorAdmin } from "./sharing/anchor-admin.js";
import { auditLog } from "../utils/audit-log.js";

/** Where a role is given, as the doors name it. */
export type TeamRoleGivenAt =
  | { kind: "pod" }
  | { kind: "space"; workspaceId: string }
  | {
      kind: "project";
      projectId: string;
      /**
       * The project's space, which the checks read the actor's seat at when
       * they hold none on the project itself (project, else space, else pod).
       */
      workspaceId?: string | null;
    };

/** A refusal of the write door, in the words of tRPC. */
export function asTrpcError(err: unknown): unknown {
  return err instanceof TeamRoleRefusal
    ? new TRPCError({ code: err.code, message: err.message })
    : err;
}

/** Only a person makes, changes or gives a role. */
export function assertPersonActs(ctx: { agentUserId?: string | null }): void {
  if (ctx.agentUserId)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only a person can create, change or give a role.",
    });
}

/** What the actor may do at a place: their own role there. */
interface Own {
  owner: boolean;
  seatRole: string | null;
  permissions: string[];
  role: { base: MemberRole; acts: TeamRoleActs; systemKey: string | null };
}

async function ownAt(
  actorId: string,
  place: TeamRolePlace,
  atPod: boolean
): Promise<Own | null> {
  // At the pod, owner and admin are read from THE reader (the pod-admin
  // space); `pod_members` is its shadow.
  const podRole = atPod ? await podRoleOf(actorId, db) : null;
  if (podRole === "owner")
    return {
      owner: true,
      seatRole: "owner",
      permissions: ["*"],
      role: { base: "owner", acts: {}, systemKey: "owner" },
    };
  const held = await teamRoleOf(db, actorId, place);
  if (podRole === "admin" && held?.seatRole !== "admin") {
    const admin = await systemTeamRole(db, "admin");
    return {
      owner: false,
      seatRole: "admin",
      permissions: admin.permissions.length > 0 ? admin.permissions : ["*"],
      role: admin,
    };
  }
  if (!held) return null;
  return {
    owner: held.seatRole === "owner",
    seatRole: held.seatRole,
    permissions: held.role.permissions,
    role: held.role,
  };
}

/** `data.reasonCode` of the refusal of a role wider than the giver's own. */
export const ROLE_WIDER_THAN_GIVER = "ROLE_WIDER_THAN_GIVER";

/** The part of a role the width check reads. */
export interface RoleWidth {
  permissions: readonly string[];
  base: MemberRole;
  acts: TeamRoleActs;
  systemKey?: string | null;
}

/**
 * Refuse a role wider than the actor's own at the place: a permission theirs
 * does not cover, an answer looser than theirs, or a base above their seat.
 * An owner is never limited.
 */
export async function assertNotWider(
  actorId: string,
  at: TeamRoleGivenAt,
  role: RoleWidth
): Promise<void> {
  const place = placeOf(at);
  const own = await ownAt(actorId, place, at.kind === "pod");
  if (own?.owner) return;
  const refuse = (why: string): never => {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `You cannot make or give a role wider than your own: ${why}`,
      // The machine code a client matches on (tRPC carries it as
      // `data.reasonCode`, as the step-up refusal's does), never the words.
      cause: { reasonCode: ROLE_WIDER_THAN_GIVER },
    });
  };
  if (!own) refuse("you hold no role here.");
  const wider = role.permissions.filter(
    (p) => !permissionWithin(p, own!.permissions)
  );
  if (wider.length > 0)
    refuse(`your role does not allow ${wider.slice(0, 3).join(", ")}.`);
  for (const act of ANSWERED_ROLE_ACTS)
    if (!answerWithin(roleAnswer(role, act), roleAnswer(own!.role, act)))
      refuse(`it answers "${act}" more loosely than your role does.`);
  if (podAdminRoleOutranks(role.base, own!.seatRole))
    refuse("it sits above your own seat.");
}

function placeOf(at: TeamRoleGivenAt): TeamRolePlace {
  return at.kind === "space"
    ? { workspaceId: at.workspaceId }
    : at.kind === "project"
      ? {
          projectId: at.projectId,
          ...(at.workspaceId ? { workspaceId: at.workspaceId } : {}),
        }
      : {};
}

/**
 * Give a team role to a person on the seat they hold at a place: the checks
 * above, then the write door. A system row is given as the seat's member role
 * with no pointer. Throws FORBIDDEN / BAD_REQUEST / NOT_FOUND.
 */
export async function giveTeamRole(args: {
  actorId: string;
  agentUserId?: string | null;
  role: GrantRoleRecord;
  userId: string;
  at: TeamRoleGivenAt;
}): Promise<{ seatRole: string }> {
  const { actorId, role, userId, at } = args;
  assertPersonActs(args);
  if (!role.forPeople || !role.base)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This role is for keys and agents. Choose a role for people.",
    });
  const base = role.base as MemberRole;
  // A role is given to a person. An agent holds no seat: it acts through its
  // person's, within its key's grant.
  const [target] = await db
    .select({ userType: users.userType })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!target) throw new TRPCError({ code: "NOT_FOUND" });
  if (target.userType === "agent")
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "An AI holds no seat: it acts through its person's role. Give the role to the person.",
    });
  let seat: TeamRoleSeat;
  // Where the role lands, for the width check: a project's actor is read at
  // the project, else in its space (never their pod seat by default).
  let wherePlaced: TeamRoleGivenAt = at;
  if (at.kind === "space") {
    const [space] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, at.workspaceId))
      .limit(1);
    if (!space) throw new TRPCError({ code: "NOT_FOUND" });
    if (await isPodAdminSpace(at.workspaceId, db))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "A role in the pod-admin space makes a pod admin: only the pod's owner does that, in Members.",
      });
    await assertMayManageMember({
      actorId,
      workspaceId: at.workspaceId,
      targetUserId: userId,
      newRole: seatRoleOfBase(base, "space"),
    });
    seat = { kind: "space", workspaceId: at.workspaceId, userId };
  } else if (at.kind === "project") {
    const [project] = await db
      .select({ workspaceId: projects.workspaceId, userId: projects.userId })
      .from(projects)
      .where(eq(projects.id, at.projectId))
      .limit(1);
    if (!project) throw new TRPCError({ code: "NOT_FOUND" });
    await assertAnchorAdmin(db, actorId, project);
    wherePlaced = { ...at, workspaceId: project.workspaceId };
    seat = { kind: "project", projectId: at.projectId, userId };
  } else {
    await assertPodAdmin(actorId);
    seat = { kind: "pod", userId };
  }
  await assertNotWider(actorId, wherePlaced, {
    permissions: role.permissions,
    base,
    acts: role.acts ?? {},
    systemKey: role.systemKey,
  });
  let given: { seatRole: string } | null;
  try {
    given = await new GrantRoleRepository(db).assignToSeat(seat, role);
  } catch (err) {
    throw asTrpcError(err);
  }
  if (!given)
    throw new TRPCError({
      code: "NOT_FOUND",
      message:
        "This person has no seat here. Add them first, then give them a role.",
    });
  // A seat in a space or a project: the same fact as a change of its role.
  // (A pod seat has no catalogued fact yet.)
  if (at.kind !== "pod")
    auditLog({
      subjectType: at.kind === "space" ? "workspaceMembers" : "projectMembers",
      action: "updateRole",
      phase: "completed",
      subjectId: role.id,
      userId: actorId,
      workspaceId: at.kind === "space" ? at.workspaceId : undefined,
      data: {
        targetUserId: userId,
        newRole: given.seatRole,
        teamRoleId: role.systemKey ? null : role.id,
        ...(at.kind === "space"
          ? { workspaceId: at.workspaceId }
          : { projectId: at.projectId }),
      },
    });
  return given;
}
