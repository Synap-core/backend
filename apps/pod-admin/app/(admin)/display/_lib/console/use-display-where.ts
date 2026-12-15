"use client";

/**
 * Where Display's items live, as the current page reads it
 * (`display-where.ts` says the rule). Under a Suspense boundary
 * (`useSearchParams`). A project's spaces come from the project's views
 * census (`projectSpaceIds`), the read the sidebar's count already makes
 * (same input: one cached answer), so the lists the page filters itself keep
 * exactly the spaces the pod read.
 */
import type { SpaceNavScope } from "@synap-core/types/space-nav";
import { useMemo } from "react";
import { trpc } from "../../../../../lib/trpc";
import {
  displayScopeOf,
  displayWhere,
  scopeWhere,
  viewsCensusInput,
  type DisplayWhere,
  type ProjectSpaces,
} from "./display-where";
import { useConsoleQuery } from "./use-console-query";

export interface DisplayWhereRead {
  /** The scope Display was opened in; null = the whole pod. */
  scope: SpaceNavScope | null;
  /** Where a list's items live: the scope, narrowed by the Space chip. */
  where: DisplayWhere;
  /** Where the scope alone puts them (the sidebar's counts). */
  scoped: DisplayWhere;
  /** The project's spaces, in a project scope. */
  projectSpaces: ProjectSpaces;
  /** Reads the project's spaces again (after a failed read). */
  retry: () => void;
}

export function useDisplayWhere(): DisplayWhereRead {
  const { query, space } = useConsoleQuery();
  const scope = useMemo(() => displayScopeOf(query), [query]);
  const projectId = scope?.kind === "project" ? scope.id : "";
  const census = trpc.views.adminList.useQuery(
    viewsCensusInput({ kind: "project", id: projectId, spaces: "loading" }),
    { enabled: projectId !== "", staleTime: 60_000 }
  );
  const spaceIds = census.data?.projectSpaceIds;
  const { refetch } = census;
  const projectSpaces: ProjectSpaces = useMemo(
    () => (project.isError ? "failed" : spaceIds ? [...spaceIds] : "loading"),
    [project.isError, spaceIds]
  );
  return useMemo(
    () => ({
      scope,
      where: displayWhere(scope, space, projectSpaces),
      scoped: scopeWhere(scope, projectSpaces),
      projectSpaces,
      retry: () => void refetch(),
    }),
    [scope, space, projectSpaces, refetch]
  );
}
