/**
 * The refusal record and the request it files (Access P3, design 8a6437cb
 * §5, founder decision 3 of 29 Nov 2026: a refusal becomes ONE request that
 * widens the holder's EXISTING key).
 *
 *  - `noteAccessRefusal`: called at the refusal points (the MCP grant fence,
 *    the write gate's grant rung, the health withheld). Best-effort: it never
 *    throws, and resolves to the key's open request id, which the refusal
 *    AWAITS and carries (no timer, Approvals v2 wave 1); a failure resolves
 *    null and is logged,
 *    and writes at most one upsert per key and permission set per
 *    {@link REFUSAL_WINDOW_MS} (refusals in between are counted in memory and
 *    added on the next write; one made in another run's session still marks
 *    that session). It runs outside the request's context: the refused key's
 *    grant never narrows the pod's own bookkeeping. The session it records is
 *    one the key works in (its holder's or its person's), never a session
 *    the caller merely named, and a refusal made outside any session never
 *    erases one.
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
  getBoundingKey,
  getNamedSessionId,
  getRequestApiKeyId,
  gt,
  GrantRepository,
  inArray,
  isNull,
  or,
  runOutsideRequestContext,
} from "@synap/database";
import {
  accessRefusals,
  accessRequests,
  apiKeys,
  focusSessions,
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
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { isUuid } from "@synap-core/types/property-render";
import {
  readAgentLimit,
  readAgentLimitFold,
  type AgentLimitFoldMark,
  type AgentLimitSource,
} from "@synap/database/agent-governance";
import {
  heldAt,
  placeUnits,
  type GrantPlace,
  type HostNeed,
} from "./host-needs.js";
// No logger import: the write gate (`grant-write-check.ts`) imports this
// module, and realtime bundles that gate without `@synap-core/core`.

/** One write per key and permission set per window; refusals between are counted. */
export const REFUSAL_WINDOW_MS = 10_000;
/** A dismissed request is not re-filed by a refusal for a week ("Not now"). */
export const NOT_NOW_HOLD_MS = 7 * 24 * 3_600_000;
/** The in-memory window's size before it forgets its oldest entries. */
const WINDOW_ENTRIES_MAX = 5_000;

interface WindowEntry {
  at: number;
  /** Refusals seen inside the window, not written yet. */
  pending: number;
  requestId: string | null;
  /** The window's write; a session mark made inside the window waits for it. */
  written: Promise<unknown>;
  /** The sessions already marked on the row inside this window. */
  marked: Set<string>;
}
const windowByKeySet = new Map<string, WindowEntry>();

/** Test seam: forget the window (each test starts with an empty one). */
export function resetRefusalWindow(): void {
  windowByKeySet.clear();
}

/** A refusal made in a session, with the request that would fix it. */
export interface SessionRefusal {
  readonly sessionId: string;
  readonly requestId: string;
  readonly permissions: readonly string[];
  /** The refused agent; null = a person's own key. */
  readonly agentUserId: string | null;
}

/**
 * Who opens the session's block (`access-block.ts`), registered at boot: this
 * module takes no import of it, realtime bundles the write gate.
 */
let onSessionRefusal: ((r: SessionRefusal) => Promise<void>) | null = null;
export function registerSessionRefusalBlocker(
  fn: ((r: SessionRefusal) => Promise<void>) | null
): void {
  onSessionRefusal = fn;
}

