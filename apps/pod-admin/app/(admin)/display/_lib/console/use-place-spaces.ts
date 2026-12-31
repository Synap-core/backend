"use client";

/**
 * The spaces the Space chip and the lists name: every space of the pod for a
 * pod admin (`workspaces.adminListAll`), the person's own for a member
 * (`workspaces.list`), who is refused the pod-wide read.
 */
import { trpc } from "../../../../../lib/trpc";
import { useConsoleRole } from "../../../components/side-nav-role";

export function usePlaceSpaces({
  enabled = true,
}: { enabled?: boolean } = {}): {
  data: ReadonlyArray<{ id: string; name: string }> | undefined;
  isError: boolean;
} {
  const admin = useConsoleRole() === "admin";
  const all = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
    enabled: enabled && admin,
  });
  const mine = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    enabled: enabled && !admin,
  });
  return admin ? all : mine;
}
