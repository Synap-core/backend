/**
 * `synap_get_timeline` over a RANGE (time plan 298c8e20 slice 10, D1): "what
 * happened on X between two dates". It reads ONE door, tRPC `events.window`
 * (frame contract 33's `events.window`), through a Hub caller context, so the
 * caps (`TIME_READ_CAPS.happened`, scaled by how narrow the read is), the
 * named-subjects gate, the visibility floor and the keyset paging are that
 * door's, never a second read path. This module only turns the tool's words
 * into the door's input: a named range or two ends, cut in the reader's zone.
 *
 * Not here yet: a project (`projectId`). How a project reads what happened is
 * the founder's choice (ask "project-activity" on session 9c36edea); events
 * carry no project, so the tool refuses one rather than guess.
 */

import {
  isTimeRangePreset,
  onThisDayRanges,
  rangeEndIn,
  resolveRange,
  TIME_RANGE_PRESETS,
  type OnThisDayAgo,
  type TimeRange,
} from "@synap-core/types/time";
import {
  EVENTS_WINDOW_DEFAULT_LIMIT,
  type EventsWindowAnswer,
} from "@synap-core/types/cell-bridge";

/** The presets the tool takes: the named ranges, and "on this day". */
export const TIMELINE_PRESETS = [...TIME_RANGE_PRESETS, "on-this-day"] as const;
export type TimelinePreset = (typeof TIMELINE_PRESETS)[number];

/** What things are when `subjectIds` names them and `subjectTypes` does not. */
export const TIMELINE_DEFAULT_SUBJECT_TYPES = ["entity", "document"] as const;

/** Rows per day of "on this day" (each day is its own one-day window). */
export const ON_THIS_DAY_DEFAULT_LIMIT = 5;

/** The tool's range arguments, as the door parsed them. */
export interface TimelineWindowArgs {
  from?: string;
  to?: string;
  preset?: string;
  workspaceId?: string;
  sessionId?: string;
  subjectIds?: string[];
  subjectTypes?: string[];
  types?: string[];
  cursor?: string;
  goalId?: string;
  pr?: string;
  /** Not a range scope yet: the tool's input has no such field; refused if sent. */
  projectId?: unknown;
}

/** True when the call asks for a range (and so reads `events.window`). */
export function asksTimelineWindow(args: TimelineWindowArgs): boolean {
  return (
    args.from !== undefined ||
    args.to !== undefined ||
    args.preset !== undefined
  );
}

/** The scope a range read narrows to; `events.window`'s own fields. */
export interface TimelineWindowScope {
  workspaceId?: string;
  sessionId?: string;
  subjectIds?: string[];
  subjectTypes?: string[];
  types?: string[];
}

export type TimelineWindowPlan =
  | {
      ok: true;
      mode: "range";
      range: TimeRange;
      scope: TimelineWindowScope;
      cursor?: string;
      limit: number;
    }
  | {
      ok: true;
      mode: "on-this-day";
      days: Array<{ ago: OnThisDayAgo; day: string; range: TimeRange }>;
      scope: TimelineWindowScope;
      limit: number;
    }
  | { ok: false; error: string };

const clean = (list: string[] | undefined) => {
  const kept = (list ?? []).map((s) => s.trim()).filter(Boolean);
  return kept.length ? [...new Set(kept)] : undefined;
};

/**
 * The tool's range arguments → what `events.window` is asked, or why not.
 * Pure: the zone and the clock are given. `confinedWorkspaceId` is the space
 * a bound key is pinned to: its reads stay there.
 */
