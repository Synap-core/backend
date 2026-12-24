"use client";

import { trpc } from "../../../lib/trpc";
import { projectsRead, type ProjectsRead } from "./model";

/** The projects homed in or used by a space (`projects.list`, filtered here). */
export function useSpaceProjects(spaceId: string): ProjectsRead {
  const query = trpc.projects.list.useQuery(
    { limit: 200 },
    { retry: false, staleTime: 60_000 }
  );
  return projectsRead(query, spaceId);
}
