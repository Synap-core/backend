/**
 * ACCESS REQUESTS — the two pod-level asks that are not proposals, read for
 * the needs-you union (`signals.ts` › `readAttention`):
 *
 *   - a pending TRUSTED ISSUER (`trusted_issuers.status = 'pending'`): an
 *     outside service asked to have its identity tokens accepted, registered by
 *     `setup.ts` the first time it called;
 *   - a pending APPLICATION CONNECTION REQUEST: an app asking that its browser
 *     origin may call this pod, waiting on an owner (effective status
 *     `pending` — `awaiting_local_auth` is still the requester's move, and a
 *     request past its handoff lease is `expired`; the same rule as
 *     `effectiveApplicationConnectionRequestStatus`).
 *
 *   - a pending KEY REQUEST (`key_requests.status = 'pending'`, live): one of
 *     the person's own computers asking them for a key (`key-requests.ts`).
 *     It is the PERSON's to decide, so it is read for its person, admin or
 *     not (decision 68d37853, answer 25: requests wait 24 h, in needs-you).
 *
 * The first two are decided by a POD ADMIN only (`trustedIssuers.*` and
 * `applicationConnections.approveRequest` are `podAdminProcedure`), so they
 * are read for a pod admin only. Anyone else gets an EMPTY answer — the asks
 * are not theirs to see, which is a fact about the viewer, never a failed
 * read. A failed admin check or table read throws, and the caller names the
 * half unreadable (`settle`).
 *
 * The table is the ask; the `system.issuer_pending_approval` notification is
 * bell news only (registry `needsYou: "informational"`), actioned on the
 * decision (`TrustedIssuerService`), so needs-you never counts an issuer twice.
 */

import {
  and,
  asc,
  db,
  eq,
  gt,
  inArray,
  federatedApplicationConnectionRequests,
  trustedIssuers,
  users,
} from "@synap/database";
import { keyRequests } from "@synap/database/schema";
import { readAgentLimitFold } from "@synap/database/agent-governance";
import { isPodAdmin } from "../../utils/workspace-role.js";
import type {
  HeldAgentSignalInput,
  PendingAppRequestSignalInput,
  PendingIssuerSignalInput,
  PendingKeyRequestSignalInput,
} from "./needs-you-union.js";

/** How many rows one half pulls before its number is a floor. */
export const ACCESS_REQUEST_SCAN_LIMIT = 100;

export interface AccessRequestHalf<T> {
  rows: T[];
  /** The scan hit its cap, so the count is a floor. */
  truncated: boolean;
}

/**
 * The viewer's pod-admin check, run at most ONCE per read and shared by both
 * halves (a pod admin decides both), and only when a half actually reads.
 */
export function podAdminCheck(userId: string): () => Promise<boolean> {
  let admin: Promise<boolean> | undefined;
  return () => (admin ??= isPodAdmin(userId));
}

/** Pending issuers, oldest first (the one waiting longest is the most overdue). */
export async function listPendingIssuers(args: {
  isAdmin: () => Promise<boolean>;
}): Promise<AccessRequestHalf<PendingIssuerSignalInput>> {
  if (!(await args.isAdmin())) return { rows: [], truncated: false };
  const rows = await db
    .select({
      id: trustedIssuers.id,
      displayName: trustedIssuers.displayName,
      issuerUrl: trustedIssuers.issuerUrl,
      createdAt: trustedIssuers.createdAt,
    })
    .from(trustedIssuers)
    .where(
      and(
        eq(trustedIssuers.status, "pending"),
        // A built-in issuer is seeded approved; one could only read pending
        // through a hand edit, and the console offers it no decision.
        eq(trustedIssuers.isBuiltIn, false)
      )
    )
    .orderBy(asc(trustedIssuers.createdAt))
    .limit(ACCESS_REQUEST_SCAN_LIMIT + 1);
  return {
    rows: rows.slice(0, ACCESS_REQUEST_SCAN_LIMIT),
    truncated: rows.length > ACCESS_REQUEST_SCAN_LIMIT,
  };
}

