/**
 * A document's versions as one line, oldest first (versions plan b24e4f1a;
 * `groupHistory` turns it into the drawer's newest-first groups),
 * and where they stand, for the page's chip. Pure: `use-document-versions`
 * reads, this folds, `version-history.tsx` and `version-column.tsx` draw.
 *
 * Two reads of the ONE version list (`documents.versions.list`):
 *   - its releases (`kind: "release"`), so no release is ever dropped by a
 *     page of drafts;
 *   - every row, newest first, paged (`nextCursor`), for the drafts.
 * A release MARKS a saved row; it adds none. Edits the working copy holds
 * since its last save are no row yet.
 */

import type { TimeActor } from "./time-panel-model";

/** The slice of a `documents.versions.list` row this reads. */
export interface VersionListRow {
  id: string;
  kind: "draft" | "release";
  releaseNumber: number | null;
  label: string | null;
  releasedBy: string | null;
  releasedByName: string | null;
  releasedAt: Date | string | null;
  isCurrentRelease: boolean;
  /** `user` | `ai` | `system` (the row's author, `document_versions.author`). */
  authorKind: string;
  authorId: string;
  authorName: string | null;
  createdAt: Date | string;
  message: string | null;
}

/** One page of `documents.versions.list`. */
export interface VersionListPage {
  versions: VersionListRow[];
  nextCursor: string | null;
  currentReleaseId: string | null;
  /** May this reader make a release (the pod's own rule). */
  canRelease?: boolean;
}

/** A read as the model takes it: loading, failed (with what it last had), or its pages. */
export type VersionsRead =
  | { status: "loading" }
  | { status: "failed"; retry: () => void; pages: VersionListPage[] | null }
  | { status: "ok"; pages: VersionListPage[] };

export interface ReleaseEntry {
  id: string;
  number: number;
  label: string | null;
  /** Who made it a release. */
  by: TimeActor;
  /** When it became a release (else when it was saved). */
  at: string;
  /** The release the document points at. */
  current: boolean;
  /** The release before it, for "Compare with release N-1". */
  previousId: string | null;
  previousNumber: number | null;
}

export interface DraftEntry {
  kind: "draft";
  id: string;
  at: string;
  actor: TimeActor;
  message: string | null;
}

/** One mark of the one-line history, oldest first. */
export type LineMark =
  | {
      kind: "release";
      id: string;
      release: ReleaseEntry;
      /** What its save changed, in the pod's one line; null when unsaid. */
      message: string | null;
    }
  | DraftEntry
  /** Older rows not read yet belong here. */
  | { kind: "gap"; id: "gap" };

export interface VersionsModel {
  status: "loading" | "failed" | "ok";
  /** A refresh failed: what is shown is what was read before. */
  stale: boolean;
  retry: (() => void) | null;
  /** The newest saved row: what "Make release" on the working copy marks. */
  lastSaved: { id: string; at: string } | null;
  /** Newest number first. */
  releases: ReleaseEntry[];
  /** Every version oldest first, each release at its save's place. */
  line: LineMark[];
  /** The number the next release gets (the pod assigns it; this says it ahead). */
  nextReleaseNumber: number;
}

/** Where a document's versions stand, for the narrow chip on its page (`version-column.tsx`). */
export type VersionChipState =
  /** Not read yet, or the read failed (the panel says which). */
  | { kind: "unread" }
  /** Nothing saved. */
  | { kind: "none" }
  /** Saved, never released, and this reader may make the first release. */
  | { kind: "unreleased" }
  /** Saved, never released, and this reader may not. */
  | { kind: "draft" }
  /** Its release, and the agents' drafts saved after the last one. */
  | { kind: "release"; release: ReleaseEntry; drafts: DraftEntry[] };

/** The release the document points at, else its newest one. */
function latestRelease(model: VersionsModel): ReleaseEntry | null {
  return model.releases.find((r) => r.current) ?? model.releases[0] ?? null;
}

/** The version a page reads, placed among the document's versions. */
export interface ReadingOn {
  /** The version's own id, whatever ref the address used. */
  id: string;
  /** That version when it is a release. */
  release: ReleaseEntry | null;
  /** The document's release, when it is newer than the version read. */
  newer: ReleaseEntry | null;
}

/**
 * Where the version named by the page's address (`version-address.ts`: an
 * id, a release number, a release label or `released`) stands. Null for the
 * working copy, before the versions are read, and for a version the rows
 * read so far do not hold: nothing is claimed about it.
 */
