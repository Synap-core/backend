/**
 * Access requests — read, allowed and dismissed (Access P3, design 8a6437cb
 * §5 variant 5A, founder decisions of 29 Nov 2026):
 *
 *  - who: the key's owner (its holder or the person it acts for) or any pod
 *    admin (decision 2). Anyone else learns nothing (NOT_FOUND), by the same
 *    reading `access.forHolder` uses (`loadHolderAccess`), so the two doors
 *    can never disagree about who may see a key. Whose queue it lands in
 *    (founder, 17 Dec 2026, `accessRequestDecider`): the person the key works
 *    for when they hold every permission it asks, else the pod admins; a
 *    permission only an admin holds (`health.read`) is allowed by an admin
 *    only;
 *  - Allow widens the EXISTING key in place, through the one facade
 *    (`changeHolderAccess`, routed to `replaceKeyGrants`): by default the
 *    exact permissions still missing are added to each of the key's grants,
 *    in their places; "Allow less…" passes area levels instead. No new key
 *    (decision 3);
 *  - a key its computer holds back: Allow raises the computer's limit in the
 *    same save only when the person said so (`raiseComputer`), and the
 *    preview says it first (decision 4, accepted default 3). Without it the
 *    facade refuses (PRECONDITION_FAILED) and nothing is written. Reads
 *    count: a hosted agent's key is written within its computer's keys;
 *  - `allowed` is said only once the key holds what was allowed: it is read
 *    back after the write, and an Allow that did not reach the key is refused
 *    and leaves the request open;
 *  - nothing saved unseen: every read carries the preview (what Allow
 *    changes, in the editor's change keys, and whether the limit rises);
 *  - one approval widens EVERY gate it crosses (founder, 7 Dec 2026: "an
 *    approval never changes nothing", ticket 3b7d2b). One limit per AI
 *    (founder decision 5, 19 Dec 2026): the gate's rung 1 reads the key
 *    grant (`readAgentLimit`), so Allow widens ONE thing, the key's grant —
 *    with `raiseComputer`, the computer's keys too, the ceiling a hosted
 *    agent's grant is written under. Only an agent the fold left on its
 *    stored capabilities (`agent_metadata.capabilities`) has that list
 *    widened as well, through the editor's limits writer (`widenAgentLimit`).
 *    `missing` counts every gate, so a request is "already allowed" only
 *    when nothing refuses it.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  gt,
  inArray,
  or,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import {
  accessRefusals,
  accessRequests,
  apiKeys,
  focusSessions,
  users,
  type AccessRequestRow,
} from "@synap/database/schema";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import {
  areaLevelsOfPermissions,
  describeAccessChange,
  grantsWithPermissions,
  levelAbove,
  levelMapOf,
  levelsAbove,
  missingPermissions,
  normalizeRequestPermissions,
  permissionLabel,
  permissionWithin,
  requestLines,
  requestPermissionsKey,
  type AccessAreaId,
  type AccessChangeLine,
  type AccessSource,
  type AreaLevel,
  type RequestLine,
} from "@synap-core/types/grants";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import {
  agentLimitVerdict,
  changeHolderAccess,
  keyGrantsAt,
  liveGrantsOf,
  toGrantInput,
  widenAgentLimit,
  type AccessChangeResult,
  type AreaLevelInput,
} from "../access-change.js";
import {
  loadHolderAccess,
  type AccessHolderRef,
  type AccessReading,
} from "../access-reading.js";
import { accessRequestDecider, isAdminFloorPermission } from "./decider.js";
import { heldAt, type GrantPlace } from "./host-needs.js";
import {
  accessGapOf,
  keyAccessGap,
  keyPlaces,
  loadKeyGates,
  loadKeyGatesMany,
  type KeyAccessGap,
  type KeyGates,
} from "./refusals.js";

/** How many requests one list reads. */
export const ACCESS_REQUESTS_LIST_MAX = 50;
/** "Refused lately": refusals seen in the last two weeks. */
export const REFUSED_LATELY_MS = 14 * 24 * 3_600_000;
/** How many refusals "Refused lately" lists for one holder. */
export const REFUSED_LATELY_MAX = 20;

/** The key's principal, as the holder a surface opens. */
export interface AccessRequestHolder {
  readonly kind: "agent" | "computer" | "member";
  readonly id: string;
  readonly name: string;
}

/** What Allow would do, said before it is done. */
export interface AccessRequestPreview {
  /** The editor's change keys (`access.editor.change.*`), ceiling included. */
  readonly described: readonly AccessChangeLine[];
  /** The computer's limit that must rise with it; null = it already allows. */
  readonly ceilingRaise: {
    readonly computer: AccessSource;
    /** Exactly what it gains: the asked permissions it does not allow yet. */
    readonly permissions: readonly string[];
  } | null;
  /** The key's areas after Allow ("Allow less…" starts from these). */
  readonly levels: Readonly<Record<AccessAreaId, AreaLevel>>;
}

