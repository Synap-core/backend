/**
 * A document's time, as data (time-dimension plan 3c716c27 §3, founder
 * 6 Dec 2026: one feed with filters). Pure: `time-panel.tsx` reads, this
 * folds, `time-panel-view.tsx` draws.
 *
 * Four sources, each read by a door that already exists, each allowed to fail
 * alone (a failed source is said, never folded into "nothing happened"):
 *   - the changes WAITING on it (`proposals.list` by target, pending);
 *   - its past requests and their decisions (`activity.list({subject})`),
 *     folded into acts by `historyActs`, the ONE derivation the object's
 *     history line uses (one act, one row; who filed, who decided);
 *   - its versions (`documents.listVersions`);
 *   - its open comment threads (`comments.list`).
 *
 * The feed is newest first, grouped by the viewer's calendar day; a waiting
 * change is always on top (the present before the past). Filters only narrow.
 */

import { calendarDayIn, type ActivityRow } from "@synap-core/types/activity";
import { historyActs, type HistoryAct } from "../history/history-line-model";

/** Rows drawn before "Show all" (the preview: a short feed, then the rest). */
export const TIME_SHOWN = 8;
/** Versions and acts one read asks for. */
export const TIME_VERSIONS_READ = 20;

export const TIME_FILTERS = ["all", "comments", "changes", "versions"] as const;
export type TimeFilter = (typeof TIME_FILTERS)[number];

/** Who a row names: a person or an agent, "you" when the viewer. */
export interface TimeActor {
  kind: "person" | "agent" | "pod";
  name: string | null;
  you: boolean;
}

export type TimeRow =
  | {
      kind: "waiting";
      key: string;
      at: string;
      actor: TimeActor;
      /** The request's page: where it is decided. */
      proposalId: string;
      heading: string;
      session: { id: string; title: string } | null;
    }
  | {
      kind: "act";
      key: string;
      at: string;
      act: HistoryAct;
    }
  | {
      kind: "version";
      key: string;
      at: string;
      actor: TimeActor;
      message: string | null;
      version: number;
    }
  | {
      kind: "comment";
      key: string;
      at: string;
      actor: TimeActor;
      quote: string;
      replies: number;
    };

/** The filter a row belongs to (`all` holds every row). */
export function filterOf(row: TimeRow): Exclude<TimeFilter, "all"> {
  switch (row.kind) {
    case "comment":
      return "comments";
    case "version":
      return "versions";
    case "waiting":
    case "act":
      return "changes";
  }
}

/** The slice of a waiting `proposals.list` row the feed reads. */
export interface WaitingFacts {
  id: string;
  createdAt?: Date | string | null;
  heading: string;
  actor: TimeActor;
  session: { id: string; title: string } | null;
}

/** The slice of a `documents.listVersions` row the feed reads. */
export interface VersionFacts {
  id: string;
  version: number;
  message: string | null;
  author: string;
  createdBy: string;
  authorName: string | null;
  createdAt: Date | string;
}

/** The slice of a `comments.list` thread the feed reads. */
export interface ThreadFacts {
  id: string;
  content: string;
  userId: string;
  authorType: string;
  timestamp: Date | string;
  replyCount: number;
}

const iso = (d: Date | string | null | undefined): string => {
  if (!d) return "";
  const t = d instanceof Date ? d : new Date(d);
  return Number.isNaN(t.getTime()) ? "" : t.toISOString();
};

/** A version row's author: an agent, the pod's own checkpoint, or a person. */
export function versionActor(
  v: VersionFacts,
  viewerId: string | null
): TimeActor {
  if (v.author === "ai")
    return { kind: "agent", name: v.authorName, you: false };
  if (v.author === "system") return { kind: "pod", name: null, you: false };
  return {
    kind: "person",
    name: v.authorName,
    you: viewerId !== null && v.createdBy === viewerId,
  };
}

/** A thread's author, from the pod's author type and the viewer's id. */
export function threadActor(
  t: ThreadFacts,
  viewerId: string | null
): TimeActor {
  if (t.authorType === "ai" || t.authorType === "agent")
    return { kind: "agent", name: null, you: false };
  return {
    kind: "person",
    name: null,
    you: viewerId !== null && t.userId === viewerId,
  };
}

/** One source's answer, or why there is none. */
export type Source<T> =
  | { status: "loading" }
  | { status: "failed"; retry: () => void }
  | { status: "ok"; items: T[] };

export interface TimeSources {
  waiting: Source<WaitingFacts>;
  /** `activity.list` rows. */
  acts: Source<ActivityRow>;
  versions: Source<VersionFacts>;
  comments: Source<ThreadFacts>;
}

export const SOURCE_KEYS = ["waiting", "acts", "versions", "comments"] as const;
export type SourceKey = (typeof SOURCE_KEYS)[number];

