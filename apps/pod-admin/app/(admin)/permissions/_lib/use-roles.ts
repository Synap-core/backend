"use client";

/**
 * The reads every Permissions page shares: the roles (the built-in ones and
 * the custom ones, `grantRoles.list`), who holds each (the agents whose
 * limits equal it, `agentUsers.list`), and people's roles
 * (`workspaces.listPodMembers`). Each read keeps its own state: a failed one
 * is said where it is drawn, never folded into "no one".
 */

import { useEffect, useMemo } from "react";
import type { GrantRole } from "@synap-core/types/grants";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import {
  agentsByRole,
  memberRoleViews,
  orderedRoles,
} from "../../../_lib/access/roles";

export function useRolesData(opts: { people?: boolean } = {}) {
  const stored = trpc.grantRoles.list.useQuery(undefined, {
    staleTime: 30_000,
  });
  const agents = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000 }
  );
  const members = trpc.workspaces.listPodMembers.useQuery(undefined, {
    staleTime: 60_000,
    enabled: opts.people !== false,
  });

  useEffect(() => {
    const err = stored.error ?? agents.error ?? members.error;
    if (err) redirectToLoginIfUnauthorized(err);
  }, [stored.error, agents.error, members.error]);

  // The custom roles as `GrantRole`s (the wire adds dates and scope).
  const custom: GrantRole[] = useMemo(
    () =>
      (stored.data ?? []).map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description ?? "",
        grant: r.grant,
        stored: true,
        ...(r.uses ? { uses: r.uses } : {}),
      })),
    [stored.data]
  );
  const roles = useMemo(() => orderedRoles(custom), [custom]);
  const holders = useMemo(
    () => agentsByRole(agents.data ?? [], roles),
    [agents.data, roles]
  );
  const people = useMemo(
    () => memberRoleViews(members.data ?? []),
    [members.data]
  );

  return { stored, agents, members, custom, roles, holders, people };
}
