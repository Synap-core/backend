"use client";

/**
 * The types a member can see records of in the chosen space, fullest first,
 * with the list's own totals (`entities.countByKind`). A failed read is an
 * error, never "no types".
 */
import { trpc } from "../../../../lib/trpc";
import { workspaceOf, type MemberKind } from "./member-entities-model";

export interface MemberKindsRead {
  kinds: MemberKind[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

export function useMemberKinds(space: string | null): MemberKindsRead {
  const read = trpc.entities.countByKind.useQuery(
    { workspaceId: workspaceOf(space) },
    { staleTime: 60_000 }
  );
  return {
    kinds: (read.data?.kinds ?? []).map((k) => ({
      slug: k.profileSlug,
      count: k.count,
    })),
    isLoading: !read.isError && !read.data,
    isError: read.isError,
    refetch: () => void read.refetch(),
  };
}