export function readingOn(
  model: VersionsModel,
  at: string | null
): ReadingOn | null {
  if (at === null || model.status !== "ok") return null;
  const latest = latestRelease(model);
  const release =
    model.releases.find((r) => r.id === at) ??
    (at === "released" ? latest : null) ??
    model.releases.find((r) => String(r.number) === at) ??
    model.releases.find((r) => r.label === at) ??
    null;
  if (release)
    return {
      id: release.id,
      release,
      newer: latest && latest.number > release.number ? latest : null,
    };
  const place = model.line.findIndex((m) => m.id === at);
  if (place < 0) return null;
  const released = latest
    ? model.line.findIndex((m) => m.id === latest.id)
    : -1;
  return { id: at, release: null, newer: released > place ? latest : null };
}

export function chipState(
  model: VersionsModel,
  canRelease: boolean
): VersionChipState {
  if (model.status !== "ok") return { kind: "unread" };
  if (model.line.length === 0) return { kind: "none" };
  const release = latestRelease(model);
  if (!release) return { kind: canRelease ? "unreleased" : "draft" };
  const last = model.line.map((m) => m.kind).lastIndexOf("release");
  const drafts = model.line
    .slice(last + 1)
    .filter(
      (m): m is DraftEntry => m.kind === "draft" && m.actor.kind === "agent"
    );
  return { kind: "release", release, drafts };
}

/** Unreleased drafts shown before the older ones fold behind one row. */
export const UNRELEASED_SHOWN = 5;

export type ReleaseMark = Extract<LineMark, { kind: "release" }>;

/** A release and the drafts saved since the release before it. */
export interface ReleaseGroup {
  id: string;
  mark: ReleaseMark;
  /** Newest first. */
  drafts: DraftEntry[];
  /** The version read is one of these drafts: the fold must stay open. */
  open: boolean;
}

export interface HistoryView {
  /** Drafts saved since the newest release, newest first; older ones fold. */
  unreleased: { shown: DraftEntry[]; folded: DraftEntry[]; open: boolean };
  /** Newest release first. */
  groups: ReleaseGroup[];
  /** Older rows are not read yet: "Load older" belongs at the end. */
  older: boolean;
}

/**
 * The history the drawer draws, NEWEST FIRST (what is latest needs no
 * scroll): the drafts since the last release, then each release with the
 * drafts saved on the way to it (after the release before it). `readId` is
 * the version the page reads: a fold holding it is `open`, so it is never
 * hidden. A fold of one draft saves nothing, so it is drawn whole.
 */
export function groupHistory(
  line: readonly LineMark[],
  readId: string | null
): HistoryView {
  const groups: ReleaseGroup[] = [];
  let pending: DraftEntry[] = [];
  let older = false;
  for (const mark of line) {
    if (mark.kind === "gap") {
      older = true;
    } else if (mark.kind === "draft") {
      pending.push(mark);
    } else {
      const drafts = pending.reverse();
      groups.push({
        id: mark.id,
        mark,
        drafts,
        open: readId !== null && drafts.some((d) => d.id === readId),
      });
      pending = [];
    }
  }
  const all = pending.reverse();
  const hidden = all.length - UNRELEASED_SHOWN;
  const folded = hidden > 1 ? all.slice(UNRELEASED_SHOWN) : [];
  return {
    unreleased: {
      shown: folded.length > 0 ? all.slice(0, UNRELEASED_SHOWN) : all,
      folded,
      open: readId !== null && folded.some((d) => d.id === readId),
    },
    groups: groups.reverse(),
    older,
  };
}

const iso = (d: Date | string | null | undefined): string => {
  if (!d) return "";
  const t = d instanceof Date ? d : new Date(d);
  return Number.isNaN(t.getTime()) ? "" : t.toISOString();
};

/** A version row's author: an agent, the pod's own checkpoint, or a person. */
export function versionActor(
  row: Pick<VersionListRow, "authorKind" | "authorId" | "authorName">,
  viewerId: string | null
): TimeActor {
  if (row.authorKind === "ai")
    return { kind: "agent", name: row.authorName, you: false };
  if (row.authorKind === "system")
    return { kind: "pod", name: null, you: false };
  return {
    kind: "person",
    name: row.authorName,
    you: viewerId !== null && row.authorId === viewerId,
  };
}

