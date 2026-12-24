/**
 * Sync and backup verdicts for the Backups page — pure, so every rule is
 * unit-tested and Home's glance band can read the same words.
 *
 * Inputs are the wire shapes of `sync.getStatus` (one row per peer, joined
 * with its `sync_state`) and `system.getBackupStatus`.
 */

import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import type { StatusKind } from "../../components/status-pill";
import { destinationName, type DestinationLike } from "./destination-name";

/**
 * Consecutive failures after which the sync workers stop retrying a peer
 * until someone resets it. MIRROR of `MAX_ERROR_COUNT` in
 * `packages/jobs/src/workers/sync-{push,pull,push-files}.ts` (all 10); only
 * the wording here depends on it.
 */
export const SYNC_GIVES_UP_AFTER = 10;

type WireDate = Date | string | null | undefined;

/** The slice of a `sync.getStatus` row this page reads. */
export interface SyncPeerLike {
  id: string;
  peerPodUrl: string;
  label?: string | null;
  direction: string;
  enabled: boolean;
  workspaceNames?: string[] | null;
  syncState?: {
    status: string;
    lastSyncAt?: WireDate;
    errorCount: number;
    lastError?: string | null;
    eventsProcessed?: number;
  } | null;
}

export interface Verdict {
  kind: StatusKind;
  label: string;
  /** One plain sentence. */
  sentence: string;
}

const DIRECTION_WORDS: Record<string, string> = {
  push: "Sends to",
  pull: "Receives from",
  bidirectional: "Syncs both ways with",
};

export function directionWords(direction: string): string {
  return DIRECTION_WORDS[direction] ?? "Syncs with";
}

export function peerHasError(peer: SyncPeerLike): boolean {
  return peer.syncState?.status === "error" || !!peer.syncState?.lastError;
}

/** Whether the workers have stopped retrying and wait for a reset. */
export function peerGaveUp(peer: SyncPeerLike): boolean {
  return (peer.syncState?.errorCount ?? 0) >= SYNC_GIVES_UP_AFTER;
}

export function peerVerdict(
  peer: SyncPeerLike,
  relative: (d: Date | string) => string
): Verdict {
  const state = peer.syncState;
  if (!peer.enabled) {
    return {
      kind: "down",
      label: "Off",
      sentence: "Switched off: nothing syncs with this peer.",
    };
  }
  if (peerHasError(peer)) {
    const n = state?.errorCount ?? 0;
    const tries = n === 1 ? "1 failed attempt" : `${n} failed attempts`;
    return {
      kind: peerGaveUp(peer) ? "down" : "stale",
      label: peerGaveUp(peer) ? "Stopped" : "Failing",
      sentence: peerGaveUp(peer)
        ? `Stopped retrying after ${tries}. Retry once the cause is fixed.`
        : n > 0
          ? `Failing: ${tries} in a row, still retrying.`
          : "The last attempt failed; it will retry.",
    };
  }
  if (state?.status === "syncing") {
    return { kind: "healthy", label: "Syncing", sentence: "Syncing now." };
  }
  if (!state?.lastSyncAt) {
    return {
      kind: "unknown",
      label: "Not yet",
      sentence: "Has not synced yet.",
    };
  }
  return {
    kind: "healthy",
    label: "Caught up",
    sentence: `Caught up: last synced ${relative(state.lastSyncAt)}.`,
  };
}

/** The page's one-line summary across every peer. */
export function syncSummary(peers: readonly SyncPeerLike[]): Verdict {
  if (peers.length === 0) {
    return {
      kind: "unknown",
      label: "Standalone",
      sentence: "This pod syncs with no other pod.",
    };
  }
  const off = peers.filter((p) => !p.enabled).length;
  const failing = peers.filter((p) => p.enabled && peerHasError(p)).length;
  const of = `of ${peers.length} peer${peers.length === 1 ? "" : "s"}`;
  if (failing > 0) {
    return {
      kind: "stale",
      label: `${failing} failing`,
      sentence: `${failing} ${of} ${failing === 1 ? "is" : "are"} failing to sync.`,
    };
  }
  if (off > 0) {
    return {
      kind: "down",
      label: `${off} off`,
      sentence: `${off} ${of} ${off === 1 ? "is" : "are"} switched off.`,
    };
  }
  return {
    kind: "healthy",
    label: "Caught up",
    sentence:
      peers.length === 1
        ? "The one peer is in sync."
        : `All ${peers.length} peers are in sync.`,
  };
}

