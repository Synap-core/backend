/**
 * THE TEAM ROLE AN INVITE GIVES (0608; founder, 29 Dec 2026: "member can
 * interact"). A pod invite used to seat the person as a viewer in every open
 * space, and the Member row was held only on the pod seat, so an invited
 * member could not post or comment.
 *
 *  - CHOOSING (`createInvite`): the inviter picks a role for people; with no
 *    pick, the Member row. An older client's `role` (admin, editor, viewer)
 *    picks that default row. Never the Owner row, never wider than the
 *    inviter's own where the invite lands (`assertNotWider`: the pod for a
 *    pod invite, the space for a space invite).
 *  - GIVING (`acceptInviteFor`): every seat the accept makes holds it, through
 *    the one write door (`GrantRoleRepository.assignToSeat`, which writes the
 *    seat's role and pointer through `seatRoleWrite`). A space seat holds its
 *    base in a space's words (Member: a viewer's seat that interacts). The pod
 *    seat holds it too, except a role on Admin: an invite never makes a pod
 *    admin, that is the pod owner's own door.
 *  - IN BETWEEN, the role or the inviter may have changed: an invite gives
 *    what its inviter may give when it is accepted (`assertInviteStillGives`),
 *    and a new link for it is given by whoever asks (`assertMayRenewInvite`).
 */
import {
  and,
  db,
  eq,
  GrantRoleRepository,
  isNull,
  TeamRoleRefusal,
  type TeamRoleSeat,
} from "@synap/database";
import { grantRoles, type GrantRoleRecord } from "@synap/database/schema";
import {
  seatRoleOfBase,
  type MemberRole,
  type TeamRoleSystemKey,
} from "@synap-core/types/grants";
import { isOwnershipInvite } from "@synap-core/types/console";
import { createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import {
  assertMayGiveSeatRole,
  assertNotWider,
  stillWithin,
  widthOf,
  type TeamRoleGivenAt,
} from "./team-roles.js";

const logger = createLogger({ module: "invite-team-role" });

/** A role an invite may give: for people, active, sitting on a base. */
type InviteRole = GrantRoleRecord & { base: MemberRole };

/** An older client's pick: a space seat's role. */
export type LegacyInviteRole = "admin" | "editor" | "viewer";

/** The default row of a key, or null on a pod without team roles (pre-0597). */
async function defaultRow(
  key: TeamRoleSystemKey
): Promise<GrantRoleRecord | null> {
  const [row] = await db
    .select()
    .from(grantRoles)
    .where(and(eq(grantRoles.systemKey, key), isNull(grantRoles.archivedAt)))
    .limit(1);
  return row ? new GrantRoleRepository(db).asRead(row) : null;
}

function givable(row: GrantRoleRecord | null): row is InviteRole {
  return !!row && row.forPeople && !!row.base && !row.archivedAt;
}

/**
 * The role an inviter gives, checked: their pick, else the row of an older
 * client's `role`, else Member. Null only on a pod without team roles, where
 * the invite gives its `role` alone, as before. Throws BAD_REQUEST for a role
 * that is not one for people or is Owner, FORBIDDEN for one wider than the
 * inviter's own.
 */
export async function chooseInviteTeamRole(args: {
  actorId: string;
  at: TeamRoleGivenAt;
  teamRoleId?: string;
  role?: LegacyInviteRole;
}): Promise<InviteRole | null> {
  const picked = args.teamRoleId
    ? await new GrantRoleRepository(db).findUsable(
        args.actorId,
        args.teamRoleId
      )
    : await defaultRow(args.role ?? "member");
  if (!picked && !args.teamRoleId) return null;
  if (!givable(picked))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a role for people to invite them with.",
    });
  if (picked.systemKey === "owner")
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "An invite never makes an owner: Change the owner has its own door.",
    });
  await assertNotWider(args.actorId, args.at, widthOf(picked));
  // A role on Admin leaves the pod seat a plain Member's (`giveInviteTeamRole`).
  if (args.at.kind === "pod" && picked.base === "admin")
    await assertMayGiveSeatRole(args.actorId, args.at, "member");
  return picked;
}

