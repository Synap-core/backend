/**
 * A computer's WAKER (plan v2 slice 4; finding 252fef7b): what can start the
 * agents on a computer when work is handed to them, read by THE wake rule
 * (`deriveAgentWake`, rules 9-13) through the hand-off roster.
 *
 * Three facts, each owned elsewhere, never a second mechanism:
 *   - `online`      the WAKE LEASE: a process on the computer's OWN key polled
 *                   as its waker (`X-Synap-Runner: synap-waker/<v>`, the same
 *                   per-key stamp a worker leaves, `worker-served.ts`) within
 *                   {@link WAKE_LEASE_MS}. The waker polls every 30 s, so a
 *                   lease is renewed four times before it lapses; the 15-min
 *                   pull window stays the agents' own;
 *   - `version`     the CLI version that poll said (the same stamp); a
 *                   version below the pod's minimum (`cliMinimumVersion`) is
 *                   `outdated` (plan d8d386c6 §2). An unknown one is not:
 *                   the poll's door lets a runner that says no version work
 *                   (`cliOutdatedRefusal`), so the rule never calls it out
 *                   of date either (`cliVersionBelow`);
 *   - `wakesAgents` the computer's "Wakes agents" switch, the person's act
 *                   (`machines.setWakesAgents`, `agentMetadata.wakesAgents`).
 * `null` = no waker ever stamped this computer: nothing on it can start agents.
 */

import { cliVersionBelow } from "@synap-core/types/agents";
import { apiKeys, db, inArray } from "@synap/database";
import type { AgentMetadata } from "@synap/database/schema";
import type { ComputerWaker } from "./agent-dispatch/agent-wake.js";
import { cliMinimumVersion } from "./cli-minimum.js";

/** How long a waker's last poll keeps its computer `online`. */
export const WAKE_LEASE_MS = 2 * 60_000;

/** A computer's newest waker stamp: when it polled, and the version it said. */
export interface WakerStamp {
  at: Date;
  version: string | null;
}

/** The waker of one computer, from its facts. Pure. */
export function computerWakerOf(
  p: { stamp: WakerStamp | null; wakesAgents: boolean },
  now: Date,
  minimum: string = cliMinimumVersion()
): ComputerWaker | null {
  if (!p.stamp) return null;
  return {
    online: now.getTime() - p.stamp.at.getTime() <= WAKE_LEASE_MS,
    wakesAgents: p.wakesAgents,
    version: p.stamp.version,
    outdated: cliVersionBelow(p.stamp.version, minimum),
  };
}

/**
 * The newest waker stamp over each computer's own keys, whatever their type
 * (the device-flow key is a `user_pat`, `machine-connect.ts`): the same keys
 * the Computers roster reads (`machine-roster.ts`), so pod admin and the
 * hand-off roster never disagree. `worker_served_at` on a COMPUTER's key is
 * only ever its waker's (a worker runs on an agent's key). One read for every
 * computer of a roster. A failed read throws.
 */
export async function loadWakerStamps(
  machineUserIds: readonly string[]
): Promise<Map<string, WakerStamp>> {
  const ids = [...new Set(machineUserIds)].filter(Boolean);
  const out = new Map<string, WakerStamp>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      userId: apiKeys.userId,
      servedAt: apiKeys.workerServedAt,
      version: apiKeys.workerServedVersion,
    })
    .from(apiKeys)
    .where(inArray(apiKeys.userId, ids));
  for (const r of rows) {
    if (!r.servedAt) continue;
    const cur = out.get(r.userId);
    if (!cur || r.servedAt > cur.at)
      out.set(r.userId, { at: r.servedAt, version: r.version ?? null });
  }
  return out;
}

/** The "Wakes agents" switch, read off the computer's metadata. */
export function wakesAgentsOf(meta: unknown): boolean {
  return (meta as AgentMetadata | null)?.wakesAgents === true;
}
