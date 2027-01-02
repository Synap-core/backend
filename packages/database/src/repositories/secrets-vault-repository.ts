/**
 * Secrets Vault Repository
 *
 * Handles CRUD operations for encrypted secrets with complete audit trail.
 * Security-critical: All secrets are stored encrypted at rest (AES-256-GCM).
 * The `encryptionMode` column on the `secrets` table (`@synap/database/schema/
 * secrets-vault.ts`) is the authoritative contract: 'server' mode (default,
 * only write path) is encrypted with VAULT_SERVER_KEY and IS readable
 * server-side (`reveal` decrypts server-side) — this is NOT a zero-knowledge
 * model. 'client' mode is the legacy zero-knowledge shape, still readable for
 * backward compatibility but no longer written.
 */

import {
  eq,
  and,
  isNull,
  ilike,
  desc,
  sql,
  inArray,
  or,
  ne,
} from "drizzle-orm";
import { SCRIPT_ONCE_SECRET_CATEGORY } from "@synap-core/types/host-jobs";
import {
  secrets,
  secretTags,
  secretShares,
  secretAuditLog,
  secretVaultKeys,
  type Secret,
  type SecretTag,
  type SecretShare,
  type SecretAuditAction,
  type SecretType,
} from "../schema/index.js";
import { BaseRepository } from "./base-repository.js";
import type { EventRepository } from "./event-repository.js";

/**
 * A row made for ONE script run (`script_once`) is not part of the person's
 * vault: no list shows it, no write can give a row that category or take it
 * away. Only `approveScriptOnce` inserts one (straight into `secrets`) and only
 * the job's own erasure deletes it.
 */
export const notAScriptOnceKey = () =>
  or(
    isNull(secrets.category),
    ne(secrets.category, SCRIPT_ONCE_SECRET_CATEGORY)
  )!;

export class ScriptOnceCategoryError extends Error {
  constructor() {
    super(
      "The category of a key made for one script run cannot be given or changed."
    );
    this.name = "ScriptOnceCategoryError";
  }
}

// ============================================================================
// Input Types
// ============================================================================

export interface CreateSecretInput {
  /**
   * The row id, when the value was encrypted before the insert: a
   * server-vault ciphertext is bound to its row (`{ column, rowId }` AAD), so
   * the caller picks the id, encrypts with it, and inserts with it.
   */
  id?: string;
  name: string;
  type: SecretType;
  url?: string;
  category?: string;
  description?: string;
  iconUrl?: string;
  encryptedData: string;
  iv: string;
  authTag: string;
  encryptionVersion?: number;
  passwordStrength?: number;
  tags?: string[];
  workspaceId?: string;
  /** Watchtower BF-7: true when the plaintext value carried a non-empty `totp`. */
  hasTotp?: boolean;
  /** Watchtower BF-8: HMAC(VAULT_SERVER_KEY, normalize(password)) or null. */
  passwordFingerprint?: string | null;
}

export interface UpdateSecretInput {
  name?: string;
  url?: string | null;
  category?: string | null;
  description?: string | null;
  iconUrl?: string | null;
  encryptedData?: string;
  iv?: string;
  authTag?: string;
  /** Set to 'server' when a value is (re)encrypted server-side — migrates a
   *  legacy 'client' row so `reveal` stops refusing it. */
  encryptionMode?: string;
  isFavorite?: boolean;
  sortOrder?: number;
  passwordStrength?: number;
  passwordLastChanged?: Date;
  tags?: string[];
  /** Watchtower BF-7: recomputed from the rotated plaintext value. */
  hasTotp?: boolean;
  /** Watchtower BF-8: recomputed from the rotated plaintext value (null clears). */
  passwordFingerprint?: string | null;
}

export interface ShareSecretInput {
  secretId: string;
  sharedWithUserId?: string;
  sharedWithWorkspaceId?: string;
  permission: "read" | "write";
  expiresAt?: Date;
}

