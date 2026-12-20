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
  /** The ONE name of the connection, computed by the pod (`sourceDisplayName`). */
  sourceName: string;
}

/**
 * THE name of a connection, for every page that names one: the service the
 * person knows ("Google", never "Nango — Google Workspace"), as the pod names
 * it (`sourceName`, Sources wave 9783abbc, defect 6). Never empty: a
 * connection whose tool was removed is named from its own credential (finding
 * 7151b9ac: such a row once rendered blank, then "Unnamed connection").
 */
export function connectionName(
  row: Pick<AllConnectionsRow, "sourceName">
): string {
  return row.sourceName;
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
  for (const r of rows) map.set(r.registryConnectionId, connectionName(r));
  return (connectionId: string) => map.get(connectionId);
}
