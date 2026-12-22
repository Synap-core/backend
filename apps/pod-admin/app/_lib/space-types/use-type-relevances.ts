"use client";

/**
 * How each type matters to one space: `profiles.list` asked IN that space
 * (`relevance: true`). `spaceId` null = not inside a space, nothing is read.
 *
 * The space travels as the request's header, which tRPC leaves out of a
 * query's key: two spaces would share one cached answer. So the key is
 * written here, with the space in it.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { trpc } from "../../../lib/trpc";
import { typeRelevances, type TypeRelevances } from "./model";

export function useTypeRelevances(spaceId: string | null): {
  /** null = no space, still loading, or the read failed. */
  relevances: TypeRelevances | null;
  isLoading: boolean;
  isError: boolean;
  retry: () => void;
} {
  const utils = trpc.useUtils();
  const read = useQuery({
    queryKey: ["space-type-relevances", spaceId],
    queryFn: () =>
      utils.client.profiles.list.query(
        { relevance: true },
        { context: { workspaceId: spaceId } }
      ),
    enabled: spaceId !== null,
    staleTime: 60_000,
  });
  const relevances = useMemo(
    () => (read.data ? typeRelevances(read.data.profiles) : null),
    [read.data]
  );
  return {
    relevances,
    isLoading: read.isLoading,
    isError: read.isError,
    retry: () => void read.refetch(),
  };
}
