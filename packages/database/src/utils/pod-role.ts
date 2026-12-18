/**
 * THE POD ROLE: who owns and administers this pod (R3, founder 17 Dec 2026:
 * "the role record is pod_members").
 *
 * Two stores hold it during the move:
 *   - the `pod-admin` system space: its `owner` / `admin` members ARE the
 *     pod's owner and admins. Still THE answer until the cut-over (W3);
 *   - `pod_members.pod_role` (`owner` | `admin` | `member`, live while
 *     `removed_at` is NULL): the record the role moves to.
 *
 * W1 (this module's writers): every write of the space's membership also
 * writes the record, in the same connection or transaction, through
 * `mirrorPodRoleFromSpace` (the record follows what the space now says) or
 * `setPodRole` (the one upsert). Migration 0546 healed the rows written
 * before.
 */

import { and, eq, inArray } from "drizzle-orm";
import {
  POD_ADMIN_ROLES,
  POD_ADMIN_SYSTEM_SLUG,
} from "@synap-core/types/console";
import type { db } from "../client-pg.js";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";

/** The roles a `pod_members` row carries. */
export const POD_ROLES = ["owner", "admin", "member"] as const;
export type PodRole = (typeof POD_ROLES)[number];

/** A role that makes a person the pod's owner or one of its admins. */
export type PodAdminRole = (typeof POD_ADMIN_ROLES)[number];

export function isPodAdminRole(role: unknown): role is PodAdminRole {
  return (POD_ADMIN_ROLES as readonly unknown[]).includes(role);
}

/** A connection or a transaction: the role is written where the space is. */
export type PodRoleConn = Pick<typeof db, "select" | "insert" | "update">;

/**
 * THE upsert of a person's pod role: the row is live (`removed_at` cleared)
 * and carries `role`. A failed write throws.
 */
export async function setPodRole(
  conn: Pick<typeof db, "insert">,
  args: { userId: string; role: PodRole; invitedBy?: string | null }
): Promise<void> {
  await conn
    .insert(podMembers)
    .values({
      userId: args.userId,
      podRole: args.role,
      invitedBy: args.invitedBy ?? null,
    })
    .onConflictDoUpdate({
      target: podMembers.userId,
      set: { podRole: args.role, removedAt: null },
    });
}

/**
 * A person who is no longer the pod's owner or an admin stays a pod member:
 * an `owner` / `admin` row becomes `member`; `removed_at` is left as it is
 * (`removeFromPod` stamps it when the person leaves every space). No row:
 * nothing to do.
 */
export async function clearPodAdminRole(
  conn: Pick<typeof db, "update">,
  userId: string
): Promise<void> {
  await conn
    .update(podMembers)
    .set({ podRole: "member" })
    .where(
      and(
        eq(podMembers.userId, userId),
        inArray(podMembers.podRole, [...POD_ADMIN_ROLES])
      )
    );
}

/**
 * The record follows the space (the W1 dual-write): called right after a
 * write of `userId`'s membership in `workspaceId`. A no-op unless that space
 * is the `pod-admin` system space; there, an `owner` / `admin` seat is set on
 * the record, and anything else (another role, or no seat) clears it.
 * Returns the role the record now holds for the person, or null when it
 * holds no admin role (or the space is not the pod-admin space). A failed
 * read or write throws.
 */
export async function mirrorPodRoleFromSpace(
  conn: PodRoleConn,
  args: { workspaceId: string; userId: string }
): Promise<PodAdminRole | null> {
  const [space] = await conn
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, args.workspaceId),
        eq(workspaces.systemSlug, POD_ADMIN_SYSTEM_SLUG)
      )
    )
    .limit(1);
  if (!space) return null;
  const [seat] = await conn
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, args.workspaceId),
        eq(workspaceMembers.userId, args.userId)
      )
    )
    .limit(1);
  const role = seat?.role;
  if (isPodAdminRole(role)) {
    await setPodRole(conn, { userId: args.userId, role });
    return role;
  }
  await clearPodAdminRole(conn, args.userId);
  return null;
}
