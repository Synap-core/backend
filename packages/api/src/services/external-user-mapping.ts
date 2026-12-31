/**
 * External User Mapping Service — per-external-user sub-tokens.
 *
 * Resolves an external user identifier (e.g. an OpenWebUI `user.id`) to a
 * Synap user, given the parent API key the request was authenticated with.
 *
 * Why this exists
 * ---------------
 * OpenWebUI / shared chat surfaces hold a single Synap parent agent key per
 * deployment. Without this mapping, every human chatting through that
 * deployment gets shoved into the same Synap user — their notes, threads,
 * and memory all collide. With this service, the auth middleware swaps
 * `c.userId` from the parent key's owner to the external user's mapped
 * Synap user before any downstream handler runs.
 *
 * Two operating modes (see migration 0018_per_user_sub_tokens.sql):
 *   1. Mode 1 — header-based remapping (this file's primary path).
 *   2. Mode 2 — sub-tokens (api_keys.parent_key_id). Schema is ready,
 *      mint-time logic in setup.ts is a placeholder for now.
 *
 * Failure mode is explicit: lookup failures (DB outage, etc.) return null
 * and the caller answers `OUTSIDE_USER_UNAVAILABLE` (503, "try again").
 *
 * Auto-create flow: when no mapping exists, we provision a fresh Synap
 * user, give them a seat in the key's own space (see `getWorkspaceStrategy`),
 * and insert the mapping row — all inside one transaction so
 * a partial failure leaves no orphans.
 */

