/**
 * work.stuck — runs that are stuck now.
 *
 * Measures: the running runs global diagnose's `stuck_runs` section calls
 *   stuck, by THE SAME derivation: `readRunningStalls`
 *   (`services/diagnose/running-stalls.ts`, the read `diagnoseGlobal` uses)
 *   split by `classifyStalls` (`services/diagnose/stall.ts`) into aged
 *   (running past `DEFAULT_STUCK_THRESHOLD_HOURS`) and idle (no progress for
 *   `IDLE_STALL_MINUTES`). Never re-derived here.
 * Population: every ledger `listRuns` reads, through the POD OWNER's floor
 *   (`resolvePodOwnerUserId`): the runs the owner can see. A pod with no
 *   owner yet is not measured.
 * Window: now (windowDays 0). Capped at `RUNNING_RUNS_LIMIT` per ledger: a
 *   capped read says "N+" (`exact: false`).
 * Marks: an aged run → degraded; an idle run → attention; none → ok
 *   (global's own ranking).
 * Sample: the stuck runs that have a page (session, playbook, automation),
 *   aged first, then idle.
 */

import { DEFAULT_STUCK_THRESHOLD_HOURS } from "@synap-core/types/run-activity";
import { resolvePodOwnerUserId } from "../../../capabilities/pod-owner.js";
import { readRunningStalls } from "../../../diagnose/running-stalls.js";
import { cappedCount, type StalledRun } from "../../../diagnose/stall.js";
import type { UnifiedRun } from "../../../runs/types.js";
import type {
  MetricDefinition,
  MetricSampleRef,
  MetricValue,
} from "../types.js";

const SAMPLE_MAX = 10;

/** The sample ref of one stuck run, or null when it has no page to open. */
function sampleRefOf(
  run: StalledRun,
  flowIdOf: ReadonlyMap<string, string | null>
): MetricSampleRef | null {
  const note =
    run.verdict === "aged"
      ? `running for ${Math.round(run.ageHours)} hours`
      : `no progress for ${Math.round(run.idleMinutes ?? 0)} minutes`;
  const flowId = flowIdOf.get(`${run.flowType}:${run.id}`) ?? null;
  if (run.flowType === "session") {
    return { kind: "session", id: run.id, label: run.flowName, note };
  }
  if (run.flowType === "playbook" && flowId) {
    return { kind: "playbook", id: flowId, label: run.flowName, note };
  }
  if (run.flowType === "automation" && flowId) {
    return { kind: "automation", id: flowId, label: run.flowName, note };
  }
  return null;
}

/** PURE: the reading of a stall report. */
export function shapeStuck(input: {
  aged: readonly StalledRun[];
  idle: readonly StalledRun[];
  unobservable: number;
  capped: boolean;
  agedHours: number;
  /** `${flowType}:${id}` → the run's flow id (playbook / automation). */
  flowIdOf?: ReadonlyMap<string, string | null>;
}): MetricValue {
  const { aged, idle, unobservable, capped } = input;
  const total = aged.length + idle.length;
  const flowIdOf = input.flowIdOf ?? new Map();
  const sample = [...aged, ...idle]
    .map((r) => sampleRefOf(r, flowIdOf))
    .filter((r): r is MetricSampleRef => r !== null)
    .slice(0, SAMPLE_MAX);
  const breakdown = { aged: aged.length, idle: idle.length, unobservable };
  const base = {
    value: total,
    exact: !capped,
    breakdown,
    ...(sample.length > 0 ? { sample } : {}),
  };
  if (aged.length > 0) {
    return {
      ...base,
      mark: "attention",
      reason:
        `${cappedCount(aged.length, capped)} runs have been running for more than ${input.agedHours} hours` +
        (idle.length > 0 ? `, and ${idle.length} more show no progress.` : "."),
    };
  }
  if (idle.length > 0) {
    return {
      ...base,
      mark: "attention",
      reason: `${cappedCount(idle.length, capped)} runs are running but show no progress.`,
    };
  }
  return {
    ...base,
    mark: "ok",
    reason:
      unobservable > 0
        ? `No run is stuck; ${unobservable} running runs record no progress, so their idleness cannot be judged.`
        : "No run is stuck.",
  };
}

export const stuckMetric: MetricDefinition = {
  key: "work.stuck",
  section: "work",
  label: "Stuck runs",
  unit: "count",
  cadence: "live",
  windowDays: 0,
  subject: "session",
  async read(ctx) {
    const owner = await resolvePodOwnerUserId();
    if (!owner) {
      return {
        value: null,
        mark: "neutral",
        reason: "The pod has no owner yet, so its runs are not measured.",
      };
    }
    const agedHours = DEFAULT_STUCK_THRESHOLD_HOURS;
    const { runs, stall, capped } = await readRunningStalls({
      userId: owner,
      agedHours,
      now: ctx.now.getTime(),
    });
    return shapeStuck({
      aged: stall.aged,
      idle: stall.idle,
      unobservable: stall.unobservable,
      capped,
      agedHours,
      flowIdOf: flowIdMap(runs),
    });
  },
};

function flowIdMap(runs: readonly UnifiedRun[]): Map<string, string | null> {
  return new Map(runs.map((r) => [`${r.flowType}:${r.id}`, r.flowId]));
}
