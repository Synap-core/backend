/**
 * The spaces a PROJECT lens reads, for the caller of a list door (pod admin ›
 * Display opened inside a project, `?scope=project:<id>`).
 *
 * ONE rule, the one Data and Engine already read a project with
 * (`callerProjectSpaces`, decision 573c6a88): the project's home space and
 * the spaces it uses, each the caller may read (membership, a key's binding
 * and grant). A list narrowed to a project lists what lives in those spaces.
 * A project the caller cannot see has no spaces: the list matches nothing,
 * it never falls back to the whole pod.
 *
 * Loaded lazily: the frame read module is large and only a project lens
 * needs it.
 */
export async function projectLensSpaceIds(
  ctx: {
    userId: string;
    agentUserId?: string | null;
    keyWorkspaceId?: string | null;
  },
  projectId: string
): Promise<string[]> {
  const { callerPrincipal, callerProjectSpaces } =
    await import("../services/surfaces/frame-read.js");
  const spaces = await callerProjectSpaces(
    callerPrincipal({
      userId: ctx.userId,
      agentUserId: ctx.agentUserId ?? null,
      keyWorkspaceId: ctx.keyWorkspaceId ?? null,
    }),
    projectId
  );
  return spaces?.ids ?? [];
}