import { randomUUID } from "crypto";
import { eq, and, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";

import {
  db,
  apiKeyExternalUsers,
  users,
  workspaceMembers,
  workspaces,
  isSystemWorkspace,
  type ApiKeyExternalUserRecord,
  type ApiKeyExternalUserMetadata,
  newSpaceSeat,
} from "@synap/database";

import { createLogger } from "@synap-core/core";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { getWorkspaceRole } from "../utils/workspace-role.js";
import { stillWithin } from "./team-roles.js";

const logger = createLogger({ module: "external-user-mapping" });

/**
 * In-process LRU cache: (parentKeyId, externalUserId) → mapping row.
 *
 * Mappings are write-once + last_used bumps; we can safely cache the
 * resolved Synap user across requests. TTL is 5 min so that a deletion or
 * reassignment in the DB propagates within reasonable bounds.
 */
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_SIZE = 1000;

interface CachedMapping {
  synapUserId: string;
  mappingId: string;
  expiresAt: number;
}

const cache = new Map<string, CachedMapping>();

function cacheKey(parentKeyId: string, externalUserId: string): string {
  return `${parentKeyId}|${externalUserId}`;
}

function getCached(
  parentKeyId: string,
  externalUserId: string
): CachedMapping | null {
  const key = cacheKey(parentKeyId, externalUserId);
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    cache.delete(key);
    return null;
  }
  // LRU touch — re-insert to move to the end of the iteration order.
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function setCached(
  parentKeyId: string,
  externalUserId: string,
  synapUserId: string,
  mappingId: string
): void {
  // Cap the cache size — drop the oldest entry first.
  if (cache.size >= CACHE_MAX_SIZE) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(cacheKey(parentKeyId, externalUserId), {
    synapUserId,
    mappingId,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

/**
 * Result of a mapping lookup.
 *
 * `created: true` means we provisioned a fresh Synap user as part of this
 * call. Callers can use that signal for telemetry / audit logging.
 */
export interface ExternalUserMappingResult {
  synapUserId: string;
  mappingId: string;
  created: boolean;
  /** With `created`: the spaces the new account was given a seat in. */
  seatedIn?: string[];
}

interface ResolveOptions {
  /** The key's owner: a seat is given on their behalf. */
  parentOwnerUserId: string;
  /**
   * The one space a new account may get its seat in: the key's own
   * (`api_keys.workspace_id`), or the one an admin names in the request.
   */
  seatWorkspaceId?: string | null;
  /** Free-form source label (e.g. "openwebui"). Stored on the user + mapping metadata. */
  source?: string;
  /** Optional display name passed through from the upstream system. */
  displayName?: string;
  /** Optional email address. We synthesize one when absent. */
  email?: string;
}

const lastUsedAtWriteCache = new Map<string, number>();
const LAST_USED_AT_DEBOUNCE_MS = 60_000;

/**
 * GC for the last_used_at debounce cache.
 *
 * Without this the Map grows monotonically — every distinct mapping ever
 * touched stays in memory forever. We sweep every 5 min, drop entries older
 * than the TTL (just means we'll write last_used_at again next access — cheap)
 * and enforce a hard cap as a safety net. `unref()` so this never keeps the
 * event loop alive at shutdown. Same pattern as the main mapping cache + the
 * idempotency middleware.
 */
const LAST_USED_AT_CACHE_MAX_SIZE = 10_000;
const LAST_USED_AT_CACHE_TTL_MS = 60 * 60 * 1000; // 1h
const LAST_USED_AT_GC_INTERVAL_MS = 5 * 60 * 1000;

const lastUsedAtGcInterval = setInterval(() => {
  const cutoff = Date.now() - LAST_USED_AT_CACHE_TTL_MS;
  for (const [key, ts] of lastUsedAtWriteCache.entries()) {
    if (ts < cutoff) lastUsedAtWriteCache.delete(key);
  }
  // Hard cap as a safety net — drop oldest insertion-order entries first.
  if (lastUsedAtWriteCache.size > LAST_USED_AT_CACHE_MAX_SIZE) {
    const excess = lastUsedAtWriteCache.size - LAST_USED_AT_CACHE_MAX_SIZE;
    let dropped = 0;
    for (const key of lastUsedAtWriteCache.keys()) {
      if (dropped >= excess) break;
      lastUsedAtWriteCache.delete(key);
      dropped++;
    }
  }
}, LAST_USED_AT_GC_INTERVAL_MS);
if (typeof lastUsedAtGcInterval.unref === "function") {
  lastUsedAtGcInterval.unref();
}

/**
 * Workspace membership grant strategy for auto-created external users.
 *
 * Read from `HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY`:
 *   - "first" (DEFAULT) — a seat in ONE space: the one the key is bound to, or
 *     the one an admin names (`seatWorkspaceId`). See {@link mayGiveSeatIn}.
 *     None named: no seat.
 *   - "all" — a seat in every space the parent owner is in and holds at least
 *     an editor's role in (the seat given is an editor's), members-only ones
 *     included; never a system space or an archived one. Opt-in.
 *   - "none" — never a seat; people are invited to a space by hand.
 */
export type WorkspaceStrategy = "first" | "all" | "none";

export function getWorkspaceStrategy(): WorkspaceStrategy {
  const raw = (
    process.env.HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY ?? "first"
  ).toLowerCase();
  if (raw === "all" || raw === "none") return raw;
  return "first"; // safe default — also handles unknown values
}

/**
 * Look up — or auto-create — a Synap user for `(parentKeyId, externalUserId)`.
 *
 * Returns null only when it could not tell (e.g. DB outage). Callers answer
 * 503 then.
 */
export async function resolveExternalUserMapping(
  parentKeyId: string,
  externalUserId: string,
  opts: ResolveOptions
): Promise<ExternalUserMappingResult | null> {
  // 0. Cheap path: in-process cache.
  const cached = getCached(parentKeyId, externalUserId);
  if (cached) {
    bumpLastUsedAt(cached.mappingId);
    return {
      synapUserId: cached.synapUserId,
      mappingId: cached.mappingId,
      created: false,
    };
  }

  try {
    // 1. SELECT — does a mapping already exist?
    const known = async (): Promise<ExternalUserMappingResult | null> => {
      const existing = await db.query.apiKeyExternalUsers.findFirst({
        where: and(
          eq(apiKeyExternalUsers.parentApiKeyId, parentKeyId),
          eq(apiKeyExternalUsers.externalUserId, externalUserId)
        ),
        columns: { id: true, synapUserId: true },
      });
      if (!existing) return null;
      setCached(parentKeyId, externalUserId, existing.synapUserId, existing.id);
      bumpLastUsedAt(existing.id);
      return {
        synapUserId: existing.synapUserId,
        mappingId: existing.id,
        created: false,
      };
    };
    const existing = await known();
    if (existing) return existing;

    // 2. Auto-create — Synap user + mapping in one transaction.
    const created = await provisionMapping(parentKeyId, externalUserId, opts);
    // Not made: another first request of the same user may just have made it.
    if (!created) return await known();
    setCached(
      parentKeyId,
      externalUserId,
      created.synapUserId,
      created.mappingId
    );
    return created;
  } catch (err) {
    logger.warn(
      { err, parentKeyId, externalUserId },
      "external-user-mapping: lookup/create failed — the request is refused"
    );
    return null;
  }
}

/**
 * May a new account be given a seat in this space on `byUserId`'s behalf? Only
 * where that person manages the space today, and never in a system space or an
 * archived one.
 */
async function mayGiveSeatIn(
  workspaceId: string,
  byUserId: string
): Promise<boolean> {
  const space = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, workspaceId),
    columns: { systemSlug: true, settings: true, archivedAt: true },
  });
  if (!space || isSystemWorkspace(space) || space.archivedAt) return false;
  return (
    isSpaceManageRole(await getWorkspaceRole(byUserId, workspaceId)) &&
    (await holdsEditorIn(workspaceId, byUserId))
  );
}

/** The seat given is an editor's: only where the key's owner holds as much. */
async function holdsEditorIn(
  workspaceId: string,
  byUserId: string
): Promise<boolean> {
  return (
    (await stillWithin(
      byUserId,
      { kind: "space", workspaceId },
      { seatRole: "editor" }
    )) === true
  );
}

/**
 * Strategy "all": every working space the key's owner is in and holds as much as
 * the seat given in. The pod chose it for all of them, so managing each is not
 * asked, unlike a space a key is made for (`mayGiveSeatIn`).
 */
async function everySeatSpace(byUserId: string): Promise<string[]> {
  const rows = await db
    .select({
      id: workspaces.id,
      systemSlug: workspaces.systemSlug,
      settings: workspaces.settings,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(eq(workspaceMembers.userId, byUserId), isNull(workspaces.archivedAt))
    );
  const spaces: string[] = [];
  for (const space of rows)
    if (!isSystemWorkspace(space) && (await holdsEditorIn(space.id, byUserId)))
      spaces.push(space.id);
  return spaces;
}

async function provisionMapping(
  parentKeyId: string,
  externalUserId: string,
  opts: ResolveOptions
): Promise<ExternalUserMappingResult | null> {
  const newUserId = randomUUID();
  const trimmed = externalUserId.slice(0, 12);
  const displayName =
    opts.displayName?.trim() ||
    (opts.source
      ? `${opts.source} user ${trimmed}`
      : `External user ${trimmed}`);

  // We need a unique email per Synap user. If the upstream provided one we
  // use it; otherwise we synthesize a stable, non-deliverable address that
  // still satisfies the UNIQUE constraint on users.email.
  //
  // Use the full UUID — slicing to 8 chars (32 bits) gives a birthday
  // collision around ~65k users. Full UUID (122 bits of entropy) makes
  // collision effectively impossible. Total length stays well within
  // RFC 5321's 254-char limit.
  const email =
    opts.email?.trim() ||
    `external-${opts.source ?? "user"}-${newUserId}@synap.external`;

  try {
    const seatSpace =
      opts.seatWorkspaceId &&
      (await mayGiveSeatIn(opts.seatWorkspaceId, opts.parentOwnerUserId))
        ? opts.seatWorkspaceId
        : null;
    const strategy = getWorkspaceStrategy();
    let spaces = seatSpace ? [seatSpace] : [];
    if (strategy === "all")
      try {
        spaces = await everySeatSpace(opts.parentOwnerUserId);
      } catch (err) {
        spaces = [];
        logger.warn(
          { err, newUserId, parentKeyId, strategy },
          "external-user-mapping: the spaces to seat in could not be read; no seat is given (non-fatal)"
        );
      }
    const seatedIn: string[] = [];
    const result = await db.transaction(async (tx) => {
      // 1. Create the Synap user.
      await tx.insert(users).values({
        id: newUserId,
        email,
        name: displayName,
        emailVerified: false,
        userType: "human",
        kratosIdentityId: null,
        timezone: "UTC",
        locale: "en",
      });

      // 2. Its seat, as `getWorkspaceStrategy()` says. Best-effort — failures
      //    here don't block the mapping.
      if (strategy !== "none") {
        try {
          for (const workspaceId of spaces) {
            await tx.insert(workspaceMembers).values({
              id: randomUUID(),
              workspaceId,
              userId: newUserId,
              ...newSpaceSeat("editor"),
              invitedBy: opts.parentOwnerUserId,
            });
            seatedIn.push(workspaceId);
          }
        } catch (membershipErr) {
          logger.warn(
            { err: membershipErr, newUserId, parentKeyId, strategy },
            "external-user-mapping: workspace membership grant failed (non-fatal)"
          );
        }
      }

      // 3. Insert the mapping row.
      const [mapping] = await tx
        .insert(apiKeyExternalUsers)
        .values({
          parentApiKeyId: parentKeyId,
          externalUserId,
          synapUserId: newUserId,
          metadata: {
            source: opts.source,
            displayName: opts.displayName,
            email: opts.email,
          },
        })
        .returning({ id: apiKeyExternalUsers.id });

      return { mappingId: mapping.id, synapUserId: newUserId };
    });

    logger.info(
      {
        parentKeyId,
        externalUserId,
        synapUserId: result.synapUserId,
        source: opts.source,
      },
      "external-user-mapping: provisioned new Synap user + mapping"
    );

    return {
      synapUserId: result.synapUserId,
      mappingId: result.mappingId,
      created: true,
      seatedIn,
    };
  } catch (err) {
    logger.error(
      { err, parentKeyId, externalUserId },
      "external-user-mapping: provisioning failed"
    );
    return null;
  }
}

/**
 * Debounced last_used_at bump — fire-and-forget, never blocks the request.
 */
function bumpLastUsedAt(mappingId: string): void {
  const now = Date.now();
  const last = lastUsedAtWriteCache.get(mappingId) ?? 0;
  if (now - last < LAST_USED_AT_DEBOUNCE_MS) return;
  lastUsedAtWriteCache.set(mappingId, now);
  db.update(apiKeyExternalUsers)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeyExternalUsers.id, mappingId))
    .catch(() => {
      // Non-fatal — usage tracking is best-effort.
    });
}

