/**
 * The refusal record and the request it files (Access P3, design 8a6437cb
 * §5, founder decision 3 of 29 Nov 2026: a refusal becomes ONE request that
 * widens the holder's EXISTING key).
 *
 *  - `noteAccessRefusal`: called at the refusal points (the MCP grant fence,
 *    the write gate's grant rung). Best-effort and cheap: it never throws,
 *    never fails or slows the refused request beyond an optional short wait,
 *    and writes at most one upsert per key and permission set per
 *    {@link REFUSAL_WINDOW_MS} (refusals in between are counted in memory and
 *    added on the next write). It runs outside the request's context: the
 *    refused key's grant never narrows the pod's own bookkeeping.
 *  - `fileAccessRequest`: the ONE writer of `access_requests`. At most one
 *    open request per key; a new permission merges into it; a permission the
 *    key already holds is never asked; a refusal does not re-file what the
 *    person dismissed in the last {@link DISMISS_QUIET_MS} ("Not now"), while
 *    the agent asking explicitly always files.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  getRequestApiKeyId,
  gt,
  GrantRepository,
  runOutsideRequestContext,
} from "@synap/database";
import {
  accessRefusals,
  accessRequests,
  apiKeys,
  type AccessRequestFiledBy,
} from "@synap/database/schema";
import {
  missingPermissions,
  normalizeRequestPermissions,
  requestPermissionsKey,
} from "@synap-core/types/grants";
// No logger import: the write gate (`grant-write-check.ts`) imports this
// module, and realtime bundles that gate without `@synap-core/core`.

/** One write per key and permission set per window; refusals between are counted. */
export const REFUSAL_WINDOW_MS = 10_000;
/** A dismissed request is not re-filed by a refusal for a week ("Not now"). */
export const DISMISS_QUIET_MS = 7 * 24 * 3_600_000;
/** How long the MCP door waits for the request id before answering without it. */
export const REFUSAL_WAIT_MS = 400;
/** The in-memory window's size before it forgets its oldest entries. */
const WINDOW_ENTRIES_MAX = 5_000;

interface WindowEntry {
  at: number;
  /** Refusals seen inside the window, not written yet. */
  pending: number;
  requestId: string | null;
}
const windowByKeySet = new Map<string, WindowEntry>();

/** Test seam: forget the window (each test starts with an empty one). */
export function resetRefusalWindow(): void {
  windowByKeySet.clear();
}

export interface AccessRefusalInput {
  /** The refused key; absent = the calling key (`getRequestApiKeyId`); none = nothing recorded. */
  readonly keyId: string | null | undefined;
  /** The missing grant-grammar permissions (`agent.read`). */
  readonly permissions: readonly string[];
  /** The door or tool that refused (`synap_list_agents`, `write`). */
  readonly door: string;
  /**
   * The key is an app's (its grant names a client): the refusal is recorded,
   * but no request is filed: an app's access is changed on its page.
   */
  readonly app?: boolean;
  readonly now?: number;
}

/**
 * Record a refusal and file (or merge) the key's request. Resolves to the
 * open request's id, or null; never rejects.
 */
export function noteAccessRefusal(
  input: AccessRefusalInput
): Promise<string | null> {
  try {
    const keyId = input.keyId ?? getRequestApiKeyId();
    const permissions = normalizeRequestPermissions(input.permissions);
    if (!keyId || permissions.length === 0) return Promise.resolve(null);
    const now = input.now ?? Date.now();
    const slot = `${keyId}|${requestPermissionsKey(permissions)}`;
    const seen = windowByKeySet.get(slot);
    if (seen && now - seen.at < REFUSAL_WINDOW_MS) {
      seen.pending++;
      return Promise.resolve(seen.requestId);
    }
    if (windowByKeySet.size >= WINDOW_ENTRIES_MAX) {
      const oldest = windowByKeySet.keys().next().value;
      if (oldest !== undefined) windowByKeySet.delete(oldest);
    }
    const entry: WindowEntry = {
      at: now,
      pending: 0,
      requestId: seen?.requestId ?? null,
    };
    windowByKeySet.delete(slot);
    windowByKeySet.set(slot, entry);
    const count = 1 + (seen?.pending ?? 0);
    return (
      runOutsideRequestContext(() =>
        recordRefusal({
          keyId,
          permissions,
          door: input.door.slice(0, 120) || "unknown",
          count,
          fileRequest: !input.app,
          now,
        })
      )
        .then((id) => {
          entry.requestId = id;
          return id;
        })
        // A record that could not be written is the next refusal's to write
        // (the window entry is dropped); the refusal itself is the answer.
        .catch(() => {
          windowByKeySet.delete(slot);
          return null;
        })
    );
  } catch {
    return Promise.resolve(null);
  }
}

/** Wait at most `ms` for a promise; null past it (the promise keeps running). */
export function withinMs<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    p,
    new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), ms).unref?.()
    ),
  ]);
}

