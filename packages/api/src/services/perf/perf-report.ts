/**
 * `perf.report`: the ONE read of what the pod measured of its own load
 * (0570; @synap/database utils/perf-report.ts): Postgres statement time and
 * MCP tool timings over a window, with the window before it for deltas.
 *
 * WHY A CAPABILITY VERB. On 22 Dec 2026 the cause of Postgres at 4/4 cores
 * was found only over root SSH, and the "Optimization sweep" playbook, run by
 * the pod's agents, stalled at its first stage in 12 of 13 runs. A builtin
 * verb is the door a playbook stage, an automation, a session criterion and
 * an MCP agent (`synap_run_capability`) all reach, with no new MCP tool.
 *
 * ACCESS. Pod-wide numbers and normalized statement texts (they show the
 * schema and how the pod is used), so the same floor as usage and pod health:
 * the pod's owner or an admin, or an agent or the pod's AI acting for one
 * (`isPodAdmin` on the person). A key whose access is limited is refused, as
 * is a plain member: refused, never served an empty report.
 */

import { TRPCError } from "@trpc/server";
import { HOUR_MS } from "@synap-core/types/time";
import {
  db,
  getRequestGrant,
  readPerfReport,
  type KeyGrant,
  type PerfReport,
} from "@synap/database";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import {
  perfReportParams,
  type PerfReportParams,
} from "./perf-report-params.js";

export const PERF_FORBIDDEN_MESSAGE =
  "The perf report is pod-wide (every statement and tool, with the statements' text): only the pod's owner and admins can read it.";

export const PERF_LIMITED_KEY_MESSAGE =
  "The perf report reads the whole pod (every statement and tool), so no permission opens it to a key limited to part of the pod (there is nothing to ask for). Ask the pod's owner or an admin to read it.";

export interface PerfReportDeps {
  isPodAdmin?: (userId: string) => Promise<boolean>;
  /** Default: the request's grant; null = none (a job, an automation). */
  grant?: KeyGrant | null;
  read?: typeof readPerfReport;
  now?: Date;
}

/** The window asked, defaulted to the last hour; refused when it is empty or reversed. */
export function perfWindow(
  input: PerfReportParams,
  now: Date = new Date()
): { since: Date; until: Date } {
  const until = input.until ? new Date(input.until) : now;
  const since = input.since
    ? new Date(input.since)
    : new Date(until.getTime() - HOUR_MS);
  if (since.getTime() >= until.getTime()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `since (${since.toISOString()}) must be before until (${until.toISOString()}).`,
    });
  }
  return { since, until };
}

export async function readPerfReportForCaller(
  userId: string,
  params: Record<string, unknown>,
  deps: PerfReportDeps = {}
): Promise<PerfReport> {
  const input = perfReportParams.parse(params);
  if (!(await (deps.isPodAdmin ?? isPodAdmin)(userId))) {
    throw new TRPCError({ code: "FORBIDDEN", message: PERF_FORBIDDEN_MESSAGE });
  }
  const grant = deps.grant === undefined ? getRequestGrant() : deps.grant;
  if (isFencedGrant(grant)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: PERF_LIMITED_KEY_MESSAGE,
    });
  }
  return (deps.read ?? readPerfReport)(db, perfWindow(input, deps.now));
}
