/**
 * The boot half of a fresh pod's general space (`ensureGeneralSpace`,
 * @synap/database; founder, 17 Dec 2026; finding 86b0b2c3). The owner's seed
 * makes it at install; a pod seeded before that (the lab pods of v1.2.11)
 * gets it here, once: it is made only while the pod has never held a domain
 * space. Its pod admins are seated in it the way every pod-visible space
 * seats them (`materializePodAdminsIntoWorkspace`), so an initial admin's
 * agent (the lab's founder) can file into it.
 */
import { db, ensureGeneralSpace } from "@synap/database";
import { resolvePodOwnerUserId } from "./capabilities/pod-owner.js";
import { reconcileBaseDefaults } from "./template-apply/base-defaults.js";
import { materializePodAdminsIntoWorkspace } from "../utils/workspace-role.js";

export async function ensurePodGeneralSpace(): Promise<{
  workspaceId: string | null;
  created: boolean;
}> {
  const ownerId = await resolvePodOwnerUserId();
  // No owner yet (a pod before its first claim): the owner's seed makes it.
  if (!ownerId) return { workspaceId: null, created: false };
  const result = await db.transaction((tx) =>
    ensureGeneralSpace(tx, { ownerId })
  );
  if (result.workspaceId) {
    await materializePodAdminsIntoWorkspace(result.workspaceId);
    // Born here, so it gets its defaults here: a later start creates no
    // automation.
    await reconcileBaseDefaults({
      workspaceId: result.workspaceId,
      userId: ownerId,
    });
  }
  return result;
}