/**
 * Test/admin helper — invalidate one cache entry (e.g. after manual reassignment).
 */
export function invalidateExternalUserMappingCache(
  parentKeyId: string,
  externalUserId: string
): void {
  cache.delete(cacheKey(parentKeyId, externalUserId));
}

/**
 * Test helper — clear the entire in-process cache.
 */
export function _clearExternalUserMappingCacheForTests(): void {
  cache.clear();
  lastUsedAtWriteCache.clear();
}

/**
 * Test helper — expose internals for GC verification.
 */
export const _internalsForTests = {
  lastUsedAtWriteCache,
  lastUsedAtGcInterval,
  LAST_USED_AT_CACHE_MAX_SIZE,
  LAST_USED_AT_CACHE_TTL_MS,
  LAST_USED_AT_GC_INTERVAL_MS,
};

/**
 * Look up an existing mapping without auto-creating. Used by /setup/external-user
 * to detect "already mapped" and return idempotently.
 */
export async function lookupExternalUserMapping(
  parentKeyId: string,
  externalUserId: string
): Promise<ApiKeyExternalUserRecord | null> {
  const found = await db.query.apiKeyExternalUsers.findFirst({
    where: and(
      eq(apiKeyExternalUsers.parentApiKeyId, parentKeyId),
      eq(apiKeyExternalUsers.externalUserId, externalUserId)
    ),
  });
  return found ?? null;
}

