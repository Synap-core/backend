"use client";

/**
 * Which agents are a person's own Synap AI, so a holder or an exception row
 * draws it as the AI tile (`AgentMark` `ai`), as the Agents list does from
 * the same flag (`isPersonalAgent`). One read, shared through the query
 * cache with the pages that list agents (`includeComputers: false`). While
 * it is unread or failed, no agent is drawn as the AI tile: the other marks
 * still read, so nothing is claimed.
 */

import { useMemo } from "react";
import { trpc } from "../../../lib/trpc";

export function usePersonalAgentIds(): ReadonlySet<string> {
  const list = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000 }
  );
  return useMemo(
    () =>
      new Set(
        (list.data ?? []).flatMap((a) => (a.isPersonalAgent ? [a.id] : []))
      ),
    [list.data]
  );
}
