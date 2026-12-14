/**
 * The audit log's read: what it asks the pod, and what keeps it live.
 *
 * ACTIONS. `system.listAuditLogs` filters on `actions[]` in the database.
 * The page used to send only the first selected action and drop the rest on
 * the rows already fetched, so a page of 50 held only the first action's rows
 * (and the other actions' rows were missing, not filtered). Every selected
 * action is sent.
 *
 * LIVE. The log refreshed on a 60 s timer, whether anything happened or not.
 * It now refreshes when the pod pushes a change it may list, on the console's
 * one socket (`useAttentionLive`, `attention-live.ts`), through THE coalesced
 * refresh (`@synap-core/types/live`): the first push at once, then at most one
 * refresh a minute, never while the read is in flight. The socket hears only
 * the person's own room (a proposal arrived or was decided, a pod-wide record
 * changed): what happens inside a space is not pushed to it, so the 5-minute
 * fallback poll (`NEEDS_YOU_POLL_MS`) carries those.
 */
import type { LiveRead } from "../../components/attention-live";
import type { PresenceMissingLens } from "./presence-missing-link";
import { presenceMissingQuery } from "./presence-missing-link";
import type { AuditFilters } from "./filter-bar";

/** The pushes the person's room carries that may add an audit row. */
export const AUDIT_LIVE_EVENTS = [
  "notification:new",
  "proposal:reviewed",
  "entity:created",
  "entity:updated",
  "entity:deleted",
] as const;

/**
 * At most one refresh a minute: a pod-wide read of the event log, so never
 * faster than the timer it replaces, and while agents write it refreshes
 * once a minute instead of once per push.
 */
export const AUDIT_REFRESH_WINDOW_MS = 60_000;

/** The tRPC path of the audit read, for the in-flight check. */
export const AUDIT_READ_PATH = ["system", "listAuditLogs"] as const;

/** The audit read, kept live by the console's socket. */
export function auditLiveRead(options: {
  invalidate: () => Promise<void> | void;
  busy: () => boolean;
}): LiveRead {
  return {
    events: AUDIT_LIVE_EVENTS,
    refresh: () => void options.invalidate(),
    windowMs: AUDIT_REFRESH_WINDOW_MS,
    busy: options.busy,
  };
}

export const AUDIT_PAGE_SIZE = 50;

/**
 * What the page asks `system.listAuditLogs`. A workspace or a person is sent
 * when exactly one is selected (several are filtered on the rows); every
 * selected action is sent.
 */
export function auditQueryInput(
  filters: AuditFilters,
  page: number,
  lens: PresenceMissingLens | null
) {
  return {
    workspaceId:
      filters.workspaceIds.length === 1 ? filters.workspaceIds[0] : undefined,
    userId: filters.userIds.length === 1 ? filters.userIds[0] : undefined,
    subjectType: filters.subjectType || undefined,
    actions: filters.actions.length > 0 ? [...filters.actions] : undefined,
    fromDate: filters.fromDate,
    toDate: filters.toDate,
    limit: AUDIT_PAGE_SIZE,
    offset: page * AUDIT_PAGE_SIZE,
    presenceMissing: presenceMissingQuery(lens),
  };
}
