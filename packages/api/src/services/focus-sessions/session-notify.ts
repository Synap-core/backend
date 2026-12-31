/**
 * Two facts the session read carries for the person's surfaces (plan d679e92c
 * C9, wave 065982de W3-notify):
 *
 *   - `muted` — has the READER muted this session's pushes
 *     (`push_prefs.mutedSessions` on their pod-wide preferences row, written
 *     by tRPC `notifCenter.setSessionMute`)? The reader's own preference, so
 *     a teammate reading the same session sees their own answer.
 *   - `devboxJobs` — the devbox gate jobs run for this session: the
 *     `ci.finished` facts whose workflow is `devbox <name>`
 *     (`devboxJobOf`), posted by the devbox with the job's
 *     `GATE_POD_SESSION`. ONE item per job name, its newest run, newest first.
 *     "Of the session" is THE dev-fact rule (`sessionDevFactWhere`, the change
 *     feed's and the timeline's), under the events read floor.
 *
 * `continuation.gates.items` is NOT this: those are the stage gates of the
 * session's process, read from proposal rows (`session-gates.ts`).
 *
 * A FAILED read THROWS; the packet turns it into `{status:'unavailable'}`,
 * never into "not muted" or "no jobs".
 */

import {
  and,
  db as defaultDb,
  desc,
  DEV_SHA_KEY_LENGTH,
  drizzleSql,
  eq,
  isNull,
  notificationPreferences,
  podRecordedWhere,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import {
  DEV_LOOP_EVENT_TYPES,
  ciVerdictOf,
  devboxJobOf,
} from "@synap-core/types";
import { isSessionPushMuted, normalizePushPrefs } from "@synap-core/types/push";
import { eventVisibleWhere } from "../../access/event-visibility.js";
import type { SessionReader } from "../../access/session-visibility.js";
import {
  sessionDevFactWhere,
  sessionPullRequestRefs,
} from "./session-changes.js";

type Database = typeof defaultDb;

/** Newest devbox runs read per session; the job list is folded from them. */
export const DEVBOX_JOB_RUNS_CAP = 100;
/** Jobs a packet lists; `total` is exact over the runs read. */
export const DEVBOX_JOBS_TOP_N = 5;
/** Gates kept per job, as the devbox posted them. */
const GATES_CAP = 30;
const TEXT_MAX = 128;

export type PacketMuted =
  { status: "ok"; muted: boolean } | { status: "unavailable"; reason: string };

/** One gate of a devbox job, as the devbox posted it (`{id, status}`). */
export interface PacketDevboxGate {
  /** The gate's name (`app-file`, `be-types`, …). */
  id: string;
  /** The devbox's own word for its result (`green`, `red`, `INFRA`, …). */
  status: string;
}

/** A devbox gate job of this session: its NEWEST run. */
export interface PacketDevboxJobItem {
  /** The job name (`devbox <name>` workflow). */
  job: string;
  repo: string;
  /** The commit the job checked, as posted (may be abbreviated). */
  sha: string;
  /** The run's status (`success`, `failure`, `cancelled`, …). */
  status: string;
  /** THE verdict (`ciVerdictOf`): null when the run settled nothing (cancelled, skipped). */
  verdict: "passed" | "failed" | null;
  /** The job's gates with their results; [] when the devbox posted none. */
  gates: PacketDevboxGate[];
  /** The run's page, when the devbox gave one; null otherwise (never a guess). */
  url: string | null;
  /** When the pod heard the run ended (ISO). */
  at: string;
  /** Runs of this job name among the runs read (≥ 1). */
  runs: number;
}

export type PacketDevboxJobsSection =
  | { status: "ok"; total: number; items: PacketDevboxJobItem[] }
  | { status: "unavailable"; reason: string };

/** Does `userId` mute this session's pushes? THROWS on a failed read. */
export async function readSessionMuted(
  database: Database,
  userId: string,
  sessionId: string
): Promise<boolean> {
  const [row] = await database
    .select({ pushPrefs: notificationPreferences.pushPrefs })
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.userId, userId),
        isNull(notificationPreferences.workspaceId)
      )
    )
    .limit(1);
  return isSessionPushMuted(normalizePushPrefs(row?.pushPrefs), sessionId);
}

const clipText = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.slice(0, TEXT_MAX) : null;

function gatesOf(raw: unknown): PacketDevboxGate[] {
  if (!Array.isArray(raw)) return [];
  const out: PacketDevboxGate[] = [];
  for (const g of raw) {
    if (!g || typeof g !== "object") continue;
    const id = clipText((g as { id?: unknown }).id);
    const status = clipText((g as { status?: unknown }).status);
    if (id && status) out.push({ id, status });
    if (out.length >= GATES_CAP) break;
  }
  return out;
}

