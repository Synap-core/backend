/**
 * Agent presence — "connected / last seen" (V1 gaps G3, G8).
 *
 * The signal already exists per KEY: every authenticated MCP and Hub call
 * stamps `api_keys.last_used_at` (`apiKeyService.recordKeyUse`, throttled to
 * one write per key per minute). The mint's own verification does NOT stamp it
 * (`external-registration.ts` introspects instead), so a key that was minted
 * and never used reads as never seen. This joins that onto the agent USER the
 * surfaces list: an agent's `lastSeenAt` is its most recent key use, and
 * `host` is the instance label of the key it was last seen on.
 *
 * `servedAt` is the narrower fact: the newest call on any of the agent's keys
 * that a process RUNNING it made (`api_keys.worker_served_at`, stamped from
 * the `X-Synap-Runner` header, `services/worker-served.ts`). A key use is not
 * that: an interactive conversation on the same identity takes no handed work.
 *
 * Callers pass ids they already floored (the list doors); this adds no rows.
 * A failed read throws — "never seen" and "could not tell" are different facts.
 */

import { apiKeys, db, and, eq, inArray, isNull } from "@synap/database";
import type { AgentReach } from "@synap-core/types/agents";

/**
 * A worker SERVES a pull agent while a process running it stamped one of its
 * keys within this window (`servedAt`, `api_keys.worker_served_at`): the
 * hand-off roster's `live` and `nobodyRuns`. `synap worker` polls every 30 s
 * and the stamp is written at most once a minute; its back-off on failed
 * reads caps at 10 minutes. Whether a run works a given SESSION now is
 * another fact, the runner ledger's (`runnerLiveSql`, @synap/database).
 */
export const PULL_LIVE_WINDOW_MS = 15 * 60_000;

/**
 * THE "nobody runs this agent" rule (plan v2 S2), read by the hand-off roster
 * and the session holder (`session-holder.ts`): a pull agent on a computer
 * whose newest runner stamp (`servedAt`) is older than
 * {@link PULL_LIVE_WINDOW_MS} is run by nobody. `null` = not measured (no
 * runner ever stamped) or not applicable (dispatch, pod, no computer):
 * `false` is never said of an agent nobody measured.
 */
export function nobodyRunsOf(p: {
  reach: AgentReach;
  onComputer: boolean;
  servedAt: string | null;
  now: Date;
}): boolean | null {
  if (p.reach !== "pull" || !p.onComputer || !p.servedAt) return null;
  return p.now.getTime() - Date.parse(p.servedAt) > PULL_LIVE_WINDOW_MS;
}

export interface AgentPresence {
  /** ISO — most recent authenticated call on any of the agent's keys; `null` = never. */
  lastSeenAt: string | null;
  /** Instance label (`api_keys.instance_id`) of the key last seen; `null` if none/unlabelled. */
  host: string | null;
  /**
   * The computer's HUMAN name on that same key (`api_keys.instance_label`,
   * 0325 — "devbox"); `null` when it was never seen or an older CLI sent none.
   */
  hostLabel: string | null;
  /**
   * ISO — the newest call a process RUNNING the agent made on any of its keys
   * (0385); `null` = no runner ever said so: not measured, never "not running".
   */
  servedAt: string | null;
  /** Live keys (active, not revoked, not expired) — 0 means the agent cannot connect. */
  activeKeys: number;
  /** Keys minted and still awaiting the person's approval (inactive, not revoked, not expired). */
  pendingKeys: number;
  /**
   * Keys that existed and can no longer authenticate (revoked or expired). The
   * evidence `resolveAgentMark` needs before it may say "Disconnected" — an
   * agent that never held a key is a different fact ("No key yet").
   */
  revokedKeys: number;
  /**
   * Ids of the keys awaiting approval (the `pendingKeys`). Read by
   * `agentUsers.list` to build the ONE approval door (`/approve-agents?keys=`).
   */
  pendingKeyIds: string[];
}

export const NEVER_SEEN: Readonly<AgentPresence> = {
  lastSeenAt: null,
  host: null,
  hostLabel: null,
  servedAt: null,
  activeKeys: 0,
  pendingKeys: 0,
  revokedKeys: 0,
  pendingKeyIds: [],
};

const neverSeen = (): AgentPresence => ({ ...NEVER_SEEN, pendingKeyIds: [] });

export async function loadAgentPresence(
  agentUserIds: readonly string[],
  now: Date = new Date()
): Promise<Map<string, AgentPresence>> {
  const out = new Map<string, AgentPresence>();
  const ids = [...new Set(agentUserIds)].filter(Boolean);
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      lastUsedAt: apiKeys.lastUsedAt,
      workerServedAt: apiKeys.workerServedAt,
      instanceId: apiKeys.instanceId,
      instanceLabel: apiKeys.instanceLabel,
      isActive: apiKeys.isActive,
      revokedAt: apiKeys.revokedAt,
      expiresAt: apiKeys.expiresAt,
    })
    .from(apiKeys)
    .where(
      and(inArray(apiKeys.userId, ids), eq(apiKeys.keyType, "hub_inbound"))
    );
  for (const r of rows) {
    const cur = out.get(r.userId) ?? neverSeen();
    if (r.lastUsedAt) {
      const at = r.lastUsedAt.toISOString();
      if (!cur.lastSeenAt || at > cur.lastSeenAt) {
        cur.lastSeenAt = at;
        cur.host = r.instanceId ?? null;
        cur.hostLabel = r.instanceLabel?.trim() || null;
      }
    }
    if (r.workerServedAt) {
      const at = r.workerServedAt.toISOString();
      if (!cur.servedAt || at > cur.servedAt) cur.servedAt = at;
    }
    // An expired key cannot authenticate: it is neither live nor approvable.
    const expired = r.expiresAt !== null && r.expiresAt <= now;
    if (!r.revokedAt && !expired) {
      if (r.isActive) cur.activeKeys += 1;
      else {
        cur.pendingKeys += 1;
        cur.pendingKeyIds.push(r.id);
      }
    } else {
      cur.revokedKeys += 1;
    }
    out.set(r.userId, cur);
  }
  return out;
}

/**
 * The agents (among `agentUserIds`) that `viewerId` OPERATES: at least one
 * unrevoked hub key of the agent acts on behalf of the viewer
 * (`api_keys.linked_user_id`). That link is what makes the agent's calls run
 * AS the viewer — so it is exactly the set whose orient can see the viewer's
 * sessions. Another person's agent is visible on a shared roster but never
 * reads your work. A failed read throws. Not `agentsActingFor`
 * (@synap/database): that one also counts revoked keys and app/computer PATs,
 * so a removal cannot be undone by re-minting; this one asks who may act NOW.
 */
export async function agentsOperatedBy(
  viewerId: string,
  agentUserIds: readonly string[]
): Promise<Set<string>> {
  const ids = [...new Set(agentUserIds)].filter(Boolean);
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ userId: apiKeys.userId })
    .from(apiKeys)
    .where(
      and(
        inArray(apiKeys.userId, ids),
        eq(apiKeys.keyType, "hub_inbound"),
        eq(apiKeys.linkedUserId, viewerId),
        isNull(apiKeys.revokedAt)
      )
    );
  return new Set(rows.map((r) => r.userId));
}

/** Spread presence onto rows that carry an agent user `id`. */
export async function withAgentPresence<T extends { id: string }>(
  rows: T[]
): Promise<Array<T & AgentPresence>> {
  const presence = await loadAgentPresence(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, ...(presence.get(r.id) ?? neverSeen()) }));
}