/**
 * READ-ONLY resolve of an existing Discord→Synap link.
 *
 * Returns the linked Synap user (with display name) or `{ linked: false }`.
 * Unlike `resolveExternalUserMapping`, this NEVER auto-creates a user — it is
 * the safe lookup used by the agent-turn caller-resolution and the
 * GET /discord/identity probe. Identity must be EXPLICITLY linked first.
 */
export interface ResolvedExternalLink {
  linked: boolean;
  synapUserId?: string;
  displayName?: string;
}

export async function resolveExistingExternalUser(
  parentKeyId: string,
  externalUserId: string
): Promise<ResolvedExternalLink> {
  // Cheap path: the in-process cache only holds confirmed mappings.
  const cached = getCached(parentKeyId, externalUserId);
  if (cached) {
    return { linked: true, synapUserId: cached.synapUserId };
  }

  const existing = await db.query.apiKeyExternalUsers.findFirst({
    where: and(
      eq(apiKeyExternalUsers.parentApiKeyId, parentKeyId),
      eq(apiKeyExternalUsers.externalUserId, externalUserId)
    ),
    columns: { id: true, synapUserId: true, metadata: true },
  });

  if (!existing) return { linked: false };

  setCached(parentKeyId, externalUserId, existing.synapUserId, existing.id);

  // Prefer the human's real user.name; fall back to the mapping's stored label.
  const user = await db.query.users.findFirst({
    where: eq(users.id, existing.synapUserId),
    columns: { name: true },
  });
  const meta = existing.metadata as ApiKeyExternalUserMetadata | null;
  return {
    linked: true,
    synapUserId: existing.synapUserId,
    displayName: user?.name ?? meta?.displayName ?? undefined,
  };
}