export type BackupState = "ok" | "stale" | "never" | "error";

/**
 * The one "fine" word of every level of the page (header, scopes,
 * destination, restore test): the vocabulary's `ok` (finding ddf30ca7: four
 * words, Healthy / Copied / Up to date / Restores, said the same thing).
 */
const FINE = resolveStatusLabel("ok");

/** `system.getBackupStatus` — "ok" healthy, "stale" stale, "error" down. */
export function backupVerdict(
  status: BackupState,
  lastBackupAt: WireDate,
  relative: (d: Date | string) => string
): Verdict {
  const last = lastBackupAt ? relative(lastBackupAt) : null;
  switch (status) {
    case "ok":
      return {
        kind: "healthy",
        label: FINE,
        sentence: `Backed up ${last ?? "recently"}.`,
      };
    case "stale":
      return {
        kind: "stale",
        label: "Stale",
        // `BACKUP_STALE_AFTER_MS` (@synap/database) is 26 hours.
        sentence: last
          ? `No backup has succeeded in over a day. The last good one is from ${last}.`
          : "No backup has ever succeeded.",
      };
    case "error":
      // Collapses `failed` (the newest run, restore drill or daily read
      // check failed) and `suspect` (the newest run saw a data drop and was
      // kept aside).
      return {
        kind: "down",
        label: "Failing",
        sentence: last
          ? `The latest backup, restore check or read check failed, or saw data missing. The last good backup is from ${last}.`
          : "The latest backup, restore check or read check failed, and there is no good backup yet.",
      };
    case "never":
      return {
        kind: "unknown",
        label: "Never",
        sentence: "This pod has never recorded a backup.",
      };
  }
}

// ─── The overview (ui-design 83f02b68, variant A) ───────────────────

/** The slice of `system.getBackupStatus` the overview reads. */
export interface BackupStatusLike {
  status: BackupState;
  lastBackupAt: WireDate;
  sizeBytes: number | null;
  offsite?: boolean;
  lastAttemptAt?: WireDate;
  lastAttemptDetail?: string | null;
  lastDrill?: {
    at: WireDate;
    status: string;
    detail: string | null;
  } | null;
  cadenceMinutes?: number | null;
  recent?: Array<{
    kind: string;
    status: string;
    at: WireDate;
    sizeBytes: number | null;
    offsite: boolean | null;
    detail: string | null;
  }>;
}

/** One row of the overview: what it is, one line, and its mark. */
export interface OverviewRow {
  key: string;
  title: string;
  line: string;
  mark: Verdict;
}

/** A row of what happened: a good copy carries no mark (its title says it). */
export interface HappenedRow extends Omit<OverviewRow, "mark"> {
  mark: Verdict | null;
}

export interface BackupOverview {
  header: Verdict;
  /** Copies stay on this server: the page says how to send one off it. */
  thisServerOnly: boolean;
  scopes: OverviewRow[];
  destination: OverviewRow | null;
  drill: OverviewRow | null;
  happened: HappenedRow[];
}

export interface OverviewFormat {
  relative: (d: Date | string) => string;
  /** A time of day for the next copy ("14:00"). */
  time: (d: Date) => string;
  bytes: (n: number) => string;
  now?: number;
}

const COPIED: Verdict = { kind: "healthy", label: FINE, sentence: "" };
const LOCAL: Verdict = {
  kind: "stale",
  label: "This server only",
  sentence: "",
};
const NOT_COPIED: Verdict = { kind: "down", label: "Not copied", sentence: "" };

/**
 * How often, as a person says it. The ledger's cadence is a measured gap
 * (an hourly loop plus the run's own minutes reads 67): an exact hour or day
 * is said as is, anything else "about", to the nearest hour from 45 minutes
 * up (live 7 Dec 2026: "Copied every 67 minutes").
 */
export function cadenceWords(
  minutes: number | null | undefined
): string | null {
  if (!minutes || minutes <= 0) return null;
  if (minutes % 1440 === 0)
    return minutes === 1440 ? "every day" : `every ${minutes / 1440} days`;
  if (minutes % 60 === 0)
    return minutes === 60 ? "every hour" : `every ${minutes / 60} hours`;
  if (minutes >= 45) {
    const hours = Math.round(minutes / 60);
    return hours === 1 ? "about every hour" : `about every ${hours} hours`;
  }
  return `about every ${minutes} minutes`;
}

