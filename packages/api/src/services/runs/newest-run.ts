/**
 * A session's NEWEST run, as the doors that tell or wake its worker read it
 * (`runWorkerOf`, `run-holder.ts`): the answer doors' live run
 * (`liveRunWakeTarget`), and a lane's news, which asks who holds the lead's
 * run and who held the lane's (`session-wake-waits.ts`).
 */
import {
  and,
  db,
  desc,
  eq,
  liveRunStatusWhere,
  playbookRuns,
} from "@synap/database";

export interface NewestRun {
  id: string;
  executor: string | null;
  holder: unknown;
  runOn: unknown;
}

/** The session's newest run (`live`: a live one only), or null. */
export async function newestRunOf(
  sessionId: string,
  opts: { live: boolean }
): Promise<NewestRun | null> {
  const [run] = await db
    .select({
      id: playbookRuns.id,
      executor: playbookRuns.executor,
      holder: playbookRuns.holder,
      runOn: playbookRuns.runOn,
    })
    .from(playbookRuns)
    .where(
      opts.live
        ? and(
            eq(playbookRuns.sessionId, sessionId),
            liveRunStatusWhere(playbookRuns.status)
          )
        : eq(playbookRuns.sessionId, sessionId)
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);
  return run ?? null;
}
