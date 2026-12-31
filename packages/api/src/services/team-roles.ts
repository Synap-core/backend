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
 *    permission within theirs, on what a role does EFFECTIVELY (a resource it
 *    does not name follows its base: `effectiveOn`), every answer no looser
 *    than theirs (`answerWithin`), every field hidden from them hidden by it
 *    too, its base not above their seat (`podAdminRoleOutranks`). A member
 *    role given by itself (Admin, Editor, Viewer) is measured as its default
 *    row (`assertMayGiveSeatRole`), one's own seat like any other. An owner
 *    (of the pod, or of the space) is never limited.
 *  - An edit that makes a role WIDER changes every seat that holds it, so it
 *    asks the same at every place the role is held (`assertMayWidenHeld`).
 */
import {
  db,
  eq,
  getWorkspaceMembership,
  GrantRoleRepository,
  isNull,
  namesSubject,
  isPodAdminSpace,
  podRoleOf,
  rolesOfSeats,
  systemTeamRole,
  teamRoleOf,
  TeamRoleRefusal,
  type TeamRolePlace,
  type TeamRoleSeat,
  type TeamRoleView,
} from "@synap/database";
import {
  grantRoles,
  podMembers,
  projectMembers,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type GrantRoleRecord,
} from "@synap/database/schema";
import {
  ANSWERED_ROLE_ACTS,
  answerWithin,
  GRANT_ACTIONS,
  GRANT_GATE_ACTIONS,
  GRANT_SUBJECT_CATALOG,
  GRANT_SUBJECTS_NOT_OFFERED,
  MEMBER_ROLES,
  memberRolePermissions,
  permissionWithin,
  roleAnswer,
  seatRoleOfBase,
  systemKeyOfSeatRole,
  type MemberRole,
  type TeamRoleActs,
} from "@synap-core/types/grants";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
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
  role: Pick<TeamRoleView, "id" | "base" | "acts" | "systemKey">;
}

const OWNER: Own = {
  owner: true,
  seatRole: "owner",
  permissions: ["*"],
  role: { id: null, base: "owner", acts: {}, systemKey: "owner" },
};