export interface AccessRequestView {
  readonly id: string;
  readonly status: AccessRequestRow["status"];
  readonly filedBy: AccessRequestRow["filedBy"];
  /** The agent's own words (content). */
  readonly reason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly decidedAt: string | null;
  readonly key: {
    readonly id: string;
    readonly name: string;
    /** Revoked, switched off or expired: it cannot be allowed. */
    readonly ended: boolean;
  };
  readonly holder: AccessRequestHolder;
  /** What it asks, each with its area and level. */
  readonly lines: readonly RequestLine[];
  /**
   * What is still refused of it now, every gate together: the key's grant,
   * its agent's limit, its computer's limit (empty = already allowed).
   */
  readonly missing: readonly string[];
  /** Its evidence: the refusals of these permissions on this key. */
  readonly refusals: {
    readonly count: number;
    readonly firstSeenAt: string;
    readonly lastSeenAt: string;
    readonly doors: readonly string[];
  } | null;
  /** null when there is nothing to allow (ended, already allowed, decided). */
  readonly preview: AccessRequestPreview | null;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function keyEnded(k: typeof apiKeys.$inferSelect, now: number): boolean {
  return (
    !k.isActive ||
    !!k.revokedAt ||
    !!(k.expiresAt && k.expiresAt.getTime() <= now)
  );
}

/** The keys' principals, read once for a page. */
async function holdersOf(
  userIds: readonly string[]
): Promise<Map<string, AccessRequestHolder>> {
  const ids = [...new Set(userIds)];
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({
            id: users.id,
            name: users.name,
            userType: users.userType,
            agentType: users.agentType,
          })
          .from(users)
          .where(inArray(users.id, ids));
  const out = new Map<string, AccessRequestHolder>();
  for (const id of ids) out.set(id, { kind: "member", id, name: "" });
  for (const u of rows)
    out.set(u.id, {
      kind:
        u.agentType === MACHINE_AGENT_TYPE
          ? "computer"
          : u.userType === "agent"
            ? "agent"
            : "member",
      id: u.id,
      name: u.name ?? "",
    });
  return out;
}

/** The key's grants with what is still missing added, as the writer's input. */
async function widenedGrants(keyId: string, missing: readonly string[]) {
  const grants = await liveGrantsOf(keyId);
  if (grants === null) return null;
  return grantsWithPermissions(grants, missing).map((g) =>
    "expiresAt" in g
      ? toGrantInput(g, g.permissions)
      : { permissions: [...g.permissions] }
  );
}

/**
 * What the computer gains if all of it is allowed: what its keys lack where
 * the key works, and what its stored limit refuses.
 */
function computerGains(
  gap: KeyAccessGap,
  only: (permission: string) => boolean = () => true
): string[] {
  return normalizeRequestPermissions([
    ...gap.hostNeeds.flatMap((n) => n.permissions),
    ...(gap.hostLimit?.missing ?? []),
  ]).filter(only);
}

/**
 * What Allow would change, for this reading of the key. The computer gains
 * exactly what it lacks of the request ({@link computerGains}), never an area.
 */
async function previewOf(
  keyId: string,
  gap: KeyAccessGap,
  reading: AccessReading
): Promise<AccessRequestPreview | null> {
  if (gap.all.length === 0) return null;
  const next = await widenedGrants(keyId, gap.key);
  if (!next) return null;
  const before = levelMapOf(reading.areas);
  const own = areaLevelsOfPermissions(next.flatMap((g) => g.permissions));
  const after = { ...before, ...levelsAbove(own, before) };
  const gains = computerGains(gap);
  return {
    described: describeAccessChange(before, after, { sameKey: true }),
    ceilingRaise:
      reading.ceiling && gains.length > 0
        ? { computer: reading.ceiling.source, permissions: gains }
        : null,
    levels: after,
  };
}

function refusalsOf(
  row: AccessRequestRow,
  rows: readonly (typeof accessRefusals.$inferSelect)[]
) {
  const asked = new Set(row.permissions);
  const mine = rows.filter((r) => r.permissions.some((p) => asked.has(p)));
  if (mine.length === 0) return null;
  return {
    count: mine.reduce((n, r) => n + r.count, 0),
    firstSeenAt: new Date(
      Math.min(...mine.map((r) => r.firstSeenAt.getTime()))
    ).toISOString(),
    lastSeenAt: new Date(
      Math.max(...mine.map((r) => r.lastSeenAt.getTime()))
    ).toISOString(),
    doors: [...new Set(mine.map((r) => r.door))].slice(0, 5),
  };
}

/**
 * What a page of requests reads of their keys, ONCE per page (never per row):
 * the keys, their gates (`loadKeyGatesMany`), their refusals and holders. The
 * viewer's reading of a key (who may see it, and the preview's levels) is
 * read once per key, the keys together.
 */
interface RequestPageContext {
  readonly keys: Map<string, typeof apiKeys.$inferSelect>;
  readonly gates: Map<string, KeyGates | null>;
  readonly refusals: readonly (typeof accessRefusals.$inferSelect)[];
  readonly holders: Map<string, AccessRequestHolder>;
  /** The viewer's reading of each key; NOT_FOUND = not theirs to see. */
  readonly readings: Map<string, AccessReading | TRPCError>;
}

async function loadRequestPage(
  rows: readonly AccessRequestRow[],
  viewerId: string,
  now: number
): Promise<RequestPageContext> {
  const keyIds = [...new Set(rows.map((r) => r.apiKeyId))];
  if (keyIds.length === 0)
    return {
      keys: new Map(),
      gates: new Map(),
      refusals: [],
      holders: new Map(),
      readings: new Map(),
    };
  const [keyRows, refusals, readings] = await Promise.all([
    db.select().from(apiKeys).where(inArray(apiKeys.id, keyIds)),
    db
      .select()
      .from(accessRefusals)
      .where(inArray(accessRefusals.apiKeyId, keyIds)),
    Promise.all(
      keyIds.map(async (id) => {
        try {
          const loaded = await loadHolderAccess(
            { kind: "key", id },
            viewerId,
            now
          );
          return [id, loaded.reading] as const;
        } catch (err) {
          if (err instanceof TRPCError && err.code === "NOT_FOUND")
            return [id, err] as const;
          throw err;
        }
      })
    ),
  ]);
  const keys = new Map(keyRows.map((k) => [k.id, k]));
  const live = keyRows.filter((k) => !keyEnded(k, now)).map((k) => k.id);
  const [gates, holders] = await Promise.all([
    loadKeyGatesMany(live),
    holdersOf(keyRows.map((k) => k.userId)),
  ]);
  return {
    keys,
    gates,
    refusals,
    holders,
    readings: new Map<string, AccessReading | TRPCError>(readings),
  };
}

/** One request as the viewer may read it; NOT_FOUND when not theirs. */
async function viewOf(
  row: AccessRequestRow,
  page: RequestPageContext,
  now: number
): Promise<AccessRequestView> {
  const reading = page.readings.get(row.apiKeyId);
  if (!reading || reading instanceof TRPCError)
    throw (
      reading ??
      new TRPCError({ code: "NOT_FOUND", message: "Request not found" })
    );
  const key = page.keys.get(row.apiKeyId);
  if (!key)
    throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
  const ended = keyEnded(key, now);
  const gates = ended ? null : (page.gates.get(key.id) ?? null);
  const gap = gates ? accessGapOf(gates, row.permissions) : null;
  const open = row.status === "open";
  return {
    id: row.id,
    status: row.status,
    filedBy: row.filedBy,
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    decidedAt: iso(row.decidedAt),
    key: { id: key.id, name: key.keyName, ended: ended || gap === null },
    holder: page.holders.get(key.userId) ?? {
      kind: "member",
      id: key.userId,
      name: "",
    },
    lines: requestLines(row.permissions),
    missing: gap?.all ?? [],
    refusals: refusalsOf(
      row,
      page.refusals.filter((r) => r.apiKeyId === row.apiKeyId)
    ),
    preview: open && gap ? await previewOf(key.id, gap, reading) : null,
  };
}

/** One request, read alone (its page is itself). */
async function viewOne(
  row: AccessRequestRow,
  viewerId: string,
  now: number
): Promise<AccessRequestView> {
  return viewOf(row, await loadRequestPage([row], viewerId, now), now);
}

async function requestRow(id: string): Promise<AccessRequestRow> {
  const [row] = await db
    .select()
    .from(accessRequests)
    .where(eq(accessRequests.id, id))
    .limit(1);
  if (!row)
    throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
  return row;
}

/** The keys a non-admin may decide for: their own, or the ones acting for them. */
const ownKeyIds = (viewerId: string) =>
  db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      or(eq(apiKeys.userId, viewerId), eq(apiKeys.linkedUserId, viewerId))
    );

