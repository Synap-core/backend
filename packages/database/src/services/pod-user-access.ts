/**
 * Pod-authoritative access projection.
 *
 * This deliberately consumes only local membership snapshots. An external
 * issuer may request a session or grant, but it never defines what the Pod
 * considers active access.
 *
 * `readPodUserAccess` + `hasActivePodAccess` are the ONE answer to "does this
 * person still hold access here?" for every federation door that links or
 * re-admits a person (identity-link receipts, the invite-is-the-consent
 * link). Membership is read on each use, never from the moment of linking.
 *
 * Access = a space or project membership, OWNING a space (its `owner_id`: a
 * space's owner may hold no member row, and every read floor already counts
 * them), the Pod owner/admin role, or a LIVE `pod_members` row (a pod invite on
 * a pod with no ordinary space yet; founder Q-B1, 0357). A removed person's row
 * carries `removed_at`.
 *
 * A person already here, and whatever acts for them (a key, an agent, an app, an
 * automation), is asked something wider, `holdsPlaceOnPod`: whether they hold a
 * PLACE on the pod. Archiving a space, or a project that is no longer active,
 * takes nobody's place away: its people still read it, its named owner included.
 * Nor does the want of a seat, for whoever the Pod Admin space names as its
 * owner. Such a place (`otherPlace`) keeps going what was going; it gives no
 * scope and no role, lets nothing new in (a device, an app, a linked account),
 * and never brings back somebody removed from the pod.
 */

import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db } from "../client-pg.js";
import { readEvents } from "../events/read-events.js";
import { projectMembers } from "../schema/project-members.js";
import { projects } from "../schema/projects.js";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { liveKeyWhere } from "../utils/live-key.js";
import { personOfOwner, podOwner } from "../utils/owner-person.js";
import { notePodRoleDrift } from "../utils/pod-role.js";
import { ownsSpaceWhere } from "../utils/space-owner.js";
import { apiKeyExternalUsers, apiKeys, users } from "../schema/index.js";

export type PodUserAccess = {
  podRole: "owner" | "admin" | "member";
  /** Holds a LIVE `pod_members` row (joined by a pod invite, not removed). */
  podMember: boolean;
  workspaceScopes: Array<{
    workspaceId: string;
    role: "owner" | "admin" | "editor" | "viewer";
  }>;
  projectScopes: Array<{
    projectId: string;
    workspaceId: string | null;
    role: "owner" | "admin" | "editor" | "viewer";
  }>;
  /**
   * Set when they hold a place that is no scope: in an archived space (a seat,
   * or its named owner), in a project that is not active, or as the named owner
   * of the Pod Admin space.
   */
  otherPlace?: true;
};

type WorkspaceMembershipSnapshot = {
  workspaceId: string;
  role: string;
  systemSlug: string | null;
  workspaceArchivedAt?: Date | null;
};

type ProjectMembershipSnapshot = {
  projectId: string;
  workspaceId: string | null;
  role: string;
  status: string;
  workspaceArchivedAt?: Date | null;
  workspaceSystemSlug?: string | null;
};

const workspaceRoles = new Set(["owner", "admin", "editor", "viewer"]);

/**
 * Keep the Pod administration membership separate from user-facing scopes.
 * An owner/admin can still authenticate before creating an ordinary workspace;
 * callers decide whether that Pod-wide role is sufficient for their operation.
 */
