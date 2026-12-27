/**
 * The raw `events` insert (`logEvent`) and the source vocabulary guard.
 * A fact is owed in its write's transaction (`oweEvent`), never logged here.
 */

import { db } from "@synap/database";
import { events } from "@synap/database/schema";
import { randomUUID } from "crypto";
import { EVENT_SOURCES } from "@synap-core/core";

/**
 * The closed set of valid event sources: `EVENT_SOURCES` (`@synap-core/core`),
 * the vocabulary `SynapEventSchema` validates, never a copy (a copy here would
 * coerce `"external-dispatch"` to `"api"`). `events.source` is a plain `text`
 * column (no DB check constraint), and THIS raw-insert path has no Zod gate
 * (unlike `auditLog`),
 * so without a guard an invalid source (e.g. the legacy `"agent"`) drifts
 * silently into the event spine — a class of data-integrity bug that consumers
 * treating `source` as a closed union then mis-handle. `normalizeEventSource`
 * is the ONE place that guarantees a valid value: it maps known legacy aliases
 * to their canonical member and coerces anything else to `"api"` with a warn.
 */
const VALID_EVENT_SOURCES: ReadonlySet<string> = new Set(EVENT_SOURCES);

/** Legacy/business values callers have historically passed as a `source`. */
const EVENT_SOURCE_ALIASES: Record<string, string> = {
  agent: "intelligence", // agent authorship lives on agentUserId, not source
  ai: "intelligence",
  user: "api",
};

export function normalizeEventSource(
  source: string | undefined | null
): string {
  if (!source) return "api";
  if (VALID_EVENT_SOURCES.has(source)) return source;
  const aliased = EVENT_SOURCE_ALIASES[source];
  if (aliased) return aliased;
  console.warn(`[Event] coercing unknown event source "${source}" → "api"`);
  return "api";
}

/**
 * Base event logging function.
 *
 * Returns the id of the inserted event so callers (e.g. the permission gate)
 * can link the proposal back to the originating `.requested` event on the
 * spine. The id is pre-generated rather than read back via `.returning()`
 * because `events` has a composite PK (id, timestamp).
 */
export async function logEvent(
  userId: string,
  type: string,
  data: Record<string, any>,
  options?: {
    subjectId?: string;
    subjectType?: string;
    metadata?: Record<string, any>;
    source?: string;
    /**
     * The row's id and timestamp, when the fact is also OWED (`oweEvent`,
     * durable-events plan E2): the owed event's id and time, so this row IS
     * the fact's one `events` row and its delivery appends nothing more
     * (`events` is keyed on (id, timestamp)). Default: a fresh id, now.
     */
    id?: string;
    timestamp?: Date;
  },
  /**
   * Optional executor — pass a Drizzle transaction handle to append the event
   * inside an open transaction (so the `.requested` append and the proposal
   * INSERT commit atomically). Defaults to the module-level `db`.
   */
  executor: Pick<typeof db, "insert"> = db
): Promise<string> {
  const eventId = options?.id ?? randomUUID();
  await executor.insert(events).values({
    id: eventId,
    userId,
    type,
    data,
    subjectId: options?.subjectId || "unknown",
    subjectType: options?.subjectType || "unknown",
    metadata: options?.metadata || {},
    source: normalizeEventSource(options?.source),
    timestamp: options?.timestamp ?? new Date(),
  });

  console.log(`[Event] ${type}`, { userId, subjectId: options?.subjectId });

  return eventId;
}