type InviteGift = {
  type: string;
  role: string;
  teamRoleId: string | null;
  workspaceId: string | null;
  invitedBy: string;
};

/** What an invite gives and where, or null for one that seats nobody here. */
async function giftOf(invite: InviteGift) {
  const at: TeamRoleGivenAt | null =
    invite.type === "pod"
      ? { kind: "pod" }
      : invite.type === "workspace" && invite.workspaceId
        ? { kind: "space", workspaceId: invite.workspaceId }
        : null;
  // An ownership invite is the owner's own door, checked at its hand-over.
  if (!at || isOwnershipInvite(invite)) return null;
  if (!invite.teamRoleId) return { at, role: { seatRole: invite.role } };
  const role = await inviteTeamRoleOf(invite);
  // Its `role` alone would be the default row: more than what was given.
  if (!role)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "The role this invitation gives no longer exists. Ask for a new invitation.",
      cause: { reasonCode: INVITE_ROLE_NOT_GIVEN },
    });
  return { at, role: widthOf(role) };
}

/** `data.reasonCode`: the invite can no longer give its role. */
export const INVITE_ROLE_NOT_GIVEN = "INVITE_ROLE_NOT_GIVEN";

/**
 * Refuse an invite that would give more than its inviter may give now: the
 * role was made wider, or the inviter's own narrower, since it was sent. An
 * inviter who holds no role there any more changes nothing: the invite stands
 * as sent until it expires or is revoked.
 */
export async function assertInviteStillGives(
  invite: InviteGift
): Promise<void> {
  const gift = await giftOf(invite);
  if (!gift || !invite.invitedBy) return;
  if ((await stillWithin(invite.invitedBy, gift.at, gift.role)) === false)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "The person who invited you can no longer give this role. Ask for a new invitation.",
      cause: { reasonCode: INVITE_ROLE_NOT_GIVEN },
    });
}

/** A new link for an invite: never for more than the person asking holds. */
export async function assertMayRenewInvite(
  actorId: string,
  invite: InviteGift
): Promise<void> {
  const gift = await giftOf(invite);
  if (!gift) return;
  if ("seatRole" in gift.role)
    await assertMayGiveSeatRole(actorId, gift.at, gift.role.seatRole);
  else await assertNotWider(actorId, gift.at, gift.role);
}

/** The seat role a space seat takes for an invite's role (`invites.role`). */
export function inviteSpaceSeatRole(role: InviteRole): LegacyInviteRole {
  return seatRoleOfBase(role.base, "space") as LegacyInviteRole;
}

/**
 * The role an invite names, as it is now (a role changes after the invite is
 * sent): null for an invite from before 0608, which gives its `role` alone,
 * and for a role since archived or made unfit, which gives nothing
 * (`assertInviteStillGives` refuses it first).
 */
export async function inviteTeamRoleOf(invite: {
  teamRoleId: string | null;
}): Promise<InviteRole | null> {
  if (!invite.teamRoleId) return null;
  const [row] = await db
    .select()
    .from(grantRoles)
    .where(eq(grantRoles.id, invite.teamRoleId))
    .limit(1);
  const read = row ? new GrantRoleRepository(db).asRead(row) : null;
  return givable(read) && read.systemKey !== "owner" ? read : null;
}

/**
 * Give an invite's role on a seat the accept just made. A role on Admin is not
 * given at the pod (no invite makes a pod admin): that seat stays Member. A
 * refusal of the write door leaves the seat as made (its base's role, never
 * wider) and is logged: the person is in, as invited.
 */
export async function giveInviteTeamRole(
  seat: TeamRoleSeat,
  role: InviteRole
): Promise<void> {
  if (seat.kind === "pod" && role.base === "admin") return;
  try {
    await new GrantRoleRepository(db).assignToSeat(seat, role);
  } catch (err) {
    if (!(err instanceof TeamRoleRefusal)) throw err;
    logger.warn(
      { err, seat: seat.kind, roleId: role.id },
      "An invite's team role was not given on a seat it made"
    );
  }
}
