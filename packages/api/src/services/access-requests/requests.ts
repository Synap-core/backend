/**
 * Access requests — read, allowed and dismissed (Access P3, design 8a6437cb
 * §5 variant 5A, founder decisions of 29 Nov 2026):
 *
 *  - who: the key's owner (its holder or the person it acts for) or any pod
 *    admin (decision 2). Anyone else learns nothing (NOT_FOUND), by the same
 *    reading `access.forHolder` uses (`loadHolderAccess`), so the two doors
 *    can never disagree about who may see a key;
 *  - Allow widens the EXISTING key in place, through the one facade
 *    (`changeHolderAccess`, routed to `replaceKeyGrants`): by default the
 *    exact permissions still missing are added to each of the key's grants,
 *    in their places; "Allow less…" passes area levels instead. No new key
 *    (decision 3);
 *  - a key its computer holds back: Allow raises the computer's limit in the
 *    same save only when the person said so (`raiseComputer`), and the
 *    preview says it first (decision 4, accepted default 3). Without it the
 *    facade refuses (PRECONDITION_FAILED) and nothing is written;
 *  - nothing saved unseen: every read carries the preview (what Allow
 *    changes, in the editor's change keys, and whether the limit rises).
 */

import { TRPCError } from "@trpc/server";
import { and, db, desc, eq, gt, inArray, or } from "@synap/database";
import {
  accessRefusals,
  accessRequests,
  apiKeys,
  users,
  type AccessRequestRow,
} from "@synap/database/schema";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import {
  areaLevelsOfPermissions,
  ceilingRaiseFor,
  describeAccessChange,
  grantsWithPermissions,
  levelMapOf,
  levelsAbove,
  missingPermissions,
  requestLines,
  type AccessAreaId,
  type AccessChangeLine,
  type AccessSource,
  type AreaLevel,
  type RequestLine,
} from "@synap-core/types/grants";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  changeHolderAccess,
  liveGrantsOf,
  toGrantInput,
  type AccessChangeResult,
  type AreaLevelInput,
} from "../access-change.js";
import {
  loadHolderAccess,
  type AccessHolderRef,
  type AccessReading,
} from "../access-reading.js";
import { keyHeldPermissions } from "./refusals.js";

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
    readonly levels: AreaLevelInput;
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
  /** What the key still lacks of it now (empty = already allowed). */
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

async function holderOf(userId: string): Promise<AccessRequestHolder> {
  const [u] = await db
    .select({
      id: users.id,
      name: users.name,
      userType: users.userType,
      agentType: users.agentType,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u) return { kind: "member", id: userId, name: "" };
  if (u.agentType === MACHINE_AGENT_TYPE)
    return { kind: "computer", id: u.id, name: u.name ?? "" };
  if (u.userType === "agent")
    return { kind: "agent", id: u.id, name: u.name ?? "" };
  return { kind: "member", id: u.id, name: u.name ?? "" };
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

/** What Allow would change, for this reading of the key. */
async function previewOf(
  keyId: string,
  missing: readonly string[],
  reading: AccessReading
): Promise<AccessRequestPreview | null> {
  if (missing.length === 0) return null;
  const next = await widenedGrants(keyId, missing);
  if (!next) return null;
  const before = levelMapOf(reading.areas);
  const own = areaLevelsOfPermissions(next.flatMap((g) => g.permissions));
  const after = { ...before, ...levelsAbove(own, before) };
  const raise = reading.ceiling
    ? ceilingRaiseFor(own, reading.ceiling.levels)
    : {};
  const ceilingRaise =
    reading.ceiling && Object.keys(raise).length > 0
      ? { computer: reading.ceiling.source, levels: raise }
      : null;
  return {
    described: describeAccessChange(before, after, {
      ceilingRaise,
      sameKey: true,
    }),
    ceilingRaise,
    levels: after,
  };
}

async function refusalsOf(row: AccessRequestRow) {
  const rows = await db
    .select()
    .from(accessRefusals)
    .where(eq(accessRefusals.apiKeyId, row.apiKeyId));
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

/** One request as the viewer may read it; NOT_FOUND when not theirs. */
async function viewOf(
  row: AccessRequestRow,
  viewerId: string,
  now: number
): Promise<AccessRequestView> {
  const loaded = await loadHolderAccess(
    { kind: "key", id: row.apiKeyId },
    viewerId,
    now
  );
  const [key] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.id, row.apiKeyId))
    .limit(1);
  if (!key)
    throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
  const ended = keyEnded(key, now);
  const held = ended ? null : await keyHeldPermissions(key.id);
  const missing =
    held === null ? [] : missingPermissions(row.permissions, held);
  const open = row.status === "open";
  return {
    id: row.id,
    status: row.status,
    filedBy: row.filedBy,
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    decidedAt: iso(row.decidedAt),
    key: { id: key.id, name: key.keyName, ended: ended || held === null },
    holder: await holderOf(key.userId),
    lines: requestLines(row.permissions),
    missing,
    refusals: await refusalsOf(row),
    preview:
      open && !ended ? await previewOf(key.id, missing, loaded.reading) : null,
  };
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
  const out: AccessRequestView[] = [];
  for (const row of rows) {
    try {
      out.push(await viewOf(row, args.viewerId, now));
    } catch (err) {
      if (err instanceof TRPCError && err.code === "NOT_FOUND") continue;
      throw err;
    }
  }
  return out;
}

export async function getAccessRequest(args: {
  id: string;
  viewerId: string;
  now?: number;
}): Promise<AccessRequestView> {
  return viewOf(
    await requestRow(args.id),
    args.viewerId,
    args.now ?? Date.now()
  );
}

async function decide(
  id: string,
  status: "allowed" | "dismissed",
  actorId: string,
  now: number
): Promise<void> {
  await db
    .update(accessRequests)
    .set({
      status,
      decidedByUserId: actorId,
      decidedAt: new Date(now),
      updatedAt: new Date(now),
    })
    .where(and(eq(accessRequests.id, id), eq(accessRequests.status, "open")));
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
  /** applied: the key widened; already: it held it all; proposed: nothing changed yet. */
  readonly status: "applied" | "already" | "proposed";
  readonly change: AccessChangeResult | null;
  readonly request: AccessRequestView;
}

/**
 * Allow: widen the request's key in place. `levels` = "Allow less…" (the
 * area levels the person chose in the editor); none = exactly what is still
 * missing. `raiseComputer` = the person saw that the computer's limit rises.
 */
export async function allowAccessRequest(args: {
  id: string;
  actorId: string;
  levels?: AreaLevelInput;
  raiseComputer?: boolean;
  now?: number;
  /** The actor's language, for the reading the change returns. */
  locale?: Parameters<typeof changeHolderAccess>[0]["locale"];
}): Promise<AllowAccessRequestResult> {
  const now = args.now ?? Date.now();
  const row = await requestRow(args.id);
  // Who: the same reading as the key's page (NOT_FOUND for anyone else).
  const before = await viewOf(row, args.actorId, now);
  assertOpen(row);
  if (before.key.ended)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Its key ended: this can't be allowed.",
    });
  let change: AccessChangeResult;
  if (args.levels && Object.keys(args.levels).length > 0) {
    change = await changeHolderAccess({
      ref: { kind: "key", id: row.apiKeyId },
      change: {
        kind: "areas",
        levels: args.levels,
        raiseComputer: args.raiseComputer,
      },
      actorId: args.actorId,
      now,
      locale: args.locale,
    });
  } else {
    if (before.missing.length === 0) {
      await decide(row.id, "allowed", args.actorId, now);
      return {
        status: "already",
        change: null,
        request: await viewOf(await requestRow(row.id), args.actorId, now),
      };
    }
    const grants = await widenedGrants(row.apiKeyId, before.missing);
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
      },
      actorId: args.actorId,
      now,
      locale: args.locale,
    });
  }
  if (change.status === "applied")
    await decide(row.id, "allowed", args.actorId, now);
  return {
    status: change.status,
    change,
    request: await viewOf(await requestRow(row.id), args.actorId, now),
  };
}

