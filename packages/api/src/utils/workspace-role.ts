/**
 * Workspace-role helpers — the owner/admin gates shared by capability routers.
 *
 * Extracted from `routers/mcp-servers.ts` so the per-capability approval
 * mutations on `tools` and `skills` reuse the EXACT same gate (don't duplicate):
 *   - `getWorkspaceRole(userId, workspaceId)` → the caller's role in a workspace.
 *   - `requireAdminRole(role)` → throw unless owner|admin.
 *   - `requireWriteRole(role)` → throw for a viewer.
 *   - `requirePodAdmin(userId)` → throw unless owner|admin of the `pod-admin`
 *     system workspace (the gate for pod-wide / null-workspace rows).
 */

import {
  POD_ADMIN_ROLES,
  POD_ADMIN_SYSTEM_SLUG,
} from "@synap-core/types/console";
import {
  isSpaceManageRole,
  isSpaceWriteRole,
} from "@synap-core/types/workspaces";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  and,
  ne,
  inArray,
  getWorkspaceMembership,
  isNamedOwner,
  podAdmins,
  podRoleOf,
  seatNamedOwner,
} from "@synap/database";
import {
  podMembers,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";

/** The caller's role in a workspace, or undefined if not a member. */
export async function getWorkspaceRole(userId: string, workspaceId: string) {
  const membership = await getWorkspaceMembership(db, workspaceId, userId);
  return membership?.role;
}

/** Require owner or admin role — throws FORBIDDEN otherwise. */
export function requireAdminRole(role: string | undefined | null) {
  if (!isSpaceManageRole(role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only workspace owners and admins can perform this action.",
    });
  }
}

/**
 * Require a role that writes. For a door whose procedure proved only the seat
 * (`workspaceProcedure`): a viewer has one too.
 */
export function requireWriteRole(role: string | undefined | null) {
  if (!isSpaceWriteRole(role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You can read this space, not change it. Nothing was changed.",
    });
  }
}

/**
 * Require pod-admin (owner/admin of the `pod-admin` system workspace) for
 * pod-wide (null-workspace) rows. A pod-wide capability is visible to every
 * workspace, so creating/approving one is a pod-level privileged action —
 * mirrors `podAdminProcedure` in trpc.ts. Throws FORBIDDEN otherwise.
 */
export async function requirePodAdmin(userId: string) {
  if (!(await isPodAdmin(userId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only pod administrators can manage pod-wide capabilities.",
    });
  }
}

/**
 * Non-throwing pod-admin check — the boolean sibling of `requirePodAdmin`. Used
 * where a caller must BRANCH on admin-ness rather than fail (e.g. reveal foreign
 * per-user connections to an admin, but simply hide them from a non-admin instead
 * of erroring). Returns false when the pod-admin workspace is missing. A FAILED
 * read (either query throwing) propagates — it never folds into `false`;
 * `assertPodAdmin` (trpc.ts) and the governance gate's rung-2.07 check both
 * rely on that. The slug and roles are `@synap-core/types/console`'s, so a
 * client that reads the person's role from their workspace list applies the
 * same rule.
 */
export async function isPodAdmin(userId: string): Promise<boolean> {
  return (await getPodAdminRole(userId)) !== null;
}

/**
 * Is the person the pod's OWNER (not only an admin)? The one who may give an
 * app the POD PLACE (decision 097415a5: the rows in no space are the
 * owner's pod). Same reader as `isPodAdmin`; a FAILED read throws.
 */
export async function isPodOwner(userId: string): Promise<boolean> {
  return (await getPodAdminRole(userId)) === "owner";
}

/** A pod-admin role: what makes a person a pod admin. */
export type PodAdminRole = (typeof POD_ADMIN_ROLES)[number];

/**
 * The person's pod-admin role — `owner` or `admin` of the pod — or null when
 * they are neither. The query behind `isPodAdmin`, so the two can never
 * disagree; a FAILED read throws, never reads as null. A wrapper of THE
 * reader, `podRoleOf` (@synap/database utils/pod-role.ts, R3 W2): it answers
 * from the live Pod Admin space and compares `pod_members` in shadow. `db`
 * is passed on purpose: the reader then uses this package's client.
 */
export async function getPodAdminRole(
  userId: string
): Promise<PodAdminRole | null> {
  return podRoleOf(userId, db);
}

/**
 * Every pod admin's role in ONE read (the batched twin of
 * {@link getPodAdminRole}, same rule: THE reader `podAdmins`) — for a door
 * that reads many people at once ("Who can do what", `access.list`). A
 * person absent from the map is not a pod admin; a FAILED read throws.
 */
