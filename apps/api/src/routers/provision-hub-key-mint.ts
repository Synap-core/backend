/**
 * Mint the Hub key a registered Intelligence Service keeps (one live key per IS).
 *
 * The swap (revoke the IS's earlier key, drop it, insert the new one) runs in
 * ONE transaction behind a per-IS advisory lock, so two registrations that
 * overlap (a retry, a double click, two callers) apply one after the other:
 * the IS never ends up with two live keys, nor with none because one run
 * revoked what the other had just made. A failure rolls the whole swap back,
 * so the earlier key stays live until a new one really exists.
 *
 * `isHubKeyLive` lets the caller (and the hand-over) check, after the fact,
 * that the key it holds was not replaced by a later registration.
 */

import { randomBytes } from "crypto";
import bcrypt from "bcrypt";
import { attachFullAccessGrant } from "@synap/api";
import { and, drizzleSql, eq } from "@synap/database";
import { revokeApiKeys } from "@synap/database/api-key-revocation";
import { apiKeys } from "@synap/database/schema";

export interface MintedIsHubKey {
  /** The plaintext, shown once: the IS keeps it. */
  plaintext: string;
  keyPrefix: string;
  apiKeyId: string;
}

// Structural: the live handle and a test double both satisfy it.
type Tx = {
  execute: (q: unknown) => Promise<unknown>;
  insert: (...a: any[]) => any;
  delete: (...a: any[]) => any;
  update: (...a: any[]) => any;
};
type Database = { transaction: <T>(fn: (tx: any) => Promise<T>) => Promise<T> };

export async function mintIsHubKey(
  db: Database,
  serviceId: string
): Promise<MintedIsHubKey> {
  const keyPrefix =
    process.env.NODE_ENV === "production"
      ? "synap_hub_live_"
      : "synap_hub_test_";
  const plaintext = `${keyPrefix}${randomBytes(32).toString("hex")}`;
  // Hash before taking the lock: bcrypt is slow, the lock should not be.
  const keyHash = await bcrypt.hash(plaintext, 12);

  const apiKeyId = await db.transaction(async (tx: Tx) => {
    await tx.execute(
      drizzleSql`SELECT pg_advisory_xact_lock(hashtext(${`is-hub-key:${serviceId}`}))`
    );
    // Replace only THIS IS's prior key (never cross-IS). Revoke through the
    // one door (drops the verification cache), then remove the replaced rows.
    await revokeApiKeys(tx, {
      where: eq(apiKeys.hubId, serviceId),
      reason: "Replaced by a re-provisioned IS key",
    });
    await tx.delete(apiKeys).where(eq(apiKeys.hubId, serviceId));
    const [row] = await tx
      .insert(apiKeys)
      .values({
        userId: "system",
        keyName: `Intelligence Hub IS Key (${serviceId})`,
        keyPrefix,
        keyHash,
        // TRUSTED Intelligence-Service pod-read key. keyType "is_internal" is
        // the ONLY value that activates the X-Delegated-Operator-Id auth gate
        // in hub-protocol-rest.ts. This is the SINGLE provisioning point for
        // is_internal, gated by the CP-signed JWT checked by the caller.
        keyType: "is_internal",
        hubId: serviceId,
        scope: ["hub-protocol.read", "hub-protocol.write"],
        isActive: true,
      })
      .returning({ id: apiKeys.id });
    if (!row) throw new Error("IS Hub key insert returned no row");
    return row.id as string;
  });

  // The IS's own service key: full reach, explicit (deny by default). The
  // grant needs the committed key row (it takes the global handle), so it
  // follows the swap; on failure it revokes the key it was attaching to and
  // throws, so no key is handed out.
  await attachFullAccessGrant({
    apiKeyId,
    principalUserId: "system",
    onBehalfOf: "system",
    expiresAt: null,
    createdBy: "system",
  });

  return { plaintext, keyPrefix, apiKeyId };
}

/** True while this exact key is still the IS's live key. */
export async function isHubKeyLive(
  db: { select: (...a: any[]) => any },
  apiKeyId: string
): Promise<boolean> {
  const rows: Array<{ id: string }> = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.isActive, true)))
    .limit(1);
  return rows.length > 0;
}
