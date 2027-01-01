/**
 * API Key Repository
 *
 * Handles API key CRUD with bcrypt hashing and event emission.
 * Security-critical: Keys are hashed before storage, never stored in plaintext.
 */

import { eq, and } from "drizzle-orm";
import { createHash } from "crypto";
import { apiKeys } from "../schema/index.js";
import type {
  APP_PERSON_KEY_TYPE,
  ApiKeyRecord,
  ApiKeyToolProfile,
} from "../schema/api-keys.js";
import { BaseRepository } from "./base-repository.js";
import { dropKeyCaches, revokeApiKeys } from "../utils/api-key-revocation.js";
import { liveKeyWhere } from "../utils/live-key.js";
import { GrantRepository } from "./grant-repository.js";
import type { EventRepository } from "./event-repository.js";

/** What a person reads when they replace a key that no longer works. */
export const KEY_ENDED = "This key has ended. Make a new one.";

/** The key is not live: revoked, switched off or expired. */
export class KeyEndedError extends Error {
  constructor() {
    super(KEY_ENDED);
    this.name = "KeyEndedError";
  }
}

/**
 * The key's row, while it is live (`liveKeyWhere`); only a live key is rotated.
 * `lock` holds the row until the transaction ends, so two rotations of one key
 * meet here and the second finds it ended. Undefined when there is no such key.
 */
export async function readLiveKey(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  conn: any,
  id: string,
  opts: { lock?: boolean } = {}
): Promise<ApiKeyRecord | undefined> {
  const read = conn
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.id, id), liveKeyWhere()))
    .limit(1);
  const [live] = (await (opts.lock
    ? read.for("update")
    : read)) as ApiKeyRecord[];
  if (live) return live;
  const [ended] = await conn
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(eq(apiKeys.id, id))
    .limit(1);
  if (ended) throw new KeyEndedError();
  return undefined;
}

export interface CreateApiKeyInput {
  keyName: string;
  keyPrefix: string;
  key: string; // Plaintext key (will be hashed)
  hubId?: string;
  scope: string[];
  expiresAt?: Date;
  /** When set, the rotation-check cron flags this key as due for rotation. */
  rotationScheduledAt?: Date;
  userId: string;
  /** Categorical label for what this key is used for. Keep in sync with the
   * `$type<>` union on `apiKeys.keyType` (schema/api-keys.ts). */
  keyType?:
    | "hub_inbound"
    | "user_pat"
    | "system"
    | "service"
    | "is_internal"
    | typeof APP_PERSON_KEY_TYPE;
  /** Human-readable explanation of this key's purpose */
  description?: string;
  /** Workspace tag — set when minted via apiKeys.createForWorkspace. */
  workspaceId?: string | null;
  /** Human user this agent key acts on behalf of (identity link). */
  linkedUserId?: string | null;
  /** Per-runtime instance label for concurrent agent instances sharing one
   * identity. NULL = legacy single-key model. See schema/api-keys.ts. */
  instanceId?: string | null;
  /** The computer's human name for that instance (0325); display only. */
  instanceLabel?: string | null;
  /** The door that minted it (0400): only /mcp/redeem passes 'synap-account'. */
  origin?: string | null;
  /** The pod app sign-in (refresh family) it belongs to (0592). */
  oauthFamilyId?: string | null;
  /** MCP tool profile (0280). NULL/omitted = legacy (every tool listed). */
  toolProfile?: ApiKeyToolProfile | null;
  /** Tool groups already unlocked (0280) — carried by a re-mint. Omitted = none. */
  toolGroups?: string[];
}

export interface UpdateApiKeyInput {
  keyName?: string;
  scope?: string[];
  expiresAt?: Date;
  isActive?: boolean;
}

/**
 * A key row as its echo carries it: every column but its KEY MATERIAL. The
 * echo is an `events` row (and, on the shared repository, an SSE, Socket.IO
 * and peer-sync push): the bcrypt hash and the sha256 lookup hash (an O(1)
 * verification handle for the plaintext) must never reach either. Before
 * E-β2 every mint and update wrote both into the log.
 */
export function keyEcho<T extends Record<string, unknown> & { id: string }>(
  row: T
): Omit<T, "keyHash" | "keyLookupHash"> & { id: T["id"] } {
  const {
    keyHash: _hash,
    keyLookupHash: _lookup,
    ...rest
  } = row as T & {
    keyHash?: unknown;
    keyLookupHash?: unknown;
  };
  // `id` named again: a generic rest (and `Omit<any, …>`) loses it as a
  // required key, which the echo's `{ id: string }` needs.
  return { ...rest, id: row.id };
}