export function projectPodUserAccess(
  memberships: readonly WorkspaceMembershipSnapshot[],
  projectMemberships: readonly ProjectMembershipSnapshot[] = [],
  podMember = false
): PodUserAccess {
  const podAdminMembership = memberships.find(
    (membership) =>
      membership.systemSlug === "pod-admin" && !membership.workspaceArchivedAt
  );
  const podRole =
    podAdminMembership?.role === "owner" || podAdminMembership?.role === "admin"
      ? podAdminMembership.role
      : "member";

  return {
    podRole,
    podMember,
    workspaceScopes: memberships.flatMap((membership) => {
      if (
        membership.systemSlug === "pod-admin" ||
        membership.workspaceArchivedAt ||
        !workspaceRoles.has(membership.role)
      ) {
        return [];
      }
      return [
        {
          workspaceId: membership.workspaceId,
          role: membership.role as PodUserAccess["workspaceScopes"][number]["role"],
        },
      ];
    }),
    projectScopes: projectMemberships.flatMap((membership) => {
      if (
        membership.status !== "active" ||
        (membership.workspaceId !== null &&
          (membership.workspaceArchivedAt || membership.workspaceSystemSlug)) ||
        !workspaceRoles.has(membership.role)
      ) {
        return [];
      }
      return [
        {
          projectId: membership.projectId,
          workspaceId: membership.workspaceId,
          role: membership.role as PodUserAccess["projectScopes"][number]["role"],
        },
      ];
    }),
  };
}

/**
 * `userId`'s current local memberships, projected. Four reads keyed by the
 * person's id: `workspace_members` and `project_members`, each joined to its
 * parent by primary key, the `pod_members` unique index, and the spaces they
 * own (a pod has few spaces). A failed read throws; it never reads as "no
 * access".
 *
 * A live space they OWN with no member row reads as a scope with the role
 * `owner`; where a member row exists, its role is the answer. A system space
 * never does: the Pod role comes from a seat, never from `owner_id`.
 * Nor does any space for a person REMOVED from the pod (`removed_at` set): the
 * name a space still carries must not let them back in. A seat given since
 * does, on its own; a new pod invite clears the removal. In an archived space
 * or a project that is not active, only a seat younger than the removal does,
 * a removal known from the log included ({@link removedFromPodSince}).
 *
 * `pod_members` counts only while LIVE (`removed_at` null): the row records
 * how a person joined, and `removeFromPod` stamps `removed_at` instead of
 * deleting it.
 */