/** The requests the viewer may decide, newest first (open ones by default). */
export async function listAccessRequests(args: {
  viewerId: string;
  status?: "open" | "all";
  now?: number;
}): Promise<AccessRequestView[]> {
  const now = args.now ?? Date.now();
  const admin = await isPodAdmin(args.viewerId);
  const where = and(
    args.status === "all" ? undefined : eq(accessRequests.status, "open"),
    admin
      ? undefined
      : inArray(accessRequests.apiKeyId, ownKeyIds(args.viewerId))
  );
  const rows = await db
    .select()
    .from(accessRequests)
    .where(where)
    .orderBy(desc(accessRequests.updatedAt))
    .limit(ACCESS_REQUESTS_LIST_MAX);
  const page = await loadRequestPage(rows, args.viewerId, now);
  const views = await Promise.all(
    rows.map((row) =>
      viewOf(row, page, now).catch((err: unknown) => {
        if (err instanceof TRPCError && err.code === "NOT_FOUND") return null;
        throw err;
      })
    )
  );
  return views.filter((v): v is AccessRequestView => v !== null);
}

export async function getAccessRequest(args: {
  id: string;
  viewerId: string;
  now?: number;
}): Promise<AccessRequestView> {
  return viewOne(
    await requestRow(args.id),
    args.viewerId,
    args.now ?? Date.now()
  );
}

