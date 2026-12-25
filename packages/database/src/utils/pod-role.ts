/**
 * THE POD ROLE: who owns and administers this pod (R3, founder 17 Dec 2026:
 * "the role record is pod_members").
 *
 * Two stores hold it during the move:
 *   - the `pod-admin` system space: its `owner` / `admin` members ARE the
 *     pod's owner and admins. Still THE answer until the cut-over (W3);
 *   - `pod_members.pod_role` (`owner` | `admin` | `member`, live while
 *     `removed_at` is NULL): the record the role moves to.
 *
 * W1 (this module's writers): every write of the space's membership also
 * writes the record, in the same connection or transaction, through
 * `mirrorPodRoleFromSpace` (the record follows what the space now says) or
 * `setPodRole` (the one upsert). Migration 0560 healed the rows written
 * before.
 *
 * W2 (this module's readers): `podRoleOf` and `podAdmins` are THE readers of
 * the role. They answer FROM THE SPACE (behaviour unchanged) and read the
 * record beside it in SHADOW: a disagreement is logged as `pod_role_drift`
 * (both values), never acted on. A failed shadow read is logged and never
 * changes the answer; a failed read of the space throws, never reads as "no
 * role". The cut-over (W3) swaps which store answers.
 *
 * ONE rule for "the space": the LIVE (`archived_at` NULL) `pod-admin` system
 * space, by the `system_slug` column (never the `settings` JSONB mirror). An
 * archived Pod Admin space grants nothing.
 */

import { type SQL, and, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import {
  POD_ADMIN_ROLES,
  POD_ADMIN_SYSTEM_SLUG,
} from "@synap-core/types/console";
import { db } from "../client-pg.js";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { livePodMemberWhere } from "./pod-membership.js";

const logger = createLogger({ module: "pod-role" });

/** The roles a `pod_members` row carries. */
export const POD_ROLES = ["owner", "admin", "member"] as const;
export type PodRole = (typeof POD_ROLES)[number];

/** A role that makes a person the pod's owner or one of its admins. */
export type PodAdminRole = (typeof POD_ADMIN_ROLES)[number];

export function isPodAdminRole(role: unknown): role is PodAdminRole {
  return (POD_ADMIN_ROLES as readonly unknown[]).includes(role);
}

/** A connection or a transaction: the role is written where the space is. */
export type PodRoleConn = Pick<typeof db, "select" | "insert" | "update">;

/**
 * THE upsert of a person's pod role: the row is live (`removed_at` cleared)
 * and carries `role`. A failed write throws.
 */
export async function setPodRole(
  conn: Pick<typeof db, "insert">,
  args: { userId: string; role: PodRole; invitedBy?: string | null }
): Promise<void> {
  await conn
    .insert(podMembers)
    .values({
      userId: args.userId,
      podRole: args.role,
      invitedBy: args.invitedBy ?? null,
    })
    .onConflictDoUpdate({
      target: podMembers.userId,
      set: { podRole: args.role, removedAt: null },
    });
}

/**
 * A person who is no longer the pod's owner or an admin stays a pod member:
 * an `owner` / `admin` row becomes `member`; `removed_at` is left as it is
 * (`removeFromPod` stamps it when the person leaves every space). No row:
 * nothing to do.
 */
export async function clearPodAdminRole(
  conn: Pick<typeof db, "update">,
  userId: string
): Promise<void> {
  await conn
    .update(podMembers)
    .set({ podRole: "member" })
    .where(
      and(
        eq(podMembers.userId, userId),
        inArray(podMembers.podRole, [...POD_ADMIN_ROLES])
      )
    );
}

/**
 * The record follows the space (the W1 dual-write): called right after a
 * write of `userId`'s membership in `workspaceId`. A no-op unless that space
 * is the `pod-admin` system space; there, an `owner` / `admin` seat is set on
 * the record, and anything else (another role, or no seat) clears it.
 * Returns the role the record now holds for the person, or null when it
 * holds no admin role (or the space is not the pod-admin space). A failed
 * read or write throws.
 */
export async function mirrorPodRoleFromSpace(
  conn: PodRoleConn,
  args: { workspaceId: string; userId: string }
): Promise<PodAdminRole | null> {
  const [space] = await conn
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, args.workspaceId),
        eq(workspaces.systemSlug, POD_ADMIN_SYSTEM_SLUG)
      )
    )
    .limit(1);
  if (!space) return null;
  const [seat] = await conn
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, args.workspaceId),
        eq(workspaceMembers.userId, args.userId)
      )
    )
    .limit(1);
  const role = seat?.role;
  if (isPodAdminRole(role)) {
    await setPodRole(conn, { userId: args.userId, role });
    return role;
  }
  await clearPodAdminRole(conn, args.userId);
  return null;
}

// ─── The one reader (W2: answers from the space, record in shadow) ─────────

