"use client";

/**
 * The kinds a member can see records of. Both reads are floored on the
 * caller (`graph.getSystemMapOverview` with every space they read,
 * `profiles.list`); a failed one is an error, never "no kinds".
 */
import { trpc } from "../../../../lib/trpc";
import { memberKinds, type MemberKind } from "./member-entities-model";

export interface MemberKindsRead {
  kinds: MemberKind[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

export function useMemberKinds(): MemberKindsRead {
  const profiles = trpc.profiles.list.useQuery(
    { creatableOnly: true },
    { staleTime: 60_000 }
  );
  const overview = trpc.graph.getSystemMapOverview.useQuery(
    { allData: true },
    { staleTime: 60_000 }
  );
  const isError = profiles.isError || overview.isError;
  return {
    kinds:
      profiles.data && overview.data
        ? memberKinds(profiles.data.profiles, overview.data.kindClusters)
        : [],
    isLoading: !isError && (!profiles.data || !overview.data),
    isError,
    refetch: () => {
      void profiles.refetch();
      void overview.refetch();
    },
  };
}
