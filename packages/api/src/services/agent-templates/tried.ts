/**
 * "Tried" is set by a run that succeeded (decision 99fec634, choice 2): when a
 * run handed to an agent ends `done`, the agent's template is stamped with the
 * mark of the wake and run that just worked (`tried_hash` =
 * `templateRunHash`) and when (`tried_at`). Per pod, per template, per mark:
 * a template whose wake or run changes later is not tried until a run
 * succeeds on it again. `failed` and `blocked` never stamp. Idempotent: a mark
 * already held is not written again, so the first success keeps its time.
 */

import { and, db, eq, drizzleSql } from "@synap/database";
import { agentTemplates, users } from "@synap/database/schema";
import { templateRunHash } from "@synap-core/types/agent-template";
import { createLogger } from "@synap-core/core";
import { resolveAgentTemplate } from "../agent-dispatch/agent-wake.js";
import { loadInstalledAgentTemplates } from "./installed.js";

const logger = createLogger({ module: "agent-templates-tried" });

/**
 * Stamp the template of `agentUserId` tried when its run ended with
 * `verdict`. Uses THE template seam (`resolveAgentTemplate`: the agent's link,
 * else the installed template of its type). Returns whether a row was
 * stamped. Never throws: a run's end report must not fail on it.
 */
export async function stampTemplateTriedOnRunEnd(p: {
  agentUserId: string | null | undefined;
  verdict: string | null | undefined;
}): Promise<boolean> {
  if (p.verdict !== "done" || !p.agentUserId) return false;
  try {
    const [agent] = await db
      .select({
        agentType: users.agentType,
        templateSlug: users.agentTemplateSlug,
      })
      .from(users)
      .where(eq(users.id, p.agentUserId))
      .limit(1);
    if (!agent) return false;
    const template = resolveAgentTemplate(
      agent,
      await loadInstalledAgentTemplates()
    );
    if (!template) return false;
    const hash = await templateRunHash({
      wake: template.wake,
      run: template.run,
    });
    const stamped = await db
      .update(agentTemplates)
      .set({ triedHash: hash, triedAt: drizzleSql`now()` })
      .where(
        and(
          eq(agentTemplates.slug, template.slug),
          drizzleSql`${agentTemplates.triedHash} IS DISTINCT FROM ${hash}`
        )
      )
      .returning({ slug: agentTemplates.slug });
    return stamped.length > 0;
  } catch (err) {
    logger.warn(
      { err, agentUserId: p.agentUserId },
      "template tried stamp failed (non-fatal)"
    );
    return false;
  }
}
