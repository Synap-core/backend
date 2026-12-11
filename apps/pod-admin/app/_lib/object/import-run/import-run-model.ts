/**
 * How an import run's Items section is arranged — pure. The pod decides each
 * item's status and every count (`focusSessions.importRun`, the server's
 * `import-run-model.ts`); this only orders what it answered, drops what is
 * empty (OMIT) and names each row's door. No status, count or stage is
 * derived here.
 */
import { objectPage } from "../content/markdown-model";

/** The statuses, in the order the page lists them: what needs the person first. */
export const ITEM_STATUS_ORDER = [
  "failed",
  "skipped",
  "proposed",
  "waiting",
  "created",
] as const;
export type ItemStatus = (typeof ITEM_STATUS_ORDER)[number];

/** Rows shown per group before "Show all" (the overview carries this many). */
export const ITEMS_CAP = 5;
/** Rows one "Show all" page reads (the door's ceiling). */
export const ITEMS_PAGE = 200;

export interface RunItem {
  id: string;
  title: string;
  path: string | null;
  status: string;
  reason: string | null;
  proposalId: string | null;
  opens: "proposal" | "source" | null;
}

export interface RunCounts {
  source: number | null;
  staged: number;
  failed: number;
  skipped: number;
  proposed: number;
  waiting: number;
  created: number;
  unchanged: number | null;
  unaccounted: number | null;
  structureFailed: number | null;
}

export interface RunView {
  status: "import";
  sessionId: string;
  counts: RunCounts;
  items: Record<
    ItemStatus,
    { total: number; rows: RunItem[]; nextCursor: number | null }
  >;
  needsAHome: { count: number; paths: string[] } | null;
  reimport: {
    changed: number;
    conflicts: number;
    moved: number;
    deletedInPod: number;
    missing: number;
    rows: {
      changed: Array<{
        path: string;
        entityId: string;
        title: string | null;
        conflicts: number;
        applied: boolean;
      }>;
      missing: Array<{ path: string; entityId: string; title: string | null }>;
    };
  } | null;
  folders: {
    folders: number;
    folderNotes: number;
    rows: Array<{ path: string; items: number; handling: string }>;
    truncated: boolean;
  } | null;
  truncated: { items: boolean; proposals: boolean };
}

/** The status groups with at least one item, in page order (an empty one is OMITTED). */
export function statusGroups(view: RunView) {
  return ITEM_STATUS_ORDER.flatMap((status) => {
    const entry = view.items[status];
    return entry && entry.total > 0 ? [{ status, ...entry }] : [];
  });
}

/** The reconcile line, part by part; a number the run did not record is left out. */
export function reconcileParts(counts: RunCounts): Array<{
  key: "source" | "staged" | "unchanged" | "unaccounted";
  n: number;
  warn: boolean;
}> {
  const parts: ReturnType<typeof reconcileParts> = [];
  if (counts.source !== null) {
    parts.push({ key: "source", n: counts.source, warn: false });
  }
  parts.push({ key: "staged", n: counts.staged, warn: false });
  if (counts.unchanged) {
    parts.push({ key: "unchanged", n: counts.unchanged, warn: false });
  }
  if (counts.unaccounted) {
    parts.push({ key: "unaccounted", n: counts.unaccounted, warn: true });
  }
  return parts;
}

/** True when the run has nothing at all to show beyond its counts. */
export function runIsEmpty(view: RunView): boolean {
  return (
    view.counts.staged === 0 &&
    view.counts.source === null &&
    !view.needsAHome &&
    !view.reimport &&
    !view.folders
  );
}

/**
 * Where an item row opens, as the pod said (`opens`): the review of the
 * proposal its status comes from, else its staged source; nothing when the
 * source is gone.
 */
export function itemHref(item: RunItem): string | null {
  if (item.opens === "proposal" && item.proposalId) {
    return objectPage("proposal", item.proposalId);
  }
  return item.opens === "source" ? objectPage("document", item.id) : null;
}
