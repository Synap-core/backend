/**
 * Gmail thread → sync graph mapper (PURE function; no I/O).
 *
 * Input is one item of the `gmail_list_threads` verb: a `threads.list` row
 * expanded with `threads.get?format=metadata` (messages[].id / internalDate /
 * labelIds / headers — the fields Google documents for METADATA format).
 *
 * WHAT A THREAD PRODUCES: its correspondents. Each participant becomes a
 * person (email identity) and, for a corporate domain, a company linked with
 * `works_at` — the SAME `participantsGraph` calendar attendees use, so a person
 * met on an event and emailed later folds into one entity.
 *
 * The thread ITSELF is not materialized: no system profile models an email
 * thread today (a thread is a typed `channel` in the messaging model, and
 * minting a new kind is a schema decision, not a mapper's).
 *
 * RELEVANCE, cheap signals before any LLM:
 *   - only threads the user took part in (a message labelled `SENT`) — mail the
 *     user merely received (newsletters, receipts) is not their network;
 *   - the user's own addresses (the `From` of their SENT messages) are never a
 *     participant;
 *   - automated senders (no-reply@, notifications@ …) are dropped.
 *
 * Those rules live in the `person/correspondents` shape writer; Gmail's field
 * paths in its declared mapping (`google-sync-mappings.ts`).
 */

import type { SyncGraph } from "./sync-graph.js";
import { writeCorrespondentsShape, isShapeSkip } from "./shape-writers.js";
import { GOOGLE_THREAD_MAPPING } from "./google-sync-mappings.js";
import { GOOGLE_PROVIDER } from "./map-gcal-to-graph.js";
import {
  syncKindMappingSchema,
  type CorrespondentsMapping,
} from "./sync-mapping.js";

const THREAD_MAPPING = syncKindMappingSchema.parse(
  GOOGLE_THREAD_MAPPING
) as CorrespondentsMapping;

export interface GmailHeader {
  name?: string;
  value?: string;
}

export interface GmailThreadMessage {
  id?: string;
  internalDate?: string | null;
  labelIds?: string[] | null;
  headers?: GmailHeader[] | null;
}

export interface GmailThreadItem {
  id?: string;
  snippet?: string | null;
  messages?: GmailThreadMessage[] | null;
  /** Set by the verb's expand when the per-thread detail call failed. */
  error?: string;
}

export interface GmailThreadGraph {
  threadId: string;
  graph: SyncGraph;
  /** Latest message time in the thread (ms), for the run's cursor. */
  lastMessageMs: number | null;
}

/**
 * Map ONE expanded Gmail thread to its correspondent graph. Returns null when
 * the thread has no id, its detail failed, or the user never wrote in it.
 */
export function mapGmailThreadToGraph(
  item: GmailThreadItem
): GmailThreadGraph | null {
  const written = writeCorrespondentsShape(
    THREAD_MAPPING,
    item,
    GOOGLE_PROVIDER
  );
  if (isShapeSkip(written)) return null;
  return {
    threadId: written.externalId,
    graph: written.graph,
    lastMessageMs: written.lastMessageMs,
  };
}
