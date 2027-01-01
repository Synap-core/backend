/**
 * API Key Service
 *
 * Hub Protocol V1.0 - Phase 2
 *
 * Service for managing API keys with bcrypt hashing, rotation, and rate limiting.
 * Based on industry best practices from GitHub, Stripe, and AWS.
 */

import { randomBytes, createHash } from "crypto";
import bcrypt from "bcrypt";
import { TRPCError } from "@trpc/server";
import {
  db,
  GrantRepository,
  readLiveKey,
  sql as pgSql,
  drizzleSql as sql,
} from "@synap/database"; // pgSql = postgres.js, sql = Drizzle
import {
  dropKeyCaches,
  revokeApiKeys,
  onApiKeysRevoked,
} from "@synap/database/api-key-revocation";
import { keyEndedAsRefusal, remainingDays } from "../utils/key-rotation.js";
import {
  apiKeys,
  KEY_PREFIXES,
  type ApiKeyRecord,
  type ApiKeyScope,
} from "@synap/database";
import { eq, and, or, isNull, gt } from "@synap/database";

/**
 * Bcrypt cost factor
 * Cost 12 = ~200ms validation time (good balance security/performance)
 */
const BCRYPT_COST_FACTOR = 12;

/**
 * Default rotation period (90 days)
 */
const DEFAULT_ROTATION_DAYS = 90;

/**
 * Rate limiting configuration
 *
 * `request` is the per-key auth-boundary budget for ALL Hub `/api/hub/*`
 * traffic (every structure/create/source-file hit counts once). 100/min was
 * fine for interactive agents but kills bulk store-first import (2 req/unit
 * × Superwhisper ≈ 50 units/min hard ceiling → 429 mid-corpus).
 *
 * 1200/min still rate-limits a compromised key (20 rps) but lets a legitimate
 * bulk importer run ~10 units/s (create+blob) or ~20 units/s with the combined
 * store-unit door. Further bulk should go through a server-side import_run job
 * (one enqueue call), not "no limit".
 */
const RATE_LIMITS = {
  generate: { limit: 10, window: 60000 }, // 10/min
  request: { limit: 1200, window: 60000 }, // 1200/min — bulk import friendly
  submit: { limit: 50, window: 60000 }, // 50/min
  // Observation → automation-trigger FAN-OUT bound. The observations door is the
  // unauthenticated-webhook class: any hub-protocol.write key can append up to
  // 200 facts/request at 1200 requests/min, and each recorded fact can now
  // enqueue an automation-trigger-match job → a proposal. This caps how many
  // TRIGGER enqueues a single producer can drive per window, BEFORE the
  // governance decision, so a noisy/malicious key cannot flood the proposal
  // queue. The FACT is always recorded (the door's promise); only the trigger
  // side-effect beyond the cap is skipped. Bucketed per (producer, namespace) —
  // see observations.ts. 120/min ≈ 2 matches/s sustained: ample for real dev
  // tooling, a hard ceiling for a flood.
  "observation-trigger": { limit: 120, window: 60000 }, // 120/min per (producer, namespace)
  // Unverified claims checked on the person's code host, per person: a claim
  // can come from anyone, and the pod shares one hourly budget of reads.
  "code-host-check": { limit: 60, window: 60 * 60000 }, // 60/hour
} as const;

/**
 * Rate limiter storage (in-memory, can be replaced with Redis)
 */
const rateLimiter = new Map<string, { count: number; resetAt: number }>();

/**
 * Debounce tracking for lastUsedAt updates.
 * Stores the timestamp (epoch ms) of the last DB write per key ID.
 * Updates are skipped if the last write was less than 60 seconds ago.
 */
const lastUsedAtWriteCache = new Map<string, number>();
const LAST_USED_AT_DEBOUNCE_MS = 60_000; // 1 minute

/**
 * Short-TTL verification cache (in-memory).
 *
 * Auth runs on EVERY `/api/hub/*` request and bcrypt.compare is intentionally
 * expensive (cost 12 ≈ ~0.7s each). With many candidates sharing one prefix
 * this dominated request latency. This cache lets repeated requests with the
 * SAME key skip bcrypt entirely.
 *
 * Invariants (security-critical):
 *   • Keyed by sha256(plaintext key) — the plaintext key is NEVER stored.
 *   • ONLY successful ("valid") verifications are cached. invalid / not_found /
 *     revoked / expired / null results are never cached, so an unknown or
 *     revoked key is never served from cache and revocation surfaces quickly.
 *   • TTL = 30s. TRADEOFF: a revoked key may remain accepted for up to the TTL
 *     unless the cache is invalidated — revokeApiKey / rotateApiKey clear the
 *     entire cache to bound this (see those methods).
 *   • Expiry is never bypassed: on a cache hit the stored record's expiresAt is
 *     re-checked against the current time and falls through to full validation
 *     if it has since passed.
 */
