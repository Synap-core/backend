/**
 * `acceptInviteFor` — the ONE door that turns an accepted invite into access.
 *
 * Two callers decide WHO accepts and refuse what they must (unknown, expired,
 * another email), each in its own error shape:
 *   - `workspaces.acceptInvite` (tRPC): a person signed in on the pod;
 *   - `POST /api/hub/setup/accept-invite` (REST): the console's
 *     "Create account and join", right after it made the account.
 * Before this door the REST path wrote bare `workspace_members` rows: no member
 * events, no `pod_members` row, no team-person bridge, no audit line, and the
 * CP's invite row stayed pending forever. Both now call this.
 *
 * Kept from the access rules it must not bend (console-security #72): a pod
 * invite seats the person in the spaces open to the pod only
 * (`listPodInviteSpaces`: never a members-only space, never a system space such
 * as pod-admin), and `pod_members` records the
 * person as a plain member whatever the invite's role. One that NAMES its
 * spaces (`invites.spaces`, 0614) seats them in those instead, each with its
 * own right, as far as the inviter may still give them (`seatsStillGiven`).
 *
 * A PROJECT invite (0529: a record shared with a person by email, written only
 * by the share door) seats the person as a GUEST of its project and nothing
 * else: no `workspace_members` row, no `pod_members` row, so guest containment
 * (`access/guest-containment.ts`) and the exposure floor hold for them exactly
 * as for a link's guest: they read what is `visible_to` that project. An
 * existing membership of any role is kept as it is (an invite never demotes
 * or promotes). A project invite is pod-local: the CP is told nothing of it
 * (it only emailed the link).
 *
 * A PAGE invite (0588: one page shared with one person) gives the account that
 * page and NOTHING else: no seat of any kind (`acceptPageInvite`). It needs the
 * exact invited email, is spent in the same transaction, and like a project
 * invite is pod-local.
 *
 * An invite of any OTHER type (written by a newer version, read after a
 * rollback) is refused and stays unspent: it is never taken for a pod invite.
 *
 * One exception, by design: an OWNERSHIP invite ("Change the owner", a pod
 * invite whose role is `owner`; only the pod's owner makes one with
 * `workspaces.changeOwner`) does not fan out. It hands the pod over in one
 * transaction (`handOverPodOwnership`): the invitee becomes the owner, the
 * inviter an admin. It is redeemed only by the exact invited email.
 */
