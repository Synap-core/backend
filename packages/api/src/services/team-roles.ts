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
 *    does not name is read in full and written as its base writes it:
 *    `effectivePermissionsOn`), every answer no looser
 *    than theirs (`answerWithin`), every field hidden from them hidden by it
 *    too, its base not above their seat (`podAdminRoleOutranks`). A member
 *    role given by itself (Admin, Editor, Viewer) is measured as its default
 *    row (`assertMayGiveSeatRole`), one's own seat like any other. An owner
 *    (of the pod, or of the space) is never limited.
 *  - An edit that makes a role WIDER changes every seat that holds it, so it
 *    asks the same at every place the role is held (`assertMayWidenHeld`). An
 *    open invite that names the role holds it where it seats the person.
 *  - Giving a role and editing it never cross: each LOCKS the role's row,
 *    reads it again and writes in one transaction (`GrantRoleRepository.lock`;
 *    a give shares the lock with other gives, an edit is alone). The checks
 *    take that transaction (`conn`).
 */
import {
  db,
  eq,
  getWorkspaceMembership,
  gt,
  GrantRoleRepository,
  isNull,
  isPodAdminSpace,
  podRoleOf,
  rolesOfSeats,
  systemTeamRole,
  teamRoleOf,
  TeamRoleRefusal,
  type TeamRolePlace,
  type TeamRoleSeat,
  type HeldTeamRole,
  type TeamRoleView,
  mayNarrow,
  renewPersonGrants,
  personGrantOf,
} from "@synap/database";
import {
  grantRoles,
  invites,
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
  namesSubject,
  permitsBeyond,
  roleAnswer,
  seatRoleOfBase,
  systemKeyOfSeatRole,
  teamRoleWidens,
  type MemberRole,
  type TeamRoleActs,
} from "@synap-core/types/grants";
import { isOwnershipInvite } from "@synap-core/types/console";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { TRPCError } from "@trpc/server";
import { assertPodAdmin } from "../trpc.js";
import {
  assertMayManageMember,
  podAdminRoleOutranks,
} from "../utils/workspace-role.js";
import { assertAnchorAdmin, isAnchorAdmin } from "./sharing/anchor-admin.js";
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

/** The pod's connection, or the transaction the check and the write share. */
export type RoleConn = Pick<typeof db, "select" | "query">;

/** What the actor may do at a place: their own role there. */
interface Own {
  owner: boolean;
  seatRole: string | null;
  permissions: string[];
  role: Pick<TeamRoleView, "id" | "base" | "acts" | "systemKey">;
  /** On a project: the role that limits them in its space, or at the pod. */
  beneath?: Own;
  /**
   * What a record kept in NO space reads and changes with, when their pod seat
   * chose no role and a role chosen on a space seat is narrower: the value the
   * reader uses (`PersonGrant.noSpacePermissions`).
   */
  noSpace?: readonly string[];
}

const OWNER: Own = {
  owner: true,
  seatRole: "owner",
  permissions: ["*"],
  role: { id: null, base: "owner", acts: {}, systemKey: "owner" },
};

const ownOf = (held: HeldTeamRole): Own => ({
  owner: held.seatRole === "owner",
  seatRole: held.seatRole,
  permissions: held.role.permissions,
  role: held.role,
});

async function administersProject(
  conn: RoleConn,
  actorId: string,
  at: Extract<TeamRoleGivenAt, { kind: "project" }>
): Promise<{ maker: boolean } | null> {
  const [project] = await conn
    .select({ workspaceId: projects.workspaceId, userId: projects.userId })
    .from(projects)
    .where(eq(projects.id, at.projectId))
    .limit(1);
  return project && (await isAnchorAdmin(conn, actorId, project))
    ? { maker: project.userId === actorId }
    : null;
}

