/**
 * The access keys of ONE pod app connection (person × app), by sign-in.
 *
 * A connection is one key SLOT (`api_keys.instance_id` =
 * `oauthKeyInstanceId(client, person)`). Since 0592 it holds one live key PER
 * SIGNED-IN BROWSER: `oauth_family_id` is the refresh token family the key was
 * minted with (`oauth_refresh_tokens.family_id`). So a mint, a reuse or a
 * sign-out ends the keys of one family and never another browser's, while what
 * concerns the whole connection (its approval, its webhooks, revoking the app)
 * still reaches every key of the slot.
 *
 * UNMARKED keys: a key minted before 0592 names no family. It lived in a
 * connection that held one family, so whatever ends a family's keys ends an
 * unmarked one too; a NEW sign-in does not (that would cut the older browser
 * off, the defect 0592 fixes). It expires within the hour either way.
 */

import {
  db,
  and,
  desc,
  drizzleSql,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
} from "@synap/database";
import {
  APP_PERSON_KEY_TYPE,
  apiKeys,
  webhookSubscriptions,
} from "@synap/database/schema";
import { revokeApiKeys } from "@synap/database/api-key-revocation";

/** A connection's key slot: the person who holds its keys, and its name. */
export interface AppKeySlot {
  holderUserId: string;
  instanceId: string;
}

/**
 * GC of a connection's dead keys (spec 17 risk R3): every refresh mints a new
 * key, ~24 a day per browser. Each mint deletes a family's dead keys beyond
 * its newest `APP_OAUTH_DEAD_KEYS_KEPT`, and every key dead for over a day
 * (an abandoned browser's), their grants cascading, at most
 * `APP_OAUTH_KEY_SWEEP_BATCH` per mint.
 */
export const APP_OAUTH_DEAD_KEYS_KEPT = 2;
const APP_OAUTH_KEY_SWEEP_BATCH = 100;

/** Every key of the slot, whoever signed in from wherever. */
const inSlot = (slot: AppKeySlot) =>
  and(
    eq(apiKeys.userId, slot.holderUserId),
    eq(apiKeys.instanceId, slot.instanceId)
  );

/**
 * The keys of the pod app connection `apiKeyId` belongs to; none for any other
 * kind of key. Both sides must be this person's `app_person` keys, so no other
 * key's `instance_id` can ever name a connection.
 */
export function connectionKeyIds(userId: string, apiKeyId: string) {
  const mine = and(
    eq(apiKeys.userId, userId),
    eq(apiKeys.keyType, APP_PERSON_KEY_TYPE)
  );
  return db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        mine,
        inArray(
          apiKeys.instanceId,
          db
            .select({ instanceId: apiKeys.instanceId })
            .from(apiKeys)
            .where(
              and(
                mine,
                eq(apiKeys.id, apiKeyId),
                isNotNull(apiKeys.oauthFamilyId)
              )
            )
        )
      )
    );
}

/** The live person keys of ONE sign-in, unmarked ones included. */
export function liveFamilyKeysWhere(slot: AppKeySlot, familyId: string) {
  return and(
    inSlot(slot),
    eq(apiKeys.keyType, APP_PERSON_KEY_TYPE),
    eq(apiKeys.isActive, true),
    or(eq(apiKeys.oauthFamilyId, familyId), isNull(apiKeys.oauthFamilyId))
  );
}

/**
 * End one sign-in's access keys now, then hand the connection's webhooks to
 * another browser's live key if one stands (`moveSlotWebhooks`): signing one
 * browser out never stops the app's deliveries.
 */