const verificationCache = new Map<
  string,
  { record: ApiKeyRecord; expiresAtMs: number }
>();
const VERIFICATION_CACHE_TTL_MS = 30_000; // 30 seconds

/**
 * Identity / confinement fields carried over when a key is RE-MINTED (rotation)
 * rather than created fresh.
 *
 * SECURITY: these are the columns that define WHO a key is and WHAT it is
 * confined to. A fresh mint legitimately leaves them at their schema defaults;
 * a ROTATION that leaves them at their defaults silently ESCALATES the key —
 * see the field-by-field reasoning on `ApiKeyRepository.rotate()`
 * (packages/database/src/repositories/api-key-repository.ts), which this mirrors
 * for the service-level mint door.
 *
 * Every field is optional and, when the whole object is omitted, the INSERT is
 * byte-identical to the pre-existing one — so ordinary (non-rotation) callers
 * are unaffected.
 */
export interface ApiKeyIdentity {
  /** Categorical purpose label. Default 'hub_inbound' — a rotated 'service'
   * key that falls back to the default stops being confined by
   * `resolveConfinedWorkspace`. */
  keyType?: ApiKeyRecord["keyType"];
  /** Service-key confinement binding. NULL = pod-wide. */
  workspaceId?: string | null;
  /** Agent→operator identity link. NULL = the agent's writes stop routing
   * through the governance membrane as proposals. */
  linkedUserId?: string | null;
  /** Per-instance rotation scoping. */
  instanceId?: string | null;
  /** Human-readable purpose of the credential. */
  description?: string | null;
  /** The door that minted it (0400): the connector's key stays its key. */
  origin?: string | null;
}

/**
 * API Key Service
 */
export class ApiKeyService {
  /**
   * Generate a new API key
   *
   * @param userId - User ID who owns the key
   * @param keyName - User-friendly name for the key
   * @param scope - Array of permissions (must be a subset of parent's scopes when parentKeyId is set)
   * @param hubId - Optional Hub ID (for Hub keys)
   * @param expiresInDays - Optional expiration in days
   * @param parentKeyId - Optional parent key ID — when provided, this key
   *   becomes a sub-token (Mode 2). The parent's `id` is stored in
   *   `parent_key_id`; revoking the parent cascades via FK ON DELETE CASCADE.
   *   Behavior when set:
   *     • Parent must exist and be active — otherwise an error is thrown.
   *     • If `scope` is omitted (empty array), the child inherits the
   *       parent's scopes. If `scope` is provided, it must be a subset of
   *       the parent's scopes (least-privilege guarantee — never wider).
   *     • Rate limit bucket is shared with the parent (the auth middleware
   *       keys rate-limit on the validated key id, so children get their
   *       own bucket; revoke-cascade ties them together at the trust level).
   *
   * @returns The generated key and key ID
   *
   * @example
   * const { key, keyId } = await apiKeyService.generateApiKey(
   *   'user123',
   *   'Production Hub Key',
   *   ['preferences', 'notes', 'tasks'],
   *   'synap-hub-prod',
   *   90
   * );
   *
   * // ⚠️ Display the key to the user ONCE
   * console.log('Your API key:', key);
   *
   * @example
   * // Mint a sub-token narrowed to a single scope:
   * const child = await apiKeyService.generateApiKey(
   *   externalSynapUserId,
   *   'external:owui-user-42',
   *   ['hub-protocol.write'],   // narrower than parent
   *   undefined,
   *   undefined,
   *   parentKey.id,
   * );
   *
   * @param identity - Optional identity/confinement carry-over, for callers that
   *   RE-MINT an existing credential (rotation) rather than create a new one.
   *   OMIT IT for ordinary mints: when absent, none of these columns are written
   *   and the row falls to its schema defaults exactly as before. See
   *   `ApiKeyIdentity` for why a rotation that omits them escalates the key.
   */
  async generateApiKey(
    userId: string,
    keyName: string,
    scope: ApiKeyScope[],
    hubId?: string,
    expiresInDays?: number,
    parentKeyId?: string,
    identity?: ApiKeyIdentity
  ): Promise<{ key: string; keyId: string }> {
    // 0. Sub-token validation — verify parent + enforce scope subset.
    let effectiveScope: ApiKeyScope[] = scope;
    let effectiveHubId: string | undefined = hubId;
    if (parentKeyId) {
      const [parent] = await db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.id, parentKeyId));

