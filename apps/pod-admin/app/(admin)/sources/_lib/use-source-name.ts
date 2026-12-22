"use client";

/**
 * The pod's registry row of a source connection (its tool, its space, what it
 * may reach), read from the pod's connection list (`allConnections`). A
 * source's NAME is not read here: every row of `connectors.syncStatus` and
 * `allConnections` carries `sourceName` (the service, never the broker:
 * Sources wave 9783abbc, defect 6).
 */

import { useCallback } from "react";
import { trpc } from "../../../../lib/trpc";
import { useConsoleRole } from "../../components/side-nav-role";

export interface SourceConnectionFacts {
  /** The broker's id: what a disconnect names. */
  connectionId: string;
  /** The caller owns it: its removal is theirs. */
  ownedByCaller: boolean;
  /** Its tool was removed. */
  orphan: boolean;
  /** Its ONE name. */
  sourceName: string;
  capabilityId: string | null;
  capabilityName: string | null;
  workspaceId: string | null;
  scopes?: string[] | null;
  scopesReadAt?: Date | string | null;
  createdAt: Date | string;
}

/** The pod's registry row of one connection, by its registry id. */
export function useConnectionFacts() {
  // `allConnections` is a pod admin's door: a member's page reads without it
  // (their own rows carry the name; no reach list is drawn).
  const isAdmin = useConsoleRole() === "admin";
  const all = trpc.connectors.allConnections.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
    enabled: isAdmin,
  });
  const factsOf = useCallback(
    (connectionId: string): SourceConnectionFacts | null =>
      // One broker connection registered under several tools is ONE row
      // listing each registry id (`registryConnectionIds`).
      (all.data ?? []).find(
        (r) =>
          r.registryConnectionId === connectionId ||
          r.registryConnectionIds.includes(connectionId)
      ) ?? null,
    [all.data]
  );
  return { query: all, factsOf };
}