async function ownAt(
  actorId: string,
  at: TeamRoleGivenAt,
  conn: RoleConn = db
): Promise<Own | null> {
  const place = placeOf(at);
  // Owner and admin of the pod are read from THE reader (the pod-admin
  // space); `pod_members` is its shadow. An owner, of the pod or of the
  // space, is never limited, whatever a nearer seat says.
  const podRole = await podRoleOf(actorId, conn);
  if (podRole === "owner") return OWNER;
  if (
    place.workspaceId &&
    (await getWorkspaceMembership(conn, place.workspaceId, actorId))?.role ===
      "owner"
  )
    return OWNER;
  const seated = await teamRoleOf(conn, actorId, place);
  // Whoever administers a project (its maker, its space's admins) holds it as
  // its owner does, with or without a seat on it.
  // It gives them the project's powers, never a seat above their own: only the
  // one who made it gives its owner's seat; an admin of its space gives Admin.
  const administers =
    at.kind === "project" ? await administersProject(conn, actorId, at) : null;
  const held = administers
    ? {
        role: await systemTeamRole(conn, administers.maker ? "owner" : "admin"),
        seat: "project" as const,
        seatRole: administers.maker ? "owner" : "admin",
      }
    : seated;
  // A role on the project gives no more than the one that limits them in its
  // space, or at the pod: what they give is within both.
  let beneath: Own | undefined;
  if (held?.seat === "project") {
    const under = await teamRoleOf(conn, actorId, {
      workspaceId: place.workspaceId,
    });
    if (under && mayNarrow(under.role)) beneath = ownOf(under);
  }
  if (at.kind === "pod" && podRole === "admin" && held?.seatRole !== "admin") {
    const admin = await systemTeamRole(conn, "admin");
    const limited = (await personGrantOf(conn as never, actorId))
      ?.noSpacePermissions;
    return {
      owner: false,
      seatRole: "admin",
      permissions: admin.permissions.length > 0 ? admin.permissions : ["*"],
      role: admin,
      ...(limited ? { noSpace: limited } : {}),
    };
  }
  if (!held) return null;
  // A role given here is read in no space as its holder's own seats allow: what
  // they give may not read more there than they do.
  const noSpace = (await personGrantOf(conn as never, actorId))
    ?.noSpacePermissions;
  return {
    ...ownOf(held),
    ...(beneath ? { beneath } : {}),
    ...(noSpace ? { noSpace } : {}),
  };
}

