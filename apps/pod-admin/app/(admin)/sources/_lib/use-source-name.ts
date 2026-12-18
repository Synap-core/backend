"use client";

/**
 * A source connection's name: the tool it connects (`capabilityName` of the
 * pod's connection list, the same read the Sources list's grid makes), else
 * the service its provider names (`resolveServiceName`). Never a broker key.
 */

import { useCallback } from "react";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { trpc } from "../../../../lib/trpc";

export interface SourceConnectionFacts {
  capabilityId: string | null;
  capabilityName: string | null;
  workspaceId: string | null;
  scopes?: string[] | null;
  scopesReadAt?: Date | string | null;
  createdAt: Date | string;
}

/** The pod's registry row of one connection, by its registry id. */
export function useConnectionFacts() {
  const all = trpc.connectors.allConnections.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const factsOf = useCallback(
    (connectionId: string): SourceConnectionFacts | null =>
      (all.data ?? []).find((r) => r.registryConnectionId === connectionId) ??
      null,
    [all.data]
  );
  return { query: all, factsOf };
}

export function useSourceName() {
  const { factsOf } = useConnectionFacts();
  return useCallback(
    (connectionId: string, provider: string) =>
      factsOf(connectionId)?.capabilityName ?? resolveServiceName(provider),
    [factsOf]
  );
}