import {
  db,
  eq,
  and,
  isNotNull,
  isNull,
  ne,
  drizzleSql,
  invites,
  podMembers,
  workspaceMembers,
  getDb,
  eventRepository,
  WorkspaceMemberRepository,
  ensureTeamPersonForMember,
  recordInviteAcceptance,
  listPodInviteSpaces,
  projectMembers,
  projects,
  inArray,
  membershipHolderIds,
  handOverPodOwnership,
  PodOwnershipHandoverError,
  users,
  readPodUserAccess,
  DEFAULT_POD_GOVERNANCE_MODE,
  setPodGovernanceMode,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { isOwnershipInvite } from "@synap-core/types/console";
import { auditLog } from "../../utils/audit-log.js";
import { markCloudLinked } from "../../services/preferences/cloud-link.js";
import { addProjectMemberOwing } from "../../services/project-member-fact.js";
import { notifyPodOwnershipHandedOver } from "../../notifications/pod-ownership-notice.js";
import {
  backfillManagedPodSynapAiReach,
  grantSynapAiDefaultReach,
} from "../../services/synap-ai-ceiling.js";
import {
  logger,
  notifyCpInviteLifecycle,
  type CpOwnershipChange,
} from "./helpers.js";
import { seatsStillGiven } from "./invite-spaces.js";
import { unknownInviteTypeError } from "./invite-type.js";
import { acceptPageInvite } from "../../services/sharing/page-share-rows.js";

type InviteRow = typeof invites.$inferSelect;
type MemberRole = "owner" | "editor" | "viewer";

export type InviteAccepted =
  | { status: "accepted"; type: "workspace"; workspaceId: string }
  | {
      status: "accepted";
      type: "pod";
      /** The seats this accept made (one already held is not counted). */
      workspacesJoined: number;
      /** The invite's spaces, which the person is now in, with their role. */
      spaces?: Array<{ id: string; name: string; role: string }>;
      /** An ownership invite: the person now owns the pod. */
      becameOwner?: true;
      /**
       * The Control Plane recorded the person's access itself (they signed in
       * through Synap Cloud), so "Link Synap Cloud" is already done. Absent
       * when it did not: the person keeps that step.
       */
      cloudLinked?: true;
    }
  | {
      status: "accepted";
      type: "project";
      projectId: string;
      /** False when the person already held a seat on the project. */
      seated: boolean;
      /** The record the share named: where the person lands. */
      resource: { type: "entity" | "document" | "view"; id: string } | null;
    }
  | {
      status: "accepted";
      type: "page";
      /** Where the person lands: `/shared/<shareId>`. */
      shareId: string;
    };

/**
 * An ownership invite ("Change the owner"): the one rule lives in
 * `@synap-core/types/console`, shared with pod admin's invite page.
 * `createInvite` never makes one (its role is admin, editor or viewer); only
 * `changeOwner` does, and only `acceptInviteFor`'s hand-over redeems one.
 */
export { isOwnershipInvite };

/**
 * Give `user` what `invite` offers, record the acceptance, spend the invite
 * and tell the CP. The caller has already checked the invite is open and
 * addressed to this person.
 */
export async function acceptInviteFor(
  invite: InviteRow,
  user: { id: string; email?: string | null }
): Promise<InviteAccepted> {
  if (isOwnershipInvite(invite)) {
    return acceptOwnershipInvite(invite, user);
  }
  if (invite.type === "page") {
    const { shareId, workspaceId } = await acceptPageInvite(
      invite,
      user,
      async (tx) => {
        await recordInviteAcceptance(invite, user.id, tx);
        await tx.delete(invites).where(eq(invites.id, invite.id));
      }
    );
    await auditLog({
      subjectType: "sharing",
      action: "update",
      phase: "completed",
      subjectId: shareId,
      userId: user.id,
      workspaceId: workspaceId ?? undefined,
      data: { op: "page_share_joined", shareId, inviteId: invite.id },
    });
    return { status: "accepted", type: "page", shareId };
  }
  const dbConn = await getDb();
  // Shared singleton — a fresh EventRepository has no registered hooks, so
  // its emitCompleted() append would silently never reach the
  // realtime/materialization/sync hooks.
  const memberRepo = new WorkspaceMemberRepository(dbConn, eventRepository);

  /**
   * One space joined: the member event, the person bridge, the audit line. A
   * seat already held is kept as it is, and its role answered.
   * Not named `join`: the credential-doors tripwire resolves calls by name,
   * and every `Array.prototype.join()` would then "reach" this write.
   */
  const joinSpace = async (
    workspaceId: string,
    role: MemberRole
  ): Promise<{ joined: boolean; role: string }> => {
    const already = await db.query.workspaceMembers.findFirst({
      where: and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, user.id)
      ),
      columns: { role: true },
    });
    if (already) return { joined: false, role: already.role };
    const member = await memberRepo.add(
      { workspaceId, userId: user.id, role },
      user.id
    );
    // Team roster → person bridge (best-effort; never blocks membership)
    void ensureTeamPersonForMember(dbConn, {
      memberUserId: user.id,
      workspaceId,
      ownerUserId: invite.invitedBy ?? user.id,
    }).catch((err) => {
      logger.warn(
        { err, memberUserId: user.id, workspaceId },
        "Failed to ensure team person for member on invite accept"
      );
    });
    await auditLog({
      subjectType: "workspaceMember",
      action: "add",
      phase: "completed",
      subjectId: member.id,
      userId: user.id,
      workspaceId,
      data: {
        role,
        invitedBy: invite.invitedBy,
        inviteId: invite.id,
      },
    });
    return { joined: true, role };
  };

  let accepted: InviteAccepted;
  if (invite.type === "workspace") {
    if (!invite.workspaceId) {
      throw new Error(`Workspace invite ${invite.id} names no workspace`);
    }
    await joinSpace(invite.workspaceId, invite.role as MemberRole);
    accepted = {
      status: "accepted",
      type: "workspace",
      workspaceId: invite.workspaceId,
    };
  } else if (invite.type === "project") {
    accepted = await seatProjectGuest(invite, user.id);
  } else if (invite.type === "pod") {
    // Pod invite: durable pod membership (always a plain member), then the
    // spaces it names, or the spaces open to the pod when it names none. A
    // system space (pod-admin) never, so an invite's role can never become pod
    // admin. A person removed before
    // (`removed_at`, 0357) is let back in by this invite: the row is revived,
    // its role and history kept.
    await db
      .insert(podMembers)
      .values({
        userId: user.id,
        podRole: "member",
        invitedBy: invite.invitedBy ?? null,
      })
      .onConflictDoNothing();
    await db
      .update(podMembers)
      .set({ removedAt: null })
      .where(
        and(eq(podMembers.userId, user.id), isNotNull(podMembers.removedAt))
      );
    const spaces: Array<{ id: string; name: string; role: string }> = [];
    let seated = 0;
    for (const space of await seatsOfPodInvite(invite)) {
      const seat = await joinSpace(space.id, space.role);
      if (seat.joined) seated += 1;
      spaces.push({ id: space.id, name: space.name, role: seat.role });
    }
    accepted = {
      status: "accepted",
      type: "pod",
      workspacesJoined: seated,
      spaces,
    };
  } else {
    // Nothing is written before this line: the invite stays as it was.
    throw unknownInviteTypeError();
  }

  await recordInviteAcceptance(invite, user.id, db);
  await db.delete(invites).where(eq(invites.id, invite.id));
  // A project invite is pod-local: the CP holds no record of it.
  if (invite.type === "project") return accepted;
  await endSameInvites(
    invite,
    user.id,
    accepted.type === "pod" ? (accepted.spaces ?? []) : []
  );
  if (invite.type === "pod" && accepted.type === "pod") {
    // The CP records the person's Synap Cloud access itself when it is certain
    // who they are (never on this pod's word alone). A failed read or notice
    // only leaves the "Link Synap Cloud" step where it was.
    let access: Awaited<ReturnType<typeof readPodUserAccess>> | undefined;
    try {
      access = await readPodUserAccess(user.id, db);
      // empty-ok: without it the CP links nothing, and the person keeps the "Link Synap Cloud" step
    } catch (err) {
      logger.warn(
        { err, inviteId: invite.id },
        "The accepted person's access could not be read for the control plane"
      );
    }
    const { cloudLinked } = await notifyCpInviteLifecycle({
      inviteToken: invite.token,
      event: "accepted",
      actorEmail: user.email ?? undefined,
      actorUserId: user.id,
      // Only a plain member is ever sent on this path.
      access: access?.podRole === "member" ? access : undefined,
      awaitCloudLink: access?.podRole === "member",
    });
    if (cloudLinked) {
      accepted.cloudLinked = true;
      await rememberCloudLink(user.id);
    }
  } else {
    void notifyCpInviteLifecycle({
      inviteToken: invite.token,
      event: "accepted",
      actorEmail: user.email ?? undefined,
      actorUserId: user.id,
    });
  }
  // Joining the POD (not one more space): a person already here may have
  // taken their AI's access away, and one more space never gives it back.
  if (invite.type !== "workspace") await giveSynapAiDefaultReach(user.id);
  return accepted;
}

