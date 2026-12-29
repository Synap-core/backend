"use client";

/**
 * The reads every Permissions page shares: the roles (the built-in ones and
 * the pod's custom ones, `grantRoles.list`), who holds each and whether the
 * viewer may make and edit roles (`grantRoles.holders`: its `canManage`),
 * and people by pod role (`access.list`'s `role`). Each read keeps its own
 * state: a failed one is said where it is drawn, never folded into "no
 * one"; while `canManage` is unread, no editing door is drawn.
 */

import { useEffect, useMemo } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import type { GrantRole } from "@synap-core/types/grants";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import {
  holdersByRole,
  orderedRoles,
  podRoleViews,
} from "../../../_lib/access/roles";

type StoredRole = inferRouterOutputs<AppRouter>["grantRoles"]["list"][number];

function toGrantRole(r: StoredRole): GrantRole {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? "",
    grant: r.grant,
    stored: true,
    ...(r.uses ? { uses: r.uses } : {}),
  };
}

const TEAM_SYSTEM_ORDER = ["owner", "admin", "editor", "viewer", "member"];

/** The default rows first, in the order of a seat's rank; then custom by name. */
function byTeamOrder(
  a: { name: string; row: StoredRole },
  b: { name: string; row: StoredRole }
): number {
  const ia = a.row.systemKey ? TEAM_SYSTEM_ORDER.indexOf(a.row.systemKey) : -1;
  const ib = b.row.systemKey ? TEAM_SYSTEM_ORDER.indexOf(b.row.systemKey) : -1;
  if (ia >= 0 && ib >= 0) return ia - ib;
  if (ia >= 0) return -1;
  if (ib >= 0) return 1;
  return a.name.localeCompare(b.name);
}

export function useRolesData(
  opts: { people?: boolean; enabled?: boolean } = {}
) {
  const enabled = opts.enabled !== false;
  const stored = trpc.grantRoles.list.useQuery(undefined, {
    staleTime: 30_000,
    enabled,
  });
  const held = trpc.grantRoles.holders.useQuery(undefined, {
    staleTime: 30_000,
    enabled,
  });
  const members = trpc.access.list.useQuery(
    { kind: "member" },
    { staleTime: 60_000, enabled: enabled && opts.people !== false }
  );

  useEffect(() => {
    const err = stored.error ?? held.error ?? members.error;
    if (err) redirectToLoginIfUnauthorized(err);
  }, [stored.error, held.error, members.error]);

  // The custom KEY roles as `GrantRole`s (the wire adds dates and scope).
  // A role for people (team role, 0597) is another list: `team`.
  const custom: GrantRole[] = useMemo(
    () => (stored.data ?? []).filter((r) => !r.forPeople).map(toGrantRole),
    [stored.data]
  );
  // The roles for people: the five default rows (`systemKey`), then custom
  // ones. The wire row keeps what a team role adds (base, acts, systemKey).
  const team = useMemo(
    () =>
      (stored.data ?? [])
        .filter((r) => r.forPeople)
        .map((r) => ({ ...toGrantRole(r), row: r }))
        .sort(byTeamOrder),
    [stored.data]
  );
  // Where a custom role is seen (the pod, or only its maker) and who made it.
  const meta = useMemo(
    () =>
      new Map(
        (stored.data ?? []).map((r) => [
          r.id,
          { scope: r.scope, madeBy: r.createdBy?.name ?? null },
        ])
      ),
    [stored.data]
  );
  const roles = useMemo(() => orderedRoles(custom), [custom]);
  const holders = useMemo(
    () => holdersByRole(held.data?.roles ?? []),
    [held.data]
  );
  /** Only a pod admin signed in as themself makes and edits roles. */
  const canManage = held.data?.canManage === true;
  const people = useMemo(
    () => podRoleViews(members.data?.holders ?? []),
    [members.data]
  );

  return {
    stored,
    held,
    members,
    custom,
    team,
    roles,
    holders,
    canManage,
    meta,
    people,
  };
}
