"use client";

/**
 * The pod roles on People: each person's pod role (Owner / Admin / Member),
 * and whether the reader is the owner. The role is the pod's own read
 * (`access.list`'s `role`, from the one pod-role reader); the console never
 * derives it from a space's members. The People list and a person's page read
 * the SAME queries (React Query shares them), so a chip and an action can
 * never disagree.
 */

import { useEffect, useMemo } from "react";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleRole } from "../../components/side-nav-role";
import type { PodRole } from "../../../_lib/access/roles";

export function usePodRoles() {
  // A pod admin's read: it stays off for anyone else (Lane M).
  const isAdmin = useConsoleRole() === "admin";
  const peopleQuery = trpc.access.list.useQuery(
    { kind: "member" },
    { staleTime: 60_000, enabled: isAdmin }
  );
  const ownerChangeQuery = trpc.workspaces.ownerChange.useQuery(undefined, {
    staleTime: 30_000,
    enabled: isAdmin,
  });

  const firstError = peopleQuery.error ?? ownerChangeQuery.error;
  useEffect(() => {
    if (firstError) redirectToLoginIfUnauthorized(firstError);
  }, [firstError]);

  /** Null while the roles are unread: a role is never guessed. */
  const roleOf = useMemo(() => {
    const byId = new Map<string, PodRole>();
    for (const h of peopleQuery.data?.holders ?? []) {
      if (h.role?.source === "pod") byId.set(h.id, h.role.role as PodRole);
    }
    return (userId: string): PodRole | null => byId.get(userId) ?? null;
  }, [peopleQuery.data]);

  /** The name the same read gives a person, when no shared space names them. */
  const nameOf = (userId: string): string | null =>
    peopleQuery.data?.holders.find((h) => h.id === userId)?.name ?? null;

  return {
    roleOf,
    nameOf,
    /** The roles have been read. */
    ready: Boolean(peopleQuery.data),
    /** The reader owns the pod: the one who may change the owner and admins. */
    viewerIsOwner: ownerChangeQuery.data?.isOwner === true,
    pendingOwnerChange: ownerChangeQuery.data?.pending ?? null,
    isError: peopleQuery.isError,
    retry: () => void peopleQuery.refetch(),
  };
}