/**
 * The seats a pod invite gives today: the spaces it names, as far as they can
 * still be given, or the spaces open to the pod when it names none. The one
 * answer, for the accept and for the invitation page.
 */
export async function seatsOfPodInvite(
  invite: Pick<InviteRow, "spaces" | "role" | "invitedBy">
): Promise<Array<{ id: string; name: string; role: MemberRole }>> {
  if (invite.spaces)
    return seatsStillGiven({
      invitedBy: invite.invitedBy,
      spaces: invite.spaces,
    });
  // `db` named on purpose: the helper defaults to the database package's own
  // client, and the accept reads and writes through ONE connection.
  return (await listPodInviteSpaces(db)).map((space) => ({
    ...space,
    role: invite.role as MemberRole,
  }));
}

/**
 * The same person invited twice to the same place (each invite makes its own
 * row): once they are in, the others offer nothing, so they go too and stop
 * being listed as pending. Never an invite to OWN the pod, which offers more,
 * nor a pod invite that gives a space this one did not (`joined`).
 */
async function endSameInvites(
  invite: InviteRow,
  userId: string,
  joined: ReadonlyArray<{ id: string }>
): Promise<void> {
  const others = await db
    .select({ id: invites.id, spaces: invites.spaces })
    .from(invites)
    .where(
      and(
        eq(invites.type, invite.type),
        invite.workspaceId
          ? eq(invites.workspaceId, invite.workspaceId)
          : isNull(invites.workspaceId),
        eq(drizzleSql`lower(${invites.email})`, invite.email.toLowerCase()),
        ne(invites.role, "owner")
      )
    );
  let spent = others;
  if (invite.type === "pod" && others.length > 0) {
    const has = new Set(joined.map((space) => space.id));
    const open = await listPodInviteSpaces(db);
    spent = others.filter((other) =>
      (other.spaces ?? open).every((space) => has.has(space.id))
    );
  }
  if (spent.length === 0) return;
  const ended = await db
    .delete(invites)
    .where(
      inArray(
        invites.id,
        spent.map((other) => other.id)
      )
    )
    .returning({ token: invites.token });
  for (const { token } of ended) {
    void notifyCpInviteLifecycle({
      inviteToken: token,
      event: "revoked",
      actorUserId: userId,
    });
  }
}

