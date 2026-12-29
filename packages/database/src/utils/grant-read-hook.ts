/**
 * W1 — the grant clause, reachable from database-level visibility helpers.
 *
 * The clause itself lives in `@synap/api` (`access/grant-read.ts`, it needs the
 * per-table subject map and the project lens), which this package must not
 * import. The API REGISTERS it at load (`registerGrantReadProvider`), the same
 * pattern as `onApiKeysRevoked`; helpers here call `grantReadClauseFor(column)`.
 * A process that registers nothing (realtime, a script) carries no key grant,
 * so it adds no clause. If a SCOPED grant ever reaches such a process the
 * clause is deny-all: an unregistered provider must never read as "no limit".
 *
 * Imported by the API through its own subpath (`@synap/database/grant-read-hook`)
 * so a test that mocks the `@synap/database` barrel still loads the real hook.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  getRequestGrant,
  getRequestPersonGrant,
  isFullAccessGrant,
} from "./request-write-context.js";

/**
 * The turn's own channel (`getTurnChannelId`), re-exported here so the API's
 * grant clause reads it through this subpath, as it does the hook: a test that
 * mocks the `@synap/database` barrel still gets the real reader.
 */
export { getTurnChannelId } from "./request-write-context.js";
/**
 * The outside AI that started this AI-service turn (`caller_agent`), through
 * this subpath for the same reason: the write gate reads it on every agent
 * write, and many tests mock the barrel without it.
 */
export { getTurnCallerAgentUserId } from "./request-write-context.js";
/**
 * The request's person grant (team roles, 0595), through this subpath for the
 * same reason: the API's read clause ANDs it on every scoped read.
 */
export { getRequestPersonGrant } from "./request-write-context.js";

/**
 * `userId`: the person the read is FOR, when the caller knows it. A clause that
 * must read another table under that person's own floor (a pod-wide edge reads
 * its two ends: `podWideLinkWhere`) fails closed without it.
 */
type Provider = (table: object, userId?: string) => SQL | undefined;
let provider: Provider | null = null;

/** The API registers its grant clause builder once at load. */
export function registerGrantReadProvider(fn: Provider): void {
  provider = fn;
}

/** The request's grant clause for the table that owns `column`, if any. */
export function grantReadClauseFor(
  column: unknown,
  userId?: string
): SQL | undefined {
  if (!provider) {
    const grant = getRequestGrant();
    // A person narrowed by a team role (0595) fails closed the same way.
    return (grant && !isFullAccessGrant(grant)) || getRequestPersonGrant()
      ? sql`false`
      : undefined;
  }
  const table = (column as { table?: object } | null)?.table;
  return table ? provider(table, userId) : undefined;
}