/** Never throws: the refusal stands whatever the block does. */
async function blockSession(r: SessionRefusal): Promise<void> {
  try {
    await onSessionRefusal?.(r);
  } catch (err) {
    console.warn(
      `[access-refusal] the session was not marked blocked: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

export interface AccessRefusalInput {
  /**
   * The refused key; absent = the calling key (`getRequestApiKeyId`), else the
   * key bounding a delegated turn (`getBoundingKey`); none = nothing recorded.
   */
  readonly keyId: string | null | undefined;
  /** The session it was made in, when the door knows it before the context does. */
  readonly sessionId?: string | null;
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
    const own = input.keyId ?? getRequestApiKeyId();
    const bounding = own ? undefined : getBoundingKey();
    const keyId = own ?? bounding?.keyId;
    const asked = normalizeRequestPermissions(input.permissions);
    // On the bounding key, only what ITS OWN grant lacks.
    const permissions = bounding
      ? missingPermissions(asked, bounding.permissions)
      : asked;
    if (!keyId || permissions.length === 0) return Promise.resolve(null);
    const now = input.now ?? Date.now();
    const slot = `${keyId}|${requestPermissionsKey(permissions)}`;
    // The session it was made in, read HERE, inside the request: a run's
    // turn end reads the refusals of its own session (0484).
    const named = input.sessionId ?? getNamedSessionId();
    const sessionId = named && isUuid(named) ? named : null;
    const seen = windowByKeySet.get(slot);
    if (seen && now - seen.at < REFUSAL_WINDOW_MS) {
      seen.pending++;
      // Counted in memory, but the run it was made in is still marked: a
      // second run refused the same set inside the window must read its own
      // refusal at its turn end (it would end `completed` otherwise). Once
      // per session per window, after the window's own write.
      // Waits for the window's own write: a refusal made while it is still
      // in flight answers with the same request, never null (one shape,
      // whatever the load: Approvals v2 wave 1).
      if (!sessionId || seen.marked.has(sessionId))
        return seen.written.then(() => seen.requestId);
      seen.marked.add(sessionId);
      return seen.written
        .then(() =>
          runOutsideRequestContext(() =>
            markRefusalSession({
              keyId,
              permissions,
              requestId: seen.requestId,
              sessionId,
              now,
            })
          )
        )
        .catch(() => undefined)
        .then(() => seen.requestId);
    }
    if (windowByKeySet.size >= WINDOW_ENTRIES_MAX) {
      const oldest = windowByKeySet.keys().next().value;
      if (oldest !== undefined) windowByKeySet.delete(oldest);
    }
    const entry: WindowEntry = {
      at: now,
      pending: 0,
      requestId: seen?.requestId ?? null,
      written: Promise.resolve(),
      marked: new Set(sessionId ? [sessionId] : []),
    };
    windowByKeySet.delete(slot);
    windowByKeySet.set(slot, entry);
    const count = 1 + (seen?.pending ?? 0);
    const written = runOutsideRequestContext(() =>
      recordRefusal({
        keyId,
        permissions,
        door: input.door.slice(0, 120) || "unknown",
        count,
        // The bounding key is the person's Synap AI: never an app's, though
        // its grant names a client.
        fileRequest: !!bounding || !input.app,
        now,
        sessionId,
      })
    )
      .then((id) => {
        entry.requestId = id;
        return id;
      })
      // A record that could not be written is the next refusal's to write
      // (the window entry is dropped); the refusal is still the answer, named
      // with its permission and no link, and the failure is logged.
      .catch((err: unknown) => {
        windowByKeySet.delete(slot);
        logFilingFailure(err, input.door);
        return null;
      });
    entry.written = written;
    return written;
  } catch (err) {
    logFilingFailure(err, input.door);
    return Promise.resolve(null);
  }
}

/**
 * A refusal whose request could not be recorded or filed. Logged to the
 * console: this module carries no logger (see the import note above).
 */
function logFilingFailure(err: unknown, door: string): void {
  console.warn(
    `[access-refusal] the refusal at ${door} could not file its request: ${
      err instanceof Error ? err.message : String(err)
    }`
  );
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
    .select({ userId: apiKeys.userId, linkedUserId: apiKeys.linkedUserId })
    .from(apiKeys)
    .where(eq(apiKeys.id, args.keyId))
    .limit(1);
  if (!key) return null;
  const at = new Date(args.now);
  const sessionId = (await sessionOfKey(key, args.sessionId))
    ? args.sessionId
    : null;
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
      lastSessionId: sessionId,
    })
    .onConflictDoUpdate({
      target: [accessRefusals.apiKeyId, accessRefusals.permissionsKey],
      set: {
        count: drizzleSql`${accessRefusals.count} + ${args.count}`,
        door: args.door,
        userId: key.userId,
        lastSeenAt: at,
        // A refusal made outside any session never erases a run's mark.
        lastSessionId: drizzleSql`COALESCE(excluded.last_session_id, ${accessRefusals.lastSessionId})`,
      },
    });
  if (!args.fileRequest) return null;
  const filed = await fileAccessRequest({
    keyId: args.keyId,
    permissions: args.permissions,
    filedBy: "refusal",
    now: args.now,
  });
  if (filed.id && sessionId) {
    await blockSession({
      sessionId,
      requestId: filed.id,
      permissions: args.permissions,
      agentUserId: agentOfKey(key),
    });
  }
  return filed.id;
}

/** The agent a key belongs to; a key a person holds for themself has none. */
function agentOfKey(key: {
  userId: string;
  linkedUserId: string | null;
}): string | null {
  return key.linkedUserId && key.linkedUserId !== key.userId
    ? key.userId
    : null;
}

/**
 * Is this session one the key works in? Its owner is the key's holder or the
 * person the key acts for. The session is NAMED by the caller (MCP
 * `sessionId`, `X-Session-Id`): a key naming another person's run must never
 * mark that run refused (its turn end would fail it).
 */
async function sessionOfKey(
  key: { userId: string; linkedUserId: string | null },
  sessionId: string | null
): Promise<boolean> {
  if (!sessionId) return false;
  const [s] = await db
    .select({ userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return !!s && (s.userId === key.userId || s.userId === key.linkedUserId);
}

/** Mark a refusal row with the session a deduped refusal was made in. */
async function markRefusalSession(args: {
  keyId: string;
  permissions: string[];
  requestId: string | null;
  sessionId: string;
  now: number;
}): Promise<void> {
  const [key] = await db
    .select({ userId: apiKeys.userId, linkedUserId: apiKeys.linkedUserId })
    .from(apiKeys)
    .where(eq(apiKeys.id, args.keyId))
    .limit(1);
  if (!key || !(await sessionOfKey(key, args.sessionId))) return;
  await db
    .update(accessRefusals)
    .set({ lastSessionId: args.sessionId, lastSeenAt: new Date(args.now) })
    .where(
      and(
        eq(accessRefusals.apiKeyId, args.keyId),
        eq(
          accessRefusals.permissionsKey,
          requestPermissionsKey(args.permissions)
        )
      )
    );
  if (args.requestId) {
    await blockSession({
      sessionId: args.sessionId,
      requestId: args.requestId,
      permissions: args.permissions,
      agentUserId: agentOfKey(key),
    });
  }
}

/**
 * The writes an agent's LIMIT does not allow, of these permissions. The limit
 * is what the governance gate's rung 1 reads (`readAgentLimit`, decision 5:
 * the agent's key grant; its `agent_metadata.capabilities` only where it is
 * still held by them). Read as `agentKeyGrantPermissions` (full stays `*`); a
 * read is never bounded there (the gate exempts reads), so a read is never
 * missing.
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
  /**
   * The key's holder, when it is an agent still limited by its stored
   * capabilities: their gap. null when its limit IS its key grant (decision
   * 5: the key's own gap says it all).
   */
  readonly limit: {
    readonly userId: string;
    readonly source: AgentLimitSource;
    readonly missing: string[];
  } | null;
  /**
   * The computer an agent runs on: its limit is judged too (the host pass).
   * `source: "grant"` = the computer's own keys, raised with `raiseComputer`
   * by the key change itself (the ceiling); "capabilities" = its stored list.
   */
  readonly hostLimit: {
    readonly userId: string;
    readonly source: AgentLimitSource;
    readonly missing: string[];
  } | null;
  /**
   * What the KEYS of the computer it runs on do not hold where this key
   * works, reads included: a hosted agent's key is written within them
   * (`clipHostedAgentGrants`, place by place), so widening the key needs them
   * raised first (`raiseComputer`). Every asked permission counts, one the
   * key holds too: the write re-clips them all. Empty = no computer, or the
   * key lacks nothing (no write to clip).
   */
  readonly hostNeeds: readonly HostNeed[];
  /** Every permission one of the gates still refuses (key, then limits). */
  readonly all: string[];
}

const capabilitiesOf = (meta: unknown): string[] | null => {
  const caps = (meta as { capabilities?: unknown } | null)?.capabilities;
  return Array.isArray(caps) ? (caps as string[]) : null;
};

/** A principal's rung-1 limit as a gate: the same read the gate makes. */
async function limitGate(
  userId: string,
  agentMetadata: unknown,
  mark: AgentLimitFoldMark | null
): Promise<{
  userId: string;
  source: AgentLimitSource;
  capabilities: readonly string[] | null;
}> {
  const limit = await readAgentLimit(
    db,
    userId,
    { capabilities: capabilitiesOf(agentMetadata) ?? undefined },
    mark
  );
  return {
    userId,
    source: limit.source,
    capabilities: limit.permissions ?? null,
  };
}

/**
 * What a key's gates hold, read once: its grant, its agent's limit and, for
 * an agent on a computer, the computer's limit (the gate judges both). null =
 * the key ended or is unknown (nothing to widen). Pure reading of a request
 * against it: {@link accessGapOf}.
 */
export interface KeyGates {
  readonly held: readonly string[];
  /** The holder's rung-1 limit (`readAgentLimit`) when it is not its key grant. */
  readonly limit: {
    readonly userId: string;
    readonly source: AgentLimitSource;
    readonly capabilities: readonly string[] | null;
  } | null;
  /** Its computer's rung-1 limit (`readAgentLimit`): its keys, or its list. */
  readonly hostLimit: {
    readonly userId: string;
    readonly source: AgentLimitSource;
    readonly capabilities: readonly string[] | null;
  } | null;
  /** The key's own grants, with their places. */
  readonly grants: readonly KeyGateGrant[];
  /**
   * The grants of the computer's working keys, the bound a hosted agent's
   * key is written within; null = no computer bounds this key.
   */
  readonly hostGrants: readonly KeyGateGrant[] | null;
}

type KeyGateGrant = GrantPlace & { readonly permissions: readonly string[] };

/** The grants of each computer's working keys, read once for all. */
async function grantsOfComputers(
  hostIds: readonly string[]
): Promise<Map<string, KeyGateGrant[]>> {
  const out = new Map<string, KeyGateGrant[]>(hostIds.map((id) => [id, []]));
  if (hostIds.length === 0) return out;
  const keys = await db
    .select({ id: apiKeys.id, userId: apiKeys.userId })
    .from(apiKeys)
    .where(
      and(
        inArray(apiKeys.userId, [...hostIds]),
        eq(apiKeys.isActive, true),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date()))
      )
    );
  if (keys.length === 0) return out;
  const reach = await new GrantRepository(db).reachForKeys(
    keys.map((k) => k.id)
  );
  for (const k of keys)
    out.get(k.userId)!.push(...(reach.get(k.id)?.grants ?? []));
  return out;
}

export async function loadKeyGates(keyId: string): Promise<KeyGates | null> {
  return (await loadKeyGatesMany([keyId])).get(keyId) ?? null;
}

/**
 * {@link loadKeyGates} for many keys, read together: one grant read, one
 * read of the keys' holders, one of their computers and one of those
 * computers' keys (never one per key).
 */
export async function loadKeyGatesMany(
  keyIds: readonly string[]
): Promise<Map<string, KeyGates | null>> {
  const ids = [...new Set(keyIds)];
  const out = new Map<string, KeyGates | null>();
  if (ids.length === 0) return out;
  const [reach, holders] = await Promise.all([
    new GrantRepository(db).reachForKeys(ids),
    db
      .select({
        keyId: apiKeys.id,
        userType: users.userType,
        agentType: users.agentType,
        agentMetadata: users.agentMetadata,
        hostUserId: users.hostUserId,
        userId: users.id,
      })
      .from(apiKeys)
      .innerJoin(users, eq(users.id, apiKeys.userId))
      .where(inArray(apiKeys.id, ids)),
  ]);
  const hostIds = [
    ...new Set(
      holders
        .filter(
          (k) =>
            k.userType === "agent" && k.hostUserId && k.hostUserId !== k.userId
        )
        .map((k) => k.hostUserId!)
    ),
  ];
  const hosts =
    hostIds.length === 0
      ? []
      : await db
          .select({
            id: users.id,
            userType: users.userType,
            agentMetadata: users.agentMetadata,
          })
          .from(users)
          .where(inArray(users.id, hostIds));
  const hostById = new Map(hosts.map((h) => [h.id, h]));
  const hostGrants = await grantsOfComputers(hostIds);
  const holderByKey = new Map(holders.map((k) => [k.keyId, k]));
  // Rung 1's limit, read once per principal (the fold's stamp once).
  const mark = await readAgentLimitFold(db);
  const limits = new Map<string, Awaited<ReturnType<typeof limitGate>>>();
  const limitOf = async (userId: string, meta: unknown) => {
    const known = limits.get(userId);
    if (known) return known;
    const read = await limitGate(userId, meta, mark);
    limits.set(userId, read);
    return read;
  };
  for (const id of ids) {
    const r = reach.get(id);
    // [] for a key that holds no grant yet; null for one whose grant ended.
    const held =
      !r || r.access === "ungranted"
        ? []
        : r.access !== "granted"
          ? null
          : r.grants.flatMap((g) => [...g.permissions]);
    if (held === null) {
      out.set(id, null);
      continue;
    }
    const key = holderByKey.get(id);
    const agent = key?.userType === "agent" ? key : null;
    const host =
      agent?.hostUserId && agent.hostUserId !== agent.userId
        ? hostById.get(agent.hostUserId)
        : undefined;
    const own = agent ? await limitOf(agent.userId, agent.agentMetadata) : null;
    out.set(id, {
      held,
      // Its limit IS its key grant (decision 5): the key's own gap says it.
      limit: own && own.source === "capabilities" ? own : null,
      hostLimit:
        host?.userType === "agent"
          ? await limitOf(host.id, host.agentMetadata)
          : null,
      grants: r?.grants ?? [],
      // The clip's own rule: a computer is never bounded by another one.
      hostGrants:
        agent?.hostUserId && agent.agentType !== MACHINE_AGENT_TYPE
          ? (hostGrants.get(agent.hostUserId) ?? null)
          : null,
    });
  }
  return out;
}

/** Where the key works, one place per space; a key with no grant: anywhere. */
export function keyPlaces(gates: Pick<KeyGates, "grants">): GrantPlace[] {
  return gates.grants.length > 0 ? gates.grants.flatMap(placeUnits) : [{}];
}

/** {@link KeyAccessGap.hostNeeds}. Pure. */
function hostNeedsOf(
  gates: KeyGates,
  asked: readonly string[],
  keyMissing: readonly string[]
): HostNeed[] {
  const host = gates.hostGrants;
  if (!host || keyMissing.length === 0) return [];
  const held = missingPermissions(asked, keyMissing);
  return keyPlaces(gates).flatMap((place) => {
    const permissions = [
      ...keyMissing,
      ...held.filter((p) => heldAt(p, place, gates.grants)),
    ].filter((p) => !heldAt(p, place, host));
    return permissions.length > 0 ? [{ ...place, permissions }] : [];
  });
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
        source: gates.limit.source,
        missing: limitMissing(asked, gates.limit.capabilities),
      }
    : null;
  const hostLimit = gates.hostLimit
    ? {
        userId: gates.hostLimit.userId,
        source: gates.hostLimit.source,
        missing: limitMissing(asked, gates.hostLimit.capabilities),
      }
    : null;
  const all = normalizeRequestPermissions([
    ...keyMissing,
    ...(limit?.missing ?? []),
    ...(hostLimit?.missing ?? []),
  ]);
  return {
    key: keyMissing,
    limit,
    hostLimit,
    hostNeeds: hostNeedsOf(gates, asked, keyMissing),
    all,
  };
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