/** App connection requests waiting on an owner, oldest first. */
export async function listPendingAppRequests(args: {
  isAdmin: () => Promise<boolean>;
  now?: Date;
}): Promise<AccessRequestHalf<PendingAppRequestSignalInput>> {
  if (!(await args.isAdmin())) return { rows: [], truncated: false };
  const t = federatedApplicationConnectionRequests;
  const rows = await db
    .select({
      id: t.id,
      displayName: t.displayName,
      requestedOrigin: t.requestedOrigin,
      createdAt: t.createdAt,
      expiresAt: t.expiresAt,
    })
    .from(t)
    // Effective `pending`: the stored status AND a live handoff lease. Past
    // the lease the request reads `expired` everywhere, so it is no ask.
    .where(
      and(eq(t.status, "pending"), gt(t.expiresAt, args.now ?? new Date()))
    )
    .orderBy(asc(t.createdAt))
    .limit(ACCESS_REQUEST_SCAN_LIMIT + 1);
  return {
    rows: rows.slice(0, ACCESS_REQUEST_SCAN_LIMIT),
    truncated: rows.length > ACCESS_REQUEST_SCAN_LIMIT,
  };
}

/**
 * The person's own key requests still waiting on them, oldest first. Not
 * admin-gated: a key request is decided by its person (`apiKeys.
 * decideKeyRequest` checks `person_user_id`), so it is read for them alone.
 */
export async function listPendingKeyRequests(args: {
  personUserId: string;
  now?: Date;
}): Promise<AccessRequestHalf<PendingKeyRequestSignalInput>> {
  const rows = await db
    .select({
      id: keyRequests.id,
      requestedName: keyRequests.requestedName,
      requesterName: users.name,
      createdAt: keyRequests.createdAt,
      expiresAt: keyRequests.expiresAt,
    })
    .from(keyRequests)
    .leftJoin(users, eq(users.id, keyRequests.requesterUserId))
    .where(
      and(
        eq(keyRequests.personUserId, args.personUserId),
        eq(keyRequests.status, "pending"),
        gt(keyRequests.expiresAt, args.now ?? new Date())
      )
    )
    .orderBy(asc(keyRequests.createdAt))
    .limit(ACCESS_REQUEST_SCAN_LIMIT + 1);
  return {
    rows: rows.slice(0, ACCESS_REQUEST_SCAN_LIMIT),
    truncated: rows.length > ACCESS_REQUEST_SCAN_LIMIT,
  };
}

/**
 * The AIs the one-limit fold held on their old limit (founder decision 5:
 * their key reaches more than that limit allowed, so neither was widened),
 * for the viewer to review: their own AIs, every one for a pod admin. Read
 * from the fold's stamp each time, so a row leaves the moment a person sets
 * that AI's access (`access.change`, which releases the hold).
 */
export async function listHeldAgents(args: {
  viewerId: string;
  isAdmin: () => Promise<boolean>;
}): Promise<AccessRequestHalf<HeldAgentSignalInput>> {
  const mark = await readAgentLimitFold(db);
  if (!mark || mark.heldByCapabilities.length === 0)
    return { rows: [], truncated: false };
  const agents = await db
    .select({
      id: users.id,
      name: users.name,
      createdByUserId: users.createdByUserId,
    })
    .from(users)
    .where(
      and(
        inArray(users.id, [...mark.heldByCapabilities]),
        eq(users.userType, "agent")
      )
    );
  const admin = agents.some((a) => a.createdByUserId !== args.viewerId)
    ? await args.isAdmin()
    : false;
  const rows = agents
    .filter((a) => admin || a.createdByUserId === args.viewerId)
    .map((a) => ({
      agentUserId: a.id,
      name: a.name ?? "",
      heldSince: new Date(mark.foldedAt),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    rows: rows.slice(0, ACCESS_REQUEST_SCAN_LIMIT),
    truncated: rows.length > ACCESS_REQUEST_SCAN_LIMIT,
  };
}