      if (!parent) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Parent API key ${parentKeyId} not found`,
        });
      }
      if (!parent.isActive) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Parent API key is not active",
        });
      }
      if (parent.expiresAt && parent.expiresAt <= new Date()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Parent API key has expired",
        });
      }

      const parentScopes = (parent.scope ?? []) as ApiKeyScope[];

      // Inheritance: empty scope array means "inherit parent's scopes
      // verbatim". Anything explicit must be a subset (never wider).
      if (!scope || scope.length === 0) {
        effectiveScope = parentScopes;
      } else {
        const parentScopeSet = new Set<string>(parentScopes);
        const widening = scope.filter((s) => !parentScopeSet.has(s));
        if (widening.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Child key scopes must be a subset of parent scopes. Disallowed: ${widening.join(", ")}`,
          });
        }
        effectiveScope = scope;
      }

      // Inherit hubId from parent when caller didn't explicitly pick one.
      // This keeps the child's prefix bucketed alongside the parent.
      if (!effectiveHubId && parent.hubId) {
        effectiveHubId = parent.hubId;
      }
    }

    // 1. Generate random key
    const randomPart = randomBytes(32).toString("base64url");

    // 2. Determine prefix based on hubId
    let prefix: string;
    if (effectiveHubId) {
      // Hub key (use live by default, test if hubId contains 'test' or 'dev')
      const isTest =
        effectiveHubId.includes("test") || effectiveHubId.includes("dev");
      prefix = isTest ? KEY_PREFIXES.HUB_TEST : KEY_PREFIXES.HUB_LIVE;
    } else {
      // User key
      prefix = KEY_PREFIXES.USER;
    }

    const fullKey = `${prefix}${randomPart}`;

    // 3. Hash with bcrypt (at-rest hash + fallback verifier) and compute the
    // sha256 lookup hash (O(1) indexed verification path). New keys carry the
    // lookup hash immediately, so they never hit the bcrypt fallback loop.
    const keyHash = await bcrypt.hash(fullKey, BCRYPT_COST_FACTOR);
    const keyLookupHash = this.verificationCacheKey(fullKey);

    // 4. Calculate expiration and rotation dates
    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const rotationScheduledAt = new Date(
      Date.now() + DEFAULT_ROTATION_DAYS * 24 * 60 * 60 * 1000
    );

    // 5. Store in database
    const [keyRecord] = await db
      .insert(apiKeys)
      .values({
        userId,
        keyName,
        keyPrefix: prefix,
        keyHash,
        keyLookupHash,
        hubId: effectiveHubId || null,
        scope: effectiveScope,
        expiresAt,
        rotationScheduledAt,
        isActive: true,
        createdBy: userId,
        parentKeyId: parentKeyId ?? null,
        // Identity / confinement carry-over — ONLY for re-mints (rotation).
        // Spread conditionally so that when `identity` is omitted the object is
        // byte-identical to the pre-existing one and every ordinary caller keeps
        // falling to the schema defaults exactly as before.
        ...(identity?.keyType !== undefined
          ? { keyType: identity.keyType }
          : {}),
        ...(identity?.workspaceId !== undefined
          ? { workspaceId: identity.workspaceId }
          : {}),
        ...(identity?.linkedUserId !== undefined
          ? { linkedUserId: identity.linkedUserId }
          : {}),
        ...(identity?.instanceId !== undefined
          ? { instanceId: identity.instanceId }
          : {}),
        ...(identity?.description !== undefined
          ? { description: identity.description }
          : {}),
        ...(identity?.origin !== undefined ? { origin: identity.origin } : {}),
      })
      .returning({ id: apiKeys.id });

    // 6. Return the key (⚠️ displayed ONCE)
    return {
      key: fullKey,
      keyId: keyRecord.id,
    };
  }

  /**
   * Bump last_used_at + usage_count for a key, debounced to once per minute.
   * Fire-and-forget — never throws, never blocks the caller.
   *
   * Extracted so both `validateApiKey` and the new `/api/hub/*` auth path
   * (which uses `getApiKeyStatus` for structured errors) can share the same
   * usage-tracking side effect without re-doing bcrypt twice.
   */
  recordKeyUse(keyId: string): void {
    const now = Date.now();
    const lastWrite = lastUsedAtWriteCache.get(keyId) ?? 0;
    if (now - lastWrite < LAST_USED_AT_DEBOUNCE_MS) return;

    lastUsedAtWriteCache.set(keyId, now);
    db.update(apiKeys)
      .set({
        lastUsedAt: new Date(),
        usageCount: sql`${apiKeys.usageCount} + 1`,
      })
      .where(eq(apiKeys.id, keyId))
      .catch(() => {
        // Non-fatal — usage tracking is best-effort
      });
  }

  /**
   * Drop every cached verification. Registered with `onApiKeysRevoked`, so
   * every revoke through `revokeApiKeys` calls it — no call site has to
   * remember (tripwire `api-key-revoke-one-door.test.ts`).
   */
  invalidateVerificationCache(): void {
    verificationCache.clear();
  }

  /**
   * Was this exact plaintext a key that has since been REVOKED (disconnected),
   * as opposed to one the pod never issued? Lets an auth failure say "this key
   * was disconnected" to its holder without telling anyone else anything: only
   * the holder of the plaintext can ask, and an unknown key stays generic.
   * O(1) sha256 lookup only (no bcrypt) — a legacy key without a lookup hash
   * reads `false` and gets the generic message.
   */
  async isRevokedKey(apiKey: string): Promise<boolean> {
    const [row] = await db
      .select({ revokedAt: apiKeys.revokedAt })
      .from(apiKeys)
      .where(eq(apiKeys.keyLookupHash, this.verificationCacheKey(apiKey)))
      .limit(1);
    return !!row?.revokedAt;
  }

  /**
   * Compute the verification-cache key for a plaintext API key.
   * sha256 of the plaintext — the plaintext itself is NEVER stored anywhere.
   */
  private verificationCacheKey(apiKey: string): string {
    return createHash("sha256").update(apiKey).digest("hex");
  }

  /**
   * Return a cached, still-valid record for this key, or null on a miss.
   * Prunes lazily: drops the entry if the TTL elapsed OR the key has since
   * expired (we never serve an expired key from cache).
   */
  private getCachedValidRecord(apiKey: string): ApiKeyRecord | null {
    const cacheKey = this.verificationCacheKey(apiKey);
    const entry = verificationCache.get(cacheKey);
    if (!entry) return null;

    if (Date.now() >= entry.expiresAtMs) {
      verificationCache.delete(cacheKey);
      return null;
    }
    // Never bypass key expiry, even within the cache TTL.
    if (entry.record.expiresAt && entry.record.expiresAt <= new Date()) {
      verificationCache.delete(cacheKey);
      return null;
    }
    return entry.record;
  }

  /**
   * Cache a successfully-verified record. Callers MUST only pass records that
   * verified as "valid" (active + not expired) — positive results only.
   */
  private cacheValidRecord(apiKey: string, record: ApiKeyRecord): void {
    verificationCache.set(this.verificationCacheKey(apiKey), {
      record,
      expiresAtMs: Date.now() + VERIFICATION_CACHE_TTL_MS,
    });
  }

  /**
   * Lazily backfill the sha256 lookup hash for a key that was just verified via
   * the bcrypt fallback (i.e. an un-migrated legacy key). Fire-and-forget — it
   * never blocks the response and swallows errors (mirrors `recordKeyUse`). The
   * next request for this key then takes the O(1) sha256 path.
   */
  private backfillLookupHash(keyId: string, apiKey: string): void {
    db.update(apiKeys)
      .set({ keyLookupHash: this.verificationCacheKey(apiKey) })
      .where(eq(apiKeys.id, keyId))
      .catch(() => {
        // Non-fatal — backfill is best-effort; bcrypt fallback still works.
      });
  }

  /**
   * Inspect an API key's status WITHOUT enforcing it.
   *
   * Unlike `validateApiKey`, this method distinguishes between the various
   * failure modes (revoked / expired / unknown / wrong-format) so callers
   * can return structured error envelopes instead of an opaque 401.
   *
   * Used by the standardized auth-error envelope on `/api/hub/*` and by the
   * future Eve CLI doctor command.
   *
   * NOTE: This method does NOT update lastUsedAt / usageCount, and does NOT
   * apply rate limiting — it is a pure introspection helper. Callers that
   * accept the key (i.e. status === "valid") MUST call `recordKeyUse(id)`
   * to keep the usage counter accurate.
   *
   * @param apiKey - The full API key to inspect.
   * @returns Discriminated union describing the key's exact state.
   */
  async getApiKeyStatus(
    apiKey: string
  ): Promise<
    | { status: "invalid_format" }
    | { status: "not_found" }
    | { status: "revoked"; record: ApiKeyRecord }
    | { status: "expired"; record: ApiKeyRecord }
    | { status: "valid"; record: ApiKeyRecord }
  > {
    const prefix = this.extractPrefix(apiKey);
    if (!prefix) return { status: "invalid_format" };

    // Fast path: short-TTL verification cache (positive results only). Lets
    // repeated requests with the same key skip bcrypt entirely.
    const cachedRecord = this.getCachedValidRecord(apiKey);
    if (cachedRecord) return { status: "valid", record: cachedRecord };

    // O(1) path: indexed sha256 lookup. New keys (and lazily-backfilled legacy
    // keys) match here and skip bcrypt entirely. We do NOT filter on
    // active/expiry in the query — the row is needed to disambiguate revoked vs
    // expired vs valid, so apply the SAME downstream checks as the bcrypt path.
    const lookupHash = this.verificationCacheKey(apiKey);
    const [lookupMatch] = await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyLookupHash, lookupHash))
      .limit(1);

    if (lookupMatch) {
      if (!lookupMatch.isActive) {
        return { status: "revoked", record: lookupMatch };
      }
      if (lookupMatch.expiresAt && lookupMatch.expiresAt <= new Date()) {
        return { status: "expired", record: lookupMatch };
      }
      this.cacheValidRecord(apiKey, lookupMatch);
      return { status: "valid", record: lookupMatch };
    }

    // Fallback (un-migrated legacy keys, lookup hash still NULL) — and ONLY
    // those, and only live ones: a row WITH a lookup hash was already ruled
    // out by the sha256 miss above, and a revoked row can never authenticate
    // again. Comparing against every same-prefix row cost a bcrypt (~0.7s at
    // cost 12) per stored key for any made-up secret — 123 rows, ~12s, on a
    // live pod, reachable unauthenticated via `/auth/key-state`. A revoked
    // legacy key now reads `not_found` instead of `revoked`; expired ones are
    // still compared so their holder hears `expired`.
    const candidates = await db
      .select()
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.keyPrefix, prefix),
          isNull(apiKeys.keyLookupHash),
          eq(apiKeys.isActive, true)
        )
      );

    // Compare hashes for all prefix-matching candidates IN PARALLEL — bcrypt is
    // expensive (~0.7s each at cost 12), so running them concurrently bounds
    // latency at one comparison instead of N. Hashes are unique, so there is at
    // most one real match; picking the first truthy result is correct.
    const comparisons = await Promise.all(
      candidates.map((candidate) =>
        bcrypt
          .compare(apiKey, candidate.keyHash)
          .then((ok) => (ok ? candidate : null))
      )
    );
    const candidate = comparisons.find((c): c is ApiKeyRecord => c !== null);

    if (candidate) {
      // Verified via bcrypt → backfill the sha256 lookup hash so the next
      // request for this key takes the O(1) path. Fire-and-forget.
      this.backfillLookupHash(candidate.id, apiKey);
      if (!candidate.isActive) {
        return { status: "revoked", record: candidate };
      }
      if (candidate.expiresAt && candidate.expiresAt <= new Date()) {
        return { status: "expired", record: candidate };
      }
      // Cache positive results only.
      this.cacheValidRecord(apiKey, candidate);
      return { status: "valid", record: candidate };
    }

    return { status: "not_found" };
  }

  /**
   * Validate an API key
   *
   * Checks if the key is valid, active, and not expired.
   * Updates last_used_at and usage_count.
   *
   * @param apiKey - The full API key to validate
   * @returns The key record if valid, null otherwise
   */
  async validateApiKey(apiKey: string): Promise<ApiKeyRecord | null> {
    // 1. Extract prefix
    const prefix = this.extractPrefix(apiKey);
    if (!prefix) {
      return null;
    }

    // 1b. Fast path: short-TTL verification cache (positive results only).
    const cachedRecord = this.getCachedValidRecord(apiKey);
    if (cachedRecord) {
      this.recordKeyUse(cachedRecord.id);
      return cachedRecord;
    }

    // 1c. O(1) path: indexed sha256 lookup. New keys (and lazily-backfilled
    // legacy keys) match here and skip bcrypt entirely. Unlike the prefix query
    // below, this does NOT pre-filter on active/expiry, so re-check both before
    // accepting the key.
    const lookupHash = this.verificationCacheKey(apiKey);
    const [lookupMatch] = await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyLookupHash, lookupHash))
      .limit(1);

    if (lookupMatch) {
      if (!lookupMatch.isActive) return null;
      if (lookupMatch.expiresAt && lookupMatch.expiresAt <= new Date()) {
        return null;
      }
      this.cacheValidRecord(apiKey, lookupMatch);
      this.recordKeyUse(lookupMatch.id);
      return lookupMatch;
    }

    // 2. Fallback (un-migrated legacy keys ONLY — lookup hash NULL): a row
    // with a lookup hash was already ruled out by the sha256 miss, so
    // bcrypt-comparing it again is pure cost (see `getApiKeyStatus`).
    const candidates = await db
      .select()
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.keyPrefix, prefix),
          isNull(apiKeys.keyLookupHash),
          eq(apiKeys.isActive, true),
          or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date()))
        )
      );

    // 3. Compare hashes for all candidates IN PARALLEL — bcrypt is expensive
    // (~0.7s each at cost 12), so concurrency bounds latency at one comparison
    // instead of N. Hashes are unique → at most one match; take the first.
    const comparisons = await Promise.all(
      candidates.map((candidate) =>
        bcrypt
          .compare(apiKey, candidate.keyHash)
          .then((ok) => (ok ? candidate : null))
      )
    );
    const candidate = comparisons.find((c): c is ApiKeyRecord => c !== null);

    if (candidate) {
      // Verified via bcrypt → backfill the sha256 lookup hash so the next
      // request for this key takes the O(1) path. Fire-and-forget.
      this.backfillLookupHash(candidate.id, apiKey);
      // The query already filtered to active + non-expired, so this is valid.
      this.cacheValidRecord(apiKey, candidate);
      this.recordKeyUse(candidate.id);
      return candidate;
    }

    return null;
  }

  /**
   * Revoke an API key
   *
   * @param keyId - Key ID to revoke
   * @param userId - User ID performing the revocation
   * @param reason - Optional reason for revocation
   */
  async revokeApiKey(
    keyId: string,
    userId: string,
    reason?: string
  ): Promise<void> {
    // The ONE revoke door: it runs the UPDATE, then drops the verification
    // cache (registered below). The cache is keyed by sha256(plaintext) and we
    // only have the keyId, so it is cleared entirely — revocations are rare and
    // a revoked key must stop validating now.
    await revokeApiKeys(db, {
      where: eq(apiKeys.id, keyId),
      revokedBy: userId,
      reason: reason || "Revoked by user",
    });
  }

  /**
   * `toKeyId` takes the place of a LIVE key, all at once: it takes the old
   * key's grants (a new key without them may touch nothing, P5) and the old key
   * is revoked. Refused when the old key has ended meanwhile: of two rotations
   * of one key, one finds it live. On a refusal or a failure nothing moved, and
   * the caller revokes the key it made.
   */
  async carryOver(args: {
    fromKeyId: string;
    toKeyId: string;
    by: string;
    reason: string;
  }): Promise<void> {
    await db
      .transaction(async (tx) => {
        if (!(await readLiveKey(tx, args.fromKeyId, { lock: true })))
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "API key not found",
          });
        await tx
          .update(apiKeys)
          .set({ rotatedFromId: args.fromKeyId })
          .where(eq(apiKeys.id, args.toKeyId));
        await new GrantRepository(tx as never).carryOver({
          fromKeyId: args.fromKeyId,
          toKeyId: args.toKeyId,
          by: args.by,
        });
        await revokeApiKeys(tx, {
          where: eq(apiKeys.id, args.fromKeyId),
          revokedBy: args.by,
          reason: args.reason,
        });
      })
      .catch(keyEndedAsRefusal);
    dropKeyCaches();
  }

  /**
   * Rotate an API key
   *
   * Creates a new key with the same properties and revokes the old one.
   *
   * @param keyId - Key ID to rotate
   * @param userId - User ID performing the rotation
   * @returns The new key and key ID
   */
  async rotateApiKey(
    keyId: string,
    userId: string
  ): Promise<{ newKey: string; newKeyId: string }> {
    // 1. Get the existing key, while it is live
    const existingKey = await readLiveKey(db, keyId).catch(keyEndedAsRefusal);
    if (!existingKey) {
      throw new TRPCError({ code: "NOT_FOUND", message: "API key not found" });
    }

    // 2. Generate new key with same properties, its lifetime included
    const { key: newKey, keyId: newKeyId } = await this.generateApiKey(
      existingKey.userId,
      `${existingKey.keyName} (rotated)`,
      existingKey.scope as ApiKeyScope[],
      existingKey.hubId || undefined,
      remainingDays(existingKey.expiresAt),
      undefined,
      // Which door minted it (0400): the connector's key stays its key.
      existingKey.origin != null ? { origin: existingKey.origin } : undefined
    );

    // 3. It takes the old key's place, or does not survive.
    try {
      await this.carryOver({
        fromKeyId: keyId,
        toKeyId: newKeyId,
        by: userId,
        reason: "Rotated to new key",
      });
    } catch (err) {
      await this.revokeApiKey(newKeyId, userId, "Rotation failed");
      throw err;
    }

    return {
      newKey,
      newKeyId,
    };
  }

  /**
   * List API keys for a user
   *
   * @param userId - User ID
   * @returns Array of key records (without the hash)
   */
  async listUserKeys(userId: string): Promise<ApiKeyRecord[]> {
    return db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.userId, userId))
      .orderBy(sql`${apiKeys.createdAt} DESC`);
  }

  /**
   * Check rate limit for an API key
   *
   * @param keyId - Key ID
   * @param action - Action type ('generate', 'request', or 'submit')
   * @returns true if within limit, false if exceeded
   */
  checkRateLimit(keyId: string, action: keyof typeof RATE_LIMITS): boolean {
    const config = RATE_LIMITS[action];
    const now = Date.now();
    const cacheKey = `${keyId}:${action}`;

    const record = rateLimiter.get(cacheKey);

    if (!record || now > record.resetAt) {
      // Start new window
      rateLimiter.set(cacheKey, { count: 1, resetAt: now + config.window });
      return true;
    }

    if (record.count >= config.limit) {
      // Rate limit exceeded
      return false;
    }

    // Increment counter
    record.count++;
    return true;
  }

  /**
   * Extract prefix from API key
   *
   * @param apiKey - Full API key
   * @returns Prefix or null if invalid
   */
  private extractPrefix(apiKey: string): string | null {
    const prefixes = Object.values(KEY_PREFIXES) as string[];
    for (const prefix of prefixes) {
      if (apiKey.startsWith(prefix)) {
        return prefix;
      }
    }
    return null;
  }

  /**
   * Clean up expired keys
   *
   * Should be run periodically (e.g., daily cron job).
   *
   * @returns Number of keys cleaned up
   */
  async cleanupExpiredKeys(): Promise<number> {
    const result =
      await pgSql`SELECT cleanup_expired_api_keys() as cleanup_expired_api_keys`;
    return result[0]?.cleanup_expired_api_keys ?? 0;
  }

  /**
   * Get keys scheduled for rotation
   *
   * Returns keys where rotation_scheduled_at is in the past.
   *
   * @returns Array of key records that should be rotated
   */
  async getKeysScheduledForRotation(): Promise<ApiKeyRecord[]> {
    return db
      .select()
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.isActive, true),
          sql`${apiKeys.rotationScheduledAt} < NOW()`
        )
      );
  }
}

/**
 * Singleton instance
 */
export const apiKeyService = new ApiKeyService();

// Every revoke through `revokeApiKeys` (@synap/database — the one door, used by
// the repository, the routers and the setup door alike) drops this process's
// verification cache. Looked up at call time so a test can observe it.
onApiKeysRevoked(() => apiKeyService.invalidateVerificationCache());
