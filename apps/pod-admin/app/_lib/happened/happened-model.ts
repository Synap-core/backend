/**
 * "What happened" over a range (time plan 298c8e20 slice 10), as data: the
 * range a page reads (a named range cut in the viewer's zone, or "on this
 * day"), and one page of the Happened read turned into the ONE timeline row
 * (`happenedLineEntry`, `timeline-model.ts`). Pure: the section and the
 * history tab only draw it.
 *
 * The read is the Hub's Happened: `signals.list({ lens: "history" })`
 * (`readHappened`: the activity ledger and the data events of the scope),
 * `since` = the range's start, `cursor` = its end (strictly older). The rows
 * are grouped and batched by the shared rule (`happenedItems` →
 * `batchHappenedItems`, `@synap-core/types/lens`), the web lens page's own.
 */

import {
  isTimeRangePreset,
  onThisDayRanges,
  resolveRange,
  TIME_RANGE_PRESETS,
  type OnThisDayAgo,
  type TimeRange,
  type TimeRangePreset,
} from "@synap-core/types/time";
import {
  batchHappenedItems,
  happenedItems,
  type LensPageSignal,
} from "@synap-core/types/lens";
import type { WorkEntry } from "@synap-core/types/work-view";
import { happenedLineEntry } from "../timeline/timeline-model";

/** The ranges a Happened chip offers, in menu order. */
export const HAPPENED_RANGES = [...TIME_RANGE_PRESETS, "on-this-day"] as const;
export type HappenedRange = TimeRangePreset | "on-this-day";

/** A space's Happened opens on the last week (the wide cap is a month). */
export const DEFAULT_HAPPENED_RANGE: HappenedRange = "last-7-days";

/** The URL param the range chip writes (`?range=`), on the Home and the tab. */
export const HAPPENED_RANGE_PARAM = "range";

/** A `?range=` value as a range; anything else is the default. */
export function happenedRangeOf(raw: string | null | undefined): HappenedRange {
  if (raw === "on-this-day") return raw;
  return isTimeRangePreset(raw) ? raw : DEFAULT_HAPPENED_RANGE;
}

/** Lines the section draws at rest (founder-approved proposal: at most 8). */
export const HAPPENED_SECTION_ROWS = 8;
/** Signals one read asks for: enough for 8 batched lines and a "more". */
export const HAPPENED_SECTION_READ = 25;
/** Lines one "on this day" day draws. */
export const ON_THIS_DAY_ROWS = 3;
/** Signals one "on this day" day asks for. */
export const ON_THIS_DAY_READ = 6;
/** Signals one page of the history tab asks for (the door's max is 100). */
export const HAPPENED_PAGE_READ = 50;

/** One window a range reads: the range itself, or one day of "on this day". */
export interface HappenedWindow {
  key: string;
  range: TimeRange;
  /** Set for an "on this day" day: how far back it is. */
  ago?: OnThisDayAgo;
}

/** The windows a range reads, in `tz`, as of `now`; newest first. */
export function happenedWindows(
  range: HappenedRange,
  tz: string,
  now: Date = new Date()
): HappenedWindow[] {
  if (range === "on-this-day") {
    return onThisDayRanges(tz, now).map((d) => ({
      key: d.day,
      range: d.range,
      ago: d.ago,
    }));
  }
  return [{ key: range, range: resolveRange(range, tz, now) }];
}

/**
 * The read of one window (`signals.list`, lens history). `cursor` pages the
 * window to older rows; it never runs past the window's start (`since`).
 */
/**
 * Where a Happened reads: a space, or a project (its filed records and its
 * sessions, founder answer "project-activity": `readHappened` reads both the
 * ledger and the events through what is filed in it).
 */
export type HappenedScope = { workspaceId: string } | { projectId: string };

export function happenedReadInput(
  scope: HappenedScope,
  window: TimeRange,
  limit: number,
  cursor?: string
) {
  return {
    lens: "history" as const,
    ...("workspaceId" in scope
      ? { workspaceId: scope.workspaceId }
      : { projectId: scope.projectId }),
    since: window.from.toISOString(),
    // `cursor` = strictly older than: the window's exclusive end at first.
    cursor: cursor ?? window.to.toISOString(),
    limit,
    // A failed half comes back named (`unreadable`) beside the other's rows:
    // one failure never blanks the section (rules/read-performance).
    partial: true,
  };
}

/** The halves a page (or several) could not read; empty = it read whole. */
export function happenedUnreadable(datas: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const d of datas) {
    for (const u of (d as { unreadable?: string[] } | undefined)?.unreadable ??
      [])
      out.add(u);
  }
  return [...out];
}

/**
 * One page of signals → the timeline's rows: the shared work + data items,
 * batched (same actor × act × kind in a run) and each line made the ONE row.
 */
export function happenedEntries(
  signals: readonly LensPageSignal[],
  timeZone: string,
  now?: Date
): WorkEntry[] {
  return batchHappenedItems(happenedItems(signals), { timeZone, now }).flatMap(
    (d) => d.lines.map(happenedLineEntry)
  );
}

/** The next page's cursor: the oldest signal's instant; null when none. */
export function happenedNextCursor(
  signals: readonly LensPageSignal[],
  limit: number
): string | null {
  if (signals.length < limit) return null;
  const oldest = signals[signals.length - 1]?.occurredAt;
  if (!oldest) return null;
  const at = oldest instanceof Date ? oldest : new Date(oldest);
  return Number.isFinite(at.getTime()) ? at.toISOString() : null;
}

/**
 * A project's History page on one range: its Happened "Show all". The
 * default range is encoded by omitting `?range=` (the chip's own rule).
 */
export function projectHistoryHref(
  id: string,
  range: string,
  defaultRange: string
): string {
  const page = `/projects/${encodeURIComponent(id)}/history`;
  return range === defaultRange
    ? page
    : `${page}?${HAPPENED_RANGE_PARAM}=${encodeURIComponent(range)}`;
}