export async function podAdminRolesOf(): Promise<Map<string, PodAdminRole>> {
  const { admins } = await podAdmins(db);
  return new Map(admins.map((a) => [a.userId, a.role]));
}

/**
 * Who may act on whom: the pod admins' roles, and the pod's owner as `owner`
 * also when they hold no seat. A pod whose Pod Admin space seats no owner is
 * owned by whoever that space names (`isNamedOwner`, the rule every space
 * follows), until they are removed from the pod. For PROTECTING a person and
 * their account ({@link podAdminRoleOutranks}), never for what somebody may do:
 * the pod role comes from a seat ({@link getPodAdminRole}). A FAILED read
 * throws.
 */
export async function podRanks(): Promise<Map<string, PodAdminRole>> {
  const { spaceId, admins } = await podAdmins(db);
  const ranks = new Map(admins.map((a) => [a.userId, a.role]));
  if (!spaceId || admins.some((a) => a.role === "owner")) return ranks;
  const space = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, spaceId),
    columns: { ownerId: true },
  });
  const named = space?.ownerId;
  if (!named || !(await isNamedOwner(db, spaceId, named))) return ranks;
  const member = await db.query.podMembers.findFirst({
    where: eq(podMembers.userId, named),
    columns: { removedAt: true },
  });
  if (!member?.removedAt) ranks.set(named, "owner");
  return ranks;
}

/** One person's rank in {@link podRanks}, or null. */
export async function podRankOf(userId: string): Promise<PodAdminRole | null> {
  return (await podRanks()).get(userId) ?? null;
}

/**
 * Does `target`'s role outrank `actor`'s? The owner outranks an admin, an
 * admin outranks everyone else. A pod admin may not act on the account of
 * someone above them (e.g. unlink the owner's sign-in), and a space manager
 * may not change or remove a member above them (`mayActOnMember`). The same
 * rank reads a pod-admin role and a space role: both are owner > admin > the
 * rest.
 */
export function podAdminRoleOutranks(
  target: string | null | undefined,
  actor: string | null | undefined
): boolean {
  const rank = (role: string | null | undefined) =>
    role === "owner" ? 2 : role === "admin" ? 1 : 0;
  return rank(target) > rank(actor);
}

/**
 * The people among `targetUserIds` whose pod role outranks `actorUserId`'s,
 * read from one map of roles ({@link podRanks}). Pure:
 * {@link assertAccountNotAbove} and `resetUserPassword`'s all-humans mode apply
 * it to the live roles.
 */
export function accountsAbove(
  roles: ReadonlyMap<string, string>,
  actorUserId: string,
  targetUserIds: readonly string[]
): string[] {
  const actorRole = roles.get(actorUserId);
  return targetUserIds.filter((id) =>
    podAdminRoleOutranks(roles.get(id), actorRole)
  );
}

/**
 * A pod admin acts on a person's ACCOUNT (delete it, reset its password,
 * revoke its keys, remove its agents) only when that person does not outrank
 * them: an admin never acts on the owner's account. Throws FORBIDDEN
 * otherwise. The doors: `system.deleteUser`, `system.resetUserPassword`,
 * `apiKeys.adminRevokeAllForUser`, `agentUsers.removeByUserId`
 * (`unlinkAccount` applies the same rank itself). Tripwire:
 * `__tripwires__/admin-acts-only-below.test.ts`.
 */
export async function assertAccountNotAbove(
  actorUserId: string,
  targetUserId: string
): Promise<void> {
  const above = accountsAbove(await podRanks(), actorUserId, [targetUserId]);
  if (above.length > 0) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the pod's owner can do this to their own account. To hand the pod to someone else, the owner uses Change the owner.",
    });
  }
}

/**
 * May a member holding `actorRole` in a space change or remove a member
 * holding `targetRole` there? Only a manager of the space (owner or admin),
 * and only someone the target does not outrank: an admin never demotes or
 * removes an owner, an editor changes nobody's role. Pure: the rule
 * `assertMayManageMember` and `removeFromPod` share. The last-owner rule is
 * separate (it needs a count).
 */
export function mayActOnMember(
  actorRole: string | null | undefined,
  targetRole: string | null | undefined
): boolean {
  return (
    isSpaceManageRole(actorRole) && !podAdminRoleOutranks(targetRole, actorRole)
  );
}

/**
 * THE guard for changing a member's role or removing a member from a space
 * (owner protection): the actor manages the space and is not outranked by the
 * target (`mayActOnMember`), and the space's last owner is never demoted or
 * removed. Called by the doors AFTER the governance gate granted the write,
 * so a proposal's replay checks its approver. Throws FORBIDDEN, or
 * BAD_REQUEST for the last owner. A failed read throws.
 */