async function decide(
  id: string,
  status: "allowed" | "dismissed",
  actorId: string,
  now: number,
  /** Decide only while it still asks exactly this (as stored). */
  asked?: string[]
): Promise<boolean> {
  // The decision and its fact commit together: the sessions that wait on this
  // request are lifted from the fact (`access-block.ts`).
  const owed = await db.transaction(async (tx) => {
    const moved = await tx
      .update(accessRequests)
      .set({
        status,
        decidedByUserId: actorId,
        decidedAt: new Date(now),
        updatedAt: new Date(now),
      })
      .where(
        and(
          eq(accessRequests.id, id),
          eq(accessRequests.status, "open"),
          asked ? eq(accessRequests.permissions, asked) : undefined
        )
      )
      .returning({ id: accessRequests.id });
    if (moved.length === 0) return null;
    return oweEvent(tx, {
      subjectType: "access_request",
      action: "decided",
      subjectId: id,
      userId: actorId,
      workspaceId: null,
      source: "api",
      at: new Date(now),
      data: { requestId: id, status, decidedByUserId: actorId },
      delivery: "full",
    });
  });
  if (owed) await dispatchOwed(owed);
  // Compare-and-set: true for the ONE decision that closed it.
  return owed !== null;
}

function assertOpen(row: AccessRequestRow): void {
  if (row.status !== "open")
    throw new TRPCError({
      code: "CONFLICT",
      message:
        row.status === "allowed"
          ? "This request was already allowed."
          : "This request was already dismissed.",
    });
}

export interface AllowAccessRequestResult {
  /**
   * applied: every gate widened; already: nothing refused it; proposed: a
   * part waits for an approval (`pendingProposalId`). The key's grant may
   * already be widened then (`keyChanged`): say so, never "nothing changed".
   */
  readonly status: "applied" | "already" | "proposed";
  readonly change: AccessChangeResult | null;
  /** This Allow widened the key's grant (true even while a limit waits). */
  readonly keyChanged: boolean;
  /** The approval the rest of it waits on; null = nothing waits. */
  readonly pendingProposalId: string | null;
  readonly request: AccessRequestView;
}

/**
 * The STORED limits a request crosses that this Allow widens besides the key
 * (the computer's only when raised). One limit per AI (decision 5): an agent
 * or computer whose limit is its key grant has none here — the key's grant,
 * and the computer's keys raised with it (`changeHolderAccess`, the ceiling),
 * are the whole Allow. Only an agent still held by its capabilities (the fold
 * left it there, or it holds no key) has its list widened too.
 */
function limitSteps(gap: KeyAccessGap, raiseComputer: boolean | undefined) {
  return [gap.limit, raiseComputer ? gap.hostLimit : null].filter(
    (l): l is NonNullable<typeof l> =>
      !!l && l.source === "capabilities" && l.missing.length > 0
  );
}

/**
 * Will the key hold this permission after the Allow? Exactly what is missing:
 * yes. "Allow less…" (`levels`): only where the chosen level reaches it; an
 * area left as it is keeps what the key holds now.
 */
function reachedAfter(
  gap: KeyAccessGap,
  levels: AreaLevelInput | undefined
): (permission: string) => boolean {
  if (!levels || Object.keys(levels).length === 0) return () => true;
  return (permission) => {
    const [line] = requestLines([permission]);
    const chosen = line?.area ? levels[line.area] : undefined;
    if (!line || chosen === undefined) return !gap.key.includes(permission);
    return !levelAbove(line.level, chosen);
  };
}

/** What of the request the key holds once set to these levels ("Allow less…"). */
async function promisedAtLevels(
  row: AccessRequestRow,
  levels: AreaLevelInput
): Promise<string[]> {
  const planned = keyGrantsAt(await liveGrantsOf(row.apiKeyId), levels).flatMap(
    (g) => g.permissions
  );
  return row.permissions.filter(
    (p) => missingPermissions([p], planned).length === 0
  );
}

const conflict = (message: string) =>
  new TRPCError({ code: "CONFLICT", message });

/**
 * The key, read back after EVERY write of this Allow, holds what it promised:
 * what it gained, everywhere the key works. Its computer's keys bound what a
 * hosted agent's key may store, and they can change while the person decides:
 * an Allow that did not reach the key is never recorded as allowed (the
 * request stays open), and the refusal says what was saved all the same.
 */
