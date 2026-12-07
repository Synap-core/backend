/**
 * What a connection may reach: store the OAuth scopes its provider granted on
 * the connection's registry row (`secrets.granted_scopes`, 0485).
 *
 * The ONE writer of those columns. It reads the connection BY ID from the
 * broker (the only read that carries scopes) and:
 *   - a failed read, an absent connection, or a broker that did not say
 *     (`grantedScopes` undefined: a control plane that does not project them
 *     yet) writes NOTHING: the previous value stays;
 *   - an answer writes the list, or NULL when the provider reported none, with
 *     the time of the read. Never `[]`.
 *
 * Called when a connection is first mirrored (`syncNangoConnectionsToRegistry`),
 * when the control plane pokes `/sync-trigger` for a (re)connection, and, on a
 * self-hosted pod (no webhook reaches it), from the post-OAuth
 * `connectors.connections` read (`refreshUnreadConnectionScopes`).
 */

import { db, and, eq, isNull, isNotNull, lt, or } from "@synap/database";
import { secrets } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { resolveBroker } from "../../connectors/index.js";
import type { ConnectionBroker } from "../../connectors/ConnectionBroker.js";
import { resolveCapabilityNangoProviderKeys } from "./capability-provider-resolution.js";
import { isSourceAccountHint } from "./source-account-hint.js";

const logger = createLogger({ module: "connection-scopes" });

export type ScopeRefreshOutcome =
  | { status: "stored"; scopes: string[] | null }
  /** The broker answered without scopes: nothing written. */
  | { status: "not_said" }
  /** The broker has no such connection for this user: nothing written. */
  | { status: "absent" }
  /** The read failed: nothing written, the previous value stays. */
  | { status: "failed"; reason: string };

export async function refreshConnectionScopes(params: {
  broker: ConnectionBroker;
  /** The registry row (`secrets.id`). */
  registryConnectionId: string;
  userId: string;
  providerConfigKey: string;
  /** The broker's connection id (`secrets.account_hint`). */
  brokerConnectionId: string;
}): Promise<ScopeRefreshOutcome> {
  let read: Awaited<ReturnType<ConnectionBroker["getConnectionResult"]>>;
  try {
    read = await params.broker.getConnectionResult(
      params.userId,
      params.providerConfigKey,
      params.brokerConnectionId
    );
  } catch (err) {
    read = {
      ok: false,
      reason: "unreachable",
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!read.ok) {
    logger.warn(
      {
        registryConnectionId: params.registryConnectionId,
        reason: read.reason,
      },
      "Could not read a connection's granted scopes; the stored value stays"
    );
    return { status: "failed", reason: read.reason };
  }
  if (!read.connection) return { status: "absent" };
  const scopes = read.connection.grantedScopes;
  if (scopes === undefined) return { status: "not_said" };
  const stored = scopes && scopes.length > 0 ? scopes : null;
  await db
    .update(secrets)
    .set({
      grantedScopes: stored,
      scopesSource: stored ? "granted" : null,
      scopesReadAt: new Date(),
    })
    .where(
      and(
        eq(secrets.id, params.registryConnectionId),
        eq(secrets.userId, params.userId),
        isNull(secrets.deletedAt)
      )
    );
  return { status: "stored", scopes: stored };
}

/**
 * The control plane's `/sync-trigger` poke for a (re)connection: the same read
 * through this pod's broker. Never throws.
 */
export async function refreshPokedConnectionScopes(
  params: Omit<Parameters<typeof refreshConnectionScopes>[0], "broker">
): Promise<ScopeRefreshOutcome> {
  try {
    const resolved = await resolveBroker("nango");
    if (!resolved.ok) return { status: "failed", reason: resolved.reason };
    return await refreshConnectionScopes({
      ...params,
      broker: resolved.broker,
    });
  } catch (err) {
    logger.warn(
      { err, registryConnectionId: params.registryConnectionId },
      "Could not refresh a poked connection's granted scopes"
    );
    return { status: "failed", reason: "threw" };
  }
}

/** How long a self-hosted pod trusts a scope read before re-reading it. */
export const SCOPES_REREAD_AFTER_MS = 24 * 60 * 60 * 1000;
/** At most this many by-id reads per `connectors.connections` call. */
export const SCOPES_REREAD_BATCH = 10;

/**
 * Self-hosted pods: no control-plane webhook says "this connection was just
 * (re)authorised", so the client's post-OAuth refetch re-reads the scopes of
 * the user's connections whose scopes were never read, or were read more than
 * a day ago (a re-authorisation keeps its connection id, so nothing else marks
 * it). Bounded per call; each read is independent and best-effort.
 */
export async function refreshUnreadConnectionScopes(
  broker: ConnectionBroker,
  userId: string,
  now: Date = new Date()
): Promise<ScopeRefreshOutcome[]> {
  const rows = await db
    .select({
      id: secrets.id,
      capabilityId: secrets.capabilityId,
      accountHint: secrets.accountHint,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, userId),
        isNotNull(secrets.capabilityId),
        isNotNull(secrets.accountHint),
        isNull(secrets.deletedAt),
        or(
          isNull(secrets.scopesReadAt),
          lt(
            secrets.scopesReadAt,
            new Date(now.getTime() - SCOPES_REREAD_AFTER_MS)
          )
        )
      )
    );
  // A source row (`storybook:…`) holds no broker connection.
  const candidates = rows.filter((r) => !isSourceAccountHint(r.accountHint));
  if (candidates.length === 0) return [];
  const providerByCapability = new Map<string, string | null>();
  for (const capabilityId of new Set(candidates.map((r) => r.capabilityId!))) {
    const keys = await resolveCapabilityNangoProviderKeys(capabilityId);
    providerByCapability.set(capabilityId, keys[0] ?? null);
  }
  // A capability with no broker provider (a vault key) has nothing to read.
  const reads = candidates
    .flatMap((r) => {
      const providerConfigKey = providerByCapability.get(r.capabilityId!);
      return providerConfigKey ? [{ row: r, providerConfigKey }] : [];
    })
    .slice(0, SCOPES_REREAD_BATCH);
  return Promise.all(
    reads.map(({ row, providerConfigKey }) =>
      refreshConnectionScopes({
        broker,
        registryConnectionId: row.id,
        userId,
        providerConfigKey,
        brokerConnectionId: row.accountHint!,
      })
    )
  );
}
