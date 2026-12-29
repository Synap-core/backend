/**
 * `workspaces.owner_id` follows the owner's SEAT.
 *
 * The named owner of a space reads it, writes in it and holds access to the
 * pod with no member row at all (`readableWorkspaceWhere`, `readPodUserAccess`).
 * So whoever loses the owner's seat must stop being named, or the name gives
 * back what the seat's removal took. Called by the member repository (every
 * removal and demotion) and by `removeFromPod` for the spaces that name the
 * person without seating them.
 */
import { and, asc, eq, ne } from "drizzle-orm";
import { workspaceMembers, workspaces } from "../schema/workspaces.js";

/** Anything that can run the queries — call it inside a transaction. */
type Executor = any;

/**
 * Hand every space that names `userId` its owner (or only `workspaceId`),
 * archived ones included (a restore must not bring them back), to another
 * member seated as owner there: the one who joined first. A space with no
 * other owner keeps the name. Returns the spaces handed over.
 */
export async function handOverNamedSpaces(
  tx: Executor,
  args: { userId: string; workspaceId?: string }
): Promise<string[]> {
  const named = (await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.ownerId, args.userId),
        args.workspaceId ? eq(workspaces.id, args.workspaceId) : undefined
      )
    )
    .for("update")) as Array<{ id: string }>;
  const handed: string[] = [];
  for (const { id } of named) {
    const [next] = (await tx
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, id),
          eq(workspaceMembers.role, "owner"),
          ne(workspaceMembers.userId, args.userId)
        )
      )
      .orderBy(asc(workspaceMembers.joinedAt), asc(workspaceMembers.userId))
      .limit(1)) as Array<{ userId: string }>;
    if (!next) continue;
    await tx
      .update(workspaces)
      .set({ ownerId: next.userId })
      .where(eq(workspaces.id, id));
    handed.push(id);
  }
  return handed;
}