/** Best-effort: unknown keeps the "Link Synap Cloud" step on the Done screen. */
async function rememberCloudLink(userId: string): Promise<void> {
  try {
    await markCloudLinked(userId);
    // empty-ok: the join stands; the person only keeps the "Link Synap Cloud" step
  } catch (err) {
    logger.warn({ err, userId }, "Could not keep that Synap Cloud is linked");
  }
}

/**
 * The guest seat a project invite offers: one `project_members` row, role
 * `guest`, through the project-member repository (its event, as a link's
 * redeem writes it).
 */
async function seatProjectGuest(
  invite: InviteRow,
  userId: string
): Promise<Extract<InviteAccepted, { type: "project" }>> {
  if (!invite.projectId) {
    throw new Error(`Project invite ${invite.id} names no project`);
  }
  const projectId = invite.projectId;
  const [project] = await db
    .select({ id: projects.id, workspaceId: projects.workspaceId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  // Unreachable while the 0529 foreign key cascades a project's invites.
  if (!project) {
    throw new Error(`Project invite ${invite.id} names a missing project`);
  }
  const resource =
    invite.resourceType && invite.resourceId
      ? { type: invite.resourceType, id: invite.resourceId }
      : null;

  const [existing] = await db
    .select({ id: projectMembers.id })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        // Through the holder (an agent holds no seat), as every keyed
        // membership read: the accepting person's own seat.
        inArray(projectMembers.userId, membershipHolderIds(userId))
      )
    )
    .limit(1);
  if (existing) {
    return {
      status: "accepted",
      type: "project",
      projectId,
      seated: false,
      resource,
    };
  }
  // The seat and its `projectMember.create` fact commit together; the log row
  // is the fact's one events row.
  await addProjectMemberOwing({
    member: { projectId, userId, role: "guest", invitedBy: invite.invitedBy },
    actingUserId: userId,
    workspaceId: project.workspaceId ?? null,
    auditData: {
      projectId,
      role: "guest",
      inviteId: invite.id,
      invitedBy: invite.invitedBy,
    },
  });
  return {
    status: "accepted",
    type: "project",
    projectId,
    seated: true,
    resource,
  };
}

/**
 * A person who joins gets their Synap AI's default reach (founder, 15 Dec
 * 2026, C5: their own spaces, no deletes), so chat from a pod app works on
 * day one (`grantSynapAiDefaultReach`: kept as it is when they already set
 * one). The membership is already written when this runs: a failure here is
 * logged and leaves the person to set it on "Your AI", never undoes the join.
 */
async function giveSynapAiDefaultReach(userId: string): Promise<void> {
  try {
    await grantSynapAiDefaultReach(userId);
  } catch (err) {
    logger.warn(
      { err, userId },
      "Joined, but the Synap AI default reach was not given; the person sets it on Your AI"
    );
  }
}

/**
 * Redeem an ownership invite: the pod is handed over in ONE transaction
 * (`handOverPodOwnership`: new owner, old owner admin, pod-visible spaces,
 * `pod_members`, the managed mark, the acceptance record and the spent
 * invite), then an audit line is written and the old owner told.
 *
 * Stricter than any other invite: the account must be a person
 * (`user_type = 'human'`, never an agent), its email known, VERIFIED on this
 * pod (`users.email_verified`) and equal to the invited one (a session with
 * no email never redeems it), and the inviter must still be the pod's one
 * owner.
 */