async function recordRefusal(args: {
  keyId: string;
  permissions: string[];
  door: string;
  count: number;
  fileRequest: boolean;
  now: number;
}): Promise<string | null> {
  const [key] = await db
    .select({ userId: apiKeys.userId })
    .from(apiKeys)
    .where(eq(apiKeys.id, args.keyId))
    .limit(1);
  if (!key) return null;
  const at = new Date(args.now);
  await db
    .insert(accessRefusals)
    .values({
      apiKeyId: args.keyId,
      userId: key.userId,
      permissions: args.permissions,
      permissionsKey: requestPermissionsKey(args.permissions),
      door: args.door,
      count: args.count,
      firstSeenAt: at,
      lastSeenAt: at,
    })
    .onConflictDoUpdate({
      target: [accessRefusals.apiKeyId, accessRefusals.permissionsKey],
      set: {
        count: drizzleSql`${accessRefusals.count} + ${args.count}`,
        door: args.door,
        userId: key.userId,
        lastSeenAt: at,
      },
    });
  if (!args.fileRequest) return null;
  const filed = await fileAccessRequest({
    keyId: args.keyId,
    permissions: args.permissions,
    filedBy: "refusal",
    now: args.now,
  });
  return filed.id;
}

/**
 * What a key's live grants hold, every place together: [] for a key that
 * holds no grant yet, null for one whose grant ended (nothing to widen).
 */
export async function keyHeldPermissions(
  keyId: string
): Promise<string[] | null> {
  const reach = (await new GrantRepository(db).reachForKeys([keyId])).get(
    keyId
  );
  if (!reach || reach.access === "ungranted") return [];
  if (reach.access !== "granted") return null;
  return reach.grants.flatMap((g) => [...g.permissions]);
}

export type FileAccessRequestStatus =
  /** A new open request. */
  | "filed"
  /** Merged into the key's open request. */
  | "merged"
  /** The open request already asks for all of it. */
  | "unchanged"
  /** The key already holds every permission asked. */
  | "held"
  /** A refusal of what the person dismissed lately: not re-filed. */
  | "quiet"
  /** Nothing valid to ask for, or no such key. */
  | "empty";

export interface FileAccessRequestResult {
  readonly status: FileAccessRequestStatus;
  readonly id: string | null;
  /** The open request's permissions after filing. */
  readonly permissions: readonly string[];
}

/** File or merge the ONE open request of a key. */
export async function fileAccessRequest(args: {
  keyId: string;
  permissions: readonly string[];
  filedBy: AccessRequestFiledBy;
  reason?: string | null;
  now?: number;
}): Promise<FileAccessRequestResult> {
  const now = args.now ?? Date.now();
  const asked = normalizeRequestPermissions(args.permissions);
  if (asked.length === 0) return { status: "empty", id: null, permissions: [] };
  const [key] = await db
    .select({ userId: apiKeys.userId })
    .from(apiKeys)
    .where(eq(apiKeys.id, args.keyId))
    .limit(1);
  if (!key) return { status: "empty", id: null, permissions: [] };
  const held = await keyHeldPermissions(args.keyId);
  // An ended key widens no more: nothing to file.
  if (held === null) return { status: "empty", id: null, permissions: [] };
  let wanted = missingPermissions(asked, held);
  if (wanted.length === 0) return { status: "held", id: null, permissions: [] };
  const reason = args.reason?.trim().slice(0, 500) || null;

  const [open] = await db
    .select()
    .from(accessRequests)
    .where(
      and(
        eq(accessRequests.apiKeyId, args.keyId),
        eq(accessRequests.status, "open")
      )
    )
    .limit(1);
  if (open) {
    const merged = normalizeRequestPermissions([
      ...open.permissions,
      ...wanted,
    ]);
    const same =
      requestPermissionsKey(merged) === requestPermissionsKey(open.permissions);
    if (same && (!reason || reason === open.reason))
      return {
        status: "unchanged",
        id: open.id,
        permissions: open.permissions,
      };
    await db
      .update(accessRequests)
      .set({
        permissions: merged,
        updatedAt: new Date(now),
        ...(reason ? { reason } : {}),
        ...(args.filedBy === "agent" ? { filedBy: "agent" as const } : {}),
      })
      .where(eq(accessRequests.id, open.id));
    return { status: "merged", id: open.id, permissions: merged };
  }

  if (args.filedBy === "refusal") {
    const dismissed = await db
      .select({ permissions: accessRequests.permissions })
      .from(accessRequests)
      .where(
        and(
          eq(accessRequests.apiKeyId, args.keyId),
          eq(accessRequests.status, "dismissed"),
          gt(accessRequests.decidedAt, new Date(now - DISMISS_QUIET_MS))
        )
      )
      .orderBy(desc(accessRequests.decidedAt))
      .limit(20);
    const quiet = new Set(dismissed.flatMap((d) => d.permissions));
    wanted = wanted.filter((p) => !quiet.has(p));
    if (wanted.length === 0)
      return { status: "quiet", id: null, permissions: [] };
  }

  // A concurrent filing for the same key lands on the partial unique index:
  // merge into the row it created instead of failing.
  const [row] = await db
    .insert(accessRequests)
    .values({
      apiKeyId: args.keyId,
      userId: key.userId,
      permissions: wanted,
      reason,
      filedBy: args.filedBy,
      status: "open",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .onConflictDoUpdate({
      target: accessRequests.apiKeyId,
      targetWhere: drizzleSql`status = 'open'`,
      set: {
        permissions: drizzleSql`ARRAY(SELECT DISTINCT p FROM unnest(${accessRequests.permissions} || excluded.permissions) AS p ORDER BY p)`,
        updatedAt: new Date(now),
      },
    })
    .returning({
      id: accessRequests.id,
      permissions: accessRequests.permissions,
    });
  return {
    status: "filed",
    id: row?.id ?? null,
    permissions: row?.permissions ?? wanted,
  };
}
