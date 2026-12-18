/**
 * resolvePodOwnerUserId — the single source for "who owns this pod".
 *
 * The pod's owner, else its earliest-joined admin. Null on a pre-bootstrap
 * pod (no owner yet). Shared by `ensureSynapCoreCapability` (attributes the
 * seed to the owner) and `notifyCapabilityUpdatesAvailable` (the
 * notification recipient) — one copy so the two never silently diverge.
 *
 * Both resolvers wrap THE reader of the pod role, `podAdmins`
 * (@synap/database utils/pod-role.ts, R3 W2): the live Pod Admin space's
 * owner first, then admins by join time (id breaks a tie), the same rule
 * the `isPodAdmin` authorization floor reads. `db` is passed on purpose:
 * the reader then uses this package's client.
 */
import { db, podAdmins } from "@synap/database";

export async function resolvePodOwnerUserId(): Promise<string | null> {
  const { admins } = await podAdmins(db);
  return admins[0]?.userId ?? null;
}

/**
 * resolvePodAdminUserIds — the pod owner AND every pod admin, deduped.
 *
 * Same canonical notion of "pod admin" the `isPodAdmin` authorization floor
 * uses (`podAdmins`). Returns an empty array on a pre-bootstrap pod (no Pod
 * Admin space yet). Used to route pod-wide (workspaceId === null) governance
 * attention, which has no workspace membership to notify.
 */
export async function resolvePodAdminUserIds(): Promise<string[]> {
  const { admins } = await podAdmins(db);
  return admins.map((a) => a.userId);
}
