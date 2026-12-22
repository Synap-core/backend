/**
 * Where a webhook's signing secret is KEPT: the vault of the person the door
 * redeems it as, never plain text on a row (design 2168f4cf §3).
 *
 * Two writers share these doors: `provisionInboundWebhook` (a provider's
 * signing secret, `tools.metadata.<provider>.webhook.secretVaultRef`) and the
 * inbound sources (`createInboundWebhookSource` /
 * `rotateInboundWebhookSecret`, `webhook_subscriptions.secret_ref`, 0562).
 * Both encrypt with the pod's server key (`encryptServerSide`), the vault
 * row's id as the binding (AAD), and keep only its `vault://<id>` reference.
 * The secret is never logged here.
 */
import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  isNull,
  encryptServerSide,
  isServerVaultAvailable,
  parseVaultReference,
  retireWebhookSecretRefs,
  webhookSubscriptions,
} from "@synap/database";
import { secrets } from "@synap/database/schema";
import { makeVaultReference } from "@synap-core/types/vault";
import type { SQL } from "drizzle-orm";

export type WebhookSecretTx = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

/**
 * The ONE refusal of a pod whose vault has no server key: it cannot keep a
 * signing secret, so nothing is written.
 */
export function assertWebhookSecretVault(): void {
  if (!isServerVaultAvailable()) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "This pod's vault has no server key, so it cannot keep a signing secret. Set VAULT_SERVER_KEY and try again.",
    });
  }
}

/**
 * Encrypt a webhook signing secret into `userId`'s vault and return its
 * `vault://<id>` reference. Rewrites the row `currentRef` points at when it is
 * that person's live row, so replacing a secret never leaves an orphan
 * behind. The row id is the encryption's AAD, so it is fixed first.
 */
export async function storeWebhookSecret(
  tx: WebhookSecretTx,
  input: {
    userId: string;
    workspaceId: string | null;
    currentRef: string | null;
    name: string;
    description: string;
    serviceId: string;
    plaintext: string;
  }
): Promise<string> {
  const currentId = input.currentRef
    ? (parseVaultReference(input.currentRef)?.secretId ?? null)
    : null;
  const [existing] = currentId
    ? await tx
        .select({ id: secrets.id })
        .from(secrets)
        .where(
          and(
            eq(secrets.id, currentId),
            eq(secrets.userId, input.userId),
            isNull(secrets.deletedAt)
          )
        )
        .limit(1)
    : [];
  const secretId = existing?.id ?? randomUUID();
  const blob = encryptServerSide(input.plaintext, {
    column: "secrets.encrypted_data",
    rowId: secretId,
  });
  if (existing) {
    await tx
      .update(secrets)
      .set({
        encryptedData: blob.encryptedData,
        iv: blob.iv,
        authTag: blob.authTag,
        encryptionMode: "server",
        updatedAt: new Date(),
      })
      .where(eq(secrets.id, secretId));
  } else {
    await tx.insert(secrets).values({
      id: secretId,
      userId: input.userId,
      workspaceId: input.workspaceId,
      name: input.name,
      type: "api_key",
      description: input.description,
      serviceId: input.serviceId,
      encryptionMode: "server",
      encryptedData: blob.encryptedData,
      iv: blob.iv,
      authTag: blob.authTag,
    });
  }
  return makeVaultReference(secretId);
}

/**
 * Delete the webhook subscriptions `where` selects and, in the same
 * transaction, soft-delete the vault row of each one that kept its secret
 * there (`secret_ref`, an inbound source): a deleted source leaves no live
 * secret behind. Every door that deletes a subscription goes through here.
 * Returns how many rows were deleted.
 */
export async function deleteWebhookSubscriptions(where: SQL): Promise<number> {
  return db.transaction(async (tx) => {
    const gone = await tx.delete(webhookSubscriptions).where(where).returning({
      userId: webhookSubscriptions.userId,
      secretRef: webhookSubscriptions.secretRef,
    });
    await retireWebhookSecretRefs(tx, gone);
    return gone.length;
  });
}
