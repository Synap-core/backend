/**
 * ONE AGENT PER PROGRAM PER COMPUTER (0530): the agent identity index without
 * the role, `idx_users_service_agent_place_unique` (person, program,
 * computer, OS user).
 *
 * Migration 0530 swaps 0395's index for it only on a pod with no two agents
 * in one place; a pod that has some (role-only duplicates, made by 0395 for
 * a second job) keeps 0395's index and its update goes on. This is the
 * retry: the same check and the same index, run at every boot and after an
 * agent is removed. Once no group remains it swaps; until then it answers
 * the groups, which the pod shows its person as roster cleanup items
 * (`retire_agent`, why `same_place`).
 *
 * The SQL below is the migration's, kept identical (migrations-0530 test
 * pins both against the same pod).
 */

import { sql } from "drizzle-orm";

export const AGENT_PLACE_INDEX = "idx_users_service_agent_place_unique";
/** 0395's index, which still carried the role. */
export const AGENT_IDENTITY_INDEX_0395 =
  "idx_users_service_agent_identity_unique";

/** Several agents of one person and program in one place (a computer's OS user). */
export interface AgentPlaceGroup {
  personId: string;
  program: string;
  /** The computer; null = none. */
  computerId: string | null;
  /** The OS user; null = none. */
  seat: string | null;
  /** Oldest first: the one every finder takes. */
  agents: Array<{ id: string; role: string | null }>;
}

export type AgentPlaceIndexState =
  /** The place index already holds. */
  | { state: "in_place" }
  /** Swapped now: no place held two agents. */
  | { state: "swapped" }
  /** Kept as 0395 made it: these places hold several agents. */
  | { state: "held"; groups: AgentPlaceGroup[] };

/** What runs the SQL: the pod's db, or a transaction of it (and PGlite's). */
interface Executor {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
}
interface Database extends Executor {
  transaction<T>(fn: (tx: Executor) => Promise<T>): Promise<T>;
}

const rowsOf = <T>(res: unknown): T[] =>
  (Array.isArray(res)
    ? res
    : ((res as { rows?: unknown[] }).rows ?? [])) as T[];

/** The agents that share a place, grouped; none = the place index can hold. */
export async function agentPlaceGroups(
  database: Executor
): Promise<AgentPlaceGroup[]> {
  const rows = rowsOf<{
    person: string;
    program: string;
    computer: string | null;
    seat: string | null;
    agents: Array<{ id: string; role: string | null }> | string;
  }>(
    await database.execute(sql`
      SELECT created_by_user_id AS person,
             agent_type AS program,
             NULLIF(COALESCE(host_user_id, ''), '') AS computer,
             NULLIF(COALESCE(host_seat, ''), '') AS seat,
             json_agg(json_build_object('id', id, 'role', agent_role)
                      ORDER BY created_at, id) AS agents
        FROM users
       WHERE user_type = 'agent'
         AND agent_template IS NULL
         AND COALESCE(is_personal_agent, false) = false
         AND created_by_user_id IS NOT NULL
         AND agent_type IS NOT NULL
         AND agent_type <> 'machine'
       GROUP BY created_by_user_id,
                agent_type,
                COALESCE(host_user_id, ''),
                COALESCE(host_seat, '')
      HAVING count(*) > 1
       ORDER BY 1, 2, 3, 4`)
  );
  return rows.map((r) => ({
    personId: r.person,
    program: r.program,
    computerId: r.computer,
    seat: r.seat,
    agents: typeof r.agents === "string" ? JSON.parse(r.agents) : r.agents,
  }));
}

async function hasIndex(database: Executor, name: string): Promise<boolean> {
  const rows = rowsOf<{ n: number | string }>(
    await database.execute(
      sql`SELECT count(*) AS n FROM pg_indexes WHERE tablename = 'users' AND indexname = ${name}`
    )
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

/**
 * Swap 0395's index for the place index once no place holds two agents;
 * else keep it and answer the groups. Idempotent and safe to run from two
 * processes at once (a transaction-scoped advisory lock, re-checked inside).
 */
export async function ensureAgentPlaceIndex(
  database: Database
): Promise<AgentPlaceIndexState> {
  if (await hasIndex(database, AGENT_PLACE_INDEX)) return { state: "in_place" };
  return database.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('0530:agent-place-index'))`
    );
    if (await hasIndex(tx, AGENT_PLACE_INDEX)) return { state: "in_place" };
    const groups = await agentPlaceGroups(tx);
    if (groups.length > 0) return { state: "held", groups };
    await tx.execute(
      sql`DROP INDEX IF EXISTS idx_users_service_agent_identity_unique`
    );
    await tx.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_service_agent_place_unique
        ON users (
          created_by_user_id,
          agent_type,
          COALESCE(host_user_id, ''),
          COALESCE(host_seat, '')
        )
        WHERE user_type = 'agent'
          AND agent_template IS NULL
          AND COALESCE(is_personal_agent, false) = false
          AND created_by_user_id IS NOT NULL
          AND agent_type IS NOT NULL
          AND agent_type <> 'machine'`);
    return { state: "swapped" };
  });
}
