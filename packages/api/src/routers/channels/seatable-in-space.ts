/**
 * Who may be seated in a new collaboration room of a space: a person who
 * belongs to it, an agent whose person does, and an agent with no person.
 */
import { TRPCError } from "@trpc/server";
import {
  actsForNobody,
  and,
  db,
  eq,
  getWorkspaceMembership,
  inArray,
  isNull,
  personOwnsSpace,
} from "@synap/database";
import { ChannelMemberKind, users } from "@synap/database/schema";

/**
 * The seat kind of each of `ids`. Refuses, naming them, the ones that may not
 * be seated; an unknown id reads as one that is not in the space.
 */
export async function seatableInSpace(
  workspaceId: string,
  ids: string[]
): Promise<Map<string, ChannelMemberKind>> {
  const kinds = new Map<string, ChannelMemberKind>();
  if (ids.length === 0) return kinds;
  const rows = await db
    .select({ id: users.id, userType: users.userType })
    .from(users)
    .where(inArray(users.id, ids));
  const ofNobody = new Set(
    (
      await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            inArray(users.id, ids),
            eq(users.userType, "agent"),
            isNull(users.createdByUserId),
            actsForNobody(users.id)
          )
        )
    ).map((r) => r.id)
  );
  for (const { id, userType } of rows) {
    if (
      ofNobody.has(id) ||
      (await getWorkspaceMembership(db, workspaceId, id)) ||
      (await personOwnsSpace(db, workspaceId, id))
    ) {
      kinds.set(
        id,
        userType === "agent"
          ? ChannelMemberKind.AI_AGENT
          : ChannelMemberKind.HUMAN
      );
    }
  }
  const outside = ids.filter((id) => !kinds.has(id));
  if (outside.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Participant(s) not in this workspace: ${outside.join(", ")}`,
    });
  }
  return kinds;
}
