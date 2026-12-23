/**
 * Gmail thread → sync graph mapper (PURE function; no I/O).
 *
 * Input is one item of the `gmail_list_threads` verb: a `threads.list` row
 * expanded with `threads.get?format=metadata` (messages[].id / internalDate /
 * labelIds / headers — the fields Google documents for METADATA format), and,
 * on a run that writes the thread, `detail`: the `gmail_get_thread` read of it
 * (format=full: each message's body as text, HTML converted to markdown).
 *
 * WHAT A THREAD PRODUCES (founder rule, 17 Dec 2026: the base data first):
 *   - its OWN record: a channel keyed by the thread id, with every message
 *     (direction, sender, time, body);
 *   - its correspondents, extracted from it: each participant a person (email
 *     identity) and, for a corporate domain, a company linked with `works_at`
 *     — the SAME `participantsGraph` calendar attendees use, so a person met
 *     on an event and emailed later folds into one entity. Each is extracted
 *     from the last message it appears in.
 *
 * RELEVANCE of the correspondents, cheap signals before any LLM:
 *   - only threads the user took part in (a message labelled `SENT`) — mail the
 *     user merely received (newsletters, receipts) is not their network;
 *   - the user's own addresses (the `From` of their SENT messages) are never a
 *     participant;
 *   - automated senders (no-reply@, notifications@ …) are dropped.
 *
 * Those rules live in the `channel/thread` shape writer; Gmail's field paths
 * in its declared mapping (`google-sync-mappings.ts`).
 */

import type { SyncChannelRecord, SyncGraph } from "./sync-graph.js";
import { writeThreadShape, isShapeSkip } from "./shape-writers.js";
import { GOOGLE_THREAD_MAPPING } from "./google-sync-mappings.js";
import { GOOGLE_PROVIDER } from "./map-gcal-to-graph.js";
import { syncKindMappingSchema, type ThreadMapping } from "./sync-mapping.js";

const THREAD_MAPPING = syncKindMappingSchema.parse(
  GOOGLE_THREAD_MAPPING
) as ThreadMapping;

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

/** One message of the `gmail_get_thread` read. */
export interface GmailFullMessage {
  id?: string | null;
  body?: string;
  bodyFormat?: "text" | "markdown" | "none";
  truncated?: boolean;
}

export interface GmailThreadItem {
  id?: string;
  snippet?: string | null;
  messages?: GmailThreadMessage[] | null;
  /** Set by the verb's expand when the per-thread detail call failed. */
  error?: string;
  /** The full-content read of this thread, or `{ error }` when it failed. */
  detail?: { messages?: GmailFullMessage[] } | { error: string };
}

export interface GmailThreadGraph {
  threadId: string;
  /** The thread's own record: a channel with its messages. */
  record: SyncChannelRecord;
  graph: SyncGraph;
  /** Latest message time in the thread (ms), for the run's cursor. */
  lastMessageMs: number | null;
}

/**
 * Map ONE expanded Gmail thread to its record and correspondent graph.
 * Returns null when the thread has no id or message, or a read of it failed.
 */
export function mapGmailThreadToGraph(
  item: GmailThreadItem
): GmailThreadGraph | null {
  const written = writeThreadShape(THREAD_MAPPING, item, GOOGLE_PROVIDER);
  if (isShapeSkip(written)) return null;
  return {
    threadId: written.externalId,
    record: written.record,
    graph: written.graph,
    lastMessageMs: written.lastMessageMs,
  };
}
