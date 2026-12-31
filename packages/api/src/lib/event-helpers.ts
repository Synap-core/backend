/**
 * A proposal's `.requested` line (`logRequested`) and the source vocabulary
 * guard. A fact is owed in its write's transaction (`oweEvent`), never here.
 */

import {
  ACTS_WITH_ACCOUNT_OF_KEY,
  personalRequestOwner,
} from "@synap/database";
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

/**
 * What a request's event line holds. The line is read by the space's members,
 * so a request that is one person's alone (`personalRequestOwner`) is written
 * as its type and whom it is for: its content is on the request, which only
 * that person reads.
 */
export function requestEventData(
  request: {
    targetType: string;
    proposalType: string;
    /** The person the request is filed for. */
    userId: string;
    data: unknown;
    /** Its space (a request in no space about private records is its person's). */
    workspaceId?: string | null;
  },
  content: Record<string, unknown>
): Record<string, unknown> {
  // The stamp is the filing door's alone: a caller's value is not read.
  const data =
    request.data && typeof request.data === "object"
      ? Object.fromEntries(
          Object.entries(request.data).filter(
            ([key]) => key !== ACTS_WITH_ACCOUNT_OF_KEY
          )
        )
      : request.data;
  const owner = personalRequestOwner({
    targetType: request.targetType,
    proposalType: request.proposalType,
    subjectUserId: request.userId,
    data,
    workspaceId: request.workspaceId ?? null,
    createdBy: request.userId,
  });
  return owner === undefined
    ? content
    : { proposalType: request.proposalType, forUserId: owner };
}