/** One row of the read, as {@link foldDevboxJobs} needs it. */
export interface DevboxRunRow {
  data: unknown;
  at: string;
}

/**
 * Pure: the runs (NEWEST FIRST) folded to one item per job, newest first.
 * A run that is not a devbox job, or lacks a repo or sha, is skipped.
 * `perCommit`: one item per job AND commit, so a red on one commit is not
 * hidden by the same job's later run on another (what a check is graded on).
 */
export function foldDevboxJobs(
  rowsNewestFirst: readonly DevboxRunRow[],
  perCommit = false
): PacketDevboxJobItem[] {
  const byJob = new Map<string, PacketDevboxJobItem>();
  for (const r of rowsNewestFirst) {
    const d = (r.data ?? {}) as Record<string, unknown>;
    const job = devboxJobOf(d.workflow);
    const repo = clipText(d.repo);
    const sha = clipText(d.sha);
    const status = clipText(d.status);
    if (!job || !repo || !sha || !status) continue;
    const key = perCommit
      ? `${job} ${repo.toLowerCase()} ${sha.slice(0, DEV_SHA_KEY_LENGTH).toLowerCase()}`
      : job;
    const seen = byJob.get(key);
    if (seen) {
      seen.runs++;
      continue;
    }
    byJob.set(key, {
      job,
      repo,
      sha,
      status,
      verdict: ciVerdictOf(status) ?? null,
      gates: gatesOf(d.gates),
      url:
        typeof d.url === "string" && /^https?:\/\//i.test(d.url) ? d.url : null,
      at: r.at,
      runs: 1,
    });
  }
  return [...byJob.values()];
}

/**
 * How far before a session began its devbox runs are read: a job queued just
 * before `synap_start_session` still counts, and the read stays bounded by
 * time (`idx_events_timestamp`), never the session's whole past.
 */
const DEVBOX_JOBS_BEFORE_START_MS = 24 * 3_600_000;

/**
 * The session's devbox jobs (see the header). THROWS on a failed read.
 *
 * ONE reader for both doors: the packet's `devboxJobs` lists the first
 * {@link DEVBOX_JOBS_TOP_N}; `uncapped` (tRPC `focusSessions.devboxJobs`, the
 * surfaces' "Show all") lists every job folded from the SAME runs, so its
 * `items.length` is the packet's `total`. The row must already be read through
 * `sessionReadableWhere` by the door.
 */
export async function readSessionDevboxJobs(
  database: Database,
  reader: SessionReader,
  row: { id: string; expectedOutputs: unknown; createdAt: Date | string },
  opts: {
    uncapped?: boolean;
    /**
     * The runs a check may be graded on: posted by a producer
     * (`podRecordedWhere`) and naming this session themselves (never through
     * an outcome's `ref`, which an agent writes), one item per job AND commit.
     */
    podRecorded?: boolean;
  } = {}
): Promise<{ total: number; items: PacketDevboxJobItem[] }> {
  const from = new Date(
    new Date(row.createdAt).getTime() - DEVBOX_JOBS_BEFORE_START_MS
  );
  const rows = await readEvents(
    { types: [DEV_LOOP_EVENT_TYPES.ciFinished], since: from },
    (ev) => {
      const heardAt = drizzleSql`coalesce((${ev.c.data}->>'ingestedAt')::timestamptz, ${ev.c.timestamp})`;
      return database
        .select({
          data: ev.c.data,
          at: drizzleSql<string>`to_char(${heardAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            drizzleSql`${ev.c.data}->>'workflow' LIKE 'devbox %'`,
            opts.podRecorded ? podRecordedWhere(ev.c.data) : undefined,
            sessionDevFactWhere(
              row.id,
              opts.podRecorded
                ? []
                : sessionPullRequestRefs(row.expectedOutputs)
            ),
            eventVisibleWhere({
              userId: reader.userId,
              roster: reader.roster ?? false,
              lens: reader.lens,
            })
          )
        )
        .orderBy(desc(ev.c.timestamp))
        .limit(DEVBOX_JOB_RUNS_CAP);
    }
  );
  const jobs = foldDevboxJobs(rows, opts.podRecorded);
  return {
    total: jobs.length,
    items: opts.uncapped ? jobs : jobs.slice(0, DEVBOX_JOBS_TOP_N),
  };
}