async function assertKeyHolds(args: {
  keyId: string;
  promised: readonly string[];
  /** What this Allow adds, and the places the key worked in before it. */
  added: readonly string[];
  places: readonly GrantPlace[];
  change: AccessChangeResult | null;
  limitWidened: boolean;
}): Promise<void> {
  const grants = (await loadKeyGates(args.keyId))?.grants ?? [];
  const lacking = args.promised.filter((p) =>
    args.added.includes(p)
      ? !args.places.every((place) => heldAt(p, place, grants))
      : !grants.some((g) => permissionWithin(p, g.permissions))
  );
  if (lacking.length === 0) return;
  const words = (ps: readonly string[]) =>
    ps.map((p) => permissionLabel(p)).join(", ");
  const saved = args.added.filter((p) => !lacking.includes(p));
  const raised = args.change?.ceilingRaised;
  throw conflict(
    [
      `This did not reach its key: ${words(lacking)}. The request stays open: read it again, then allow it.`,
      ...(saved.length > 0 ? [`Its key did get: ${words(saved)}.`] : []),
      ...(raised
        ? [`${raised.computer.name}'s limit did rise, and stays raised.`]
        : []),
      ...(args.limitWidened ? ["Its stored limit did widen."] : []),
    ].join(" ")
  );
}

/**
 * Widen the limits the request still crosses, for what the key now holds of
 * it (an "Allow less…" key holds less than was asked): the agent's own limit,
 * then its computer's when the person raised it. `proposed` = the limits
 * change waits for a review; `widened` = a stored limit was written.
 */
async function widenRequestLimits(
  row: AccessRequestRow,
  actorId: string,
  raiseComputer: boolean | undefined
): Promise<{
  widened: boolean;
  proposed: { proposalId: string | null } | null;
}> {
  let any = false;
  const gap = await keyAccessGap(row.apiKeyId, row.permissions);
  if (!gap) return { widened: any, proposed: null };
  const heldNow = (missing: readonly string[]) =>
    missing.filter((p) => !gap.key.includes(p));
  for (const step of limitSteps(gap, raiseComputer)) {
    const add = heldNow(step.missing);
    if (add.length === 0) continue;
    const widened = await widenAgentLimit({
      agentUserId: step.userId,
      permissions: add,
      actorId,
      // The person pressing Allow decides this limit too (all-or-nothing).
      byApproval: true,
      // A widening narrows nothing. A re-grant would cut the key to the
      // stored list, which names no read: what this Allow just gave is lost.
      regrantKeys: false,
    });
    if (widened.status === "proposed")
      return { widened: any, proposed: { proposalId: widened.proposalId } };
    if (widened.status === "applied") any = true;
  }
  return { widened: any, proposed: null };
}

/**
 * Allow: widen the request's key in place, then every limit it crosses.
 * `levels` = "Allow less…" (the area levels the person chose in the editor);
 * none = exactly what is still missing. `raiseComputer` = the person saw
 * that the computer's limit rises (its keys, and its own limit when the
 * request names a write the computer refuses).
 *
 * Every limit's verdict is asked BEFORE anything is written: a limit change
 * the actor may not make refuses the whole Allow (FORBIDDEN, nothing
 * written). A limit change that waits for an approval still lets the key's
 * grant widen; the answer says both (`keyChanged`, `pendingProposalId`).
 */
