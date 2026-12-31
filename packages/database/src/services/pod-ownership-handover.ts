/**
 * Hand a pod's ownership to another person, in ONE transaction (founder,
 * 15 Dec 2026, "Change the owner": "it sends an email to the person that will
 * do the setup and become the owner, and I am retrograded to admin").
 *
 * Called only when the invitee accepts an ownership invite
 * (`acceptInviteFor`, api): the pod's owner started it with
 * `workspaces.changeOwner`; the invitee's own sign-in finishes it.
 *
 * What moves, all or nothing:
 *   - the `pod-admin` system space: the old owner becomes `admin` FIRST, then
 *     the new one is seated `owner` (the 0528 trigger refuses a second owner),
 *     and the space's `owner_id` follows;
 *   - every pod-visible space (`pod_visible` / `pod_joinable`, the spaces pod
 *     admins are materialized into): the new owner is `owner` there, the old
 *     owner `admin` (what `materializePodAdminsIntoWorkspace` gives a pod
 *     admin), and `owner_id` follows where the old owner held it. A PRIVATE
 *     space is never touched: the old owner keeps their own, the new owner
 *     enters none;
 *   - `pod_members` (`setPodRole`): the new owner's row is `owner` and live,
 *     the old owner's is `admin` (`ownerAndActor` reads the owner there);
 *   - `pod_settings.settings.managedBy`: the old owner, and since when — the
 *     mark "end managed service" (Lane D2) reads. A pod that is ALREADY
 *     managed keeps its mark's manager and date through a later hand-over
 *     (the client changing the owner again must not become its manager);
 *     only `ownerUserId` and `inviteId` follow;
 *   - whatever the caller's `within` writes in the same transaction (the
 *     accept door: the acceptance record and spending the invite), so the
 *     pod never changes hands while its invite stays redeemable.
 *
 * Refused (nothing written) when the pod has no live pod-admin space, when
 * `fromUserId` is not its one owner at this moment (the owner changed since
 * the invite was made), or when both are the same person. A failed read or
 * write throws and rolls everything back.
 */

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../client-pg.js";
import {
  podSettings,
  type PodManagedMark,
  type PodSettingsBlob,
} from "../schema/pod-settings.js";
import { workspaceMembers, workspaces } from "../schema/workspaces.js";
import { setPodRole } from "../utils/pod-role.js";
import { newSpaceSeat, seatRoleWrite } from "../utils/seat-role-write.js";
import { seatNamedOwner } from "../utils/space-owner.js";
import { podVisibleWorkspaceWhere } from "../utils/user-visible-where.js";

export type PodOwnershipHandoverRefusal =
  "no_pod_admin_space" | "not_the_owner" | "same_person";

export class PodOwnershipHandoverError extends Error {
  constructor(readonly reason: PodOwnershipHandoverRefusal) {
    super(
      reason === "no_pod_admin_space"
        ? "This pod has no pod-admin space to hand over."
        : reason === "not_the_owner"
          ? "The person who sent this invitation no longer owns the pod."
          : "This person already owns the pod."
    );
    this.name = "PodOwnershipHandoverError";
  }
}

/** The transaction the hand-over runs in, handed to `within`. */
export type PodOwnershipHandoverTx = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

export interface PodOwnershipHandover {
  podAdminWorkspaceId: string;
  /** The pod-visible spaces whose roles followed the hand-over. */
  spaceIds: string[];
  managedBy: PodManagedMark;
  /** False when the pod already carried a managed mark (a later hand-over). */
  firstHandover: boolean;
}

/** `settings.managedBy` key on the singleton `pod_settings` row. */
export const POD_MANAGED_BY_SETTING = "managedBy" as const;

