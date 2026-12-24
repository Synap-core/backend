/**
 * THE CHAIN STAMPED ON A SESSION (reactions plan R2): what an automation's
 * chain looks like on the focus session its writes carry, written and read
 * here.
 *
 * A write made inside a session (an agent's Hub call, a run's capability
 * step) carries the session id and no `cause`. Its event reaches the trigger
 * matcher with nothing but that session, so the matcher re-derives the chain
 * from `focus_sessions.metadata.automationChainContext`
 * ({@link sessionChainCause}). Without the stamp such a write starts the next
 * run at depth 1 of a new chain: no depth cap, no self-cycle list, no
 * caused-runs rate guard. (The reactions worker does not read the stamp yet:
 * a move with no cause starts a new chain there. R2 follow-up.)
 *
 * Three writers stamp it, in the same shape:
 *   - the executor, on the run's own session ({@link runSessionChainStamp}
 *     when it opens one, {@link restampRunSessionChain} when it reuses or
 *     resumes one): the run's own link, its writes are the run's writes;
 *   - `executePlaybookRun` (api `run-playbook.ts`, `buildRunSessionMetadata`)
 *     and the `playbook_run` step, on the playbook session a run opens: the
 *     run's link, plus provenance (`triggerEventId`, `stepRunId`);
 *   - `stampChainContextOnSession` (`agent-wake.ts`), on the session an agent
 *     is woken into: one link deeper, the agent's turn is a hop.
 */
import { db, drizzleSql, eq, focusSessions } from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  causeOfAutomationChain,
  type AutomationChainCause,
  type AutomationChainHop,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import type { RunChainContext } from "../workers/automation-executor-types.js";

const logger = createLogger({ module: "run-session-chain" });

/**
 * The stamp a run puts on its own session: the run's link in its chain, the
 * five fields the readers take and nothing that rides along. Pure.
 */
export function runSessionChainStamp(
  chain: RunChainContext
): AutomationChainHop {
  return {
    automationRunId: chain.automationRunId,
    automationId: chain.automationId,
    chainDepth: chain.chainDepth ?? 0,
    rootRunId: chain.rootRunId ?? chain.automationRunId,
    chainAutomationIds: chain.chainAutomationIds ?? [],
    ...(chain.unverified ? { unverified: true as const } : {}),
  };
}

/**
 * Stamp a run's link on a session it did not just create: a channel session
 * it reuses, or its own session on a `delay` resume (another run may have
 * taken the room meanwhile). Merged INTO the existing
 * `automationChainContext`, so a playbook session's provenance
 * (`triggerEventId`, `stepRunId`) stays. Throws: a run whose session cannot
 * carry its chain would let that session's writes escape the cap, so the
 * run fails instead (as `stampChainContextOnSession` does for an agent wake).
 */
export async function restampRunSessionChain(
  sessionId: string,
  chain: RunChainContext
): Promise<void> {
  const stamp = JSON.stringify(runSessionChainStamp(chain));
  await db
    .update(focusSessions)
    .set({
      // JSON.stringify + an explicit ::jsonb cast (postgres.js `sql.json()`
      // is broken on the pod image, see `stampChainContextOnSession`).
      metadata: drizzleSql`jsonb_set(
        coalesce(${focusSessions.metadata}, '{}'::jsonb),
        '{automationChainContext}',
        coalesce(${focusSessions.metadata}->'automationChainContext', '{}'::jsonb) || ${stamp}::jsonb
      )`,
    })
    .where(eq(focusSessions.id, sessionId));
}

/**
 * The chain a session carries, as THE cause record: the link whose writes
 * the session holds. `null` when it carries none (a person's own session) or
 * the stamp lacks the run that wrote. Best-effort: a failed read degrades to
 * `null` (depth 0) rather than blocking the event.
 */
export async function sessionChainCause(
  sessionId: string
): Promise<TransitionCause | null> {
  try {
    const session = await db.query.focusSessions.findFirst({
      where: (f, { eq: eqOp }) => eqOp(f.id, sessionId),
      columns: { metadata: true },
    });
    const stamped = (session?.metadata as Record<string, unknown> | undefined)
      ?.automationChainContext as Partial<AutomationChainCause> | undefined;
    if (!stamped?.automationId || !stamped?.automationRunId) return null;
    return causeOfAutomationChain({
      automationRunId: stamped.automationRunId,
      automationId: stamped.automationId,
      chainDepth: stamped.chainDepth ?? 0,
      rootRunId: stamped.rootRunId ?? stamped.automationRunId,
      chainAutomationIds: stamped.chainAutomationIds ?? [],
    });
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "Failed to read the chain stamped on the session — proceeding as depth 0"
    );
    return null;
  }
}
