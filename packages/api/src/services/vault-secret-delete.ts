/**
 * The ONE soft delete of a vault secret on the capability write-gate, shared by
 * the person's own call (`secretsVault.deleteSecret`, which Hub `DELETE
 * /vault/secrets/:id` runs) and its approval half (`secret/delete` executor,
 * after a person approved an agent's request): an approved delete is the delete
 * the approver would have made by hand.
 *
 * Never a hard delete: grants and audit rows reference the secret, and
 * `resolveVaultSecret` answers null for a deleted one, so its grants die with it.
 */

import { TRPCError } from "@trpc/server";
import { db, eq } from "@synap/database";
import { secrets } from "@synap/database/schema";
import { auditLog } from "../utils/audit-log.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";

/**
 * The live secret `userId` may delete, or a refusal: NOT_FOUND for one that is
 * missing or already deleted, FORBIDDEN for one they may not write. Judged on
 * the LOADED row's space (editor or above), or its owner when it is in none;
 * never on a space the request names.
 */
export async function loadDeletableSecret(
  userId: string,
  id: string
): Promise<{ id: string; name: string; workspaceId: string | null }> {
  const secret = await db.query.secrets.findFirst({
    where: eq(secrets.id, id),
    columns: {
      id: true,
      name: true,
      workspaceId: true,
      userId: true,
      deletedAt: true,
    },
  });
  if (!secret || secret.deletedAt) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Secret not found" });
  }
  await assertWorkspaceWrite(db, userId, {
    workspaceId: secret.workspaceId,
    ownerId: secret.userId,
  });
  return { id: secret.id, name: secret.name, workspaceId: secret.workspaceId };
}

/** Soft-delete one secret as `userId`, on the check above. */
export async function softDeleteSecret(
  userId: string,
  id: string
): Promise<void> {
  const secret = await loadDeletableSecret(userId, id);

  await db
    .update(secrets)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(eq(secrets.id, id));

  auditLog({
    subjectType: "secret",
    action: "delete",
    phase: "completed",
    subjectId: id,
    userId,
    workspaceId: secret.workspaceId ?? undefined,
    data: { id },
  });
}
