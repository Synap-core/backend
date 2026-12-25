import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { db, eq, focusSessions } from "@synap/database";
import { workOnThings } from "../../../services/playbooks/work-on-things.js";
import type { McpToolContext } from "./shared.js";

const logger = createLogger({ module: "playbook-for-written" });

/**
 * A record written by hand while a playbook works on it in this state: the
 * reply names it, never blocks. Silent inside a session that already follows a
 * playbook (its steps write these very fields), and on a write that waits for
 * review: the record does not hold it yet.
 */
export async function playbookForWritten(
  ctx: McpToolContext,
  written: unknown
): Promise<{
  playbookForThis?: Awaited<ReturnType<typeof workOnThings>>;
}> {
  const ids = (Array.isArray(written) ? written : [written]).filter(isUuid);
  if (ids.length === 0) return {};
  if (ctx.sessionId) {
    try {
      const [session] = await db
        .select({ playbookId: focusSessions.playbookId })
        .from(focusSessions)
        .where(eq(focusSessions.id, ctx.sessionId))
        .limit(1);
      if (session?.playbookId) return {};
    } catch (err) {
      // The write is done: a failed read never turns its reply into an error.
      logger.warn({ err }, "the session's playbook NOT read");
      return {};
    }
  }
  const work = await workOnThings({
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
    ids,
    written: true,
  });
  return work ? { playbookForThis: work } : {};
}