export async function readPodUserAccess(
  userId: string,
  conn: Pick<typeof db, "select"> = db
): Promise<PodUserAccess> {
  const [memberships, projectMemberships, podMemberRows, owned] =
    await Promise.all([
      conn
        .select({
          workspaceId: workspaceMembers.workspaceId,
          role: workspaceMembers.role,
          systemSlug: workspaces.systemSlug,
          workspaceArchivedAt: workspaces.archivedAt,
          since: workspaceMembers.joinedAt,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(eq(workspaceMembers.userId, userId)),
      conn
        .select({
          projectId: projectMembers.projectId,
          workspaceId: projects.workspaceId,
          role: projectMembers.role,
          status: projects.status,
          workspaceArchivedAt: workspaces.archivedAt,
          workspaceSystemSlug: workspaces.systemSlug,
          since: projectMembers.createdAt,
        })
        .from(projectMembers)
        .innerJoin(projects, eq(projects.id, projectMembers.projectId))
        .leftJoin(workspaces, eq(workspaces.id, projects.workspaceId))
        .where(eq(projectMembers.userId, userId)),
      conn
        .select({
          podRole: podMembers.podRole,
          removedAt: podMembers.removedAt,
        })
        .from(podMembers)
        .where(eq(podMembers.userId, userId))
        .limit(1),
      conn
        .select({
          workspaceId: workspaces.id,
          systemSlug: workspaces.systemSlug,
          archivedAt: workspaces.archivedAt,
        })
        .from(workspaces)
        // The name counts only while no seat contradicts it (the one rule).
        .where(ownsSpaceWhere(userId)),
    ]);
  const [podMember] = podMemberRows;
  const removed = !!podMember?.removedAt;
  const live = podMember && !removed ? podMember : null;
  const seated = new Set(memberships.map((m) => m.workspaceId));
  const access = projectPodUserAccess(
    [
      ...memberships,
      ...owned
        .filter(
          (space) =>
            !removed &&
            !space.systemSlug &&
            !space.archivedAt &&
            !seated.has(space.workspaceId)
        )
        .map((space) => ({ ...space, role: "owner" })),
    ],
    projectMemberships,
    live !== null
  );
  // The pod role answers from the Pod Admin space (R3 W2); the record
  // (`pod_members`, read just above) is compared in shadow and a
  // disagreement logged, never acted on.
  notePodRoleDrift(
    userId,
    access.podRole,
    live?.podRole ?? null,
    "readPodUserAccess"
  );
  if (hasActivePodAccess(access)) return access;
  // What is no scope: whoever the live Pod Admin space or an archived space
  // names, and the seats that stay in an archived space or a project that is
  // not active. A name has no date, so any recorded removal ends it.
  const named = owned.some((s) => !!s.systemSlug !== !!s.archivedAt);
  const seats = [
    ...memberships.filter((m) => m.workspaceArchivedAt && !m.systemSlug),
    ...projectMemberships,
  ].filter((seat) => workspaceRoles.has(seat.role));
  if (!named && seats.length === 0) return access;
  const newestSeat = new Date(
    Math.max(0, ...seats.map((seat) => seat.since?.getTime() ?? 0))
  );
  const out = podMember?.removedAt
    ? podMember.removedAt >= newestSeat
    : await removedFromPodSince(userId, newestSeat, conn);
  return out ? access : { ...access, otherPlace: true };
}

/** The removal door exists since 5 May 2026: no removal is older. */
const REMOVALS_LOGGED_SINCE = new Date("2026-05-01T00:00:00Z");

/**
 * Was `userId` removed from the pod at `since` or later, by the fact the
 * removal door logs? A removal that left them a place is none: the fact says
 * so (a space it could not take them out of, an account kept for no reason of
 * its own, sessions it did not go on to end). Asked only for somebody whose
 * one place is no scope.
 */
async function removedFromPodSince(
  userId: string,
  since: Date,
  conn: Pick<typeof db, "select">
): Promise<boolean> {
  const facts = await readEvents(
    {
      types: ["workspaceMember.removeFromPod.completed"],
      since: since > REMOVALS_LOGGED_SINCE ? since : REMOVALS_LOGGED_SINCE,
    },
    (ev) =>
      conn
        .select({ id: ev.c.id })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.subjectType, "workspaceMember"),
            eq(ev.c.subjectId, userId),
            sql`NOT coalesce(${ev.c.data} -> 'sessionsEnded' = 'null'::jsonb, false)`,
            sql`NOT coalesce(${ev.c.data} ->> 'identity' = 'kept' AND ${ev.c.data} -> 'identityKeptBy' = '[]'::jsonb, false)`,
            sql`coalesce(${ev.c.data} -> 'errors', '[]'::jsonb) = '[]'::jsonb`
          )
        )
        .limit(1)
  );
  return facts.length > 0;
}

/** Is `userId`'s removal from the pod recorded ({@link removedFromPodSince})? */
export function removedFromPod(
  userId: string,
  conn: Pick<typeof db, "select"> = db
): Promise<boolean> {
  return removedFromPodSince(userId, REMOVALS_LOGGED_SINCE, conn);
}

/**
 * Does `access` hold any access on this Pod: a live space (a seat, or owned) or
 * project membership, a live `pod_members` row, or the Pod owner/admin role (who
 * may hold no ordinary space yet)?
 */
export function hasActivePodAccess(access: PodUserAccess): boolean {
  return (
    access.workspaceScopes.length > 0 ||
    access.projectScopes.length > 0 ||
    access.podMember ||
    access.podRole === "owner" ||
    access.podRole === "admin"
  );
}

/**
 * Does `access` hold a place on this Pod: active access, or a place that is no
 * scope (`otherPlace`)? For a person already here and whoever acts for them
 * ({@link principalHoldsPodAccess}), never for letting something new in.
 */
export function holdsPlaceOnPod(access: PodUserAccess): boolean {
  return hasActivePodAccess(access) || access.otherPlace === true;
}