/** What a Viewer's seat on a project does, for whoever gives it. */
export const PROJECT_VIEWER_NOTE =
  "On this project they only view: no messages, comments, sessions or changes there, even where their role in the space allows them.";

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
async function hiddenByRole(
  roleId: string | null,
  conn: RoleConn = db
): Promise<string[]> {
  if (!roleId) return [];
  const [row] = await conn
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

/** Why a role is wider than what the person holds, or null when it is not. */
async function widerThan(
  own: Own | null,
  role: RoleWidth,
  conn: RoleConn = db
): Promise<string | null> {
  if (!own) return "you hold no role here.";
  if (own.beneath) {
    const why = await widerThan(own.beneath, role, conn);
    if (why) return why;
  }
  if (own.owner) return null;
  const wider = permitsBeyond(role, {
    permissions: own.permissions,
    base: own.role.base,
  });
  if (wider.length > 0) {
    // Not named by the role: nothing limits it there, so say how to.
    const fromBase = wider.some(
      (p) => p !== "*" && !namesSubject(role.permissions, p.split(".")[0]!)
    );
    return `your role does not allow ${wider.slice(0, 3).join(", ")}.${
      fromBase
        ? " A role sets no limit on what it does not name: name it in the role to limit it."
        : ""
    }`;
  }
  for (const act of ANSWERED_ROLE_ACTS)
    if (!answerWithin(roleAnswer(role, act), roleAnswer(own.role, act)))
      return `it answers "${act}" more loosely than your role does.`;
  const hides = new Set(role.cannotSee);
  const shown = (await hiddenByRole(own.role.id, conn)).filter(
    (f) => !hides.has(f)
  );
  if (shown.length > 0)
    return `it shows ${shown.slice(0, 3).join(", ")}, which your role hides.`;
  if (podAdminRoleOutranks(role.base, own.seatRole))
    return "it sits above your own seat.";
  return null;
}

/**
 * What somebody reads in a record kept in no space: the value the reader uses
 * (`PersonGrant.noSpacePermissions`), else their pod seat's own role, else all.
 */
async function noSpaceReachOf(
  personId: string,
  conn: RoleConn
): Promise<readonly string[]> {
  const grant = await personGrantOf(conn as never, personId);
  return grant ? (grant.noSpacePermissions ?? grant.podPermissions) : ["*"];
}

/**
 * Giving a role on ANY seat can change what the receiver reads in no space:
 * that is the narrowest of the roles on their seats, so a role added only
 * narrows it, while one REPLACED by a wider one (or put on the pod seat, which
 * then decides alone) can widen it. Refused when it widens and the receiver
 * then reads in no space what the giver, limited there by their own seats, does
 * not. Asked inside the transaction that gives it: `before` was read first.
 */
async function assertNoSpaceNotWidened(
  actorId: string,
  at: TeamRoleGivenAt,
  receiverId: string,
  base: MemberRole,
  before: readonly string[],
  conn: RoleConn
): Promise<void> {
  const own = await ownAt(actorId, at, conn);
  if (!own || own.owner || !own.noSpace) return;
  const after = await noSpaceReachOf(receiverId, conn);
  const within = (perms: readonly string[]) => ({
    permissions: [...perms],
    base,
  });
  if (permitsBeyond(within(after), within(before)).length === 0) return;
  const beyond = permitsBeyond(within(after), {
    permissions: [...own.noSpace],
    base: own.role.base,
  });
  if (beyond.length > 0)
    refuseWider(
      `in records kept in no space your roles allow less: not ${beyond.slice(0, 3).join(", ")}.`
    );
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
  role: RoleWidth,
  conn: RoleConn = db
): Promise<void> {
  const why = await widerThan(await ownAt(actorId, at, conn), role, conn);
  if (why) refuseWider(why);
}

/** The default row a member role gives at a place, as the width check reads it. */
async function widthOfSeatRole(
  seatRole: string,
  at: TeamRoleGivenAt,
  conn: RoleConn = db
): Promise<RoleWidth> {
  const key =
    seatRole === "member" ? "member" : systemKeyOfSeatRole(seatRole, at.kind);
  const row = await systemTeamRole(conn, key);
  return { ...row, cannotSee: await hiddenByRole(row.id, conn) };
}

/**
 * The same check for a door that gives a MEMBER role by itself (add a member,
 * change a member's role, a project seat): what it gives is that role's
 * default row. The actor's own seat is no exception.
 */
export async function assertMayGiveSeatRole(
  actorId: string,
  at: TeamRoleGivenAt,
  seatRole: string,
  conn: RoleConn = db
): Promise<void> {
  const role = await widthOfSeatRole(seatRole, at, conn);
  await assertNotWider(actorId, at, role, conn);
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
  role: RoleWidth | { seatRole: string },
  conn: RoleConn = db
): Promise<boolean | null> {
  const own = await ownAt(giverId, at, conn);
  if (!own) return null;
  const width =
    "seatRole" in role ? await widthOfSeatRole(role.seatRole, at, conn) : role;
  return (
    (await widerThan(own, width, conn)) === null &&
    // A role the pod seat holds decides alone what they read in no space.
    (at.kind !== "pod" || noSpaceBeyond(own, width) === null)
  );
}

/**
 * What a role on the POD seat reads in no space that the giver, limited there
 * by their own seats (`Own.noSpace`), does not: a person invited to the pod has
 * no other seat yet, so that role alone is what they read there.
 */
function noSpaceBeyond(own: Own, role: RoleWidth): string | null {
  if (own.owner || !own.noSpace) return null;
  const beyond = permitsBeyond(role, {
    permissions: [...own.noSpace],
    base: own.role.base,
  });
  return beyond.length > 0
    ? `in records kept in no space your roles allow less: not ${beyond.slice(0, 3).join(", ")}.`
    : null;
}

/**
 * An invite to the POD gives its role on the pod seat: refused when that role
 * reads in no space what the inviter, limited there by their own seats, does not
 * (made, renewed or, through `stillWithin`, accepted).
 */
export async function assertPodGiftNoSpaceWithin(
  actorId: string,
  role: RoleWidth | { seatRole: string },
  conn: RoleConn = db
): Promise<void> {
  const at: TeamRoleGivenAt = { kind: "pod" };
  const own = await ownAt(actorId, at, conn);
  if (!own) return;
  const width =
    "seatRole" in role ? await widthOfSeatRole(role.seatRole, at, conn) : role;
  const why = noSpaceBeyond(own, width);
  if (why) refuseWider(why);
}

/** Does `after` let its holders do or see anything `before` did not? */
function widens(before: RoleWidth, after: RoleWidth): boolean {
  const hides = new Set(after.cannotSee);
  return (
    teamRoleWidens(before, after) || before.cannotSee.some((f) => !hides.has(f))
  );
}

/** Where an invite seats the person, or null for one that gives no role. */
export function seatedByInvite(invite: {
  type: string;
  role: string;
  workspaceId: string | null;
}): TeamRoleGivenAt | null {
  // An ownership invite is the owner's own door, checked at its hand-over.
  if (isOwnershipInvite(invite)) return null;
  if (invite.type === "pod") return { kind: "pod" };
  return invite.type === "workspace" && invite.workspaceId
    ? { kind: "space", workspaceId: invite.workspaceId }
    : null;
}

/** The default row an older invite gives (its `role` alone), or its team role. */
function namedByInvite(
  invite: { role: string; teamRoleId: string | null },
  at: TeamRoleGivenAt,
  role: Pick<GrantRoleRecord, "id" | "systemKey">
): boolean {
  return invite.teamRoleId
    ? invite.teamRoleId === role.id
    : systemKeyOfSeatRole(invite.role, at.kind) === role.systemKey;
}

/**
 * Every place a role is held, a default row's included, and every place an
 * OPEN invite will seat somebody on it (`invited`: their email).
 */
async function placesHolding(
  role: Pick<GrantRoleRecord, "id" | "systemKey">,
  conn: RoleConn
): Promise<Array<{ at: TeamRoleGivenAt; invited?: string[] }>> {
  const roleId = role.id;
  const [onSpaces, onProjects, onPod, open] = await Promise.all([
    conn
      .select({
        workspaceId: workspaceMembers.workspaceId,
        role: workspaceMembers.role,
        teamRoleId: workspaceMembers.teamRoleId,
      })
      .from(workspaceMembers),
    conn
      .select({
        projectId: projectMembers.projectId,
        workspaceId: projects.workspaceId,
        role: projectMembers.role,
        teamRoleId: projectMembers.teamRoleId,
      })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId)),
    conn
      .select({ role: podMembers.podRole, teamRoleId: podMembers.teamRoleId })
      .from(podMembers)
      .where(isNull(podMembers.removedAt)),
    conn
      .select({
        type: invites.type,
        workspaceId: invites.workspaceId,
        role: invites.role,
        teamRoleId: invites.teamRoleId,
        email: invites.email,
      })
      .from(invites)
      .where(gt(invites.expiresAt, new Date())),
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
    conn,
    seats.map(({ at, role, teamRoleId }) => ({
      kind: at.kind,
      role,
      teamRoleId,
    }))
  );
  const places = new Map<string, { at: TeamRoleGivenAt; invited?: string[] }>();
  seats.forEach(({ at, teamRoleId }, i) => {
    if (held[i]!.role.id === roleId || teamRoleId === roleId)
      places.set(JSON.stringify(at), { at });
  });
  for (const invite of open) {
    const at = seatedByInvite(invite);
    if (!at || !namedByInvite(invite, at, role)) continue;
    const key = JSON.stringify(at);
    const place = places.get(key) ?? { at };
    place.invited = [...(place.invited ?? []), invite.email.toLowerCase()];
    places.set(key, place);
  }
  return [...places.values()];
}

