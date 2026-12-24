/**
 * What a matched event's refresh writes (pure; the `google`/`event` kind's
 * `refreshExisting` runs it in the landing's transaction).
 */
import { pickNextOccurrence } from "./sync-graph.js";

/** Event properties a later sync may legitimately change. */
const VOLATILE_EVENT_PROPERTIES = [
  "startDate",
  "endDate",
  "isAllDay",
  "location",
  "calendarLink",
  "description",
  "attendees",
  "nextOccurrence",
  "recurrence",
] as const;

/** A series' properties that date ONE occurrence: kept when the stored one is still the next. */
const SERIES_DATE_PROPERTIES = new Set<string>([
  "startDate",
  "endDate",
  "isAllDay",
  "nextOccurrence",
]);

/** Same JSON value (a refresh writes only what differs). */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * What a refresh writes: each volatile property whose value differs from the
 * stored one (an event read again unchanged writes nothing, so it owes no
 * fact: defect 4). A series keeps its stored dates while they still name its
 * next occurrence (`pickNextOccurrence`): a page that read a later
 * occurrence never moves it back.
 */
export function eventRefreshPatch(
  stored: Record<string, unknown>,
  incoming: Record<string, unknown>,
  now: number = Date.now()
): Record<string, unknown> {
  const keepStoredDates =
    incoming.recurring === true &&
    pickNextOccurrence(stored.nextOccurrence, incoming.nextOccurrence, now) ===
      "a" &&
    stored.nextOccurrence !== undefined;
  const patch: Record<string, unknown> = {};
  for (const key of VOLATILE_EVENT_PROPERTIES) {
    if (incoming[key] === undefined) continue;
    if (keepStoredDates && SERIES_DATE_PROPERTIES.has(key)) continue;
    if (!sameValue(stored[key], incoming[key])) patch[key] = incoming[key];
  }
  return patch;
}