export async function assertMayManageMember(args: {
  actorId: string;
  workspaceId: string;
  targetUserId: string;
  /** The role the target ends with; `null` = removed from the space. */
  newRole: string | null;
}): Promise<void> {
  const { actorId, workspaceId, targetUserId, newRole } = args;
  const rows = await db.query.workspaceMembers.findMany({
    where: and(
      eq(workspaceMembers.workspaceId, workspaceId),
      inArray(workspaceMembers.userId, [actorId, targetUserId])
    ),
    columns: { userId: true, role: true },
  });
  const actorRole = rows.find((r) => r.userId === actorId)?.role;
  const targetRole = rows.find((r) => r.userId === targetUserId)?.role;
  if (!mayActOnMember(actorRole, targetRole)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: isSpaceManageRole(actorRole)
        ? "You cannot change or remove a member whose role is above yours."
        : "Only the space's owners and admins can change or remove its members.",
    });
  }
  const endsLastOwner =
    newRole === null
      ? await isLastOwner({
          workspaceId,
          userId: targetUserId,
          role: targetRole,
        })
      : targetRole === "owner" &&
        newRole !== "owner" &&
        !(await hasAnotherOwner(workspaceId, targetUserId));
  if (endsLastOwner) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Cannot demote or remove the last owner of a space. Make another member an owner first.",
    });
  }
}

/**
 * Is `userId` the person the space's `owner_id` holds, whether the name counts
 * now or not (`isNamedOwner` of @synap/database asks whether it counts)? The
 * last-owner rule wants the raw name: once the owner seats are gone the name
 * counts again, so removing the last of them would let the person named back in.
 */
async function isNamedOwnerRaw(
  workspaceId: string,
  userId: string
): Promise<boolean> {
  const space = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, workspaceId),
    columns: { ownerId: true },
  });
  return space?.ownerId === userId;
}

/**
 * Is another PERSON seated as owner of the space? An agent's seat says nothing
 * about who owns a space (`space-owner.ts`), so it never keeps the last person
 * from being the last owner.
 */
async function hasAnotherOwner(
  workspaceId: string,
  userId: string
): Promise<boolean> {
  const owners = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.role, "owner"),
        ne(users.userType, "agent")
      )
    );
  return owners.some((o) => o.userId !== userId);
}

/**
 * Would removing this member leave the space with no owner? True for its only
 * seated owner, and for the owner it names when nobody else is seated as one
 * (their name could go to no one, and would let them back in). The last-owner
 * rule `assertMayManageMember` and `removeFromPod` share.
 */
export async function isLastOwner(args: {
  workspaceId: string;
  userId: string;
  role: string | null | undefined;
}): Promise<boolean> {
  const { workspaceId, userId, role } = args;
  if (role !== "owner" && !(await isNamedOwnerRaw(workspaceId, userId)))
    return false;
  return !(await hasAnotherOwner(workspaceId, userId));
}

/**
 * Who brings people into a space: its owners and admins, whether they add a
 * member or send an invite. A failed read throws, it is never "no".
 */
export async function mayAddPeople(args: {
  actorId: string;
  workspaceId: string;
}): Promise<boolean> {
  const actor = await getWorkspaceMembership(
    db,
    args.workspaceId,
    args.actorId
  );
  return isSpaceManageRole(actor?.role);
}

/**
 * {@link mayAddPeople} or FORBIDDEN. Called by both doors, so the two cannot
 * disagree; an approved request is asked as its approver.
 */
export async function assertMayAddPeople(args: {
  actorId: string;
  workspaceId: string;
}): Promise<void> {
  if (!(await mayAddPeople(args))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the space's owners and admins can add people to it.",
    });
  }
}

/**
 * The owner's seat of a space is given by an owner of it, and nobody else: a
 * member who may add people must not make an owner out of one. Called by the
 * door that can name that role, next to the guards here; the others (a change
 * of role, an invite) do not offer it. Throws FORBIDDEN; a failed read throws.
 */
export async function assertMayGiveOwnerSeat(args: {
  actorId: string;
  workspaceId: string;
}): Promise<void> {
  const actor = await getWorkspaceMembership(
    db,
    args.workspaceId,
    args.actorId
  );
  if (actor?.role !== "owner") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only an owner of the space can add another owner.",
    });
  }
}