export function planTimelineWindow(
  args: TimelineWindowArgs,
  opts: { timeZone: string; now: Date; confinedWorkspaceId?: string }
): TimelineWindowPlan {
  if (args.goalId || args.pr) {
    return {
      ok: false,
      error:
        "A range reads what happened in a space, a session or named things: pass `workspaceId`, `sessionId` or `subjectIds` with it, not `goalId` or `pr` (read those without a range).",
    };
  }
  if (args.projectId) {
    return {
      ok: false,
      error:
        "A range cannot be narrowed to a project yet: what happened is recorded on things and spaces, not projects. Pass the project's things as `subjectIds`, or its space as `workspaceId`.",
    };
  }
  const workspaceId = args.workspaceId?.trim() || undefined;
  if (
    opts.confinedWorkspaceId &&
    workspaceId &&
    workspaceId !== opts.confinedWorkspaceId
  ) {
    return {
      ok: false,
      error: `This key is confined to workspace ${opts.confinedWorkspaceId}; read that space (omit workspaceId).`,
    };
  }
  const subjectIds = clean(args.subjectIds);
  const scope: TimelineWindowScope = {
    workspaceId: opts.confinedWorkspaceId ?? workspaceId,
    sessionId: args.sessionId?.trim() || undefined,
    subjectIds,
    // Named things are read through the subject index, whose leading column
    // is the subject TYPE: `events.window` refuses ids without their types.
    subjectTypes:
      clean(args.subjectTypes) ??
      (subjectIds ? [...TIMELINE_DEFAULT_SUBJECT_TYPES] : undefined),
    types: clean(args.types),
  };
  const tz = opts.timeZone;

  if (args.preset !== undefined) {
    if (args.from !== undefined || args.to !== undefined) {
      return {
        ok: false,
        error: "Pass a `preset` or `from`/`to`, not both.",
      };
    }
    if (args.preset === "on-this-day") {
      if (args.cursor) {
        return {
          ok: false,
          error:
            "`on-this-day` reads one short page per day; to page one day, ask it as `from`/`to` (that day) with the cursor.",
        };
      }
      return {
        ok: true,
        mode: "on-this-day",
        days: onThisDayRanges(tz, opts.now),
        scope,
        limit: ON_THIS_DAY_DEFAULT_LIMIT,
      };
    }
    if (!isTimeRangePreset(args.preset)) {
      return {
        ok: false,
        error: `Unknown preset "${args.preset}". Use one of: ${TIMELINE_PRESETS.join(", ")}.`,
      };
    }
    return {
      ok: true,
      mode: "range",
      range: resolveRange(args.preset, tz, opts.now),
      scope,
      ...(args.cursor ? { cursor: args.cursor } : {}),
      limit: EVENTS_WINDOW_DEFAULT_LIMIT,
    };
  }

  if (args.from === undefined) {
    return {
      ok: false,
      error:
        "A range needs `from` (an ISO instant, or a day YYYY-MM-DD read in your time zone); `to` defaults to now.",
    };
  }
  const from = rangeEndIn(args.from, "from", tz);
  const to = args.to === undefined ? opts.now : rangeEndIn(args.to, "to", tz);
  if (!from || !to) {
    return {
      ok: false,
      error:
        "`from` and `to` are ISO instants (2026-10-01T08:00:00Z) or days (2026-10-01); a day as `to` includes that day.",
    };
  }
  return {
    ok: true,
    mode: "range",
    range: { from, to },
    scope,
    ...(args.cursor ? { cursor: args.cursor } : {}),
    limit: EVENTS_WINDOW_DEFAULT_LIMIT,
  };
}

/** The one door: `events.window`, as the caller. */
export type WindowRead = (
  input: TimelineWindowScope & {
    from: Date;
    to: Date;
    cursor?: string;
    limit: number;
  }
) => Promise<EventsWindowAnswer>;

/** One page of a range, as the tool answers it. */
function pageOf(answer: EventsWindowAnswer) {
  return {
    items: answer.items,
    nextCursor: answer.nextCursor,
    // More happened in the range than this page holds: page with `cursor`.
    truncated: answer.nextCursor !== null,
  };
}

/** Run a plan against the door. A failed read throws: never an empty answer. */
export async function runTimelineWindow(
  plan: Extract<TimelineWindowPlan, { ok: true }>,
  read: WindowRead,
  timeZone: string
) {
  if (plan.mode === "range") {
    const answer = await read({
      ...plan.scope,
      from: plan.range.from,
      to: plan.range.to,
      ...(plan.cursor ? { cursor: plan.cursor } : {}),
      limit: plan.limit,
    });
    return {
      from: answer.from,
      to: answer.to,
      timeZone,
      ...pageOf(answer),
    };
  }
  // One-day windows, read together; one failed day fails the answer.
  const days = await Promise.all(
    plan.days.map(async (d) => ({
      ago: d.ago,
      day: d.day,
      ...pageOf(
        await read({
          ...plan.scope,
          from: d.range.from,
          to: d.range.to,
          limit: plan.limit,
        })
      ),
    }))
  );
  return {
    preset: "on-this-day" as const,
    timeZone,
    daysRead: days.length,
    // A day where nothing happened is left out; `daysRead` says how many were read.
    days: days.filter((d) => d.items.length > 0),
  };
}