/** A connection or a transaction the readers query through. */
export type PodRoleReadConn = Pick<typeof db, "query">;

/** One pod owner or admin. */
export interface PodAdminSeat {
  userId: string;
  role: PodAdminRole;
}

/** The pod's owner and admins, as `podAdmins` answers. */
export interface PodAdmins {
  /**
   * The live Pod Admin space, or null when the pod has none (a fresh pod).
   * Read only by the notices still homed there and the setup invariant;
   * gone with the space (W5).
   */
  spaceId: string | null;
  /** The owner first, then admins by join time (id breaks a tie). */
  admins: PodAdminSeat[];
}

/** One person on whom the two stores disagree. */
export interface PodRoleDrift {
  userId: string;
  /** What the Pod Admin space says (the answer until W3). */
  space: PodAdminRole | null;
  /** What `pod_members` says (live rows only). */
  record: PodAdminRole | null;
}

const livePodAdminSpace = () =>
  and(
    eq(workspaces.systemSlug, POD_ADMIN_SYSTEM_SLUG),
    isNull(workspaces.archivedAt)
  );

/** Their own seat, by their own id: an agent holds none, so it is never a pod admin. */
const adminSeatOf = (userId: string) =>
  and(
    eq(workspaceMembers.userId, userId),
    inArray(workspaceMembers.role, [...POD_ADMIN_ROLES])
  );

/**
 * "Is `userId` the pod's owner or an admin" as a predicate, for a query that
 * cannot ask {@link podRoleOf} first. Answers from the space, as the readers.
 */
export function podAdminWhere(userId: string): SQL {
  return exists(
    db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(adminSeatOf(userId), livePodAdminSpace()))
  );
}

/**
 * The role itself (`owner`, `admin` or null) as a value, for a statement that
 * reads it beside other things (`role-answers.ts`). `holders`: whose seat
 * counts, as a list (`membershipHolderIds`). Answers from the space, as the
 * readers; no shadow read.
 */
export function podAdminRoleSql(holders: SQL): SQL {
  return sql`(SELECT ${workspaceMembers.role} FROM ${workspaceMembers}
    INNER JOIN ${workspaces} ON ${workspaces.id} = ${workspaceMembers.workspaceId}
    WHERE ${livePodAdminSpace()} AND ${workspaceMembers.userId} IN ${holders}
      AND ${inArray(workspaceMembers.role, [...POD_ADMIN_ROLES])}
    LIMIT 1)`;
}

async function livePodAdminSpaceId(
  conn: PodRoleReadConn
): Promise<string | null> {
  const space = await conn.query.workspaces.findFirst({
    where: livePodAdminSpace(),
    columns: { id: true },
  });
  return space?.id ?? null;
}

/**
 * The same disagreement, seen by the same reader, is logged at most once per
 * {@link DRIFT_LOG_EVERY_MS} per process: `isPodAdmin` runs on every admin
 * call, and one drifted person must not flood the log.
 */
const DRIFT_LOG_EVERY_MS = 10 * 60_000;
const driftLoggedAt = new Map<string, number>();

/** Log every disagreement (throttled); never throws. */
function reportDrift(drift: PodRoleDrift[], where: string): void {
  const now = Date.now();
  for (const d of drift) {
    const key = `${where}|${d.userId}|${d.space}|${d.record}`;
    const last = driftLoggedAt.get(key);
    if (last !== undefined && now - last < DRIFT_LOG_EVERY_MS) continue;
    if (driftLoggedAt.size > 10_000) driftLoggedAt.clear();
    driftLoggedAt.set(key, now);
    logger.warn(
      { event: "pod_role_drift", where, ...d },
      "pod_role_drift: the Pod Admin space and pod_members disagree on a pod role"
    );
  }
}

/** The record's role for each of `userIds` (live rows; owner/admin only). */
async function recordRolesOf(
  conn: PodRoleReadConn,
  userIds: readonly string[] | "all"
): Promise<Map<string, PodAdminRole>> {
  const rows = await conn.query.podMembers.findMany({
    where:
      userIds === "all"
        ? and(
            inArray(podMembers.podRole, [...POD_ADMIN_ROLES]),
            isNull(podMembers.removedAt)
          )
        : userIds.length === 1
          ? livePodMemberWhere(userIds[0]!)
          : and(
              inArray(podMembers.userId, [...userIds]),
              isNull(podMembers.removedAt)
            ),
    columns: { userId: true, podRole: true },
  });
  const out = new Map<string, PodAdminRole>();
  for (const r of rows)
    if (isPodAdminRole(r.podRole)) out.set(r.userId, r.podRole);
  return out;
}

function diff(
  space: ReadonlyMap<string, PodAdminRole>,
  record: ReadonlyMap<string, PodAdminRole>,
  userIds: Iterable<string>
): PodRoleDrift[] {
  const out: PodRoleDrift[] = [];
  for (const userId of new Set(userIds)) {
    const a = space.get(userId) ?? null;
    const b = record.get(userId) ?? null;
    if (a !== b) out.push({ userId, space: a, record: b });
  }
  return out;
}