/** Who made a row a release (always a person: agents are refused). */
function releaserOf(row: VersionListRow, viewerId: string | null): TimeActor {
  if (!row.releasedBy) return versionActor(row, viewerId);
  return {
    kind: "person",
    name: row.releasedByName,
    you: viewerId !== null && row.releasedBy === viewerId,
  };
}

const messageOf = (row: VersionListRow): string | null =>
  row.message?.trim() || null;

function draftOf(row: VersionListRow, viewerId: string | null): DraftEntry {
  return {
    kind: "draft",
    id: row.id,
    at: iso(row.createdAt),
    actor: versionActor(row, viewerId),
    message: messageOf(row),
  };
}

/**
 * Every version oldest first: the rows read, each release drawn as one, and
 * before them the releases older than those rows (the releases read reaches
 * further back), with the gap that says unread rows sit between.
 */
function lineOf(
  rows: readonly VersionListRow[],
  releaseRows: readonly VersionListRow[],
  releases: readonly ReleaseEntry[],
  more: boolean,
  viewerId: string | null
): LineMark[] {
  const byId = new Map(releases.map((r) => [r.id, r]));
  const markOf = (row: VersionListRow): LineMark => {
    const release = byId.get(row.id);
    return release
      ? { kind: "release", id: row.id, release, message: messageOf(row) }
      : draftOf(row, viewerId);
  };
  const read = new Set(rows.map((r) => r.id));
  const older = releaseRows
    .filter((r) => !read.has(r.id))
    .sort((a, b) => iso(a.createdAt).localeCompare(iso(b.createdAt)));
  return [
    ...older.map(markOf),
    ...(more ? [{ kind: "gap", id: "gap" } as const] : []),
    ...[...rows].reverse().map(markOf),
  ];
}

function pagesOf(read: VersionsRead): VersionListPage[] | null {
  if (read.status === "ok") return read.pages;
  if (read.status === "failed") return read.pages;
  return null;
}

/** Fold the two reads (releases, every row) into what the panel shows. */
export function versionsModel(
  reads: { releases: VersionsRead; all: VersionsRead },
  viewerId: string | null
): VersionsModel {
  const releasePages = pagesOf(reads.releases);
  const allPages = pagesOf(reads.all);
  const failedRead = [reads.releases, reads.all].find(
    (r): r is Extract<VersionsRead, { status: "failed" }> =>
      r.status === "failed"
  );
  const retry = failedRead
    ? () => {
        for (const r of [reads.releases, reads.all])
          if (r.status === "failed") r.retry();
      }
    : null;
  const empty: VersionsModel = {
    status: "loading",
    stale: false,
    retry,
    lastSaved: null,
    releases: [],
    line: [],
    nextReleaseNumber: 1,
  };
  // Both reads are needed to say anything true: releases alone cannot say
  // what is newer, drafts alone may miss a release.
  if (!releasePages || !allPages) {
    return failedRead ? { ...empty, status: "failed" } : empty;
  }

  const releaseRows = releasePages
    .flatMap((p) => p.versions)
    .filter((r) => r.kind === "release" && r.releaseNumber !== null)
    .sort((a, b) => b.releaseNumber! - a.releaseNumber!);
  const rows = allPages.flatMap((p) => p.versions);
  const currentReleaseId =
    allPages[0]?.currentReleaseId ?? releasePages[0]?.currentReleaseId ?? null;

  const releases: ReleaseEntry[] = releaseRows.map((r, i) => {
    const previous = releaseRows[i + 1] ?? null;
    return {
      id: r.id,
      number: r.releaseNumber!,
      label: r.label?.trim() ? r.label.trim() : null,
      by: releaserOf(r, viewerId),
      at: iso(r.releasedAt ?? r.createdAt),
      current: r.id === currentReleaseId,
      previousId: previous?.id ?? null,
      previousNumber: previous?.releaseNumber ?? null,
    };
  });
  const newest = rows[0] ?? null;
  const more = Boolean(allPages[allPages.length - 1]?.nextCursor);

  return {
    status: "ok",
    stale: failedRead !== undefined,
    retry,
    lastSaved: newest ? { id: newest.id, at: iso(newest.createdAt) } : null,
    releases,
    line: lineOf(rows, releaseRows, releases, more, viewerId),
    nextReleaseNumber: (releaseRows[0]?.releaseNumber ?? 0) + 1,
  };
}
