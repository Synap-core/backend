/**
 * Pure view-model helpers for `governance_rules` rows, as pod admin lists
 * them. The words are NOT here: they are `@synap-core/types/governance-rules`,
 * the one home the browser and the phone read too (this file used to be a
 * hand-kept copy of the browser's, and it drifted: a computers rule read
 * "Any agent"). What stays is pod admin's own: its row type, derived from the
 * router output, and the connection lookup built from its connectors read.
 */

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { humanizeToken } from "@synap-core/types/vocabulary";

export {
  humanizePrincipal,
  humanizeScope,
  humanizeTarget,
  provenanceLabel,
  ruleProvenance,
  verdictLabel,
  type HumanizeTargetOptions,
  type RuleProvenance,
} from "@synap-core/types/governance-rules";

/** One `governanceRules.list` row, as the router returns it (never a hand mirror). */
export type GovernanceRuleRow =
  inferRouterOutputs<AppRouter>["governanceRules"]["list"]["rules"][number];

/** One row of `trpc.connectors.allConnections` — only the fields this file reads. */
export interface AllConnectionsRow {
  registryConnectionId: string;
  capabilityName: string | null;
  providerId: string | null;
}

/**
 * THE name of a connection, for every page that names one: the tool it
 * connects (its capability). Its broker provider only when the tool's row is
 * gone; null when neither is known (a token or vault-key connection has no
 * broker provider, finding 7151b9ac: its row once rendered blank).
 */
export function connectionName(
  row: Pick<AllConnectionsRow, "capabilityName" | "providerId">
): string | null {
  if (row.capabilityName) return row.capabilityName;
  return row.providerId ? humanizeToken(row.providerId) : null;
}

/**
 * Build the `connectionLabel` lookup `humanizeTarget` needs, from
 * `connectors.allConnections`. Keyed by `registryConnectionId` — the id a
 * "connection" rule's `targetPattern` actually holds (the registry row id,
 * not the broker's own `connectionId`/accountHint on the same row).
 */
export function buildConnectionLabelLookup(
  rows: readonly AllConnectionsRow[]
): (connectionId: string) => string | undefined {
  const map = new Map<string, string>();
  for (const r of rows) {
    const name = connectionName(r);
    if (name) map.set(r.registryConnectionId, name);
  }
  return (connectionId: string) => map.get(connectionId);
}
