/**
 * One row of the Sources page's "Connectors by space" grid, from a row of
 * `connectors.allConnections` (Sources wave 9783abbc, defects 6 and 8). Pure.
 *
 *  - its name is the pod's ONE name (`sourceName`): never "Unnamed connection";
 *  - an error says why, as ONE remedy;
 *  - it opens the caller's own Source page when it is one of their sources
 *    (a connection whose rows `connectors.syncStatus` lists, which are only
 *    theirs); any other row opens its detail;
 *  - a connection whose tool was removed (`orphan`) offers Remove to its
 *    owner, and nothing removes it on its own (founder default 8).
 */

import type { SourceRemedy } from "@synap-core/types/failures";

/** A row of `connectors.allConnections` (the fields the grid reads). */
export interface GridConnectionInput {
  registryConnectionId: string;
  /** Every registry row this ONE broker connection stands for. */
  registryConnectionIds: string[];
  sourceName: string;
  orphan: boolean;
  ownedByCaller: boolean;
  failure: { remedy: SourceRemedy } | null;
}

export interface GridConnectionView {
  name: string;
  /** Why it is in error; null when it is not. */
  remedy: SourceRemedy | null;
  /** The caller's Source page of it; null = open its detail instead. */
  sourceHref: string | null;
  /** Its owner may remove it (its tool is gone). */
  removable: boolean;
}

export function gridConnectionView(
  row: GridConnectionInput,
  /** The registry ids of the caller's own sources (`syncStatus` rows). */
  sourceIds: ReadonlySet<string>
): GridConnectionView {
  const own = row.ownedByCaller
    ? [row.registryConnectionId, ...row.registryConnectionIds].find((id) =>
        sourceIds.has(id)
      )
    : undefined;
  return {
    name: row.sourceName,
    remedy: row.failure?.remedy ?? null,
    sourceHref: own ? `/sources/${encodeURIComponent(own)}` : null,
    removable: row.orphan && row.ownedByCaller,
  };
}
