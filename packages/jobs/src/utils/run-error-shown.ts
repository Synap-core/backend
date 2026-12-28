/**
 * What a run's error text says to someone who was not judged able to read the
 * run's content (`runContentFor`, @synap/api `services/runs/run-content.ts`):
 * a stable reason code, or that it is not shown. An error text can repeat a
 * record's title or a value; a code never does.
 *
 * Here, not in @synap/api, because a flow's own ledger read (`runs_query`)
 * needs it and jobs cannot import the API.
 */
import { AUTOMATION_SKIP_REASONS } from "@synap-core/types/automations";

export const CONTENT_NOT_SHOWN = "The content is not shown.";

export const RUN_REASON_CODES: ReadonlySet<string> = new Set(
  Object.values(AUTOMATION_SKIP_REASONS)
);

export function runErrorShown<T extends string | null | undefined>(
  error: T
): T | string {
  return !error || RUN_REASON_CODES.has(error) ? error : CONTENT_NOT_SHOWN;
}