export async function handOverPodOwnership(
  args: {
    fromUserId: string;
    toUserId: string;
    inviteId?: string | null;
    at?: Date;
    /** More writes that commit or roll back with the hand-over. */
    within?: (tx: PodOwnershipHandoverTx) => Promise<void>;
  },
  conn: Pick<typeof db, "transaction"> = db
): Promise<PodOwnershipHandover> {
  const { fromUserId, toUserId } = args;
  if (fromUserId === toUserId)
    throw new PodOwnershipHandoverError("same_person");
  const at = args.at ?? new Date();

  return conn.transaction(async (tx) => {
    // The lock every owner seating takes (`seedAdminUser`): the owner set
    // cannot change between the read below and the writes.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('synap:initial-federated-owner-bootstrap'))`
    );

    const [podAdmin] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(
        and(
          eq(workspaces.systemSlug, "pod-admin"),
          isNull(workspaces.archivedAt)
        )
      )
      .limit(1);
    if (!podAdmin) throw new PodOwnershipHandoverError("no_pod_admin_space");

    const owners = await tx
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, podAdmin.id),
          eq(workspaceMembers.role, "owner")
        )
      );
    if (owners.length !== 1 || owners[0]!.userId !== fromUserId) {
      throw new PodOwnershipHandoverError("not_the_owner");
    }

    /** `owner` for the new owner in a space (joins, or is promoted). */
    const seatOwner = async (workspaceId: string) => {
      await tx
        .insert(workspaceMembers)
        .values({ workspaceId, userId: toUserId, ...newSpaceSeat("owner") })
        .onConflictDoUpdate({
          target: [workspaceMembers.workspaceId, workspaceMembers.userId],
          set: seatRoleWrite(workspaceMembers, "owner"),
        });
    };
    /** The old owner's `owner` row becomes `admin`. */
    const demote = async (workspaceId: string) => {
      await tx
        .update(workspaceMembers)
        .set(seatRoleWrite(workspaceMembers, "admin"))
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, fromUserId),
            eq(workspaceMembers.role, "owner")
          )
        );
    };

    // The pod: demote, THEN seat (one owner at every moment, 0528).
    await demote(podAdmin.id);
    await seatOwner(podAdmin.id);
    await tx
      .update(workspaces)
      .set({ ownerId: toUserId })
      .where(eq(workspaces.id, podAdmin.id));

    // The pod-visible spaces, the set pod admins are materialized into,
    // through the one pod-visible door. The new owner was seated in pod-admin
    // just above (in this transaction), so they pass its reader gate: the
    // set is every pod-visible space.
    const podVisible = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(
        and(isNull(workspaces.systemSlug), podVisibleWorkspaceWhere(toUserId))
      );
    const spaceIds = podVisible.map((w) => w.id);
    for (const id of spaceIds) {
      // Somebody else's own space stays theirs; the old owner's moves below.
      await seatNamedOwner(tx, id);
      await demote(id);
      await seatOwner(id);
      // A pod admin is an admin of every pod-visible space (materialization).
      await tx
        .insert(workspaceMembers)
        .values({
          workspaceId: id,
          userId: fromUserId,
          ...newSpaceSeat("admin"),
        })
        .onConflictDoNothing();
    }
    if (spaceIds.length > 0) {
      await tx
        .update(workspaces)
        .set({ ownerId: toUserId })
        .where(
          and(
            inArray(workspaces.id, spaceIds),
            eq(workspaces.ownerId, fromUserId)
          )
        );
    }

    // `pod_members`, through the role's one writer (R3 W1): the old owner is
    // a live `admin` row FIRST (even when they held no row: a pod seeded
    // before 0560 gave its owner none), then the new owner a live `owner`
    // row, as in the space above.
    await setPodRole(tx, { userId: fromUserId, role: "admin" });
    await setPodRole(tx, {
      userId: toUserId,
      role: "owner",
      invitedBy: fromUserId,
    });

    // The managed mark, on the singleton row (created when absent). A pod
    // that is already managed keeps who manages it and since when: a second
    // hand-over (the client passing the pod on) only moves the owner.
    const [settingsRow] = await tx
      .select({ id: podSettings.id, settings: podSettings.settings })
      .from(podSettings)
      .orderBy(asc(podSettings.createdAt))
      .limit(1);
    const existing = (settingsRow?.settings as PodSettingsBlob | undefined)?.[
      POD_MANAGED_BY_SETTING
    ];
    const firstHandover = !(existing && typeof existing.userId === "string");
    const managedBy: PodManagedMark = firstHandover
      ? {
          userId: fromUserId,
          since: at.toISOString(),
          ownerUserId: toUserId,
          inviteId: args.inviteId ?? null,
        }
      : {
          ...existing!,
          ownerUserId: toUserId,
          inviteId: args.inviteId ?? null,
        };
    const patch: PodSettingsBlob = { [POD_MANAGED_BY_SETTING]: managedBy };
    if (settingsRow) {
      await tx
        .update(podSettings)
        .set({
          settings: sql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: at,
        })
        .where(eq(podSettings.id, settingsRow.id));
    } else {
      await tx.insert(podSettings).values({ settings: patch });
    }

    if (args.within) await args.within(tx);

    return {
      podAdminWorkspaceId: podAdmin.id,
      spaceIds,
      managedBy,
      firstHandover,
    };
  });
}

/** The pod's managed mark, or null when it was never handed over. A failed read throws. */
export async function readPodManagedMark(
  conn: Pick<typeof db, "select"> = db
): Promise<PodManagedMark | null> {
  const [row] = await conn
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(asc(podSettings.createdAt))
    .limit(1);
  const mark = (row?.settings as PodSettingsBlob | undefined)?.[
    POD_MANAGED_BY_SETTING
  ] as PodManagedMark | undefined;
  return mark && typeof mark.userId === "string" ? mark : null;
}