async function ownAt(
  actorId: string,
  at: TeamRoleGivenAt
): Promise<Own | null> {
  const place = placeOf(at);
  // Owner and admin of the pod are read from THE reader (the pod-admin
  // space); `pod_members` is its shadow. An owner, of the pod or of the
  // space, is never limited, whatever a nearer seat says.
  const podRole = await podRoleOf(actorId, db);
  if (podRole === "owner") return OWNER;
  if (
    place.workspaceId &&
    (await getWorkspaceMembership(db, place.workspaceId, actorId))?.role ===
      "owner"
  )
    return OWNER;
  const held = await teamRoleOf(db, actorId, place);
  if (at.kind === "pod" && podRole === "admin" && held?.seatRole !== "admin") {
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
  /** The fields it hides (`kind.field`): fewer is wider. */
  cannotSee: readonly string[];
}

/** A stored role for people, as the width check reads it. */
export function widthOf(role: GrantRoleRecord): RoleWidth {
  return {
    permissions: role.permissions,
    base: role.base as MemberRole,
    acts: role.acts ?? {},
    systemKey: role.systemKey,
    cannotSee: role.cannotSee ?? [],
  };
}

/** The fields a role's row hides; a role with no row hides none. */
async function hiddenByRole(roleId: string | null): Promise<string[]> {
  if (!roleId) return [];
  const [row] = await db
    .select({ cannotSee: grantRoles.cannotSee })
    .from(grantRoles)
    .where(eq(grantRoles.id, roleId))
    .limit(1);
  return row?.cannotSee ?? [];
}

/** The fields hidden from a person by the role they hold at a place. */
export async function hiddenFromGiver(
  actorId: string,
  at: TeamRoleGivenAt
): Promise<string[]> {
  const own = await ownAt(actorId, at);
  return !own || own.owner ? [] : hiddenByRole(own.role.id);
}

type Permitting = Pick<RoleWidth, "permissions" | "base">;

/** The resources a role may answer for: the catalog's, and any a role or its base names. */
function resourcesOf(...roles: Permitting[]): string[] {
  return [
    ...new Set([
      ...GRANT_SUBJECT_CATALOG.map((s) => s.subject),
      ...Object.keys(GRANT_SUBJECTS_NOT_OFFERED),
      ...roles
        .flatMap((r) => [...r.permissions, ...memberRolePermissions(r.base)])
        .map((p) => p.split(".")[0]!),
    ]),
  ].filter((s) => s !== "*");
}

/** Every act on a resource but reading it. */
const writesOn = (resource: string): string[] =>
  [...GRANT_ACTIONS.filter((a) => a !== "read"), ...GRANT_GATE_ACTIONS].map(
    (a) => `${resource}.${a}`
  );

/**
 * What a role EFFECTIVELY permits on a resource, as the checks answer it: what
 * it says, when it names the resource; else, for a WRITE, what its base allows
 * (`teamRoleWriteRefusal`). A read never follows the base: a role reads only
 * what it names (`personGrantOf`).
 */
function effectiveOn(role: Permitting, resource: string): string[] {
  if (role.permissions.includes("*")) return ["*"];
  if (namesSubject(role.permissions, resource))
    return role.permissions.filter((p) => p.split(".")[0] === resource);
  const base = memberRolePermissions(role.base);
  return base.includes("*")
    ? writesOn(resource)
    : base.filter((p) => p.split(".")[0] === resource && !p.endsWith(".read"));
}

/** What `role` permits, effectively, that `within` does not. */
function permitsBeyond(role: Permitting, within: Permitting): string[] {
  if (within.permissions.includes("*")) return [];
  if (role.permissions.includes("*")) return ["*"];
  return resourcesOf(role, within).flatMap((resource) => {
    const outer = effectiveOn(within, resource);
    return effectiveOn(role, resource).filter(
      (p) => !permissionWithin(p, outer)
    );
  });
}

/** Why a role is wider than what the person holds, or null when it is not. */
async function widerThan(
  own: Own | null,
  role: RoleWidth
): Promise<string | null> {
  if (!own) return "you hold no role here.";
  if (own.owner) return null;
  const wider = permitsBeyond(role, {
    permissions: own.permissions,
    base: own.role.base,
  });
  if (wider.length > 0) {
    // Not named by the role: it comes from its base, so say how to narrow it.
    const fromBase = wider.some(
      (p) => p !== "*" && !namesSubject(role.permissions, p.split(".")[0]!)
    );
    return `your role does not allow ${wider.slice(0, 3).join(", ")}.${
      fromBase
        ? " What a role does not name follows its base: name it in the role to limit it."
        : ""
    }`;
  }
  for (const act of ANSWERED_ROLE_ACTS)
    if (!answerWithin(roleAnswer(role, act), roleAnswer(own.role, act)))
      return `it answers "${act}" more loosely than your role does.`;
  const hides = new Set(role.cannotSee);
  const shown = (await hiddenByRole(own.role.id)).filter((f) => !hides.has(f));
  if (shown.length > 0)
    return `it shows ${shown.slice(0, 3).join(", ")}, which your role hides.`;
  if (podAdminRoleOutranks(role.base, own.seatRole))
    return "it sits above your own seat.";
  return null;
}

function refuseWider(why: string): never {
  throw new TRPCError({
    code: "FORBIDDEN",
    message: `You cannot make or give a role wider than your own: ${why}`,
    // The machine code a client matches on (tRPC carries it as
    // `data.reasonCode`, as the step-up refusal's does), never the words.
    cause: { reasonCode: ROLE_WIDER_THAN_GIVER },
  });
}

/**
 * Refuse a role wider than the actor's own at the place: a permission theirs
 * does not cover, an answer looser than theirs, a field theirs hides that it
 * shows, or a base above their seat. An owner is never limited.
 */
export async function assertNotWider(
  actorId: string,
  at: TeamRoleGivenAt,
  role: RoleWidth
): Promise<void> {
  const why = await widerThan(await ownAt(actorId, at), role);
  if (why) refuseWider(why);
}

/** The default row a member role gives at a place, as the width check reads it. */
async function widthOfSeatRole(
  seatRole: string,
  at: TeamRoleGivenAt
): Promise<RoleWidth> {
  const row = await systemTeamRole(db, systemKeyOfSeatRole(seatRole, at.kind));
  return { ...row, cannotSee: await hiddenByRole(row.id) };
}

/**
 * The same check for a door that gives a MEMBER role by itself (add a member,
 * change a member's role, a project seat): what it gives is that role's
 * default row. The actor's own seat is no exception.
 */
export async function assertMayGiveSeatRole(
  actorId: string,
  at: TeamRoleGivenAt,
  seatRole: string
): Promise<void> {
  await assertNotWider(actorId, at, await widthOfSeatRole(seatRole, at));
}

/**
 * May the person give this seat on the project: they administer it
 * (`assertAnchorAdmin`), and hold at least the role given. THE check of a
 * project seat, when it is asked for and again when the request is approved.
 * A guest sees only what is shared with the project: the share doors' rule,
 * not a role's.
 */
export async function assertMayGiveProjectSeat(
  actorId: string,
  projectId: string,
  seatRole: string
): Promise<void> {
  const [project] = await db
    .select({ workspaceId: projects.workspaceId, userId: projects.userId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This project no longer exists.",
    });
  await assertAnchorAdmin(db, actorId, project);
  if (seatRole === "guest") return;
  await assertMayGiveSeatRole(
    actorId,
    { kind: "project", projectId, workspaceId: project.workspaceId },
    seatRole
  );
}

/**
 * May `giverId` still give this at the place, for a door that acts later or
 * for somebody else (an invite accepted, an account seated on a key owner's
 * behalf)? `null`: they hold no role there any more.
 */
export async function stillWithin(
  giverId: string,
  at: TeamRoleGivenAt,
  role: RoleWidth | { seatRole: string }
): Promise<boolean | null> {
  const own = await ownAt(giverId, at);
  if (!own) return null;
  const width =
    "seatRole" in role ? await widthOfSeatRole(role.seatRole, at) : role;
  return (await widerThan(own, width)) === null;
}

/** Does `after` let its holders do or see anything `before` did not? */
function widens(before: RoleWidth, after: RoleWidth): boolean {
  if (permitsBeyond(after, before).length > 0) return true;
  if (
    ANSWERED_ROLE_ACTS.some(
      (act) => !answerWithin(roleAnswer(after, act), roleAnswer(before, act))
    )
  )
    return true;
  const hides = new Set(after.cannotSee);
  if (before.cannotSee.some((f) => !hides.has(f))) return true;
  // Highest first: a lower index is a higher base.
  return MEMBER_ROLES.indexOf(after.base) < MEMBER_ROLES.indexOf(before.base);
}

/** Every place a role is held, a default row's included. */
async function placesHolding(roleId: string): Promise<TeamRoleGivenAt[]> {
  const [onSpaces, onProjects, onPod] = await Promise.all([
    db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        role: workspaceMembers.role,
        teamRoleId: workspaceMembers.teamRoleId,
      })
      .from(workspaceMembers),
    db
      .select({
        projectId: projectMembers.projectId,
        workspaceId: projects.workspaceId,
        role: projectMembers.role,
        teamRoleId: projectMembers.teamRoleId,
      })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId)),
    db
      .select({ role: podMembers.podRole, teamRoleId: podMembers.teamRoleId })
      .from(podMembers)
      .where(isNull(podMembers.removedAt)),
  ]);
  const seats: Array<{
    at: TeamRoleGivenAt;
    role: string;
    teamRoleId: string | null;
  }> = [
    ...onSpaces.map(({ workspaceId, ...seat }) => ({
      at: { kind: "space" as const, workspaceId },
      ...seat,
    })),
    ...onProjects.map(({ projectId, workspaceId, ...seat }) => ({
      at: { kind: "project" as const, projectId, workspaceId },
      ...seat,
    })),
    ...onPod.map((seat) => ({ at: { kind: "pod" as const }, ...seat })),
  ];
  // The role each seat HOLDS, as every check reads it (`rolesOfSeats`), and a
  // seat that only points at it: a change of base rewrites that one too.
  const held = await rolesOfSeats(
    db,
    seats.map(({ at, role, teamRoleId }) => ({
      kind: at.kind,
      role,
      teamRoleId,
    }))
  );
  const places = new Map<string, TeamRoleGivenAt>();
  seats.forEach(({ at, teamRoleId }, i) => {
    if (held[i]!.role.id === roleId || teamRoleId === roleId)
      places.set(JSON.stringify(at), at);
  });
  return [...places.values()];
}