export async function allowAccessRequest(args: {
  id: string;
  actorId: string;
  levels?: AreaLevelInput;
  raiseComputer?: boolean;
  /**
   * What the person was shown: what the request asked, and what its computer
   * would gain. The Allow is refused (CONFLICT, nothing written) when either
   * is no longer so: a later ask merges into the open request, and a consent
   * is to a list.
   */
  shown: {
    readonly permissions: readonly string[];
    readonly computer: readonly string[];
    /** "Allow less…": the areas it said rise on the computer. */
    readonly areas?: AreaLevelInput;
  };
  now?: number;
  /** The actor's language, for the reading the change returns. */
  locale?: Parameters<typeof changeHolderAccess>[0]["locale"];
  /**
   * Run once, by the ONE Allow that closed the request (the decision's
   * compare-and-set): a second, concurrent Allow never runs it again.
   */
  onAllowed?: () => Promise<unknown>;
}): Promise<AllowAccessRequestResult> {
  const now = args.now ?? Date.now();
  const row = await requestRow(args.id);
  // Who: the same reading as the key's page (NOT_FOUND for anyone else).
  const before = await viewOne(row, args.actorId, now);
  assertOpen(row);
  const changed = () =>
    conflict(
      "This request changed since you read it. Nothing was saved: read it again, then allow it."
    );
  const setKey = (permissions: readonly string[]) =>
    requestPermissionsKey(normalizeRequestPermissions(permissions));
  if (setKey(args.shown.permissions) !== setKey(row.permissions))
    throw changed();
  // Who decides (founder, 17 Dec 2026, `accessRequestDecider`): a permission
  // whose floor is the pod-admin role is allowed by a pod admin only; the key's
  // person allowing it would change nothing (the read still refuses them).
  if (
    row.permissions.some(isAdminFloorPermission) &&
    !(await isPodAdmin(args.actorId))
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a pod admin can allow this: it asks for what only an admin holds (pod-wide numbers).",
    });
  if (before.key.ended)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Its key ended: this can't be allowed.",
    });
  const gates = await loadKeyGates(row.apiKeyId);
  if (!gates)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Its key ended: this can't be allowed.",
    });
  const gap = accessGapOf(gates, row.permissions);
  /** Close it, unless it came to ask more while this Allow was at work. */
  const close = async () => {
    if (await decide(row.id, "allowed", args.actorId, now, row.permissions)) {
      await args.onAllowed?.();
      return;
    }
    if ((await requestRow(row.id)).status === "open")
      throw conflict(
        "Its key has what you allowed, but the request changed meanwhile and stays open: read it again."
      );
  };
  const answer = async (
    status: AllowAccessRequestResult["status"],
    change: AccessChangeResult | null,
    pendingProposalId: string | null
  ): Promise<AllowAccessRequestResult> => ({
    status,
    change,
    keyChanged: change?.status === "applied",
    pendingProposalId,
    request: await viewOne(await requestRow(row.id), args.actorId, now),
  });
  const levelsChange = !!args.levels && Object.keys(args.levels).length > 0;
  if (!levelsChange && gap.all.length === 0) {
    await close();
    return answer("already", null, null);
  }
  const reached = reachedAfter(gap, levelsChange ? args.levels : undefined);
  // What the key must hold of the request once this Allow has written it:
  // all of it, or ("Allow less…") what the chosen levels give.
  const promised = levelsChange
    ? await promisedAtLevels(row, args.levels!)
    : row.permissions;
  const raiseExactly = gap.hostNeeds
    .map((n) => ({
      ...n,
      permissions: n.permissions.filter((p) => promised.includes(p)),
    }))
    .filter((n) => n.permissions.length > 0);
  // Its computer refuses part of what the key will hold, by its own limit or
  // because its keys do not hold it: one consent (`raiseComputer`), asked
  // BEFORE anything is written. "Allow less…" that never reaches it asks
  // nothing.
  if (
    ((gap.hostLimit?.missing.filter(reached).length ?? 0) > 0 ||
      raiseExactly.length > 0) &&
    !args.raiseComputer
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "This goes beyond its computer's limit. Raise the computer's limit in the same save (raiseComputer), or ask for less.",
    });
  // The consent covers what was shown, nothing the computer came to lack since.
  const shownGains = args.shown.computer;
  if (
    args.raiseComputer &&
    missingPermissions(
      computerGains(gap, (p) => promised.includes(p) || reached(p)),
      shownGains
    ).length > 0
  )
    throw changed();
  // Each limit's verdict first: refused = FORBIDDEN here, nothing written.
  for (const step of limitSteps(gap, args.raiseComputer)) {
    const add = step.missing.filter(reached);
    if (add.length > 0)
      await agentLimitVerdict({
        agentUserId: step.userId,
        permissions: add,
        actorId: args.actorId,
      });
  }
  let change: AccessChangeResult | null = null;
  if (levelsChange) {
    change = await changeHolderAccess({
      ref: { kind: "key", id: row.apiKeyId },
      change: {
        kind: "areas",
        levels: args.levels!,
        raiseComputer: args.raiseComputer,
        raiseExactly,
        raiseAreasShown: args.shown.areas ?? {},
      },
      actorId: args.actorId,
      now,
      locale: args.locale,
    });
  } else if (gap.key.length > 0) {
    const grants = await widenedGrants(row.apiKeyId, gap.key);
    if (!grants)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Its key ended: this can't be allowed.",
      });
    change = await changeHolderAccess({
      ref: { kind: "key", id: row.apiKeyId },
      change: {
        kind: "grants",
        grants,
        raiseComputer: args.raiseComputer,
        raiseExactly,
      },
      actorId: args.actorId,
      now,
      locale: args.locale,
    });
  }
  if (change?.status === "proposed")
    return answer("proposed", change, change.proposalId);
  const limits = await widenRequestLimits(
    row,
    args.actorId,
    args.raiseComputer
  );
  // Last, after every write above.
  await assertKeyHolds({
    keyId: row.apiKeyId,
    promised,
    added: gap.key.filter((p) => promised.includes(p)),
    places: keyPlaces(gates),
    change,
    limitWidened: limits.widened,
  });
  if (limits.proposed)
    return answer("proposed", change, limits.proposed.proposalId);
  await close();
  return answer("applied", change, null);
}

/** "Not now": the request closes; a refusal does not re-file it for a week. */
export async function dismissAccessRequest(args: {
  id: string;
  actorId: string;
  now?: number;
}): Promise<AccessRequestView> {
  const now = args.now ?? Date.now();
  const row = await requestRow(args.id);
  await viewOne(row, args.actorId, now);
  assertOpen(row);
  await decide(row.id, "dismissed", args.actorId, now);
  return viewOne(await requestRow(row.id), args.actorId, now);
}

