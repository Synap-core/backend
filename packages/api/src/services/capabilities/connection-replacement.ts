/**
 * RECONNECT — which account a connect session is replacing (founder, 25 Dec
 * 2026, decision 8a6d777d: a person holds any number of accounts of a service;
 * a reconnect replaces only the account being reconnected).
 *
 * The broker's connect session cannot say what it replaces, so the pod does:
 * an entry on the replaced connection's registry row in `secret_audit_log`
 * (server-written, owner-scoped). The newest entry of a row decides: requested,
 * or cancelled by a later connect. The reconcile applies a request to the first
 * connection of that provider the request did not already know; detaching the
 * replaced row ends it. At most one request per person and provider.
 */

import { db, and, eq, inArray, isNull, asc } from "@synap/database";
import { secrets, secretAuditLog } from "@synap/database/schema";

/** How long after the request a new connection still counts as the reconnect. */
export const REPLACEMENT_WINDOW_MINUTES = 30;

const REQUESTED = "replace_requested";
const CANCELLED = "replace_cancelled";

export interface PendingReplacement {
  /** The broker connection being reconnected. */
  connectionId: string;
  provider: string;
  /** Every connection the person held when they asked: none is the new one. */
  knownConnectionIds: string[];
  requestedAt: string;
}

export async function readPendingReplacements(
  userId: string
): Promise<Array<PendingReplacement & { secretId: string }>> {
  const entries = await db
    .select({
      secretId: secretAuditLog.secretId,
      action: secretAuditLog.action,
      metadata: secretAuditLog.metadata,
    })
    .from(secretAuditLog)
    .innerJoin(secrets, eq(secretAuditLog.secretId, secrets.id))
    .where(
      and(
        eq(secrets.userId, userId),
        eq(secretAuditLog.userId, userId),
        isNull(secrets.deletedAt),
        inArray(secretAuditLog.action, [REQUESTED, CANCELLED])
      )
    )
    .orderBy(asc(secretAuditLog.createdAt));
  const latest = new Map(entries.map((e) => [e.secretId, e]));
  return [...latest.values()]
    .filter((e) => e.action === REQUESTED)
    .map((e) => ({
      ...(e.metadata as PendingReplacement),
      secretId: e.secretId,
    }));
}

/** Drop the person's pending requests: for one provider, or all of them. */
export async function cancelConnectionReplacements(
  userId: string,
  provider?: string
): Promise<void> {
  const pending = (await readPendingReplacements(userId)).filter(
    (p) => !provider || p.provider === provider
  );
  if (pending.length === 0) return;
  await db.insert(secretAuditLog).values(
    pending.map((p) => ({
      secretId: p.secretId,
      userId,
      action: CANCELLED,
      createdAt: new Date(),
    }))
  );
}

/**
 * Record that the person is reconnecting ONE of their connections. `live` is
 * their complete broker list. `false` — nothing recorded, so nothing will be
 * revoked: the connection is not theirs, or has no registry row.
 */
export async function requestConnectionReplacement(
  userId: string,
  connectionId: string,
  live: ReadonlyArray<{ connectionId: string; provider: string }>
): Promise<boolean> {
  const own = live.find((c) => c.connectionId === connectionId);
  if (!own) return false;
  const rows = await db
    .select({ id: secrets.id })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, userId),
        eq(secrets.accountHint, connectionId),
        isNull(secrets.deletedAt)
      )
    );
  if (rows.length === 0) return false;
  await cancelConnectionReplacements(userId, own.provider);
  const metadata: PendingReplacement = {
    connectionId,
    provider: own.provider,
    knownConnectionIds: live.map((c) => c.connectionId),
    requestedAt: new Date().toISOString(),
  };
  await db.insert(secretAuditLog).values(
    rows.map((r) => ({
      secretId: r.id,
      userId,
      action: REQUESTED,
      metadata,
      createdAt: new Date(),
    }))
  );
  return true;
}