/**
 * In the `pod-admin` system space, only the pod's OWNER changes a role or
 * removes a member (founder, 15 Dec 2026): a role there IS pod admin, so an
 * admin who could grant or remove it would hand out or take away the pod
 * itself. Admins keep their rights in every other space. A no-op for any
 * other space; called by the doors next to `assertMayManageMember`. Throws
 * FORBIDDEN; a failed read throws.
 */
export async function assertPodOwnerForPodAdminSpace(args: {
  actorId: string;
  workspaceId: string;
}): Promise<void> {
  const ws = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, args.workspaceId),
    columns: { systemSlug: true },
  });
  if (ws?.systemSlug !== POD_ADMIN_SYSTEM_SLUG) return;
  const actor = await getWorkspaceMembership(
    db,
    args.workspaceId,
    args.actorId
  );
  if (actor?.role !== "owner") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the pod's owner can make or remove a pod admin.",
    });
  }
}

/**
 * May `userId` manage an MCP server row in this scope? Workspace row → owner or
 * admin of that workspace; pod-wide row (`workspaceId` null) → pod admin.
 */
export async function canManageMcpServer(
  userId: string,
  workspaceId: string | null
): Promise<boolean> {
  if (!workspaceId) return isPodAdmin(userId);
  return isSpaceManageRole(await getWorkspaceRole(userId, workspaceId));
}

/**
 * THE management gate for an `mcp_servers` row — every door that writes one
 * (the settings router and the capability applier) calls it. Same scope rule as
 * `canManageMcpServer`; `level: "owner"` narrows a workspace row to its owner
 * or a pod admin (approval). Throws FORBIDDEN.
 */
export async function requireServerManager(
  userId: string,
  workspaceId: string | null,
  level: "admin" | "owner" = "admin"
): Promise<void> {
  if (!workspaceId) {
    await requirePodAdmin(userId);
    return;
  }
  const role = await getWorkspaceRole(userId, workspaceId);
  if (level === "owner") {
    // A pod admin approves too: the operator of a managed pod is copied into
    // spaces as `admin`, never `owner`, and already approves pod-wide servers
    // (whose tools reach every space), a wider act than one space's.
    if (role !== "owner" && !(await isPodAdmin(userId))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only workspace owners and pod admins can approve MCP server tool access.",
      });
    }
    return;
  }
  requireAdminRole(role);
}

/**
 * Materialize the pod's owner/admins as members of `workspaceId` — idempotently.
 *
 * "Pod admins" here is the canonical `isPodAdmin` notion: members of the
 * `pod-admin` system workspace with role owner/admin (NOT `pod_members.pod_role`).
 * Each gets a `workspace_members` row on `workspaceId` — role `owner` for the pod
 * owner, `admin` for pod admins. That row grants WRITE
 * (`verifyPermission` → `getWorkspaceMembership` returns `{ role }` →
 * `checkPermissionOrPropose` admits the mutation) so pod admins can administer a
 * shared workspace's entities inline.
 *
 * SECURITY — callers MUST only invoke this for pod_visible/pod_joinable
 * workspaces. A pod-visible workspace is ALREADY pod-readable, so its own rows
 * gain no new readers. ONE widening remains, by design (decision B,
 * 2026-09-27): a member row in a space a SHARED ROLE is granted to admits that
 * role's pod-shared entities (`podSharedFacetGrantWhere` keys on
 * `workspace_members` ∪ owned spaces) — an admin
 * administering the space sees what the space was granted. Materializing into a PRIVATE workspace, by contrast,
 * WOULD widen its reads (a member row makes its entities visible) — never do it.
 *
 * Idempotent: a direct insert with `onConflictDoNothing()` on the
 * `(workspace_id, user_id)` unique index — NOT `WorkspaceMemberRepository.add`,
 * which is a bare insert that 23505s on a race — and it does NOT run the
 * invite-accept side-effects (`ensureTeamPersonForMember`): these are
 * auto-materialized admins, not domain team members. Users who are both owner
 * and admin of the pod-admin workspace resolve to `owner` (owner-first), so a
 * re-run never downgrades an owner to admin.
 */
export async function materializePodAdminsIntoWorkspace(
  workspaceId: string
): Promise<void> {
  // THE reader (R3 W2): the live Pod Admin space's owner and admins, one row
  // per person, owner first (a person both owner and admin is `owner`).
  const { admins } = await podAdmins(db);
  if (admins.length === 0) return;
  const roleByUser = new Map(admins.map((a) => [a.userId, a.role]));
  await seatNamedOwner(db, workspaceId);

  await db
    .insert(workspaceMembers)
    .values(
      Array.from(roleByUser.entries()).map(([userId, role]) => ({
        workspaceId,
        userId,
        role,
      }))
    )
    .onConflictDoNothing();
}