/**
 * Whoever acts for a person (their key's holder, an agent, an app, a sync, an
 * automation) acts only while that person holds a place on this pod
 * ({@link holdsPlaceOnPod}). Asked when it acts, never remembered, so every way
 * of losing it counts and getting it back is enough. `principalId` is the person
 * or one of their agents; one that stands for no person (a system owner, an
 * agent nobody owns) is the pod's own and passes. An outside user of somebody's
 * integration is in through it ({@link integrationHoldsPodAccess}). A failed
 * read throws: nothing acts on a guess.
 */
export async function principalHoldsPodAccess(
  principalId: string,
  conn: Pick<typeof db, "select" | "selectDistinct"> = db
): Promise<boolean> {
  const person = await personOfOwner(conn, principalId);
  if (!person) return true;
  return (
    holdsPlaceOnPod(await readPodUserAccess(person, conn)) ||
    (await integrationHoldsPodAccess(person, conn))
  );
}

/**
 * An OUTSIDE user of somebody's integration (`api_key_external_users`) has an
 * account the pod made for them and need hold no seat: they are in as long as
 * the integration holds a live key ({@link liveKeyOfIntegration}) and the
 * person whose integration it is holds access. Somebody who linked their own
 * account (`linkMode: existing`) is not one, and neither is somebody removed
 * from the pod: their own access answers. Ask it of a person who holds none.
 */
export async function integrationHoldsPodAccess(
  personId: string,
  conn: Pick<typeof db, "select" | "selectDistinct"> = db
): Promise<boolean> {
  const mappings = await conn
    .select({ keyId: apiKeyExternalUsers.parentApiKeyId })
    .from(apiKeyExternalUsers)
    .where(
      and(
        eq(apiKeyExternalUsers.synapUserId, personId),
        sql`${apiKeyExternalUsers.metadata} ->> 'linkMode' IS DISTINCT FROM 'existing'`,
        sql`NOT EXISTS (SELECT 1 FROM pod_members pm WHERE pm.user_id = ${personId} AND pm.removed_at IS NOT NULL)`
      )
    );
  for (const { keyId } of mappings) {
    const key = await liveKeyOfIntegration(keyId, conn);
    if (!key) continue;
    const actsFor = await keyActsFor({ ...key, parentKeyId: null }, conn);
    if (actsFor === "everybody") return true;
    if (actsFor === "nobody") continue;
    const person = await personOfOwner(conn, actsFor.principalId);
    if (!person) return true;
    if (holdsPlaceOnPod(await readPodUserAccess(person, conn))) return true;
  }
  return false;
}

/**
 * A live key of the integration `keyId` is, or was, the key of; null when it
 * has none left. What is tied to the key (its outside users, its child keys)
 * keeps naming it once it is replaced, so its successors count: the keys it was
 * rotated into, and for an agent's key, the one it was given since, for the
 * same person and the same installation (the same bridge, put back on purpose:
 * whoever wants its people out removes them, or the agent). Another key of the
 * same PERSON is another thing, never this integration.
 */
async function liveKeyOfIntegration(
  keyId: string,
  conn: Pick<typeof db, "select">
): Promise<{ userId: string; linkedUserId: string | null } | null> {
  const [key] = await conn
    .select({
      userId: apiKeys.userId,
      linkedUserId: apiKeys.linkedUserId,
      keyType: apiKeys.keyType,
      instanceId: apiKeys.instanceId,
      holderType: users.userType,
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.userId))
    .where(eq(apiKeys.id, keyId))
    .limit(1);
  if (!key) return null;
  const rotatedInto = sql`${apiKeys.id} IN (WITH RECURSIVE successors AS (SELECT k.id FROM api_keys k WHERE k.id = ${keyId} UNION SELECT n.id FROM api_keys n JOIN successors s ON n.rotated_from_id = s.id) SELECT id FROM successors)`;
  const givenSince =
    key.holderType === "agent"
      ? and(
          eq(apiKeys.userId, key.userId),
          eq(apiKeys.keyType, key.keyType),
          isNull(apiKeys.parentKeyId),
          key.linkedUserId
            ? eq(apiKeys.linkedUserId, key.linkedUserId)
            : isNull(apiKeys.linkedUserId),
          // A key with no installation named replaces all of them.
          key.instanceId
            ? or(
                isNull(apiKeys.instanceId),
                eq(apiKeys.instanceId, key.instanceId)
              )
            : isNull(apiKeys.instanceId)
        )
      : undefined;
  const [live] = await conn
    .select({ userId: apiKeys.userId, linkedUserId: apiKeys.linkedUserId })
    .from(apiKeys)
    .where(and(liveKeyWhere(), or(rotatedInto, givenSince)))
    .limit(1);
  return live ?? null;
}