/**
 * The Backups page's overview, from the ledger (`backup_runs`) alone: what is
 * copied (database, files, settings and secrets: one snapshot, so one
 * place), where the copy goes, the last restore test, and what happened.
 *
 * Copies kept on this server only hold the database: the files and the
 * settings are copied only into the off-host snapshot, so they are "Not
 * copied" there, said plainly, never "fine".
 */
export function backupOverview(
  data: BackupStatusLike,
  f: OverviewFormat,
  /**
   * The off-host destination (`backups.getPlan` → `base.destinations`):
   * named by `destinationName`, the one name Settings uses too. `undefined`
   * when the plan is not read: "Off this machine", never a guessed name.
   */
  place?: DestinationLike
): BackupOverview {
  const header = backupVerdict(data.status, data.lastBackupAt, f.relative);
  const never = data.status === "never";
  const offsite = data.offsite === true;
  const thisServerOnly = !never && !offsite;
  const cadence = cadenceWords(data.cadenceMinutes);
  const next =
    data.cadenceMinutes && data.lastAttemptAt
      ? new Date(
          new Date(data.lastAttemptAt).getTime() + data.cadenceMinutes * 60_000
        )
      : null;
  const now = f.now ?? Date.now();
  const nextWords =
    next && next.getTime() > now ? `next around ${f.time(next)}` : null;

  const scopes: OverviewRow[] = never
    ? []
    : [
        {
          key: "database",
          title: "Database",
          line: [
            cadence ? `Copied ${cadence}` : "Copied with each run",
            offsite ? "off this machine, encrypted" : "on this server only",
          ].join(" · "),
          mark: offsite ? COPIED : LOCAL,
        },
        {
          key: "files",
          title: "Files",
          line: offsite
            ? "With every copy of the database"
            : "Only copied off this machine: no copy of the files exists",
          mark: offsite ? COPIED : NOT_COPIED,
        },
        {
          key: "settings",
          title: "Settings and secrets",
          line: offsite
            ? "With every copy: needed to rebuild the pod elsewhere"
            : "Only copied off this machine: no copy exists",
          mark: offsite ? COPIED : NOT_COPIED,
        },
      ];

  const destination: OverviewRow | null = never
    ? null
    : {
        key: "destination",
        title: destinationName(offsite ? place : null),
        line: [
          data.lastBackupAt
            ? `Last copy ${f.relative(data.lastBackupAt)}`
            : "No good copy yet",
          data.sizeBytes != null ? f.bytes(data.sizeBytes) : null,
          nextWords,
        ]
          .filter(Boolean)
          .join(" · "),
        mark:
          data.status === "error"
            ? { kind: "down", label: "Failing", sentence: "" }
            : data.status === "stale"
              ? { kind: "stale", label: "Stale", sentence: "" }
              : offsite
                ? { kind: "healthy", label: FINE, sentence: "" }
                : LOCAL,
      };

  const drill: OverviewRow | null = never
    ? null
    : !data.lastDrill
      ? {
          key: "drill",
          title: "Restore test",
          line: offsite
            ? "Not run yet: it runs weekly once copies go off this machine"
            : "Runs only on copies off this machine",
          mark: { kind: "unknown", label: "Not tested", sentence: "" },
        }
      : {
          key: "drill",
          title: "Restore test",
          line: [
            [
              data.lastDrill.status === "ok" ? "Passed" : "Failed",
              data.lastDrill.at ? f.relative(data.lastDrill.at) : null,
            ]
              .filter(Boolean)
              .join(" "),
            data.lastDrill.detail,
          ]
            .filter(Boolean)
            .join(" · "),
          mark:
            data.lastDrill.status === "ok"
              ? { kind: "healthy", label: FINE, sentence: "" }
              : { kind: "down", label: "Did not restore", sentence: "" },
        };

  const happened: HappenedRow[] = (data.recent ?? []).map((r, i) => {
    const when = r.at ? f.relative(r.at) : "";
    const size = r.sizeBytes != null ? f.bytes(r.sizeBytes) : null;
    if (r.kind === "drill") {
      return {
        key: `run-${i}`,
        title:
          r.status === "ok" ? "Restore test passed" : "Restore test failed",
        line: [when, r.detail].filter(Boolean).join(" · "),
        mark:
          r.status === "ok"
            ? { kind: "healthy", label: "Passed", sentence: "" }
            : { kind: "down", label: "Failed", sentence: "" },
      };
    }
    if (r.status === "suspect") {
      return {
        key: `run-${i}`,
        title: "Kept aside: data looked missing",
        line: [when, r.detail].filter(Boolean).join(" · "),
        mark: { kind: "down", label: "Kept aside", sentence: "" },
      };
    }
    if (r.status !== "ok") {
      return {
        key: `run-${i}`,
        title: "Copy failed",
        line: [when, r.detail].filter(Boolean).join(" · "),
        mark: { kind: "down", label: "Failed", sentence: "" },
      };
    }
    return {
      key: `run-${i}`,
      title: r.offsite ? "Copied off this machine" : "Kept on this server",
      line: [when, size].filter(Boolean).join(" · "),
      // Its title says it was copied: a "fine" pill on every row is noise.
      mark: r.offsite ? null : LOCAL,
    };
  });

  return { header, thisServerOnly, scopes, destination, drill, happened };
}

