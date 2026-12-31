/**
 * Pod-authoritative access projection.
 *
 * This deliberately consumes only local membership snapshots. An external
 * issuer may request a session or grant, but it never defines what the Pod
 * considers active access.
 *
 * `readPodUserAccess` + `hasActivePodAccess` are the ONE answer to "does this
 * person still hold access here?" for every federation door that links or
 * re-admits a person (identity-link receipts, the invite-is-the-consent
 * link). Membership is read on each use, never from the moment of linking.
 *
 * Access = a live space or project membership, OWNING a live space (its
 * `owner_id`: a space's owner may hold no member row, and every read floor
 * already counts them), the Pod owner/admin role, or a LIVE `pod_members` row (a pod invite on a pod with no ordinary space yet;
 * founder Q-B1, 0357). A removed person's row carries `removed_at`.
 */

import { and, eq, isNull } from "drizzle-orm";
import { db } from "../client-pg.js";
import { projectMembers } from "../schema/project-members.js";
import { projects } from "../schema/projects.js";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { personOfOwner, podOwner } from "../utils/owner-person.js";
import { notePodRoleDrift } from "../utils/pod-role.js";
import { ownsSpaceWhere } from "../utils/space-owner.js";
import { apiKeys, users } from "../schema/index.js";

export type PodUserAccess = {
  podRole: "owner" | "admin" | "member";
  /** Holds a LIVE `pod_members` row (joined by a pod invite, not removed). */
  podMember: boolean;
  workspaceScopes: Array<{
    workspaceId: string;
    role: "owner" | "admin" | "editor" | "viewer";
  }>;
  projectScopes: Array<{
    projectId: string;
    workspaceId: string | null;
    role: "owner" | "admin" | "editor" | "viewer";
  }>;
};

type WorkspaceMembershipSnapshot = {
  workspaceId: string;
  role: string;
  systemSlug: string | null;
  workspaceArchivedAt?: Date | null;
};

type ProjectMembershipSnapshot = {
  projectId: string;
  workspaceId: string | null;
  role: string;
  status: string;
  workspaceArchivedAt?: Date | null;
  workspaceSystemSlug?: string | null;
};

const workspaceRoles = new Set(["owner", "admin", "editor", "viewer"]);

/**
 * Keep the Pod administration membership separate from user-facing scopes.
 * An owner/admin can still authenticate before creating an ordinary workspace;
 * callers decide whether that Pod-wide role is sufficient for their operation.
 */
export function projectPodUserAccess(
  memberships: readonly WorkspaceMembershipSnapshot[],
  projectMemberships: readonly ProjectMembershipSnapshot[] = [],
  podMember = false
): PodUserAccess {
  const podAdminMembership = memberships.find(
    (membership) =>
      membership.systemSlug === "pod-admin" && !membership.workspaceArchivedAt
  );
  const podRole =
    podAdminMembership?.role === "owner" || podAdminMembership?.role === "admin"
      ? podAdminMembership.role
      : "member";

  return {
    podRole,
    podMember,
    workspaceScopes: memberships.flatMap((membership) => {
      if (
        membership.systemSlug === "pod-admin" ||
        membership.workspaceArchivedAt ||
        !workspaceRoles.has(membership.role)
      ) {
        return [];
      }
      return [
        {
          workspaceId: membership.workspaceId,
          role: membership.role as PodUserAccess["workspaceScopes"][number]["role"],
        },
      ];
    }),
    projectScopes: projectMemberships.flatMap((membership) => {
      if (
        membership.status !== "active" ||
        (membership.workspaceId !== null &&
          (membership.workspaceArchivedAt || membership.workspaceSystemSlug)) ||
        !workspaceRoles.has(membership.role)
      ) {
        return [];
      }
      return [
        {
          projectId: membership.projectId,
          workspaceId: membership.workspaceId,
          role: membership.role as PodUserAccess["projectScopes"][number]["role"],
        },
      ];
    }),
  };
}

/**
 * `userId`'s current local memberships, projected. Four reads keyed by the
 * person's id: `workspace_members` and `project_members`, each joined to its
 * parent by primary key, the `pod_members` unique index, and the spaces they
 * own (a pod has few spaces). A failed read throws; it never reads as "no
 * access".
 *
 * A live space they OWN with no member row reads as a scope with the role
 * `owner`; where a member row exists, its role is the answer. A system space
 * never counts this way: the Pod role comes from a seat, never from `owner_id`.
 * Nor does any space for a person REMOVED from the pod (`removed_at` set): the
 * name a space still carries must not let them back in. A seat given since
 * does, on its own; a new pod invite clears the removal.
 *
 * `pod_members` counts only while LIVE (`removed_at` null): the row records
 * how a person joined, and `removeFromPod` stamps `removed_at` instead of
 * deleting it.
 */