/**
 * Whom a key acts for:
 *  - `principalId`: ask {@link principalHoldsPodAccess} about them;
 *  - `everybody`: a pod-wide key, the pod's own;
 *  - `nobody`: a child key whose integration has no live key left.
 */
export type KeyActsFor = { principalId: string } | "everybody" | "nobody";

/**
 * Whom a key acts for: the person it is linked to, else its holder. A child key
 * acts for an OUTSIDE user of somebody's integration (`parent_key_id`), who
 * need hold no seat here: it lasts as long as the integration, so a live key of
 * it answers ({@link liveKeyOfIntegration}).
 *
 * A key an agent holds with no person linked is a pod-wide one (a bridge, the
 * Capture agent): who installed it answers for its rows, and it serves
 * everybody, so it does not end with them (`owner-person.ts`, ACTING-FOR). The
 * agent of one person is theirs all the same: their personal agent, or one
 * whose other keys are linked to them.
 */
export async function keyActsFor(
  key: {
    userId: string;
    linkedUserId: string | null;
    parentKeyId: string | null;
  },
  conn: Pick<typeof db, "select" | "selectDistinct"> = db
): Promise<KeyActsFor> {
  if (key.parentKeyId) {
    const parent = await liveKeyOfIntegration(key.parentKeyId, conn);
    return parent
      ? keyActsFor({ ...parent, parentKeyId: null }, conn)
      : "nobody";
  }
  if (key.linkedUserId) return { principalId: key.linkedUserId };
  const [holder] = await conn
    .select({ userType: users.userType, personal: users.isPersonalAgent })
    .from(users)
    .where(eq(users.id, key.userId))
    .limit(1);
  if (holder?.userType !== "agent" || holder.personal)
    return { principalId: key.userId };
  const linked = await conn
    .selectDistinct({ id: apiKeys.linkedUserId })
    .from(apiKeys)
    .where(and(eq(apiKeys.userId, key.userId), isNotNull(apiKeys.linkedUserId)))
    .limit(2);
  return linked.length === 1 ? { principalId: linked[0]!.id! } : "everybody";
}

/** Does whoever this key acts for ({@link keyActsFor}) hold access to the pod? */
export async function keyHoldsPodAccess(
  key: Parameters<typeof keyActsFor>[0],
  conn: Pick<typeof db, "select" | "selectDistinct"> = db
): Promise<boolean> {
  const actsFor = await keyActsFor(key, conn);
  if (typeof actsFor === "string") return actsFor === "everybody";
  return principalHoldsPodAccess(actsFor.principalId, conn);
}

/**
 * The pod's current owner as the Control Plane records one: their email and
 * the SAME projection `readPodUserAccess` gives every other door (the ownership
 * notice sent after "Change the owner" uses it too), so a pull and a push carry
 * one shape. `null` when the pod has no live human owner. A failed read throws.
 */
export async function readPodOwnerAccess(
  conn: Pick<typeof db, "select"> = db
): Promise<{ email: string; access: PodUserAccess } | null> {
  const ownerId = await podOwner(conn);
  if (!ownerId) return null;
  const [row] = await conn
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);
  if (!row?.email) return null;
  return { email: row.email, access: await readPodUserAccess(ownerId, conn) };
}
