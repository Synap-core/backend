/**
 * THE run fence's write (0510, plan d8d386c6 item 1): mark a session's worker
 * runs REPLACED, so their writes are refused and they are never live again
 * (`runnerLiveSql`). One door for every act that replaces a run that is not a
 * newer claim: its agent taken off the session (`handoff`, the roster doors)
 * and the session ending (`closed`, `setSessionStatus`). A newer claim fences
 * through the claim itself (`services/focus-sessions/run-fence.ts`), which
 * names the process that took over.
 *
 * Lives here so the session status write, which cannot import @synap/api,
 * fences in its own transaction.
 *
 * Only a worker's run is fenced (`run_epoch` set: it claimed the session, or
 * named it on its first call): the bridge's and an interactive conversation's
 * rows never are. Nor is a row that already said it ENDED: an ended run was
 * not replaced, it finished (no "took over" line after a normal end, no
 * refused settle after the person closes the session). The request's OWN run is never fenced by its own act (a run
 * that closes its session, or a worker refusing a session it was handed): it
 * already knows, and its settle must still land.
 */
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import { sessionRunners } from "../schema/session-runners.js";
import {
  getRequestApiKeyId,
  getRequestProcess,
} from "./request-write-context.js";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** What replaced a run, when it was not a newer run's claim (that one names its process). */
export const RUN_FENCE_CAUSES = ["handoff", "closed"] as const;
export type RunFenceCause = (typeof RUN_FENCE_CAUSES)[number];

/**
 * Fence every unfenced worker run of `sessionIds` (of `agentUserIds` only,
 * when given), except the calling request's own run. Throws on a failed
 * write: the caller's act and the fence land together or not at all.
 */
export async function fenceSessionRuns(
  db: Db | Tx,
  p: {
    sessionIds: readonly string[];
    agentUserIds?: readonly string[];
    by: RunFenceCause;
  }
): Promise<void> {
  if (p.sessionIds.length === 0) return;
  if (p.agentUserIds && p.agentUserIds.length === 0) return;
  await db
    .update(sessionRunners)
    .set({ fencedAt: sql`now()`, fencedBy: p.by })
    .where(
      and(
        inArray(sessionRunners.sessionId, [...p.sessionIds]),
        isNotNull(sessionRunners.runEpoch),
        isNull(sessionRunners.fencedAt),
        sql`${sessionRunners.state} IS DISTINCT FROM 'ended'`,
        p.agentUserIds
          ? inArray(sessionRunners.agentUserId, [...p.agentUserIds])
          : undefined,
        notTheCallersRun()
      )
    );
}

/** The calling request's own run is left alone; a request that names none excludes nothing. */
function notTheCallersRun(): SQL | undefined {
  const keyId = getRequestApiKeyId();
  const processKey = getRequestProcess()?.key;
  if (!keyId || !processKey) return undefined;
  return sql`NOT (${sessionRunners.apiKeyId} IS NOT DISTINCT FROM ${keyId}::uuid AND ${eq(sessionRunners.processKey, processKey)})`;
}