/** One line of "Refused lately". */
export interface RefusedLatelyRow {
  readonly id: string;
  readonly key: { readonly id: string; readonly name: string };
  readonly lines: readonly RequestLine[];
  /** What the key still lacks of it (a refusal since allowed is not listed). */
  readonly missing: readonly string[];
  readonly count: number;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly door: string;
  /** The key's open request, the row's Allow and its door; null = none open. */
  readonly requestId: string | null;
  /**
   * What that request asks: it can be more than this refusal (a later ask
   * merges in), so a row allows only when it shows all of it.
   */
  readonly requestPermissions: readonly string[] | null;
}

/**
 * "Refused lately" for one holder: what its keys were refused in the last
 * two weeks and still lack. A device reads its computer's keys (decision 4).
 * The viewer must be allowed to read the holder (NOT_FOUND otherwise).
 */
export async function refusedLately(args: {
  holder: AccessHolderRef;
  viewerId: string;
  now?: number;
}): Promise<RefusedLatelyRow[]> {
  const now = args.now ?? Date.now();
  const { target } = await loadHolderAccess(args.holder, args.viewerId, now);
  const keys =
    target.kind === "key"
      ? [target.key]
      : target.kind === "agent" || target.kind === "computer"
        ? [...target.keys]
        : [];
  const live = keys.filter((k) => !keyEnded(k, now));
  if (live.length === 0) return [];
  const ids = live.map((k) => k.id);
  const [rows, open] = await Promise.all([
    db
      .select()
      .from(accessRefusals)
      .where(
        and(
          inArray(accessRefusals.apiKeyId, ids),
          gt(accessRefusals.lastSeenAt, new Date(now - REFUSED_LATELY_MS))
        )
      )
      .orderBy(desc(accessRefusals.lastSeenAt))
      .limit(REFUSED_LATELY_MAX),
    db
      .select({
        id: accessRequests.id,
        apiKeyId: accessRequests.apiKeyId,
        permissions: accessRequests.permissions,
      })
      .from(accessRequests)
      .where(
        and(
          inArray(accessRequests.apiKeyId, ids),
          eq(accessRequests.status, "open")
        )
      ),
  ]);
  // Every gate, read ONCE per key (never per row): a refusal the key's agent
  // limit still makes stays listed.
  const gatesByKey = await loadKeyGatesMany(rows.map((r) => r.apiKeyId));
  const out: RefusedLatelyRow[] = [];
  for (const r of rows) {
    const gates = gatesByKey.get(r.apiKeyId);
    if (!gates) continue;
    const missing = accessGapOf(gates, r.permissions).all;
    if (missing.length === 0) continue;
    const key = live.find((k) => k.id === r.apiKeyId)!;
    const request = open.find((o) => o.apiKeyId === r.apiKeyId);
    out.push({
      id: r.id,
      key: { id: key.id, name: key.keyName },
      lines: requestLines(r.permissions),
      missing,
      count: r.count,
      firstSeenAt: r.firstSeenAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      door: r.door,
      requestId: request?.id ?? null,
      requestPermissions: request?.permissions ?? null,
    });
  }
  return out;
}

/** An open request as a needs-you row reads it (no per-row reading). */
export interface OpenAccessRequestRow {
  readonly id: string;
  readonly keyName: string;
  readonly holderName: string | null;
  readonly updatedAt: Date;
  /** What it asks (grant-grammar permissions). */
  readonly permissions: readonly string[];
  /**
   * What the refusal blocked: the title of the newest session one of these
   * permissions was refused in (`access_refusals.last_session_id`); null =
   * none on file.
   */
  readonly blocked: string | null;
}

/** How many open requests the needs-you read scans before it filters by decider. */
const OPEN_SCAN_MAX = 500;

/**
 * The open requests the viewer decides, for the needs-you union. Who decides
 * one (founder, 17 Dec 2026: "the person the agent works for, if they hold
 * it; else the admin", `accessRequestDecider`): the person the key works for
 * (its holder or the person it acts for) when they hold every permission it
 * asks, else the pod admins. So an admin's queue carries only the requests
 * the person cannot allow, and a member's never one they cannot. The open
 * requests are read first (at most one per key, so a short list): with none,
 * the pod-admin check is never asked.
 */