export const OWN_ACCOUNT_ONLY =
  "A person must link their own account: an outside account cannot be linked for someone else.";

/**
 * Explicitly link an external user id to an EXISTING Synap user.
 *
 * Distinct from `provisionMapping` (which creates a NEW user): this maps the
 * external id onto an existing person, and only that person may do it:
 * `actingUserId` is the person the request acts for (null when there is none)
 * and any other `targetUserId` is refused. The route layer is responsible for
 * the workspace owner/admin role AND for verifying `targetUserId` is a member
 * of the acting workspace. It is idempotent: if a mapping already exists it is
 * returned unchanged (no silent re-pointing to a different user).
 *
 * Returns null only on DB failure.
 */
export async function linkExternalUserToExisting(
  parentKeyId: string,
  externalUserId: string,
  actingUserId: string | null,
  targetUserId: string,
  opts: { source?: string; displayName?: string } = {}
): Promise<ExternalUserMappingResult | null> {
  if (targetUserId !== actingUserId) {
    throw new TRPCError({ code: "FORBIDDEN", message: OWN_ACCOUNT_ONLY });
  }
  try {
    // Idempotency: never overwrite an existing link (anti-impersonation —
    // re-pointing a Discord id at a different Synap user is a privilege change,
    // not a no-op). Return the existing mapping as-is.
    const existing = await db.query.apiKeyExternalUsers.findFirst({
      where: and(
        eq(apiKeyExternalUsers.parentApiKeyId, parentKeyId),
        eq(apiKeyExternalUsers.externalUserId, externalUserId)
      ),
      columns: { id: true, synapUserId: true },
    });
    if (existing) {
      setCached(parentKeyId, externalUserId, existing.synapUserId, existing.id);
      return {
        synapUserId: existing.synapUserId,
        mappingId: existing.id,
        created: false,
      };
    }

    const [mapping] = await db
      .insert(apiKeyExternalUsers)
      .values({
        parentApiKeyId: parentKeyId,
        externalUserId,
        synapUserId: targetUserId,
        metadata: {
          source: opts.source,
          displayName: opts.displayName,
          linkMode: "existing",
        },
      })
      .returning({ id: apiKeyExternalUsers.id });

    setCached(parentKeyId, externalUserId, targetUserId, mapping.id);
    logger.info(
      { parentKeyId, externalUserId, targetUserId, source: opts.source },
      "external-user-mapping: linked external id to existing Synap user"
    );
    return { synapUserId: targetUserId, mappingId: mapping.id, created: false };
  } catch (err) {
    logger.error(
      { err, parentKeyId, externalUserId, targetUserId },
      "external-user-mapping: link-to-existing failed"
    );
    return null;
  }
}

/**
 * Whether the per-user sub-token feature is currently enabled on this pod.
 *
 * Default is ON. The feature only activates when a request actually sends
 * `X-External-User-Id` — without that header the flag is a no-op and all
 * callers resolve to the single-key owner (legacy behavior). Explicit
 * `HUB_PROTOCOL_SUB_TOKENS=false` disables.
 */
export function isSubTokenFeatureEnabled(): boolean {
  return process.env.HUB_PROTOCOL_SUB_TOKENS !== "false";
}
