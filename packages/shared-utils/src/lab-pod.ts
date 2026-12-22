/**
 * THE lab-pod marker (UI loop, founder decision D1, 21 Dec 2026).
 *
 * `SYNAP_LAB_POD=1` in the pod's `deploy/.env` marks a standing UI lab: a pod
 * with no real data where an agent's write applies directly and a renderer
 * bundle may be previewed unsigned. It is written only at install, from the
 * control plane's cloud-init (`synap install --lab 1`): deploy/env.schema
 * marks it `managed`, with no `cp` flag, so no later door can set it. Absent
 * or any other value means NOT a lab. Every backend reader goes through this helper,
 * never `process.env.SYNAP_LAB_POD` directly (a tripwire holds it).
 *
 * It lives in `@synap/shared-utils`: the governance code (`@synap/database`),
 * the doors (`@synap/api`) and the jobs all import it without a new cycle.
 */

/** The audit/proposal reason recorded when the lab relaxes a would-be proposal. */
export const LAB_POD_REASON = "lab-pod" as const;

/** Is this pod a standing UI lab? Read per call: a restart is the only change. */
export function isLabPod(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.SYNAP_LAB_POD === "1";
}

/** The one line a lab pod adds to what its connected AIs read (MCP instructions, orient). */
export const LAB_POD_LINE =
  "This is a lab pod: agent writes apply directly here (audited as lab-pod), nothing waits for review.";