export async function revokeFamilyAccessKeys(
  slot: AppKeySlot,
  familyId: string,
  reason: string
): Promise<void> {
  await revokeApiKeys(db, {
    where: liveFamilyKeysWhere(slot, familyId),
    revokedBy: slot.holderUserId,
    reason,
  });
  const [live] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        inSlot(slot),
        eq(apiKeys.keyType, APP_PERSON_KEY_TYPE),
        eq(apiKeys.isActive, true),
        drizzleSql`${apiKeys.expiresAt} > now()`
      )
    )
    .orderBy(desc(apiKeys.createdAt))
    .limit(1);
  if (live) await moveSlotWebhooks(slot, live.id);
}

/**
 * A pod app's webhook subscriptions follow its CONNECTION, not one access
 * token or one browser (PB4). A subscription records the key that created it
 * (0335, ON DELETE CASCADE) and is delivered only while that key is live and
 * only what its grant reads (jobs `webhook-worker`). A pod app's key lives
 * 1 h, so at each mint the subscriptions of every other key of the slot move
 * onto the new one: delivery keeps the liveness and grant rules, read from the
 * connection's NEWEST key, and the GC's delete of an old key no longer takes
 * them along. Between that key's expiry and the connection's next refresh
 * nothing is delivered. Revoking the app deletes them (`revokeApp`).
 */
export async function moveSlotWebhooks(
  slot: AppKeySlot,
  keyId: string
): Promise<void> {
  await db
    .update(webhookSubscriptions)
    .set({ apiKeyId: keyId })
    .where(
      inArray(
        webhookSubscriptions.apiKeyId,
        db
          .select({ id: apiKeys.id })
          .from(apiKeys)
          .where(and(inSlot(slot), ne(apiKeys.id, keyId)))
      )
    );
}

/**
 * The GC behind `APP_OAUTH_DEAD_KEYS_KEPT`, one connection's slot only. A key
 * is dead when revoked OR expired: a browser never used again leaves its last
 * key active and expired, and no later mint of its family will revoke it. Run
 * after `moveSlotWebhooks`, so no subscription goes with a deleted key.
 */
export async function sweepDeadOAuthKeys(slot: AppKeySlot): Promise<void> {
  const dead = db
    .select({
      id: apiKeys.id,
      rank: drizzleSql<number>`row_number() over (partition by ${apiKeys.oauthFamilyId} order by ${apiKeys.createdAt} desc, ${apiKeys.id})`.as(
        "rank_in_family"
      ),
      endedAt:
        drizzleSql<Date>`coalesce(${apiKeys.revokedAt}, ${apiKeys.expiresAt})`.as(
          "ended_at"
        ),
    })
    .from(apiKeys)
    .where(
      and(
        inSlot(slot),
        or(
          eq(apiKeys.isActive, false),
          drizzleSql`${apiKeys.expiresAt} <= now()`
        )
      )
    )
    .as("dead_keys");
  const swept = await db
    .select({ id: dead.id })
    .from(dead)
    .where(
      or(
        drizzleSql`${dead.rank} > ${APP_OAUTH_DEAD_KEYS_KEPT}`,
        drizzleSql`${dead.endedAt} < now() - interval '1 day'`
      )
    )
    .limit(APP_OAUTH_KEY_SWEEP_BATCH);
  if (swept.length === 0) return;
  await db.delete(apiKeys).where(
    inArray(
      apiKeys.id,
      swept.map((k) => k.id)
    )
  );
}

/** When each of these sign-ins' keys was last used; a family with none is absent. */
export async function familyKeysLastUsed(
  slot: AppKeySlot,
  familyIds: readonly string[]
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (familyIds.length === 0) return out;
  const rows = await db
    .select({
      familyId: apiKeys.oauthFamilyId,
      lastUsedAt: apiKeys.lastUsedAt,
    })
    .from(apiKeys)
    .where(and(inSlot(slot), inArray(apiKeys.oauthFamilyId, [...familyIds])));
  for (const { familyId, lastUsedAt } of rows) {
    if (!familyId || !lastUsedAt) continue;
    const known = out.get(familyId);
    if (!known || lastUsedAt > known) out.set(familyId, lastUsedAt);
  }
  return out;
}
