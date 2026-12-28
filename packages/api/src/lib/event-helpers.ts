/**
 * A proposal's `.requested` line (`logRequested`) and the source vocabulary
 * guard. A fact is owed in its write's transaction (`oweEvent`), never here.
 */

import { recordLogOnly } from "@synap/events";
import { EVENT_SOURCES, type SynapEventSource } from "@synap-core/core";

/**
 * The closed set of valid event sources: `EVENT_SOURCES` (`@synap-core/core`),
 * the vocabulary `SynapEventSchema` validates, never a copy (a copy here would
 * coerce `"external-dispatch"` to `"api"`). `events.source` is a plain `text`
 * column (no DB check constraint), and a raw insert has no Zod gate (unlike
 * `auditLog`), so without a guard an invalid source (e.g. the legacy `"agent"`) drifts
 * silently into the event spine — a class of data-integrity bug that consumers
 * treating `source` as a closed union then mis-handle. `normalizeEventSource`
 * is the ONE place that guarantees a valid value: it maps known legacy aliases
 * to their canonical member and coerces anything else to `"api"` with a warn.
 */
const VALID_EVENT_SOURCES: ReadonlySet<string> = new Set(EVENT_SOURCES);

/** Legacy/business values callers have historically passed as a `source`. */
const EVENT_SOURCE_ALIASES: Record<string, SynapEventSource> = {
  agent: "intelligence", // agent authorship lives on agentUserId, not source
  ai: "intelligence",
  user: "api",
};

export function normalizeEventSource(
  source: string | undefined | null
): SynapEventSource {
  if (!source) return "api";
  if (VALID_EVENT_SOURCES.has(source)) return source as SynapEventSource;
  const aliased = EVENT_SOURCE_ALIASES[source];
  if (aliased) return aliased;
  console.warn(`[Event] coercing unknown event source "${source}" → "api"`);
  return "api";
}

/**
 * Write the `.requested` line a proposal starts from, in the transaction that
 * files the proposal: the two commit together. Returns the line's id, which
 * the proposal keeps. It is a record, never a fact: no reactor hears it.
 */
export async function logRequested(
  userId: string,
  type: `${string}.requested`,
  data: Record<string, unknown>,
  about: {
    subjectType: string;
    subjectId: string;
    source?: string | null;
    metadata?: Record<string, unknown>;
  },
  tx: Parameters<typeof recordLogOnly>[0]
): Promise<string> {
  const { id } = await recordLogOnly(tx, {
    type,
    subjectType: about.subjectType,
    subjectId: about.subjectId,
    userId,
    data,
    source: normalizeEventSource(about.source),
    metadata: about.metadata,
  });
  return id;
}
