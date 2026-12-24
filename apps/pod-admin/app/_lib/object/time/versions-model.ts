/**
 * A document's versions as its time panel shows them (versions plan b24e4f1a,
 * Track 2 slice 4): releases first, the drafts behind "Show all revisions",
 * an agent's run of drafts folded into one row. Pure: `use-document-versions`
 * reads, this folds, `versions-section.tsx` draws.
 *
 * Two reads of the ONE version list (`documents.versions.list`):
 *   - its releases (`kind: "release"`), so no release is ever dropped by a
 *     page of drafts;
 *   - every row, newest first, paged (`nextCursor`), for the drafts.
 * A release MARKS a saved row; it adds none. So "newer revisions than the
 * release" is: the newest saved row is not the release the document points
 * at. Edits the working copy holds since its last save are no row yet: the
 * panel says when that save was, never more than it knows.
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

/** Consecutive drafts of ONE agent, folded: "12 agent edits by Claude". */
export interface AgentRunEntry {
  kind: "run";
  key: string;
  actor: TimeActor;
  /** Newest first, as the list reads. */
  drafts: DraftEntry[];
  /** The newest draft's time. */
  at: string;
}

export type RevisionEntry = DraftEntry | AgentRunEntry;

export interface VersionsModel {
  status: "loading" | "failed" | "ok";
  /** A refresh failed: what is shown is what was read before. */
  stale: boolean;
  retry: (() => void) | null;
  /** The newest saved row: what "Make release" on the working copy marks. */
  lastSaved: { id: string; at: string } | null;
  /** The release the document points at. */
  current: { id: string; number: number; label: string | null } | null;
  /** Saved rows newer than the current release exist. */
  newerThanCurrent: boolean;
  /** Newest number first. */
  releases: ReleaseEntry[];
  /** Drafts newest first, an agent's consecutive drafts folded. */
  revisions: RevisionEntry[];
  /** Older rows wait behind "Load older revisions". */
  moreRevisions: boolean;
  /** The number the next release gets (the pod assigns it; this says it ahead). */
  nextReleaseNumber: number;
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

function draftOf(row: VersionListRow, viewerId: string | null): DraftEntry {
  return {
    kind: "draft",
    id: row.id,
    at: iso(row.createdAt),
    actor: versionActor(row, viewerId),
    message: row.message?.trim() ? row.message.trim() : null,
  };
}

/**
 * The drafts of `rows` (newest first), each agent's consecutive drafts folded
 * into one run. A release between two drafts ends a run (it is a moment the
 * person marked), and so does another author. One draft alone stays a draft.
 */
export function foldRevisions(
  rows: readonly VersionListRow[],
  viewerId: string | null
): RevisionEntry[] {
  const out: RevisionEntry[] = [];
  let run: { authorId: string; rows: VersionListRow[] } | null = null;
  const flush = () => {
    if (!run) return;
    const drafts = run.rows.map((r) => draftOf(r, viewerId));
    if (drafts.length === 1) out.push(drafts[0]!);
    else
      out.push({
        kind: "run",
        key: `run:${drafts[0]!.id}`,
        actor: drafts[0]!.actor,
        drafts,
        at: drafts[0]!.at,
      });
    run = null;
  };
  for (const row of rows) {
    if (row.kind === "release") {
      flush();
      continue;
    }
    if (row.authorKind === "ai") {
      if (run && run.authorId === row.authorId) {
        run.rows.push(row);
        continue;
      }
      flush();
      run = { authorId: row.authorId, rows: [row] };
      continue;
    }
    flush();
    out.push(draftOf(row, viewerId));
  }
  flush();
  return out;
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
    current: null,
    newerThanCurrent: false,
    releases: [],
    revisions: [],
    moreRevisions: false,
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
  const currentRow = releases.find((r) => r.current) ?? null;
  const newest = rows[0] ?? null;

  return {
    status: "ok",
    stale: failedRead !== undefined,
    retry,
    lastSaved: newest ? { id: newest.id, at: iso(newest.createdAt) } : null,
    current: currentRow
      ? {
          id: currentRow.id,
          number: currentRow.number,
          label: currentRow.label,
        }
      : null,
    newerThanCurrent:
      currentRow !== null && newest !== null && newest.id !== currentRow.id,
    releases,
    revisions: foldRevisions(rows, viewerId),
    moreRevisions: Boolean(allPages[allPages.length - 1]?.nextCursor),
    nextReleaseNumber: (releaseRows[0]?.releaseNumber ?? 0) + 1,
  };
}