async function acceptOwnershipInvite(
  invite: InviteRow,
  user: { id: string; email?: string | null }
): Promise<InviteAccepted> {
  if (
    !user.email ||
    user.email.trim().toLowerCase() !== invite.email.trim().toLowerCase()
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This invitation to own the pod is addressed to another email. Sign in with the invited email to accept it.",
    });
  }
  const account = await db.query.users.findFirst({
    where: eq(users.id, user.id),
    columns: { emailVerified: true, userType: true },
  });
  if (account?.userType !== "human") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only a person can own this pod.",
    });
  }
  if (account?.emailVerified !== true) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Confirm your email address first, then accept the invitation to own the pod.",
    });
  }

  let handover;
  try {
    handover = await handOverPodOwnership(
      {
        fromUserId: invite.invitedBy,
        toUserId: user.id,
        inviteId: invite.id,
        // Recorded and spent in the hand-over's transaction: the pod never
        // changes hands while its invite stays redeemable.
        within: async (tx) => {
          await recordInviteAcceptance(invite, user.id, tx);
          await tx.delete(invites).where(eq(invites.id, invite.id));
        },
      },
      db
    );
  } catch (err) {
    if (err instanceof PodOwnershipHandoverError) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: err.message,
        cause: err,
      });
    }
    throw err;
  }

  // The audit door writes through its own connection (the event log): it
  // cannot join the hand-over's transaction, so it follows it. The
  // in-transaction trace is the managed mark and the acceptance row.
  await auditLog({
    subjectType: "workspaceMember",
    action: "updateRole",
    phase: "completed",
    subjectId: `${handover.podAdminWorkspaceId}-${user.id}`,
    userId: user.id,
    workspaceId: handover.podAdminWorkspaceId,
    data: {
      change: "ownership_transferred",
      fromUserId: invite.invitedBy,
      toUserId: user.id,
      inviteId: invite.id,
      spaceIds: handover.spaceIds,
    },
  });

  const newOwner = await db.query.users.findFirst({
    where: eq(users.id, user.id),
    columns: { name: true, email: true },
  });
  void notifyPodOwnershipHandedOver({
    oldOwnerUserId: invite.invitedBy,
    ownerName: newOwner?.name ?? newOwner?.email ?? invite.email,
    inviteId: invite.id,
  });
  void tellCpOwnershipChanged(invite, user);
  await giveSynapAiDefaultReach(user.id);
  // A managed pod is handed over in the pod's default mode (founder, 17 Dec
  // 2026: optimistic, no friction for the new owner), whatever its builder
  // used while setting it up. Through the one mode writer, in the managing
  // admin's name, so Approvals shows who chose it. The new owner changes it
  // in Settings › Approvals. Only at the FIRST hand-over: when the owner
  // passes an already managed pod on, the mode they chose stays, and the
  // mode is never set in the name of the one who is handing over (who is
  // not its manager). Non-fatal: the hand-over has committed.
  if (handover.firstHandover) {
    try {
      await setPodGovernanceMode(db, {
        mode: DEFAULT_POD_GOVERNANCE_MODE,
        userId: handover.managedBy.userId,
      });
    } catch (err) {
      logger.warn(
        { err },
        "Managed pod: its governance mode was not set to the default at hand-over; an admin sets it in Settings › Approvals"
      );
    }
  }
  // The pod is managed from now on: every member's AI gets the same default,
  // once (stamped; a failed member is retried at the next boot).
  try {
    const backfill = await backfillManagedPodSynapAiReach();
    if ("failed" in backfill && backfill.failed.length > 0) {
      logger.warn(
        { failed: backfill.failed },
        "Managed pod: some members' Synap AI default reach was not given; retried at the next boot"
      );
    }
  } catch (err) {
    logger.warn(
      { err },
      "Managed pod: the Synap AI default reach backfill failed; retried at the next boot"
    );
  }
  return {
    status: "accepted",
    type: "pod",
    workspacesJoined: handover.spaceIds.length,
    becameOwner: true,
  };
}

/**
 * Tell the CP the ownership invite was accepted AND who owns the pod now
 * (access model I1: before this the CP only heard "accepted" and kept the old
 * owner as its owner). Sent: the pod's own access projection of the new owner
 * and of the previous owner (`readPodUserAccess`, the one projection every
 * federation door returns), read after the hand-over committed. The CP finds
 * the new owner by the invite's email on its side, never by this pod's ids.
 *
 * The hand-over has committed when this runs: a failed read is logged and the
 * acceptance still goes, without the change (the CP then keeps the old owner
 * until the new one links through claim-access).
 */
async function tellCpOwnershipChanged(
  invite: InviteRow,
  user: { id: string; email?: string | null }
): Promise<void> {
  let ownership: CpOwnershipChange | undefined;
  try {
    const [ownerAccess, previousAccess, previous] = await Promise.all([
      readPodUserAccess(user.id, db),
      readPodUserAccess(invite.invitedBy, db),
      db.query.users.findFirst({
        where: eq(users.id, invite.invitedBy),
        columns: { email: true },
      }),
    ]);
    ownership = {
      ownerAccess,
      previousOwner: previous?.email
        ? { email: previous.email, access: previousAccess }
        : null,
    };
  } catch (err) {
    logger.error(
      { err, inviteId: invite.id },
      "The pod changed hands, but its access could not be read for the control plane; it hears the acceptance without the new owner"
    );
  }
  await notifyCpInviteLifecycle({
    inviteToken: invite.token,
    event: "accepted",
    actorEmail: user.email ?? undefined,
    actorUserId: user.id,
    ownership,
    // The CP learns the new owner from this notice alone: a failed try is
    // queued and tried again.
    retryIfFailed: true,
  });
}