export async function listOpenAccessRequestRows(args: {
  viewerId: string;
  isAdmin: () => Promise<boolean>;
  limit: number;
  /** Whether the key's person is a pod admin. Default: `isPodAdmin`. */
  isPersonAdmin?: (userId: string) => Promise<boolean>;
}): Promise<OpenAccessRequestRow[]> {
  const open = await db
    .select({
      id: accessRequests.id,
      apiKeyId: accessRequests.apiKeyId,
      permissions: accessRequests.permissions,
      updatedAt: accessRequests.updatedAt,
    })
    .from(accessRequests)
    .where(eq(accessRequests.status, "open"))
    .orderBy(desc(accessRequests.updatedAt))
    .limit(OPEN_SCAN_MAX);
  if (open.length === 0) return [];
  const keys = await db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      linkedUserId: apiKeys.linkedUserId,
      keyName: apiKeys.keyName,
      isActive: apiKeys.isActive,
      revokedAt: apiKeys.revokedAt,
      holderName: users.name,
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.userId))
    .where(inArray(apiKeys.id, [...new Set(open.map((r) => r.apiKeyId))]));
  const byId = new Map(keys.map((k) => [k.id, k]));
  const own = (k: (typeof keys)[number]) =>
    k.userId === args.viewerId || k.linkedUserId === args.viewerId;
  let viewerAdmin: Promise<boolean> | null = null;
  const isViewerAdmin = () => (viewerAdmin ??= args.isAdmin());
  const personAdmin = new Map<string, Promise<boolean>>();
  const isPersonAdmin = (id: string) => {
    let p = personAdmin.get(id);
    if (!p) {
      p = (args.isPersonAdmin ?? isPodAdmin)(id);
      personAdmin.set(id, p);
    }
    return p;
  };
  const out: OpenAccessRequestRow[] = [];
  for (const r of open) {
    const k = byId.get(r.apiKeyId);
    // A key switched off or revoked can no longer be allowed: no ask.
    if (!k || !k.isActive || k.revokedAt) continue;
    // The person the key works for: the person an agent's key acts for, else
    // its holder. Asked only when a permission needs the admin role.
    const person = k.linkedUserId ?? k.userId;
    const decider = r.permissions.some(isAdminFloorPermission)
      ? accessRequestDecider({
          permissions: r.permissions,
          personIsAdmin: await isPersonAdmin(person),
        })
      : "person";
    if (decider === "person" ? !own(k) : !(await isViewerAdmin())) continue;
    out.push({
      id: r.id,
      keyName: k.keyName,
      holderName: k.holderName ?? null,
      updatedAt: r.updatedAt,
      permissions: r.permissions,
      blocked: null,
    });
    if (out.length >= args.limit) break;
  }
  if (out.length === 0) return out;
  const blocked = await blockedWorkOf(
    args.viewerId,
    out.map((o) => ({
      id: o.id,
      apiKeyId: open.find((r) => r.id === o.id)!.apiKeyId,
      permissions: o.permissions,
    }))
  );
  return out.map((o) => ({ ...o, blocked: blocked.get(o.id) ?? null }));
}

/**
 * What each request's refusals blocked, read once for all of them: the title
 * of the newest session (a run) one of its permissions was refused in, ONLY
 * a session the viewer may read (`sessionReadableWhere`): an admin deciding
 * a member's key never reads the title of the member's private run. A failed
 * read names nothing (the card keeps its key and permissions).
 */
async function blockedWorkOf(
  viewerId: string,
  requests: ReadonlyArray<{
    id: string;
    apiKeyId: string;
    permissions: readonly string[];
  }>
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const rows = await db
      .select({
        apiKeyId: accessRefusals.apiKeyId,
        permissions: accessRefusals.permissions,
        title: focusSessions.title,
        goal: focusSessions.goal,
      })
      .from(accessRefusals)
      .innerJoin(
        focusSessions,
        eq(focusSessions.id, accessRefusals.lastSessionId)
      )
      .where(
        and(
          inArray(accessRefusals.apiKeyId, [
            ...new Set(requests.map((r) => r.apiKeyId)),
          ]),
          sessionReadableWhere({ userId: viewerId, roster: true })
        )
      )
      .orderBy(desc(accessRefusals.lastSeenAt))
      .limit(OPEN_SCAN_MAX);
    for (const r of requests) {
      const asked = new Set(r.permissions);
      const hit = rows.find(
        (x) =>
          x.apiKeyId === r.apiKeyId && x.permissions.some((p) => asked.has(p))
      );
      const words = resolveSessionTitle({
        title: hit?.title ?? null,
        goal: hit?.goal ?? null,
      });
      if (hit && words) out.set(r.id, words);
    }
    // A request filed by a permission QUESTION has no refusal on file: its
    // work is the session whose question joined it (`access_request:<id>`).
    for (const r of requests) {
      if (out.has(r.id)) continue;
      // SESSION-KIND-LENS-EXEMPT: reads one session's title for a request's card, floored by `sessionReadableWhere`; no session row reaches a consumer.
      const [joined] = await db
        .select({ title: focusSessions.title, goal: focusSessions.goal })
        .from(focusSessions)
        .where(
          and(
            drizzleSql`${focusSessions.expectedOutputs} @> ${JSON.stringify([{ resolvedBy: { ref: `access_request:${r.id}` } }])}::jsonb`,
            sessionReadableWhere({ userId: viewerId, roster: true })
          )
        )
        .orderBy(desc(focusSessions.updatedAt))
        .limit(1);
      const words = resolveSessionTitle({
        title: joined?.title ?? null,
        goal: joined?.goal ?? null,
      });
      if (joined && words) out.set(r.id, words);
    }
  } catch (err) {
    console.warn(
      `[access-request] what the refusals blocked was not read: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  return out;
}