/** "Not now": the request closes; a refusal does not re-file it for a week. */
export async function dismissAccessRequest(args: {
  id: string;
  actorId: string;
  now?: number;
}): Promise<AccessRequestView> {
  const now = args.now ?? Date.now();
  const row = await requestRow(args.id);
  await viewOf(row, args.actorId, now);
  assertOpen(row);
  await decide(row.id, "dismissed", args.actorId, now);
  return viewOf(await requestRow(row.id), args.actorId, now);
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
      .select({ id: accessRequests.id, apiKeyId: accessRequests.apiKeyId })
      .from(accessRequests)
      .where(
        and(
          inArray(accessRequests.apiKeyId, ids),
          eq(accessRequests.status, "open")
        )
      ),
  ]);
  const held = new Map<string, string[] | null>();
  for (const id of new Set(rows.map((r) => r.apiKeyId)))
    held.set(id, await keyHeldPermissions(id));
  const out: RefusedLatelyRow[] = [];
  for (const r of rows) {
    const h = held.get(r.apiKeyId);
    if (h === null || h === undefined) continue;
    const missing = missingPermissions(r.permissions, h);
    if (missing.length === 0) continue;
    const key = live.find((k) => k.id === r.apiKeyId)!;
    out.push({
      id: r.id,
      key: { id: key.id, name: key.keyName },
      lines: requestLines(r.permissions),
      missing,
      count: r.count,
      firstSeenAt: r.firstSeenAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      door: r.door,
      requestId: open.find((o) => o.apiKeyId === r.apiKeyId)?.id ?? null,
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
}

/** How many open requests the needs-you read scans before it filters by decider. */
const OPEN_SCAN_MAX = 500;

/**
 * The open requests the viewer decides, for the needs-you union: every one
 * for a pod admin, the ones on their own keys for anyone else. The open
 * requests are read first (at most one per key, so a short list): with none,
 * the pod-admin check is never asked.
 */
export async function listOpenAccessRequestRows(args: {
  viewerId: string;
  isAdmin: () => Promise<boolean>;
  limit: number;
}): Promise<OpenAccessRequestRow[]> {
  const open = await db
    .select({
      id: accessRequests.id,
      apiKeyId: accessRequests.apiKeyId,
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
  const admin = keys.every(own) ? false : await args.isAdmin();
  const out: OpenAccessRequestRow[] = [];
  for (const r of open) {
    const k = byId.get(r.apiKeyId);
    // A key switched off or revoked can no longer be allowed: no ask.
    if (!k || !k.isActive || k.revokedAt) continue;
    if (!admin && !own(k)) continue;
    out.push({
      id: r.id,
      keyName: k.keyName,
      holderName: k.holderName ?? null,
      updatedAt: r.updatedAt,
    });
    if (out.length >= args.limit) break;
  }
  return out;
}
