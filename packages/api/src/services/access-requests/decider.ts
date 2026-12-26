/**
 * Who decides an access request (founder, 17 Dec 2026, Approvals v2 design
 * dbd81816 question 3): "The person the agent works for, if they hold it;
 * else the admin."
 *
 * "Hold it" is read on the floors the pod already enforces. A person holds
 * every grant-grammar permission inside their own membership (a grant only
 * ever narrows: effective access = grant ∩ the person's floor), EXCEPT the
 * permissions whose floor is the pod-admin role ({@link ADMIN_FLOOR_PERMISSIONS}):
 * a member allowing one for their agent would change nothing (the read still
 * refuses them), so such a request goes to a pod admin. A pod admin holds all
 * of them. Pure: the caller reads whether the person is a pod admin.
 */

import { covers } from "@synap-core/types/grants";

/**
 * Named permissions whose floor is the pod-admin role. A permission joins
 * only with the read that enforces it:
 *  - `health.read`: the pod health sections (`services/diagnose/health-section.ts`,
 *    `isPodAdmin`): pod-wide numbers no space bounds.
 *  - `perf.read`: the perf report (`services/perf/perf-report.ts`,
 *    `isPodAdmin`): every statement and tool of the pod, with the statements'
 *    text. In no preset: the owner gives it to one agent at a time.
 */
export const HEALTH_READ_PERMISSION = "health.read" as const;
export const PERF_READ_PERMISSION = "perf.read" as const;
export const ADMIN_FLOOR_PERMISSIONS: readonly string[] = [
  HEALTH_READ_PERMISSION,
  PERF_READ_PERMISSION,
];

/** Does this requested permission need the pod-admin role to hold? */
export function isAdminFloorPermission(permission: string): boolean {
  return ADMIN_FLOOR_PERMISSIONS.some((floor) => {
    try {
      return covers(permission, floor) || covers(floor, permission);
    } catch {
      return false;
    }
  });
}

export type AccessRequestDecider = "person" | "admin";

/**
 * Who a request routes to: the person the key works for when they hold every
 * permission it asks, else a pod admin.
 */
export function accessRequestDecider(args: {
  readonly permissions: readonly string[];
  readonly personIsAdmin: boolean;
}): AccessRequestDecider {
  if (args.personIsAdmin) return "person";
  return args.permissions.some(isAdminFloorPermission) ? "admin" : "person";
}
