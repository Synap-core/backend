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
 *    person dismissed in the last {@link NOT_NOW_HOLD_MS} ("Not now"), while
 *    the agent asking explicitly always files.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  getNamedSessionId,
  getRequestApiKeyId,
  gt,
  GrantRepository,
  runOutsideRequestContext,
} from "@synap/database";
import {
  accessRefusals,
  accessRequests,
  apiKeys,
  users,
  type AccessRequestFiledBy,
} from "@synap/database/schema";
import {
  agentKeyGrantPermissions,
  missingPermissions,
  normalizeRequestPermissions,
  requestLines,
  requestPermissionsKey,
} from "@synap-core/types/grants";
import { isUuid } from "@synap-core/types/property-render";
// No logger import: the write gate (`grant-write-check.ts`) imports this
// module, and realtime bundles that gate without `@synap-core/core`.

/** One write per key and permission set per window; refusals between are counted. */
export const REFUSAL_WINDOW_MS = 10_000;
/** A dismissed request is not re-filed by a refusal for a week ("Not now"). */
export const NOT_NOW_HOLD_MS = 7 * 24 * 3_600_000;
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
    // The session it was made in, read HERE, inside the request: a run's
    // turn end reads the refusals of its own session (0484).
    const named = getNamedSessionId();
    const sessionId = named && isUuid(named) ? named : null;
    return (
      runOutsideRequestContext(() =>
        recordRefusal({
          keyId,
          permissions,
          door: input.door.slice(0, 120) || "unknown",
          count,
          fileRequest: !input.app,
          now,
          sessionId,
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
  sessionId: string | null;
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
      lastSessionId: args.sessionId,
    })
    .onConflictDoUpdate({
      target: [accessRefusals.apiKeyId, accessRefusals.permissionsKey],
      set: {
        count: drizzleSql`${accessRefusals.count} + ${args.count}`,
        door: args.door,
        userId: key.userId,
        lastSeenAt: at,
        lastSessionId: args.sessionId,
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

/**
 * The writes an agent's LIMIT does not allow, of these permissions. The limit
 * is `users.agent_metadata.capabilities`, read at the governance gate's rung
 * 1 (`agentHasCapability`), a second gate after the key's grant: a key
 * widened past its agent's limit is still refused there (ticket 3b7d2b). The
 * limit reads as `agentKeyGrantPermissions` (full stays `*`); a read is never
 * bounded there (the gate exempts reads), so a read is never missing.
 */
export function limitMissing(
  asked: readonly string[],
  capabilities: readonly string[] | null | undefined
): string[] {
  const { permissions } = agentKeyGrantPermissions(capabilities);
  return requestLines(missingPermissions(asked, permissions))
    .filter((l) => l.level !== "see")
    .map((l) => l.permission);
}

/** What stands between a key and these permissions, gate by gate. */
export interface KeyAccessGap {
  /** What the key's grant lacks. */
  readonly key: string[];
  /** The key's holder, when it is an agent (or a computer): its limit's gap. */
  readonly limit: {
    readonly userId: string;
    readonly missing: string[];
  } | null;
  /** The computer an agent runs on: its limit is judged too (the host pass). */
  readonly hostLimit: {
    readonly userId: string;
    readonly missing: string[];
  } | null;
  /** Every permission one of the gates still refuses (key, then limits). */
  readonly all: string[];
}

const capabilitiesOf = (meta: unknown): string[] | null => {
  const caps = (meta as { capabilities?: unknown } | null)?.capabilities;
  return Array.isArray(caps) ? (caps as string[]) : null;
};

/**
 * What a key's gates hold, read once: its grant, its agent's limit and, for
 * an agent on a computer, the computer's limit (the gate judges both). null =
 * the key ended or is unknown (nothing to widen). Pure reading of a request
 * against it: {@link accessGapOf}.
 */
export interface KeyGates {
  readonly held: readonly string[];
  readonly limit: {
    readonly userId: string;
    readonly capabilities: string[] | null;
  } | null;
  readonly hostLimit: {
    readonly userId: string;
    readonly capabilities: string[] | null;
  } | null;
}

export async function loadKeyGates(keyId: string): Promise<KeyGates | null> {
  const [held, [key]] = await Promise.all([
    keyHeldPermissions(keyId),
    db
      .select({
        userType: users.userType,
        agentMetadata: users.agentMetadata,
        hostUserId: users.hostUserId,
        userId: users.id,
      })
      .from(apiKeys)
      .innerJoin(users, eq(users.id, apiKeys.userId))
      .where(eq(apiKeys.id, keyId))
      .limit(1),
  ]);
  if (held === null) return null;
  const agent = key?.userType === "agent" ? key : null;
  let hostLimit: KeyGates["hostLimit"] = null;
  if (agent?.hostUserId && agent.hostUserId !== agent.userId) {
    const [host] = await db
      .select({ userType: users.userType, agentMetadata: users.agentMetadata })
      .from(users)
      .where(eq(users.id, agent.hostUserId))
      .limit(1);
    if (host?.userType === "agent")
      hostLimit = {
        userId: agent.hostUserId,
        capabilities: capabilitiesOf(host.agentMetadata),
      };
  }
  return {
    held,
    limit: agent
      ? {
          userId: agent.userId,
          capabilities: capabilitiesOf(agent.agentMetadata),
        }
      : null,
    hostLimit,
  };
}

/** What each gate still refuses of these permissions. Pure. */
export function accessGapOf(
  gates: KeyGates,
  asked: readonly string[]
): KeyAccessGap {
  const keyMissing = missingPermissions(asked, gates.held);
  const limit = gates.limit
    ? {
        userId: gates.limit.userId,
        missing: limitMissing(asked, gates.limit.capabilities),
      }
    : null;
  const hostLimit = gates.hostLimit
    ? {
        userId: gates.hostLimit.userId,
        missing: limitMissing(asked, gates.hostLimit.capabilities),
      }
    : null;
  const all = normalizeRequestPermissions([
    ...keyMissing,
    ...(limit?.missing ?? []),
    ...(hostLimit?.missing ?? []),
  ]);
  return { key: keyMissing, limit, hostLimit, all };
}

/**
 * Every gate a key's request crosses ({@link loadKeyGates} then
 * {@link accessGapOf}). null = the key ended or is unknown.
 */
export async function keyAccessGap(
  keyId: string,
  asked: readonly string[]
): Promise<KeyAccessGap | null> {
  const gates = await loadKeyGates(keyId);
  return gates ? accessGapOf(gates, asked) : null;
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
  // Every gate: a permission the key holds but its agent's limit refuses is
  // still asked (an Allow widens both).
  const gap = await keyAccessGap(args.keyId, asked);
  // An ended key widens no more: nothing to file.
  if (gap === null) return { status: "empty", id: null, permissions: [] };
  let wanted = gap.all;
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
          gt(accessRequests.decidedAt, new Date(now - NOT_NOW_HOLD_MS))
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