export interface TimeModel {
  /** Newest first, a waiting change before every past row. */
  rows: TimeRow[];
  /** Sources that failed: said per source, the rest still shown. */
  failed: Array<{ key: SourceKey; retry: () => void }>;
  /** Sources still loading. */
  loading: SourceKey[];
  /** Every source answered: the feed is whole. */
  settled: boolean;
  counts: Record<TimeFilter, number>;
  /** Rows waiting on the viewer (for the head's count). */
  waitingCount: number;
}

/** Fold the four sources into the feed. */
export function timeModel(
  sources: TimeSources,
  viewerId: string | null
): TimeModel {
  const failed: TimeModel["failed"] = [];
  const loading: SourceKey[] = [];
  for (const key of SOURCE_KEYS) {
    const s = sources[key];
    if (s.status === "failed") failed.push({ key, retry: s.retry });
    else if (s.status === "loading") loading.push(key);
  }
  const waitingItems =
    sources.waiting.status === "ok" ? sources.waiting.items : [];
  const waitingIds = new Set(waitingItems.map((w) => w.id));

  const waitingRows: TimeRow[] = waitingItems
    .map((w) => ({
      kind: "waiting" as const,
      key: `waiting:${w.id}`,
      at: iso(w.createdAt),
      actor: w.actor,
      proposalId: w.id,
      heading: w.heading,
      session: w.session,
    }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const past: TimeRow[] = [];
  if (sources.acts.status === "ok") {
    for (const act of historyActs(sources.acts.items, waitingIds))
      past.push({ kind: "act", key: `act:${act.key}`, at: act.at, act });
  }
  if (sources.versions.status === "ok") {
    for (const v of sources.versions.items)
      past.push({
        kind: "version",
        key: `version:${v.id}`,
        at: iso(v.createdAt),
        actor: versionActor(v, viewerId),
        message: v.message?.trim() ? v.message.trim() : null,
        version: v.version,
      });
  }
  if (sources.comments.status === "ok") {
    for (const c of sources.comments.items)
      past.push({
        kind: "comment",
        key: `comment:${c.id}`,
        at: iso(c.timestamp),
        actor: threadActor(c, viewerId),
        quote: c.content,
        replies: c.replyCount,
      });
  }
  const time = (r: TimeRow) => {
    const t = Date.parse(r.at);
    return Number.isFinite(t) ? t : 0;
  };
  past.sort((a, b) => time(b) - time(a));

  const rows = [...waitingRows, ...past];
  const counts: Record<TimeFilter, number> = {
    all: rows.length,
    comments: 0,
    changes: 0,
    versions: 0,
  };
  for (const r of rows) counts[filterOf(r)] += 1;
  return {
    rows,
    failed,
    loading,
    settled: failed.length === 0 && loading.length === 0,
    counts,
    waitingCount: waitingRows.length,
  };
}

/** The rows a filter shows. */
export function filteredRows(
  rows: readonly TimeRow[],
  filter: TimeFilter
): TimeRow[] {
  return filter === "all"
    ? [...rows]
    : rows.filter((r) => filterOf(r) === filter);
}

export interface TimeDay {
  key: string;
  /** `waiting` | `today` | `yesterday` | an ISO day, drawn by the date door. */
  day: { kind: "waiting" | "today" | "yesterday" | "date"; at: string };
  rows: TimeRow[];
}

/** Rows grouped by the viewer's calendar day, in order; a waiting row leads its own group. */
export function timeDays(
  rows: readonly TimeRow[],
  timeZone: string,
  now: Date = new Date()
): TimeDay[] {
  const today = calendarDayIn(now.getTime(), timeZone);
  const yesterday = calendarDayIn(now.getTime() - 86_400_000, timeZone);
  const out: TimeDay[] = [];
  for (const row of rows) {
    const t = Date.parse(row.at);
    const day = Number.isFinite(t) ? calendarDayIn(t, timeZone) : "unknown";
    // A change waiting on you is "now", whatever day it was filed.
    const key = row.kind === "waiting" ? "waiting" : day;
    let group = out.find((g) => g.key === key);
    if (!group) {
      group = {
        key,
        day:
          key === "waiting"
            ? { kind: "waiting", at: row.at }
            : key === today
              ? { kind: "today", at: row.at }
              : key === yesterday
                ? { kind: "yesterday", at: row.at }
                : { kind: "date", at: row.at },
        rows: [],
      };
      out.push(group);
    }
    group.rows.push(row);
  }
  return out;
}

/** The first `max` rows across the days (a day left empty is dropped). */
export function capDays(days: readonly TimeDay[], max: number): TimeDay[] {
  let left = max;
  const out: TimeDay[] = [];
  for (const d of days) {
    if (left <= 0) break;
    const rows = d.rows.slice(0, left);
    left -= rows.length;
    out.push({ ...d, rows });
  }
  return out;
}
