"use client";

/**
 * Where Display's items live, as the current page reads it
 * (`display-where.ts` says the rule). Under a Suspense boundary
 * (`useSearchParams`). For a pod admin a project's spaces come from the
 * project's views census (`projectSpaceIds`), the read the sidebar's count
 * already makes (same input: one cached answer), so the lists the page
 * filters itself keep exactly the spaces the pod read. A member is refused
 * that census: theirs come from the project they may see (`projects.get`:
 * its home space and the spaces it uses).
 */
import type { SpaceNavScope } from "@synap-core/types/space-nav";
import { useMemo } from "react";
import { trpc } from "../../../../../lib/trpc";
import { useConsoleRole } from "../../../components/side-nav-role";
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
  const admin = useConsoleRole() === "admin";
  const census = trpc.views.adminList.useQuery(
    viewsCensusInput({ kind: "project", id: projectId, spaces: "loading" }),
    { enabled: admin && projectId !== "", staleTime: 60_000 }
  );
  const project = trpc.projects.get.useQuery(
    { id: projectId },
    { enabled: !admin && projectId !== "", staleTime: 60_000 }
  );
  const censusIds = census.data?.projectSpaceIds;
  const home = project.data?.project.workspaceId;
  const used = project.data?.usedWorkspaceIds;
  const spaceIds = useMemo(
    () =>
      admin
        ? censusIds
        : used && [...new Set([...(home ? [home] : []), ...used])],
    [admin, censusIds, home, used]
  );
  const failed = admin ? census.isError : project.isError;
  const refetch = admin ? census.refetch : project.refetch;
  const projectSpaces: ProjectSpaces = useMemo(
    () => (failed ? "failed" : spaceIds ? [...spaceIds] : "loading"),
    [failed, spaceIds]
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
