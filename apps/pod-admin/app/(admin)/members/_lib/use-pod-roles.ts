"use client";

/**
 * The pod roles on People: who owns the pod and who administers it, read
 * from the `pod-admin` system space's members (the pod's one rule:
 * `getPodAdminRole`), and whether the reader is the owner. The pod admins
 * section and the member drawer read the SAME queries (React Query shares
 * them), so a badge and an action can never disagree.
 */

import { useEffect, useMemo } from "react";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleRole } from "../../components/side-nav-role";

export type PodRole = "owner" | "admin" | "member";

export function usePodRoles() {
  // A pod admin's read: it stays off for anyone else (Lane M).
  const isAdmin = useConsoleRole() === "admin";
  const workspacesQuery = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
    enabled: isAdmin,
  });
  const podAdminWorkspaceId = useMemo(() => {
    if (!workspacesQuery.data) return undefined;
    for (const ws of workspacesQuery.data) {
      const settings = (ws.settings ?? {}) as Record<string, unknown>;
      if (settings.systemSlug === POD_ADMIN_SYSTEM_SLUG) return ws.id;
    }
    return undefined;
  }, [workspacesQuery.data]);
  const membersQuery = trpc.workspaces.listMembers.useQuery(
    { workspaceId: podAdminWorkspaceId ?? "" },
    { enabled: !!podAdminWorkspaceId, staleTime: 60_000 }
  );
  const ownerChangeQuery = trpc.workspaces.ownerChange.useQuery(undefined, {
    staleTime: 30_000,
    enabled: isAdmin,
  });

  const firstError =
    workspacesQuery.error ?? membersQuery.error ?? ownerChangeQuery.error;
  useEffect(() => {
    if (firstError) redirectToLoginIfUnauthorized(firstError);
  }, [firstError]);
  const isAuthRedirecting = firstError?.data?.code === "UNAUTHORIZED";

  /** Pod admins (owner first), people only. */
  const admins = useMemo(() => {
    if (!membersQuery.data) return [];
    return membersQuery.data
      .filter(
        (m) =>
          m.user?.userType === "human" &&
          (m.role === "owner" || m.role === "admin")
      )
      .map((m) => ({
        id: m.user.id,
        name: m.user.name,
        email: m.user.email,
        avatarUrl: m.user.avatarUrl,
        role: m.role as "owner" | "admin",
      }))
      .sort((a, b) => (a.role === b.role ? 0 : a.role === "owner" ? -1 : 1));
  }, [membersQuery.data]);

  const roleOf = useMemo(() => {
    const byId = new Map(admins.map((a) => [a.id, a.role]));
    return (userId: string): PodRole => byId.get(userId) ?? "member";
  }, [admins]);

  return {
    admins,
    roleOf,
    /** The reader owns the pod: the one who may change the owner and admins. */
    viewerIsOwner: ownerChangeQuery.data?.isOwner === true,
    pendingOwnerChange: ownerChangeQuery.data?.pending ?? null,
    isLoading:
      workspacesQuery.isLoading ||
      (!!podAdminWorkspaceId && membersQuery.isLoading) ||
      isAuthRedirecting,
    isError: workspacesQuery.isError || membersQuery.isError,
    /** Re-reads whichever of the two failed. */
    retry: () => {
      if (workspacesQuery.isError) void workspacesQuery.refetch();
      if (membersQuery.isError) void membersQuery.refetch();
    },
    ownerChangeError: ownerChangeQuery.isError,
  };
}
