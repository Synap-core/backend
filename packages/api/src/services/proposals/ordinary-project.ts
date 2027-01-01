/**
 * Would approving this request put the records it creates in a project? Its
 * members would then read them, and the small card in an app does not say so:
 * such a request keeps the pod's page (`ordinary-approval.ts`,
 * `ordinary-import.ts`).
 *
 * The request's own project, else its session's. A session the pod only
 * guessed counts too: a batch is created under it, and the create door places
 * its records by it.
 */

import {
  type getDb,
  proposalProjectExplicitOnly,
  resolveProjectPlacement,
} from "@synap/database";

export async function joinsAProject(
  db: Awaited<ReturnType<typeof getDb>>,
  p: { projectId?: string | null; sessionId: string | null; data: unknown },
  userId: string
): Promise<boolean> {
  const placement = await resolveProjectPlacement(db, {
    userId,
    explicitProjectId: p.projectId ?? null,
    sessionId: p.sessionId,
    explicitOnly: proposalProjectExplicitOnly(p.data),
  });
  return placement.projectId !== null;
}