export async function readPodUserAccess(
  userId: string,
  conn: Pick<typeof db, "select"> = db
): Promise<PodUserAccess> {
  const [memberships, projectMemberships, podMemberRows, owned] =
    await Promise.all([
      conn
        .select({
          workspaceId: workspaceMembers.workspaceId,
          role: workspaceMembers.role,
          systemSlug: workspaces.systemSlug,
          workspaceArchivedAt: workspaces.archivedAt,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(eq(workspaceMembers.userId, userId)),
      conn
        .select({
          projectId: projectMembers.projectId,
          workspaceId: projects.workspaceId,
          role: projectMembers.role,
          status: projects.status,
          workspaceArchivedAt: workspaces.archivedAt,
          workspaceSystemSlug: workspaces.systemSlug,
        })
        .from(projectMembers)
        .innerJoin(projects, eq(projects.id, projectMembers.projectId))
        .leftJoin(workspaces, eq(workspaces.id, projects.workspaceId))
        .where(eq(projectMembers.userId, userId)),
      conn
        .select({
          podRole: podMembers.podRole,
          removedAt: podMembers.removedAt,
        })
        .from(podMembers)
        .where(eq(podMembers.userId, userId))
        .limit(1),
      conn
        .select({ workspaceId: workspaces.id })
        .from(workspaces)
        .where(
          and(
            // The name counts only while no seat contradicts it (the one rule).
            ownsSpaceWhere(userId),
            isNull(workspaces.archivedAt),
            isNull(workspaces.systemSlug)
          )
        ),
    ]);
  const [podMember] = podMemberRows;
  const removed = !!podMember?.removedAt;
  const live = podMember && !removed ? podMember : null;
  const seated = new Set(memberships.map((m) => m.workspaceId));
  const access = projectPodUserAccess(
    [
      ...memberships,
      ...owned
        .filter((space) => !removed && !seated.has(space.workspaceId))
        .map((space) => ({ ...space, role: "owner", systemSlug: null })),
    ],
    projectMemberships,
    live !== null
  );
  // The pod role answers from the Pod Admin space (R3 W2); the record
  // (`pod_members`, read just above) is compared in shadow and a
  // disagreement logged, never acted on.
  notePodRoleDrift(
    userId,
    access.podRole,
    live?.podRole ?? null,
    "readPodUserAccess"
  );
  return access;
}

/**
 * Does `access` hold any live access on this Pod: a live space (a seat, or
 * owned) or project membership, a live `pod_members` row, or the Pod owner/admin role (who may
 * hold no ordinary space yet)?
 */
export function hasActivePodAccess(access: PodUserAccess): boolean {
  return (
    access.workspaceScopes.length > 0 ||
    access.projectScopes.length > 0 ||
    access.podMember ||
    access.podRole === "owner" ||
    access.podRole === "admin"
  );
}

/**
 * Whoever acts for a person (their key's holder, an agent, an app, a sync, an
 * automation) acts only while that person holds access to this pod. Asked when
 * it acts, never remembered, so every way of losing access counts and getting
 * it back is enough. `principalId` is the person or one of their agents; one
 * that stands for no person (a system owner, an agent nobody owns) is the
 * pod's own and passes. A failed read throws: nothing acts on a guess.
 */
export async function principalHoldsPodAccess(
  principalId: string,
  conn: Pick<typeof db, "select"> = db
): Promise<boolean> {
  const person = await personOfOwner(conn, principalId);
  if (!person) return true;
  return hasActivePodAccess(await readPodUserAccess(person, conn));
}

/**
 * Whom to ask {@link principalHoldsPodAccess} about for a key: the person it is
 * linked to, else its holder. A child key acts for an OUTSIDE user of somebody's
 * integration (`parent_key_id`), who need hold no seat here: it lasts as long
 * as the person whose integration it is, so the parent key answers.
 */
export async function keyActsFor(
  key: {
    userId: string;
    linkedUserId: string | null;
    parentKeyId: string | null;
  },
  conn: Pick<typeof db, "select"> = db
): Promise<string> {
  if (key.parentKeyId) {
    const [parent] = await conn
      .select({ userId: apiKeys.userId, linkedUserId: apiKeys.linkedUserId })
      .from(apiKeys)
      .where(eq(apiKeys.id, key.parentKeyId))
      .limit(1);
    if (parent) return parent.linkedUserId ?? parent.userId;
  }
  return key.linkedUserId ?? key.userId;
}

/** Does whoever this key acts for ({@link keyActsFor}) hold access to the pod? */
export async function keyHoldsPodAccess(
  key: Parameters<typeof keyActsFor>[0],
  conn: Pick<typeof db, "select"> = db
): Promise<boolean> {
  return principalHoldsPodAccess(await keyActsFor(key, conn), conn);
}

/**
 * The pod's current owner as the Control Plane records one: their email and
 * the SAME projection `readPodUserAccess` gives every other door (the ownership
 * notice sent after "Change the owner" uses it too), so a pull and a push carry
 * one shape. `null` when the pod has no live human owner. A failed read throws.
 */
export async function readPodOwnerAccess(
  conn: Pick<typeof db, "select"> = db
): Promise<{ email: string; access: PodUserAccess } | null> {
  const ownerId = await podOwner(conn);
  if (!ownerId) return null;
  const [row] = await conn
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);
  if (!row?.email) return null;
  return { email: row.email, access: await readPodUserAccess(ownerId, conn) };
}