export interface SetupVaultInput {
  /** Key-derivation fields may be omitted and are stored as placeholders — the
   *  server handles all encryption via VAULT_SERVER_KEY. */
  salt?: string;
  keyDerivationAlgorithm?: string;
  keyDerivationParams?: Record<string, unknown>;
  verificationCipher?: string;
  verificationIv?: string;
  verificationTag?: string;
  recoveryKeyHash?: string;
}

export interface ListSecretsOptions {
  type?: SecretType;
  category?: string;
  search?: string;
  tags?: string[];
  includeDeleted?: boolean;
  limit?: number;
  offset?: number;
}

// ============================================================================
// Repository
// ============================================================================

/** What an event says of a stored secret: a fixed list, never its value. */
const ECHOED = [
  "name",
  "type",
  "serviceId",
  "userId",
  "workspaceId",
  "isPodWide",
  "createdAt",
  "updatedAt",
  "deletedAt",
] as const satisfies ReadonlyArray<keyof Secret>;

export function secretEcho(row: Secret): { id: string } {
  return {
    id: row.id,
    ...Object.fromEntries(ECHOED.map((field) => [field, row[field]])),
  };
}

export class SecretsVaultRepository extends BaseRepository<
  Secret,
  CreateSecretInput,
  UpdateSecretInput
