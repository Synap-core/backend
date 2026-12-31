/**
 * The API's answer to "would anyone else learn of it?" for a date a private
 * record or conversation would put on a record (`interaction-audience-hook.ts`,
 * `@synap/database`). Importing this file registers it (`access/index.ts`).
 *
 * The readers are the pod's PEOPLE, each by their own read floor; an agent
 * reads through its person. Asked outside the request, so the writer's key
 * grant never narrows another reader. A failed read throws.
 */
import { and, db, eq, runOutsideRequestContext } from "@synap/database";
import { canUserSeeChannel } from "@synap/database/channel-visibility";
import { registerInteractionAudienceProvider } from "@synap/database/interaction-audience";
import { entities, users } from "@synap/database/schema";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";

async function reads(userId: string, entityId: string): Promise<boolean> {
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, entityId), entityReadVisibleWhere(userId)))
    .limit(1);
  return rows.length > 0;
}

registerInteractionAudienceProvider((targetId, source) =>
  runOutsideRequestContext(async () => {
    const people = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.userType, "human"));
    for (const { id } of people) {
      if (id === source.ownerUserId || !(await reads(id, targetId))) continue;
      const readsSource =
        source.kind === "record"
          ? await reads(id, source.id)
          : await canUserSeeChannel(db, source.id, id);
      if (!readsSource) return true;
    }
    return false;
  })
);
