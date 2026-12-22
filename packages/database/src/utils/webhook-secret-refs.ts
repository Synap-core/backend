/**
 * Retire the vault rows of deleted webhook subscriptions (0562): an inbound
 * source keeps its signing secret in its owner's vault (`secret_ref`,
 * `vault://<id>`), so when the source goes, its vault row is soft-deleted
 * IN THE SAME TRANSACTION and no live secret outlives it.
 *
 * The ONE retire step, called by every path that deletes subscriptions: the
 * API's `deleteWebhookSubscriptions` (every delete door) and
 * `WorkspaceRepository.delete` (a space's sources, which the workspaces FK
 * cascade would otherwise remove behind the vault's back). Only the
 * subscription OWNER's own live row is touched.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { secrets } from "../schema/secrets-vault.js";
import { parseVaultReference } from "./vault-reference.js";

/** A deleted subscription row, as its delete's `returning` gives it. */
export interface DeletedWebhookSecretRef {
  userId: string;
  secretRef: string | null;
}

/** The pod's db or one of its transactions (a type only: no client loads). */
type DbHandle = typeof import("../client-pg.js").db;
type Executor = Pick<DbHandle, "update">;

export async function retireWebhookSecretRefs(
  tx: Executor,
  rows: ReadonlyArray<DeletedWebhookSecretRef>
): Promise<void> {
  const byOwner = new Map<string, string[]>();
  for (const row of rows) {
    const ref = row.secretRef ? parseVaultReference(row.secretRef) : null;
    if (!ref) continue;
    byOwner.set(row.userId, [...(byOwner.get(row.userId) ?? []), ref.secretId]);
  }
  for (const [userId, ids] of byOwner) {
    await tx
      .update(secrets)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          inArray(secrets.id, ids),
          eq(secrets.userId, userId),
          isNull(secrets.deletedAt)
        )
      );
  }
}