> {
  constructor(db: any, eventRepo: EventRepository) {
    super(db, eventRepo, {
      subjectType: "secret",
      pluralName: "secrets",
    });
  }

  // ==========================================================================
  // Vault Setup
  // ==========================================================================

  /**
   * Check if user has set up their vault
   */
  async hasVaultSetup(userId: string): Promise<boolean> {
    const vaultKey = await this.db.query.secretVaultKeys.findFirst({
      where: eq(secretVaultKeys.userId, userId),
    });
    return !!vaultKey;
  }

  /**
   * Setup vault for a new user
   */
  async setupVault(userId: string, data: SetupVaultInput) {
    const existing = await this.hasVaultSetup(userId);
    if (existing) {
      throw new Error("Vault already set up for this user");
    }

    // Server-mode setup: key-derivation fields are not needed because the server
    // encrypts via VAULT_SERVER_KEY. Store sentinel values so the NOT NULL schema
    // constraints are satisfied and hasVaultSetup() returns true for both shapes.
    const sentinel = "__server_mode__";

    const [vaultKey] = await this.db
      .insert(secretVaultKeys)
      .values({
        userId,
        salt: data.salt ?? sentinel,
        keyDerivationAlgorithm: data.keyDerivationAlgorithm ?? sentinel,
        keyDerivationParams: data.keyDerivationParams ?? { mode: "server" },
        verificationCipher: data.verificationCipher ?? sentinel,
        verificationIv: data.verificationIv ?? sentinel,
        verificationTag: data.verificationTag ?? sentinel,
        recoveryKeyHash: data.recoveryKeyHash,
        recoveryKeyCreatedAt: data.recoveryKeyHash ? new Date() : undefined,
      })
      .returning();

    return vaultKey;
  }

  // ==========================================================================
  // Secret CRUD
  // ==========================================================================

  /**
   * Create a new secret
   */
  async create(data: CreateSecretInput, userId: string): Promise<Secret> {
    if (data.category === SCRIPT_ONCE_SECRET_CATEGORY)
      throw new ScriptOnceCategoryError();
    const [secret] = await this.db
      .insert(secrets)
      .values({
        ...(data.id ? { id: data.id } : {}),
        userId,
        workspaceId: data.workspaceId,
        name: data.name,
        type: data.type,
        url: data.url,
        category: data.category,
        description: data.description,
        iconUrl: data.iconUrl,
        encryptedData: data.encryptedData,
        iv: data.iv,
        authTag: data.authTag,
        encryptionVersion: data.encryptionVersion ?? 1,
        passwordStrength: data.passwordStrength,
        passwordLastChanged:
          data.passwordStrength !== undefined ? new Date() : undefined,
        hasTotp: data.hasTotp ?? false,
        passwordFingerprint: data.passwordFingerprint ?? null,
      })
      .returning();

    // Add tags if provided
    if (data.tags && data.tags.length > 0) {
      await this.db.insert(secretTags).values(
        data.tags.map((tag) => ({
          secretId: secret.id,
          tag,
        }))
      );
    }

    // Log audit event
    await this.logAudit(secret.id, userId, "created");

    // Emit event
    await this.emitCompleted("create", secretEcho(secret), userId);

    return secret;
  }

  // ==========================================================================
  // Server-Side Encrypted Secrets (service bootstrap credentials)
  // ==========================================================================

  /**
   * Store a server-side encrypted secret (encryptionMode = 'server').
   *
   * The caller is responsible for encrypting `encryptedData`/`iv`/`authTag`
   * with the server key (see server-vault.ts) under the row id it passes as
   * `id` (the ciphertext is bound to it). This method only inserts the
   * already-encrypted blob — it never handles plaintext.
   *
   * Idempotent: if a server-side secret for this userId + serviceId already
   * exists it is replaced (upsert on conflict).
   */
  async upsertServerSide(
    data: {
      /** The id the blob was encrypted for (its AAD). */
      id?: string;
      userId: string;
      serviceId: string;
      name: string;
      type: SecretType;
      category?: string;
      description?: string;
      encryptedData: string;
      iv: string;
      authTag: string;
    },
    actorUserId: string
  ): Promise<Secret> {
    // Soft-delete any existing server-side secret for this service
    await this.db
      .update(secrets)
      .set({ deletedAt: new Date(), deletedBy: actorUserId })
      .where(
        and(
          eq(secrets.userId, data.userId),
          eq(secrets.serviceId, data.serviceId),
          eq(secrets.encryptionMode, "server"),
          isNull(secrets.deletedAt)
        )
      );

    const [secret] = await this.db
      .insert(secrets)
      .values({
        ...(data.id ? { id: data.id } : {}),
        userId: data.userId,
        name: data.name,
        type: data.type,
        category: data.category ?? "intelligence-services",
        description: data.description,
        encryptedData: data.encryptedData,
        iv: data.iv,
        authTag: data.authTag,
        encryptionVersion: 1,
        encryptionMode: "server",
        serviceId: data.serviceId,
      })
      .returning();

    await this.logAudit(secret.id, actorUserId, "created");
    return secret;
  }

  /**
   * Find the server-side encrypted secret for a given agent user + serviceId.
   * Returns null if not found or already soft-deleted.
   */
  async findServerSide(
    userId: string,
    serviceId: string
  ): Promise<Secret | null> {
    const result = await this.db.query.secrets.findFirst({
      where: and(
        eq(secrets.userId, userId),
        eq(secrets.serviceId, serviceId),
        eq(secrets.encryptionMode, "server"),
        isNull(secrets.deletedAt)
      ),
    });
    return result ?? null;
  }

  /**
   * Soft-delete all server-side secrets for a given agent user (on deprovision).
   */
  async deleteServerSideForUser(
    userId: string,
    actorUserId: string
  ): Promise<void> {
    await this.db
      .update(secrets)
      .set({ deletedAt: new Date(), deletedBy: actorUserId })
      .where(
        and(
          eq(secrets.userId, userId),
          eq(secrets.encryptionMode, "server"),
          isNull(secrets.deletedAt)
        )
      );
  }

  /**
   * Update an existing secret
   */
  async update(
    id: string,
    data: UpdateSecretInput,
    userId: string
  ): Promise<Secret> {
    // The category of a script-once key is immutable both ways: nothing
    // becomes one, and one never becomes anything else (it would join the
    // person's vault, grants and lists).
    if (data.category === SCRIPT_ONCE_SECRET_CATEGORY)
      throw new ScriptOnceCategoryError();
    const [current] = await this.db
      .select({ category: secrets.category })
      .from(secrets)
      .where(and(eq(secrets.id, id), eq(secrets.userId, userId)))
      .limit(1);
    if (current?.category === SCRIPT_ONCE_SECRET_CATEGORY)
      throw new ScriptOnceCategoryError();
    // Build update object (only include defined fields)
    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (data.name !== undefined) updateData.name = data.name;
    if (data.url !== undefined) updateData.url = data.url;
    if (data.category !== undefined) updateData.category = data.category;
    if (data.description !== undefined)
      updateData.description = data.description;
    if (data.iconUrl !== undefined) updateData.iconUrl = data.iconUrl;
    if (data.encryptedData !== undefined)
      updateData.encryptedData = data.encryptedData;
    if (data.iv !== undefined) updateData.iv = data.iv;
    if (data.authTag !== undefined) updateData.authTag = data.authTag;
    if (data.encryptionMode !== undefined)
      updateData.encryptionMode = data.encryptionMode;
    if (data.isFavorite !== undefined) updateData.isFavorite = data.isFavorite;
    if (data.sortOrder !== undefined) updateData.sortOrder = data.sortOrder;
    if (data.passwordStrength !== undefined)
      updateData.passwordStrength = data.passwordStrength;
    if (data.passwordLastChanged !== undefined)
      updateData.passwordLastChanged = data.passwordLastChanged;
    // Watchtower cohorts are recomputed from the rotated plaintext (BF-7/BF-8).
    // `passwordFingerprint: null` is a meaningful set (clears a removed password),
    // so both are keyed on `!== undefined`, not on truthiness.
    if (data.hasTotp !== undefined) updateData.hasTotp = data.hasTotp;
    if (data.passwordFingerprint !== undefined)
      updateData.passwordFingerprint = data.passwordFingerprint;

    const [secret] = await this.db
      .update(secrets)
      .set(updateData)
      .where(and(eq(secrets.id, id), eq(secrets.userId, userId)))
      .returning();

    if (!secret) {
      throw new Error("Secret not found or access denied");
    }

    // Update tags if provided
    if (data.tags !== undefined) {
      // Remove existing tags
      await this.db.delete(secretTags).where(eq(secretTags.secretId, id));

      // Add new tags
      if (data.tags.length > 0) {
        await this.db.insert(secretTags).values(
          data.tags.map((tag) => ({
            secretId: id,
            tag,
          }))
        );
      }
    }

    // Log audit event
    await this.logAudit(id, userId, "updated");

    // Emit event
    await this.emitCompleted("update", secretEcho(secret), userId);

    return secret;
  }

  /**
   * Soft delete a secret
   */
  async delete(id: string, userId: string): Promise<void> {
    const [secret] = await this.db
      .update(secrets)
      .set({
        deletedAt: new Date(),
        deletedBy: userId,
      })
      .where(and(eq(secrets.id, id), eq(secrets.userId, userId)))
      .returning();

    if (!secret) {
      throw new Error("Secret not found or access denied");
    }

    // Log audit event
    await this.logAudit(id, userId, "deleted");

    // Emit event
    await this.emitCompleted("delete", { id }, userId);
  }

  /**
   * Permanently delete a secret (hard delete)
   */
  async permanentDelete(id: string, userId: string): Promise<void> {
    const result = await this.db
      .delete(secrets)
      .where(and(eq(secrets.id, id), eq(secrets.userId, userId)))
      .returning();

    if (result.length === 0) {
      throw new Error("Secret not found or access denied");
    }
  }

  /**
   * Restore a soft-deleted secret
   */
  async restore(id: string, userId: string): Promise<Secret> {
    const [secret] = await this.db
      .update(secrets)
      .set({
        deletedAt: null,
        deletedBy: null,
      })
      .where(and(eq(secrets.id, id), eq(secrets.userId, userId)))
      .returning();

    if (!secret) {
      throw new Error("Secret not found or access denied");
    }

    return secret;
  }

  // ==========================================================================
  // Queries
  // ==========================================================================

  /**
   * Get a single secret by ID
   */
  async findById(id: string, userId: string): Promise<Secret | null> {
    const secret = await this.db.query.secrets.findFirst({
      where: and(
        eq(secrets.id, id),
        eq(secrets.userId, userId),
        isNull(secrets.deletedAt)
      ),
      with: {
        tags: true,
      },
    });

    return secret ?? null;
  }

  /**
   * List secrets for a user with filters
   */
  async list(userId: string, options: ListSecretsOptions = {}) {
    const conditions = [eq(secrets.userId, userId), notAScriptOnceKey()];

    if (!options.includeDeleted) {
      conditions.push(isNull(secrets.deletedAt));
    }

    if (options.type) {
      conditions.push(eq(secrets.type, options.type));
    }

    if (options.category) {
      conditions.push(eq(secrets.category, options.category));
    }

    if (options.search) {
      conditions.push(ilike(secrets.name, `%${options.search}%`));
    }

    const result = await this.db.query.secrets.findMany({
      where: and(...conditions),
      with: {
        tags: true,
      },
      orderBy: [desc(secrets.isFavorite), desc(secrets.updatedAt)],
      limit: options.limit ?? 100,
      offset: options.offset ?? 0,
    });

    // Filter by tags if specified
    if (options.tags && options.tags.length > 0) {
      return result.filter((secret: Secret & { tags: SecretTag[] }) =>
        options.tags!.some((tag) =>
          secret.tags.some((t: SecretTag) => t.tag === tag)
        )
      );
    }

    return result;
  }

  /**
   * Find secrets by URL (for autofill)
   */
  async findByUrl(userId: string, url: string) {
    try {
      const urlObj = new URL(url);
      const domain = urlObj.hostname;

      // FIX 7 (autofill, backend half): match the host at a host BOUNDARY, not an
      // arbitrary substring. A naive `LIKE %domain%` lets paypal.com match
      // paypal.com.evil (wrong-origin autofill). We anchor the stored URL's host
      // on a scheme/host boundary: the host must appear right after `://` (with
      // optional `user@`) and be terminated by end-of-host (`/`, `:`, `?`, `#`,
      // or end of string), OR be a subdomain (`.<domain>` at the same boundary).
      // Escape regex metacharacters in the domain (dots etc.) so they match
      // literally. The definitive same-origin check is also enforced
      // browser-side; this just keeps the candidate set from being dangerously
      // loose.
      const escaped = domain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // ://[user@](sub.)?domain  then end-of-host terminator
      const pattern = `://([^/@]*@)?([^/:?#]*\\.)?${escaped}([/:?#]|$)`;

      return this.db.query.secrets.findMany({
        where: and(
          eq(secrets.userId, userId),
          isNull(secrets.deletedAt),
          notAScriptOnceKey(),
          sql`${secrets.url} ~* ${pattern}`
        ),
        with: {
          tags: true,
        },
        orderBy: desc(secrets.lastAccessedAt),
      });
    } catch {
      // Invalid URL
      return [];
    }
  }

  /**
   * Get all unique categories for a user
   */
  async getCategories(userId: string): Promise<string[]> {
    const result = await this.db
      .selectDistinct({ category: secrets.category })
      .from(secrets)
      .where(
        and(
          eq(secrets.userId, userId),
          isNull(secrets.deletedAt),
          notAScriptOnceKey(),
          sql`${secrets.category} IS NOT NULL`
        )
      );

    return result
      .map((r: { category: string | null }) => r.category!)
      .filter(Boolean);
  }

  /**
   * Get all unique tags for a user
   */
  async getTags(userId: string): Promise<string[]> {
    const userSecretIds = this.db
      .select({ id: secrets.id })
      .from(secrets)
      .where(and(eq(secrets.userId, userId), isNull(secrets.deletedAt)));

    const result = await this.db
      .selectDistinct({ tag: secretTags.tag })
      .from(secretTags)
      .where(inArray(secretTags.secretId, userSecretIds));

    return result.map((r: { tag: string }) => r.tag);
  }

  // ==========================================================================
  // Access Tracking
  // ==========================================================================

  /**
   * Record secret copy to clipboard
   */
  async recordCopy(id: string, userId: string): Promise<void> {
    await this.logAudit(id, userId, "copied");
  }

  // ==========================================================================
  // Sharing
  // ==========================================================================

  /**
   * Share a secret with a user or workspace
   */
  async share(data: ShareSecretInput, userId: string): Promise<SecretShare> {
    // Verify ownership
    const secret = await this.findById(data.secretId, userId);
    if (!secret) {
      throw new Error("Secret not found or access denied");
    }

    const [share] = await this.db
      .insert(secretShares)
      .values({
        secretId: data.secretId,
        sharedWithUserId: data.sharedWithUserId,
        sharedWithWorkspaceId: data.sharedWithWorkspaceId,
        permission: data.permission,
        sharedBy: userId,
        expiresAt: data.expiresAt,
      })
      .returning();

    // Mark secret as shared
    await this.db
      .update(secrets)
      .set({ isShared: true })
      .where(eq(secrets.id, data.secretId));

    await this.logAudit(data.secretId, userId, "shared", {
      sharedWithUserId: data.sharedWithUserId,
      sharedWithWorkspaceId: data.sharedWithWorkspaceId,
      permission: data.permission,
    });

    return share;
  }

  /**
   * Revoke a share
   */
  async revokeShare(shareId: string, userId: string): Promise<void> {
    const share = await this.db.query.secretShares.findFirst({
      where: eq(secretShares.id, shareId),
      with: {
        secret: true,
      },
    });

    if (!share || share.secret.userId !== userId) {
      throw new Error("Share not found or access denied");
    }

    await this.db
      .update(secretShares)
      .set({
        revokedAt: new Date(),
        revokedBy: userId,
      })
      .where(eq(secretShares.id, shareId));

    await this.logAudit(share.secretId, userId, "revoked", { shareId });
  }

  /**
   * Get secrets shared with a user
   */
  async getSharedWithMe(userId: string) {
    const shares = await this.db.query.secretShares.findMany({
      where: and(
        eq(secretShares.sharedWithUserId, userId),
        isNull(secretShares.revokedAt)
      ),
      with: {
        secret: {
          with: {
            tags: true,
          },
        },
      },
    });

    return shares.filter(
      (share: SecretShare & { secret: Secret }) =>
        !share.secret.deletedAt &&
        (!share.expiresAt || new Date(share.expiresAt) > new Date())
    );
  }

  // ==========================================================================
  // Audit Log
  // ==========================================================================

  /**
   * Log an audit event
   */
  async logAudit(
    secretId: string,
    userId: string,
    action: SecretAuditAction,
    metadata?: Record<string, unknown>
  ): Promise<void> {
    await this.db.insert(secretAuditLog).values({
      secretId,
      userId,
      action,
      metadata,
    });
  }

  /**
   * Get audit log for a secret
   */
  async getAuditLog(secretId: string, userId: string, limit = 50) {
    // Verify ownership
    const secret = await this.findById(secretId, userId);
    if (!secret) {
      throw new Error("Secret not found or access denied");
    }

    return this.db.query.secretAuditLog.findMany({
      where: eq(secretAuditLog.secretId, secretId),
      orderBy: desc(secretAuditLog.createdAt),
      limit,
    });
  }

  // ==========================================================================
  // Security
  // ==========================================================================

  /**
   * Mark a secret as compromised (e.g., found in breach database)
   */
  async markCompromised(id: string, userId: string): Promise<void> {
    await this.db
      .update(secrets)
      .set({
        isCompromised: true,
        compromisedAt: new Date(),
      })
      .where(and(eq(secrets.id, id), eq(secrets.userId, userId)));
  }

  /**
   * Get compromised secrets count
   */
  async getCompromisedCount(userId: string): Promise<number> {
    const result = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(secrets)
      .where(
        and(
          eq(secrets.userId, userId),
          eq(secrets.isCompromised, true),
          isNull(secrets.deletedAt)
        )
      );

    // `sql<number>` is a type ASSERTION, not a coercion: uncast `count(*)` is
    // Postgres bigint, which postgres.js returns as a STRING. Coerce, or the
    // declared `Promise<number>` lies and Watchtower's `typeof v === 'number'`
    // guard silently zeroes the count → false "All clear". Same pattern as
    // getNoTotpCount / getReusedPasswordCount below.
    return Number(result[0]?.count ?? 0);
  }

  /**
   * Get weak passwords count (strength < 3)
   */
  async getWeakPasswordsCount(userId: string): Promise<number> {
    const result = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(secrets)
      .where(
        and(
          eq(secrets.userId, userId),
          eq(secrets.type, "password"),
          sql`${secrets.passwordStrength} < 3`,
          isNull(secrets.deletedAt)
        )
      );

    // `sql<number>` is a type ASSERTION, not a coercion: uncast `count(*)` is
    // Postgres bigint, which postgres.js returns as a STRING. Coerce, or the
    // declared `Promise<number>` lies and Watchtower's `typeof v === 'number'`
    // guard silently zeroes the count → false "All clear". Same pattern as
    // getNoTotpCount / getReusedPasswordCount below.
    return Number(result[0]?.count ?? 0);
  }

  /**
   * Get secrets with old passwords (not changed in X days)
   */
  async getOldPasswordsCount(userId: string, days = 90): Promise<number> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);

    const result = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(secrets)
      .where(
        and(
          eq(secrets.userId, userId),
          eq(secrets.type, "password"),
          sql`${secrets.passwordLastChanged} < ${cutoff}`,
          isNull(secrets.deletedAt)
        )
      );

    // `sql<number>` is a type ASSERTION, not a coercion: uncast `count(*)` is
    // Postgres bigint, which postgres.js returns as a STRING. Coerce, or the
    // declared `Promise<number>` lies and Watchtower's `typeof v === 'number'`
    // guard silently zeroes the count → false "All clear". Same pattern as
    // getNoTotpCount / getReusedPasswordCount below.
    return Number(result[0]?.count ?? 0);
  }

  /**
   * Watchtower BF-7 — "logins without 2FA".
   *
   * Counts login-shaped secrets (`password` / `credential` / `oauth`, the types
   * whose field set includes `totp`) that carry no TOTP (`has_totp = false`) and
   * aren't soft-deleted. `has_totp` is stamped at write time from the plaintext,
   * so this is a pure server-side column read — never a decrypt-scan.
   */
  async getNoTotpCount(userId: string): Promise<number> {
    const result = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(secrets)
      .where(
        and(
          eq(secrets.userId, userId),
          inArray(secrets.type, ["password", "credential", "oauth"]),
          eq(secrets.hasTotp, false),
          isNull(secrets.deletedAt)
        )
      );

    return Number(result[0]?.count ?? 0);
  }

  /**
   * Watchtower BF-8 — reused-password count.
   *
   * Counts this user's secrets that share a `password_fingerprint` with at least
   * one other of their secrets. The fingerprint is a keyed HMAC stamped at write
   * time (server-vault.ts `fingerprintPassword`), so equality of fingerprints
   * means equality of passwords — computed entirely server-side, never touching
   * plaintext. Uses a window partition per (user, fingerprint) and keeps only the
   * rows in a group larger than one.
   */
  async getReusedPasswordCount(userId: string): Promise<number> {
    const rows = await this.db.execute(sql`
      SELECT count(*)::int AS count
        FROM (
          SELECT count(*) OVER (
                   PARTITION BY ${secrets.userId}, ${secrets.passwordFingerprint}
                 ) AS dup
            FROM ${secrets}
           WHERE ${secrets.userId} = ${userId}
             AND ${secrets.passwordFingerprint} IS NOT NULL
             AND ${secrets.deletedAt} IS NULL
        ) grouped
       WHERE grouped.dup > 1
    `);

    // postgres-js returns a row array; drizzle may wrap it as { rows }.
    const row = Array.isArray(rows)
      ? (rows[0] as { count?: number } | undefined)
      : (rows as { rows?: Array<{ count?: number }> }).rows?.[0];
    return Number(row?.count ?? 0);
  }
}
