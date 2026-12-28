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
 * (`isPodAdmin` on the person). A plain member is refused, never served an
 * empty report. A key without full access reads it only when it holds the
 * named permission `perf.read` (founder decision, 25 Dec 2026: the owner gives
 * it to one agent, and may take it back; no preset holds it) and has no space,
 * project or object limit. The one rule: {@link perfReadRefusal}.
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
import { covers, isNarrowedScope } from "@synap-core/types/grants";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import { PERF_READ_PERMISSION } from "../access-requests/decider.js";
import { noteAccessRefusal } from "../access-requests/refusals.js";
import {
  filedRequestSentence,
  refusalRequestOf,
  type RefusalRequest,
} from "../access-requests/refusal-envelope.js";
import {
  perfReportParams,
  type PerfReportParams,
} from "./perf-report-params.js";

export const PERF_FORBIDDEN_MESSAGE =
  "The perf report is pod-wide (every statement and tool, with the statements' text): only the pod's owner and admins can read it.";

export const PERF_LIMITED_KEY_MESSAGE =
  "The perf report reads the whole pod (every statement and tool), so no permission opens it to a key limited to some spaces, projects or objects (there is nothing to ask for). Ask the pod's owner or an admin to read it.";

/** PURE: the refusal of a key with no such limit that lacks `perf.read`. */
export function perfPermissionMissingMessage(
  request: RefusalRequest | null = null
): string {
  const ask = request
    ? filedRequestSentence(request)
    : `Ask the person for '${PERF_READ_PERMISSION}': one approval by the pod's owner or an admin widens this same key.`;
  return `The perf report needs '${PERF_READ_PERMISSION}', which this key does not hold. Nothing was read: this is a refusal, not an empty report. ${ask}`;
}

export interface PerfReportDeps {
  isPodAdmin?: (userId: string) => Promise<boolean>;
  /** Default: the request's grant; null = none (a job, an automation). */
  grant?: KeyGrant | null;
  /**
   * Record the refusal and file the key's access request. Default:
   * `noteAccessRefusal` for the calling key. Resolves to the request's id;
   * null = none filed.
   */
  fileRequest?: (permission: string) => Promise<string | null>;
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

/** Is any part of this key limited to spaces, projects or objects? */
const isNarrowedKey = (grant: KeyGrant): boolean =>
  grant.scopes.some(isNarrowedScope);

/**
 * PURE: does this grant hold `perf.read` over the whole pod? Only a pattern
 * that NAMES the subject counts, never a bare `*`, and one limited scope
 * anywhere on the key is enough to refuse it (fail closed, as
 * `isFullAccessGrant`).
 */
export function holdsPerfRead(grant: KeyGrant): boolean {
  if (isNarrowedKey(grant)) return false;
  return grant.scopes.some((scope) =>
    scope.permissions.some((p) => {
      if (p.split(".")[0] !== "perf") return false;
      try {
        return covers(p, PERF_READ_PERMISSION);
      } catch {
        return false;
      }
    })
  );
}

/** Why this caller may not read the report. */
export interface PerfReadRefusal {
  readonly message: string;
  /** Set only when granting it would open the report. */
  readonly permission?: typeof PERF_READ_PERMISSION;
  readonly request?: RefusalRequest;
}

/**
 * The ONE rule of who reads the report, asked by the read itself and by the
 * Hub route before it runs the verb; null = may read. A request is filed only
 * where allowing it would work: never for a person who is no admin, nor for a
 * key limited to part of the pod.
 */
export async function perfReadRefusal(
  userId: string,
  deps: Pick<PerfReportDeps, "isPodAdmin" | "grant" | "fileRequest"> = {}
): Promise<PerfReadRefusal | null> {
  if (!(await (deps.isPodAdmin ?? isPodAdmin)(userId)))
    return { message: PERF_FORBIDDEN_MESSAGE };
  const grant = deps.grant === undefined ? getRequestGrant() : deps.grant;
  if (!grant || !isFencedGrant(grant) || holdsPerfRead(grant)) return null;
  if (isNarrowedKey(grant)) return { message: PERF_LIMITED_KEY_MESSAGE };
  const fileRequest =
    deps.fileRequest ??
    ((permission: string) =>
      noteAccessRefusal({
        // The calling key, read inside (`getRequestApiKeyId`).
        keyId: undefined,
        permissions: [permission],
        door: "perf.report",
        app: !!grant.clientId,
      }));
  // A failed filing still refuses, naming the permission.
  const requestId = await fileRequest(PERF_READ_PERMISSION).catch(() => null);
  const request = requestId ? refusalRequestOf(requestId) : null;
  return {
    message: perfPermissionMissingMessage(request),
    permission: PERF_READ_PERMISSION,
    ...(request ? { request } : {}),
  };
}

export async function readPerfReportForCaller(
  userId: string,
  params: Record<string, unknown>,
  deps: PerfReportDeps = {}
): Promise<PerfReport> {
  const input = perfReportParams.parse(params);
  const refusal = await perfReadRefusal(userId, deps);
  if (refusal) {
    throw new TRPCError({ code: "FORBIDDEN", message: refusal.message });
  }
  return (deps.read ?? readPerfReport)(db, perfWindow(input, deps.now));
}
