/**
 * THE roles read: what each agent is FOR. Its DEFAULT role is its default
 * personality (`users.agent_role`, 0506); what it CAN ALSO BE is
 * `agent_personalities` (live personalities only, never the default a second
 * time). A role is guidance, never a grant (0506).
 *
 * ONE grouped query for any number of agents (no read per agent): the
 * playbook runner (`runner.ts`, `runner: { role }`) and the roster
 * (`agents-for-handoff.ts`, `roles` on each row) both read through here, so
 * "who can be a reviewer" has one answer. A failed read throws.
 */

import { and, db, drizzleSql, eq, inArray, isNull } from "@synap/database";
import {
  agentPersonalities,
  personalities,
  users,
} from "@synap/database/schema";

export interface AgentRoleSlugs {
  /** Its default role's slug; null = General (the engine's own agent). */
  default: string | null;
  /** The roles it can also be, by slug, sorted; never the default. */
  also: string[];
}

/**
 * The roles of `agentIds`, by agent id. An id that is no user is absent.
 * One query, whatever the number of ids.
 */
export async function readAgentRoles(
  agentIds: readonly string[]
): Promise<Map<string, AgentRoleSlugs>> {
  const ids = [...new Set(agentIds)].filter(Boolean);
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: users.id,
      role: users.agentRole,
      also: drizzleSql<
        string[] | null
      >`array_agg(${personalities.slug} ORDER BY ${personalities.slug}) FILTER (WHERE ${personalities.slug} IS NOT NULL)`,
    })
    .from(users)
    .leftJoin(agentPersonalities, eq(agentPersonalities.agentUserId, users.id))
    .leftJoin(
      personalities,
      and(
        eq(personalities.id, agentPersonalities.personalityId),
        isNull(personalities.archivedAt)
      )
    )
    .where(inArray(users.id, ids))
    .groupBy(users.id, users.agentRole);
  return new Map(
    rows.map((r) => {
      const def = r.role ?? null;
      const also = [...new Set(r.also ?? [])].filter((s) => s !== def);
      return [r.id, { default: def, also }] as const;
    })
  );
}