/** Does the person manage the place, as the doors that give a role there ask? */
async function manages(actorId: string, at: TeamRoleGivenAt): Promise<boolean> {
  if (at.kind === "pod") return (await podRoleOf(actorId, db)) !== null;
  if (at.kind === "space")
    return isSpaceManageRole(
      (await getWorkspaceMembership(db, at.workspaceId, actorId))?.role
    );
  const [project] = await db
    .select({ workspaceId: projects.workspaceId, userId: projects.userId })
    .from(projects)
    .where(eq(projects.id, at.projectId))
    .limit(1);
  if (!project) return false;
  try {
    await assertAnchorAdmin(db, actorId, project);
    return true;
  } catch (err) {
    // Its one refusal; a failed read is not a "no".
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/** `data.reasonCode`: the role is held where the editor does not manage. */
export const ROLE_HELD_ELSEWHERE = "ROLE_HELD_ELSEWHERE";

/**
 * An edit of a role changes every seat that holds it. One that makes the role
 * WIDER is therefore a gift at each of those places: the editor must manage
 * the place, hold there at least what the role becomes, and not hold the role
 * itself there (nobody raises their own seat). An edit that only narrows, or a
 * role nobody holds, asks nothing here. The pod's owner is never limited.
 */
export async function assertMayWidenHeld(
  actorId: string,
  current: GrantRoleRecord,
  after: RoleWidth
): Promise<void> {
  if (!widens(widthOf(current), after)) return;
  if ((await podRoleOf(actorId, db)) === "owner") return;
  for (const at of await placesHolding(current.id)) {
    if (!(await manages(actorId, at)))
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "People hold this role in a place you do not manage, so you cannot make it wider. Ask the pod's owner, or make a new role.",
        cause: { reasonCode: ROLE_HELD_ELSEWHERE },
      });
    const own = await ownAt(actorId, at);
    const why =
      own && !own.owner && own.role.id === current.id
        ? "it is the role you hold."
        : await widerThan(own, after);
    if (why) refuseWider(why);
  }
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
  await assertNotWider(actorId, wherePlaced, widthOf(role));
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