/**
 * A reader that already holds both values (`readPodUserAccess` reads the
 * space seat and the `pod_members` row in one go) reports a disagreement
 * here. Never throws.
 */
export function notePodRoleDrift(
  userId: string,
  space: unknown,
  record: unknown,
  where: string
): void {
  const a = isPodAdminRole(space) ? space : null;
  const b = isPodAdminRole(record) ? record : null;
  if (a !== b) reportDrift([{ userId, space: a, record: b }], where);
}

/**
 * The shadow read: compare the space's answer with the record and log what
 * differs. Never throws, never changes the answer: a connection without the
 * table (a unit test's fake) or a failed read is logged at debug.
 */
async function shadowCompare(
  conn: PodRoleReadConn,
  space: ReadonlyMap<string, PodAdminRole>,
  userIds: readonly string[] | "all",
  where: string
): Promise<void> {
  try {
    const record = await recordRolesOf(conn, userIds);
    const people =
      userIds === "all" ? [...space.keys(), ...record.keys()] : userIds;
    reportDrift(diff(space, record, people), where);
  } catch (err) {
    logger.debug({ err, where }, "pod role shadow read failed (no effect)");
  }
}

/**
 * THE question "is this person the pod's owner or an admin?": `owner`,
 * `admin`, or null. Answers from the live Pod Admin space (W2), and reads
 * `pod_members` in shadow. A failed read of the space throws.
 */
export async function podRoleOf(
  userId: string,
  conn: PodRoleReadConn = db
): Promise<PodAdminRole | null> {
  const spaceId = await livePodAdminSpaceId(conn);
  let role: PodAdminRole | null = null;
  if (spaceId) {
    const seat = await conn.query.workspaceMembers.findFirst({
      where: and(
        eq(workspaceMembers.workspaceId, spaceId),
        adminSeatOf(userId)
      ),
      columns: { role: true },
    });
    // The query keeps owner / admin only; read as it was before W2 (a
    // seat's role as stored), so the answer cannot move in this wave.
    role = (seat?.role as PodAdminRole | undefined) ?? null;
  }
  await shadowCompare(
    conn,
    new Map(role ? [[userId, role]] : []),
    [userId],
    "podRoleOf"
  );
  return role;
}

/**
 * THE list of the pod's owner and admins (the batched `podRoleOf`): the
 * owner first, then admins by join time. Answers from the live Pod Admin
 * space (W2), and reads `pod_members` in shadow. A failed read of the space
 * throws.
 */
export async function podAdmins(
  conn: PodRoleReadConn = db
): Promise<PodAdmins> {
  const spaceId = await livePodAdminSpaceId(conn);
  const admins: PodAdminSeat[] = [];
  if (spaceId) {
    const seats = await conn.query.workspaceMembers.findMany({
      where: and(
        eq(workspaceMembers.workspaceId, spaceId),
        inArray(workspaceMembers.role, [...POD_ADMIN_ROLES])
      ),
      orderBy: (m, { asc, sql }) => [
        sql`case when ${m.role} = 'owner' then 0 else 1 end`,
        asc(m.joinedAt),
        asc(m.id),
      ],
      columns: { userId: true, role: true },
    });
    const seen = new Set<string>();
    // The query keeps owner / admin only, owner first: the first seat of a
    // person is their strongest.
    for (const s of seats) {
      if (seen.has(s.userId)) continue;
      seen.add(s.userId);
      admins.push({ userId: s.userId, role: s.role as PodAdminRole });
    }
  }
  await shadowCompare(
    conn,
    new Map(admins.map((a) => [a.userId, a.role])),
    "all",
    "podAdmins"
  );
  return { spaceId, admins };
}

/**
 * Every disagreement between the two stores, read now (both reads must
 * succeed: a failed one throws). For a check that reports drift (W3's
 * "drift = 0" gate); the readers above only log it.
 */
export async function podRoleDrift(
  conn: PodRoleReadConn = db
): Promise<PodRoleDrift[]> {
  const spaceId = await livePodAdminSpaceId(conn);
  const space = new Map<string, PodAdminRole>();
  if (spaceId) {
    const seats = await conn.query.workspaceMembers.findMany({
      where: and(
        eq(workspaceMembers.workspaceId, spaceId),
        inArray(workspaceMembers.role, [...POD_ADMIN_ROLES])
      ),
      columns: { userId: true, role: true },
    });
    for (const s of seats) {
      if (!isPodAdminRole(s.role)) continue;
      if (space.get(s.userId) !== "owner") space.set(s.userId, s.role);
    }
  }
  const record = await recordRolesOf(conn, "all");
  return diff(space, record, [...space.keys(), ...record.keys()]);
}