export class ApiKeyRepository extends BaseRepository<
  any,
  CreateApiKeyInput,
  UpdateApiKeyInput
> {
  constructor(db: any, eventRepo: EventRepository) {
    super(db, eventRepo, { subjectType: "api_key", pluralName: "apiKeys" });
  }

  /**
   * Create a new API key
   * Emits: api_keys.create.completed (the row WITHOUT its key material:
   * `keyEcho`)
   *
   * SECURITY: Hashes the key with bcrypt before storage
   *
   * `keyHash`: `hashKey(data.key)`, computed by a caller that runs this in its
   * own transaction, so the ~250 ms bcrypt never runs while it holds locks.
   */
  async create(
    data: CreateApiKeyInput,
    userId: string,
    keyHash?: string
  ): Promise<any> {
    // Hash the key with bcrypt (cost factor 12), unless the caller already did.
    const storedHash = keyHash ?? (await ApiKeyRepository.hashKey(data.key));

    const [apiKey] = await this.db
      .insert(apiKeys)
      .values({
        keyName: data.keyName,
        keyPrefix: data.keyPrefix,
        keyHash: storedHash,
        // sha256 of the plaintext key — the O(1) indexed verification path.
        // Set on mint (exactly as apiKeyService does) so the key's first auth
        // never falls to the slow O(N) bcrypt loop pending lazy backfill.
        // Formula MUST match apiKeyService.verificationCacheKey.
        keyLookupHash: createHash("sha256").update(data.key).digest("hex"),
        hubId: data.hubId,
        scope: data.scope,
        expiresAt: data.expiresAt,
        rotationScheduledAt: data.rotationScheduledAt ?? null,
        userId: data.userId,
        // `createdBy` is the ACTING human (the `userId` param), distinct from
        // `data.userId` which is the key's OWNER.
        createdBy: userId,
        isActive: true,
        usageCount: 0,
        keyType: data.keyType ?? "hub_inbound",
        description: data.description,
        workspaceId: data.workspaceId ?? null,
        linkedUserId: data.linkedUserId ?? null,
        instanceId: data.instanceId ?? null,
        instanceLabel: data.instanceLabel ?? null,
        origin: data.origin ?? null,
        oauthFamilyId: data.oauthFamilyId ?? null,
        toolProfile: data.toolProfile ?? null,
        ...(data.toolGroups ? { toolGroups: data.toolGroups } : {}),
      })
      .returning();

    await this.emitCompleted("create", keyEcho(apiKey), userId);
    return apiKey;
  }

  /**
   * Update an API key
   * Emits: api_keys.update.completed
   */
  async update(
    id: string,
    data: UpdateApiKeyInput,
    userId: string
  ): Promise<any> {
    const [apiKey] = await this.db
      .update(apiKeys)
      .set(data)
      .where(eq(apiKeys.id, id))
      .returning();

    if (!apiKey) {
      throw new Error("API key not found");
    }

    await this.emitCompleted("update", keyEcho(apiKey), userId);
    return apiKey;
  }

  /**
   * Revoke an API key
   * Emits: api_keys.revoke.completed
   */
  async revoke(id: string, userId: string, reason?: string): Promise<void> {
    const revoked = await revokeApiKeys(this.db, {
      where: eq(apiKeys.id, id),
      revokedBy: userId,
      reason: reason ?? "Revoked by user",
    });

    if (revoked.length === 0) {
      throw new Error("API key not found");
    }

    // Note: Revoke is a state change, not a delete
    // We don't emit a standard event here
  }

  /** The stored hash of a key's material (bcrypt, cost 12). */
  static async hashKey(key: string): Promise<string> {
    const bcrypt = await import("bcrypt");
    return bcrypt.hash(key, 12);
  }

  /**
   * Rotate a LIVE API key (create new, revoke old); an ended one is refused
   * ({@link KeyEndedError}).
   * Emits: api_keys.rotate.completed
   *
   * `keyHash`: `hashKey(newKey)`, computed by a caller that runs this in its
   * own transaction, so the ~250 ms bcrypt never runs while it holds locks.
   */
  async rotate(
    id: string,
    newKey: string,
    userId: string,
    keyHash?: string
  ): Promise<any> {
    // Hash new key (unless the caller already did, outside its transaction)
    const newKeyHash = keyHash ?? (await ApiKeyRepository.hashKey(newKey));

    // Create new key.
    //
    // SECURITY: rotation MUST be identity-preserving — the replacement key is
    // the SAME credential with fresh material, never a fresh (and therefore
    // schema-default) one. Every column below that comes from `oldKey` defines
    // the key's identity, confinement or governance, and dropping any of them
    // silently ESCALATES the rotated key:
    //   - keyType: defaults to 'hub_inbound', so a rotated 'service' key would
    //     stop being a service key and skip `resolveConfinedWorkspace`.
    //   - workspaceId: the service-key confinement binding; NULL = pod-wide.
    //   - linkedUserId: the agent→operator identity link; NULL = the agent's
    //     writes stop routing through the governance membrane as proposals.
    //   - instanceId / parentKeyId: per-instance rotation scoping and sub-token
    //     lineage (a parent revoke must still cascade to the rotated child).
    //   - description: the human-readable purpose of the credential.
    // keyLookupHash is the ONE field that must NOT be copied: it is derived
    // from the KEY MATERIAL (sha256 of the plaintext), so it is recomputed for
    // the new key exactly as the api-keys service does on mint.
    //
    // The key's grants are part of that identity: they live in their own
    // table, so they are carried in the same transaction as the insert (an
    // ungranted key may do everything its scopes allow).
    const newApiKey = await this.db.transaction(async (tx: any) => {
      const oldKey = await readLiveKey(tx, id, { lock: true });
      if (!oldKey) throw new Error("API key not found");
      const [inserted] = await tx
        .insert(apiKeys)
        .values({
          keyName: oldKey.keyName,
          keyPrefix: oldKey.keyPrefix,
          keyHash: newKeyHash,
          keyLookupHash: createHash("sha256").update(newKey).digest("hex"),
          keyType: oldKey.keyType,
          description: oldKey.description,
          hubId: oldKey.hubId,
          scope: oldKey.scope,
          expiresAt: oldKey.expiresAt,
          userId: oldKey.userId,
          workspaceId: oldKey.workspaceId,
          linkedUserId: oldKey.linkedUserId,
          instanceId: oldKey.instanceId,
          instanceLabel: oldKey.instanceLabel,
          // Which door minted it (0400): the connector's key stays its key.
          origin: oldKey.origin,
          // The pod app sign-in it belongs to (0592): signing that browser
          // out must still end the rotated key.
          oauthFamilyId: oldKey.oauthFamilyId,
          parentKeyId: oldKey.parentKeyId,
          // The MCP tool surface the client lists — a rotation must not widen
          // an entry key to every tool, nor forget what it unlocked.
          toolProfile: oldKey.toolProfile,
          toolGroups: oldKey.toolGroups,
          isActive: true,
          usageCount: 0,
          rotatedFromId: id,
          createdBy: userId,
        })
        .returning();
      await new GrantRepository(tx).carryOver({
        fromKeyId: id,
        toKeyId: inserted.id,
        by: userId,
      });
      // While its row is locked: a second rotation then finds it ended.
      await revokeApiKeys(tx, {
        where: eq(apiKeys.id, id),
        revokedBy: userId,
        reason: "Rotated",
      });
      return inserted;
    });
    // The drop made inside the transaction lets the old key re-cache as valid
    // until the commit.
    dropKeyCaches();

    // Note: Rotation creates a new key and revokes the old one
    // The create event is emitted for the new key
    return newApiKey;
  }

  /**
   * Delete an API key
   * Emits: api_keys.delete.completed
   */
  async delete(id: string, userId: string): Promise<void> {
    const result = await this.db
      .delete(apiKeys)
      .where(eq(apiKeys.id, id))
      .returning();

    if (result.length === 0) {
      throw new Error("API key not found");
    }

    await this.emitCompleted("delete", { id }, userId);
  }

  /**
   * Verify an API key (for authentication)
   * Does NOT emit events (read operation)
   */
  async verify(keyPrefix: string, key: string): Promise<any | null> {
    // Find keys with matching prefix
    const keys = await this.db.query.apiKeys.findMany({
      where: and(eq(apiKeys.keyPrefix, keyPrefix), eq(apiKeys.isActive, true)),
    });

    // Check each key hash
    const bcrypt = await import("bcrypt");
    for (const apiKey of keys) {
      const isValid = await bcrypt.compare(key, apiKey.keyHash);
      if (isValid) {
        // Update last used
        await this.db
          .update(apiKeys)
          .set({
            lastUsedAt: new Date(),
            usageCount: apiKey.usageCount + 1,
          })
          .where(eq(apiKeys.id, apiKey.id));

        return apiKey;
      }
    }

    return null;
  }
}