/** Does the person manage the place, as the doors that give a role there ask? */
async function manages(
  actorId: string,
  at: TeamRoleGivenAt,
  conn: RoleConn
): Promise<boolean> {
  if (at.kind === "pod") return (await podRoleOf(actorId, conn)) !== null;
  if (at.kind === "space")
    return isSpaceManageRole(
      (await getWorkspaceMembership(conn, at.workspaceId, actorId))?.role
    );
  const [project] = await conn
    .select({ workspaceId: projects.workspaceId, userId: projects.userId })
    .from(projects)
    .where(eq(projects.id, at.projectId))
    .limit(1);
  if (!project) return false;
  try {
    await assertAnchorAdmin(conn, actorId, project);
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
 * itself there, nor be invited on it (nobody raises their own seat). An edit
 * that only narrows, or a
 * role nobody holds, asks nothing here. The pod's owner is never limited.
 */
export async function assertMayWidenHeld(
  actorId: string,
  current: GrantRoleRecord,
  after: RoleWidth,
  conn: RoleConn = db
): Promise<void> {
  if (!widens(widthOf(current), after)) return;
  if ((await podRoleOf(actorId, conn)) === "owner") return;
  const [actor] = await conn
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, actorId))
    .limit(1);
  const email = actor?.email.toLowerCase();
  for (const { at, invited } of await placesHolding(current, conn)) {
    if (!(await manages(actorId, at, conn)))
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "People hold this role in a place you do not manage, so you cannot make it wider. Ask the pod's owner, or make a new role.",
        cause: { reasonCode: ROLE_HELD_ELSEWHERE },
      });
    const own = await ownAt(actorId, at, conn);
    const why =
      own?.owner !== true &&
      (own?.role.id === current.id || (!!email && !!invited?.includes(email)))
        ? "it is the role you hold."
        : await widerThan(own, after, conn);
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
  // The role as it is NOW: its row is locked, read again, compared and given in
  // one transaction, so an edit of it comes before all of that or after.
  let given: { seatRole: string } | null;
  try {
    given = await db.transaction(async (tx) => {
      const roles = new GrantRoleRepository(tx);
      const now = await roles.lock({ id: role.id }, "share");
      if (!now) throw new TRPCError({ code: "NOT_FOUND" });
      await assertNotWider(actorId, wherePlaced, widthOf(now), tx);
      const before = await noSpaceReachOf(userId, tx);
      const assigned = await roles.assignToSeat(seat, now);
      if (assigned)
        await assertNoSpaceNotWidened(
          actorId,
          wherePlaced,
          userId,
          now.base as MemberRole,
          before,
          tx
        );
      return assigned;
    });
  } catch (err) {
    throw asTrpcError(err);
  }
  if (!given)
    throw new TRPCError({
      code: "NOT_FOUND",
      message:
        "This person has no seat here. Add them first, then give them a role.",
    });
  // What this request reads next follows the role just given.
  await renewPersonGrants(db);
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
