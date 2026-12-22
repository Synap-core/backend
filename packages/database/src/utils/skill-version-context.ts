/**
 * Door context for a skill version (0554). The `skills_write_version` trigger
 * writes the version row; a door that knows WHY (the session, the approved
 * proposal, the reason, the acting agent) says so inside the same transaction
 * as its write, and the trigger reads it. Transaction-local (`set_config`
 * is_local = true): it never leaks to the next statement on the connection.
 * Absent, the version's author is the row's `agent_user_id` or `user_id`.
 */
import { sql } from "drizzle-orm";

export type SkillVersionContext = {
  authorId?: string;
  actorAgentId?: string;
  sessionId?: string;
  proposalId?: string;
  reason?: string;
};

export async function setSkillVersionContext(
  tx: { execute: (query: ReturnType<typeof sql>) => PromiseLike<unknown> },
  ctx: SkillVersionContext
): Promise<void> {
  await tx.execute(
    sql`select set_config('synap.version_ctx', ${JSON.stringify(ctx)}, true)`
  );
}
