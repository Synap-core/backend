/**
 * The running-runs read behind `stuck_runs`: ONE function, so global
 * diagnose (`global.ts`) and the pod-health metric `work.stuck`
 * (`../health/metrics/work/stuck.ts`) read the same runs and split them the
 * same way (aged / idle / unobservable, `./stall.ts`). Extracted from
 * `diagnoseGlobal` unchanged: same `listRuns` call (running, user-floored,
 * per-flow cap {@link RUNNING_RUNS_LIMIT}), same classifier, same options.
 */

import { listRuns, type RunScope } from "../runs/index.js";
import type { UnifiedRun } from "../runs/types.js";
import {
  IDLE_STALL_MINUTES,
  RUNNING_RUNS_LIMIT,
  classifyStalls,
  type StallReport,
} from "./stall.js";

export interface RunningStalls {
  /** The running runs read (newest first, at most {@link RUNNING_RUNS_LIMIT}). */
  runs: UnifiedRun[];
  /** The runs split into aged / idle / unobservable. */
  stall: StallReport;
  /** The read hit its cap: every count is a floor ("100+"). */
  capped: boolean;
}

/** Read the user's running runs and classify which are stuck. */
export async function readRunningStalls(params: {
  userId: string;
  scope?: RunScope;
  /** Running longer than this many hours = aged. */
  agedHours: number;
  /** The evaluation clock (ms since epoch). */
  now: number;
}): Promise<RunningStalls> {
  // Chat is included in listRuns only for status=running|failed (or
  // flowType=chat) so successful Discord pings never flood stuck/failed.
  const runs = await listRuns({
    userId: params.userId,
    status: "running",
    scope: params.scope,
    limit: RUNNING_RUNS_LIMIT,
  });
  const stall = classifyStalls(
    runs.map((r) => ({
      id: r.id,
      flowType: r.flowType,
      flowName: r.flowName,
      startedAt: r.startedAt,
      lastActivityAt: r.lastActivityAt,
    })),
    params.now,
    { agedHours: params.agedHours, idleMinutes: IDLE_STALL_MINUTES }
  );
  return { runs, stall, capped: runs.length >= RUNNING_RUNS_LIMIT };
}
