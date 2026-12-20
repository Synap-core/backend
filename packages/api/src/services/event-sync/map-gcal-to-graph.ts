/**
 * Google Calendar item → sync graph mapper (PURE function; no I/O).
 *
 * Each GCal item becomes a Synap `event` entity (the SAME shape event-sync's
 * `normalizeEntity` reads — startDate/endDate/calendarLink/location), so the
 * source-A mirror pass pushes it to a native Discord scheduled event with NO
 * direct Google→Discord path. Attendees become people (email identity) and, for
 * a corporate domain, a company — through the shared `participantsGraph`, so a
 * person met on an event and later emailed is the SAME ref in one run.
 *
 * The event's upsert identity is `(google, <googleEventId>)` — byte-compatible
 * with the external links the previous per-event importer registered, so an
 * event imported before this door still matches exactly. Its `url` is the
 * event's `htmlLink` from the API response (never constructed).
 */

import type { SyncGraph } from "./sync-graph.js";
import {
  writeEventShape,
  eventShapeRef,
  isShapeSkip,
} from "./shape-writers.js";
import { GOOGLE_EVENT_MAPPING } from "./google-sync-mappings.js";
import { syncKindMappingSchema, type EventMapping } from "./sync-mapping.js";

export const GOOGLE_PROVIDER = "google";

const EVENT_MAPPING = syncKindMappingSchema.parse(
  GOOGLE_EVENT_MAPPING
) as EventMapping;

// ── Google Calendar `events.list` item (fields we consume) ─────────────────────
export interface GCalAttendee {
  email?: string;
  displayName?: string;
  /** Google flags the calendar owner's own attendee row. We skip it (would mint a person for the pod owner). */
  self?: boolean;
  /** Meeting rooms / equipment are resources, not people. */
  resource?: boolean;
  organizer?: boolean;
  responseStatus?: string;
}

export interface GCalItem {
  id?: string;
  /** An occurrence of a recurring event: the series it belongs to. */
  recurringEventId?: string;
  summary?: string;
  /** "confirmed" | "tentative" | "cancelled". */
  status?: string;
  /** { dateTime } for timed events, { date } for all-day events (or a bare ISO string). */
  start?: unknown;
  end?: unknown;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  description?: string;
  attendees?: GCalAttendee[] | null;
}

export interface GcalGraph {
  googleEventId: string;
  /** The event's ref inside `graph`. */
  eventRef: string;
  graph: SyncGraph;
  /** True when the Google start had a `date` (no time) → all-day. */
  isAllDay: boolean;
}

/** Extract an ISO time from a Google Calendar start/end field. */
export function gcalTime(t: unknown): string | undefined {
  if (!t) return undefined;
  if (typeof t === "string") return t.trim() || undefined;
  const obj = t as { dateTime?: string; date?: string };
  return obj.dateTime?.trim() || obj.date?.trim() || undefined;
}

/** A Google start is all-day when it carries a `date` and no `dateTime`. */
export function isAllDayStart(t: unknown): boolean {
  if (!t || typeof t === "string") return false;
  const obj = t as { dateTime?: string; date?: string };
  return !obj.dateTime && !!obj.date;
}

/**
 * Layer-2 cross-source dedup key half: the title, normalized (lowercased, trimmed,
 * inner whitespace collapsed). Paired with a start-time bucket so that recurring
 * SAME-TITLE events (which the weak identity path would wrongly collapse) stay
 * DISTINCT — the bucket differs per occurrence.
 */
export function normalizeEventTitle(title: string | null | undefined): string {
  return (title ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Layer-2 dedup key half: the start-time bucket as a `[gte, lt)` ISO window.
 * Timed events truncate to the HOUR; all-day events (Google `start.date`, no
 * time) truncate to the DAY — an all-day event has no meaningful hour, so an
 * hour bucket would fragment it. Returns null when the start is unparseable.
 */
export function startBucketWindow(
  startDate: string,
  isAllDay: boolean
): { gte: string; lt: string } | null {
  const ms = Date.parse(startDate);
  if (Number.isNaN(ms)) return null;
  const span = isAllDay ? 24 * 3_600_000 : 3_600_000;
  const floor = Math.floor(ms / span) * span;
  return {
    gte: new Date(floor).toISOString(),
    lt: new Date(floor + span).toISOString(),
  };
}

export function eventRef(googleEventId: string): string {
  return eventShapeRef(googleEventId);
}

/**
 * Map ONE Google Calendar item to a sync graph. Deterministic + pure.
 * Returns null when the item has no id, no parseable start, or is cancelled
 * (nothing to mirror). The rules live in the `event` shape writer; Google's
 * field paths in its declared mapping (`google-sync-mappings.ts`).
 */
export function mapGcalToGraph(item: GCalItem): GcalGraph | null {
  const written = writeEventShape(EVENT_MAPPING, item, GOOGLE_PROVIDER);
  if (isShapeSkip(written)) return null;
  return {
    googleEventId: written.externalId,
    eventRef: written.ref,
    graph: written.graph,
    isAllDay: written.isAllDay,
  };
}
