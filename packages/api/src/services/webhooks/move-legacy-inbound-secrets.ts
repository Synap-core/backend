/**
 * Inbound webhook sources made before 0561 keep their signing secret in plain
 * text on the row. This moves each into its owner's vault (design 2168f4cf
 * §3). The VALUE is unchanged, so senders keep working.
 *
 * WHEN is the start's to say: once this version serves and no update can roll
 * it back (apps/api `startup/move-webhook-secrets-once-serving.ts`), since a
 * version before 0562 reads only the column this empties.
 *
 * One transaction per row: lock it, re-check it is still legacy (a second
 * process, a rotation or a delete got there first: skip), write the vault row,
 * set `secret_ref`, null `secret`. A row that fails stays as it was and is
 * retried at the next boot. A pod with no vault key moves nothing; pod health
 * reports it (`vaultKey:webhookSecrets`, `pod-health/evaluate.ts`).
 *
 * Outbound rows are never touched: the delivery worker signs with `secret`.
 */
import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  eq,
  isNull,
  drizzleSql,
  isServerVaultAvailable,
  webhookSubscriptions,
} from "@synap/database";
import { sourceSecretLabel } from "./inbound-source.js";
import { storeWebhookSecret } from "./webhook-secret-vault.js";

const logger = createLogger({ module: "move-legacy-inbound-secrets" });

/** How many rows one boot moves at most; the rest wait for the next boot. */
export const LEGACY_INBOUND_SECRETS_PER_RUN = 500;

const isLegacyInbound = () =>
  and(
    eq(webhookSubscriptions.direction, "inbound"),
    drizzleSql`${webhookSubscriptions.secret} IS NOT NULL`,
    isNull(webhookSubscriptions.secretRef)
  );

/** How many inbound sources still keep a plain secret. Throws on a failed read. */
export async function countLegacyInboundSecrets(): Promise<number> {
  const [row] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(webhookSubscriptions)
    .where(isLegacyInbound());
  return Number(row?.n ?? 0);
}

export async function moveLegacyInboundSecrets(
  limit: number = LEGACY_INBOUND_SECRETS_PER_RUN
): Promise<{ moved: number; failed: number; vaultKey: boolean }> {
  if (!isServerVaultAvailable()) {
    return { moved: 0, failed: 0, vaultKey: false };
  }
  const candidates = await db
    .select({ id: webhookSubscriptions.id })
    .from(webhookSubscriptions)
    .where(isLegacyInbound())
    .orderBy(webhookSubscriptions.createdAt)
    .limit(limit);

  let moved = 0;
  let failed = 0;
  for (const { id } of candidates) {
    try {
      const done = await db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            userId: webhookSubscriptions.userId,
            workspaceId: webhookSubscriptions.workspaceId,
            name: webhookSubscriptions.name,
            secret: webhookSubscriptions.secret,
          })
          .from(webhookSubscriptions)
          .where(and(eq(webhookSubscriptions.id, id), isLegacyInbound()))
          .for("update")
          .limit(1);
        if (!row?.secret) return false;
        const secretRef = await storeWebhookSecret(tx, {
          userId: row.userId,
          workspaceId: row.workspaceId,
          currentRef: null,
          ...sourceSecretLabel(id, row.name),
          plaintext: row.secret,
        });
        await tx
          .update(webhookSubscriptions)
          .set({ secret: null, secretRef })
          .where(eq(webhookSubscriptions.id, id));
        return true;
      });
      if (done) moved++;
    } catch (err) {
      failed++;
      // The id only: a driver error can carry the statement's parameters.
      logger.warn(
        {
          subscriptionId: id,
          error: err instanceof Error ? err.name : "unknown",
        },
        "Could not move an inbound source's secret to the vault (kept as it was; retried at the next boot)"
      );
    }
  }
  return { moved, failed, vaultKey: true };
}
