/**
 * The name a notification shows for an agent: the agent's own name, else its
 * type as the rosters name it, never the raw type token ("meta").
 *
 * Producers of `{{agentName}}` (`agent.task_failed` from the Hub REST door and
 * from the headless A2AI worker) used to fill it with the agent TYPE, so a
 * Needs-you row read "meta encountered an error" (finding dbcf11bf). The name
 * is `resolveAgentName` (`@synap-core/types/service-marks`), the one door the
 * rosters and proposal cards use; this only loads what it needs.
 *
 * A FAILED read throws (callers that must not fail wrap it); an agent with no
 * users row is named from its type, not folded into an empty string.
 */

import { eq } from "drizzle-orm";
import { resolveAgentName } from "@synap-core/types/service-marks";
import { db } from "../client-pg.js";
import { users } from "../schema/users.js";

type Reader = Pick<typeof db, "select">;

export async function loadAgentDisplayName(
  input: { agentUserId?: string | null; agentType?: string | null },
  conn: Reader = db
): Promise<string> {
  let name: string | null = null;
  let agentType: string | null = input.agentType ?? null;
  if (input.agentUserId) {
    const [row] = await conn
      .select({
        name: users.name,
        agentType: users.agentType,
      })
      .from(users)
      .where(eq(users.id, input.agentUserId))
      .limit(1);
    name = row?.name ?? null;
    agentType = row?.agentType ?? agentType;
  }
  return resolveAgentName({ name, agentType }) ?? "An agent";
}
