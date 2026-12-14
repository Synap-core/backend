/**
 * "Tried" is set by a run that succeeded (decision 99fec634, choice 2): when a
 * run handed to an agent ends `done`, the agent's template is stamped with the
 * mark of the wake, run and home that just worked (`tried_hash` =
 * `templateRunHash`) and when (`tried_at`). Per pod, per template, per mark:
 * a template whose wake, run or home changes later is not tried until a run
 * succeeds on it again. `failed` and `blocked` never stamp. Idempotent: a mark
 * already held is not written again, so the first success keeps its time.
 */

import { and, db, eq, isNull, lte, drizzleSql } from "@synap/database";
import {
  agentTemplates,
  focusSessions,
  sessionRunners,
  users,
} from "@synap/database/schema";
import { templateRunHash } from "@synap-core/types/agent-template";
import { createLogger } from "@synap-core/core";
import { resolveAgentTemplate } from "../agent-dispatch/agent-wake.js";
import { loadInstalledAgentTemplates } from "./installed.js";

const logger = createLogger({ module: "agent-templates-tried" });

/**
 * Stamp the template of `agentUserId` tried, for the run process
 * (`clientKey`, `processKey`) whose end the pod just recorded. Only a run the
 * ledger itself holds as `ended` + `done` counts, and only when it is THIS
 * key's own row on a session of `personId` that has the agent on its roster:
 * a request that merely says "done" about a session that is not its person's
 * stamps nothing, nor does a run that was replaced (fenced, 0510). Only when
 * the template did not change since the run started
 * (`updated_at` not after the row's `first_seen_at`): a run on an older wake
 * never proves a newer one. Uses THE template seam (`resolveAgentTemplate`).
 * Returns whether a row was stamped. Never throws: a run's end report must
 * not fail on it.
 */
export async function stampTemplateTriedOnRunEnd(p: {
  personId: string | null | undefined;
  agentUserId: string | null | undefined;
  clientKey: string;
  processKey: string;
}): Promise<boolean> {
  if (!p.personId || !p.agentUserId) return false;
  try {
    const [run] = await db
      .select({ firstSeenAt: sessionRunners.firstSeenAt })
      .from(sessionRunners)
      .innerJoin(focusSessions, eq(focusSessions.id, sessionRunners.sessionId))
      .where(
        and(
          eq(sessionRunners.clientKey, p.clientKey),
          eq(sessionRunners.processKey, p.processKey),
          eq(sessionRunners.userId, p.personId),
          eq(sessionRunners.agentUserId, p.agentUserId),
          eq(sessionRunners.state, "ended"),
          eq(sessionRunners.verdict, "done"),
          // A replaced run's `done` proves nothing (0510, the run fence).
          isNull(sessionRunners.fencedAt),
          eq(focusSessions.userId, p.personId),
          drizzleSql`${p.agentUserId} = ANY(${focusSessions.agentIds})`
        )
      )
      .limit(1);
    if (!run) return false;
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
    // The mark covers the home too (`templateRunHash`); the roster read
    // (`InstalledAgentTemplate`) does not carry it, so it is read here.
    const [stored] = await db
      .select({ home: agentTemplates.home })
      .from(agentTemplates)
      .where(eq(agentTemplates.slug, template.slug))
      .limit(1);
    if (!stored) return false;
    const hash = await templateRunHash({
      wake: template.wake,
      run: template.run,
      home: stored.home,
    });
    const stamped = await db
      .update(agentTemplates)
      .set({ triedHash: hash, triedAt: drizzleSql`now()` })
      .where(
        and(
          eq(agentTemplates.slug, template.slug),
          drizzleSql`${agentTemplates.triedHash} IS DISTINCT FROM ${hash}`,
          lte(agentTemplates.updatedAt, run.firstSeenAt)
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