// ─── The grid (founder, 7 Dec 2026: "a possible openable grid view") ──

export interface BackupGridCell {
  mark: Verdict;
  line: string;
}

export interface BackupGrid {
  /**
   * What a column is: a destination (two or more), or one copy to the one
   * destination, newest first (the grid over time).
   */
  axis: "destination" | "time";
  /** One column per destination, or per copy over time. */
  columns: Array<{ key: string; title: string }>;
  /** One row per scope, then the restore test; one cell per column. */
  rows: Array<{ key: string; title: string; cells: BackupGridCell[] }>;
}

/**
 * The overview as a scope × destination grid: the SAME rows, laid out by
 * destination (never a second derivation). A scope not copied to a
 * destination says so in its cell.
 */
export function backupGrid(o: BackupOverview): BackupGrid | null {
  if (!o.destination) return null;
  const last = o.destination.line.split(" · ")[0] ?? "";
  return {
    axis: "destination",
    columns: [{ key: o.destination.key, title: o.destination.title }],
    rows: [
      ...o.scopes.map((s) => ({
        key: s.key,
        title: s.title,
        cells: [
          {
            mark: s.mark,
            line: s.mark.kind === "down" ? "No copy" : last,
          },
        ],
      })),
      ...(o.drill
        ? [
            {
              key: o.drill.key,
              title: o.drill.title,
              cells: [
                { mark: o.drill.mark, line: o.drill.line.split(" · ")[0] },
              ],
            },
          ]
        : []),
    ],
  };
}

/** How many copies the grid over time shows (the ledger's `recent`). */
export const TIME_GRID_COPIES = 5;

/**
 * The grid over time (founder, 7 Dec 2026: "destination first, with a
 * possible openable grid view like B"; coordinator, 9 Dec): with ONE
 * destination, a destination grid is a single column and says nothing the
 * list does not. So the grid of one destination is its copies over time: one
 * column per backup run, newest first, one row per scope, each cell what that
 * run copied of that part. Read from the same ledger rows as Happened, never
 * a second source.
 */
export function backupTimeGrid(
  data: BackupStatusLike,
  o: BackupOverview,
  f: OverviewFormat
): BackupGrid | null {
  if (!o.destination || o.scopes.length === 0) return null;
  const runs = (data.recent ?? [])
    .filter((r) => r.kind === "backup")
    .slice(0, TIME_GRID_COPIES);
  if (runs.length === 0) return null;
  const cell = (
    r: NonNullable<BackupStatusLike["recent"]>[number],
    scope: string
  ): BackupGridCell => {
    if (r.status === "suspect")
      return {
        mark: { kind: "down", label: "Kept aside", sentence: "" },
        line: "",
      };
    if (r.status !== "ok")
      return {
        mark: { kind: "down", label: "Failed", sentence: "" },
        line: "",
      };
    if (r.offsite) return { mark: COPIED, line: "" };
    return scope === "database"
      ? { mark: LOCAL, line: "" }
      : { mark: NOT_COPIED, line: "No copy" };
  };
  return {
    axis: "time",
    columns: runs.map((r, i) => ({
      key: `copy-${i}`,
      title: r.at ? f.relative(r.at) : `#${i + 1}`,
    })),
    rows: o.scopes.map((sc) => ({
      key: sc.key,
      title: sc.title,
      cells: runs.map((r) => cell(r, sc.key)),
    })),
  };
}
