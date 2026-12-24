/**
 * Why a queued corpus import has not started — the `waiting` field of
 * `GET /import/corpus-job/:jobId`.
 *
 * A founder's import sat in pg-boss state `created` for 49 minutes and the
 * poller could only print `created`. The pod has no worker heartbeat to read,
 * so this says what the queue itself shows (pg-boss `getQueueSize`, one count
 * over this queue's partition): whether another import holds the queue's one
 * worker, or whether nothing is running at all, which after a minute means the
 * worker that works this queue is not polling it. Each worker polls every 2 s
 * and runs one job at a time (`work-policy.ts`), so a minute is many polls.
 */

import type { getBoss } from "@synap/jobs";
import { IMPORT_CORPUS_QUEUE } from "@synap/jobs/workers/import-corpus-worker.js";

/** Below this, a queued job with an idle queue is simply about to start. */
export const CORPUS_PICKUP_GRACE_SECONDS = 60;

export interface CorpusJobWait {
  /** Seconds since the job was created. */
  sinceSeconds: number;
  /** One sentence for the person; never a pg-boss state name. */
  reason: string;
}

/** The queue as pg-boss counts it, or `null` when the count could not be read. */
export interface CorpusQueueCounts {
  /** Jobs in `created` or `retry`, this one included. */
  waiting: number;
  /** Jobs in `active`. */
  running: number;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function duration(seconds: number): string {
  if (seconds < 120) return plural(seconds, "second");
  if (seconds < 2 * 3600) return plural(Math.floor(seconds / 60), "minute");
  return plural(Math.floor(seconds / 3600), "hour");
}

/** PURE: the wait, or `null` when the job is not waiting to start. */
export function describeCorpusWait(input: {
  state: string;
  createdOn: Date | string | null | undefined;
  now: number;
  counts: CorpusQueueCounts | null;
}): CorpusJobWait | null {
  if (input.state !== "created" && input.state !== "retry") return null;
  const created = input.createdOn ? new Date(input.createdOn).getTime() : NaN;
  const sinceSeconds = Number.isFinite(created)
    ? Math.max(0, Math.floor((input.now - created) / 1000))
    : 0;

  if (input.state === "retry") {
    return {
      sinceSeconds,
      reason: "An earlier attempt failed; it is waiting to be tried again.",
    };
  }
  if (!input.counts) {
    return {
      sinceSeconds,
      reason:
        "Not picked up yet. The import queue could not be read to say why.",
    };
  }
  const { running, waiting } = input.counts;
  if (running > 0) {
    const ahead = Math.max(0, waiting - 1);
    return {
      sinceSeconds,
      reason:
        `Waiting for ${running === 1 ? "another import" : plural(running, "other import")} running on this pod to finish` +
        (ahead > 0 ? ` (${plural(ahead, "more import")} queued).` : "."),
    };
  }
  if (sinceSeconds < CORPUS_PICKUP_GRACE_SECONDS) {
    return {
      sinceSeconds,
      reason: "Queued; the import worker picks it up within a few seconds.",
    };
  }
  return {
    sinceSeconds,
    reason: `Not picked up after ${duration(sinceSeconds)}, and no import is running on this pod: the pod's import worker may not be running.`,
  };
}

/**
 * Read the queue counts. A failed read is `null` (the reason then says the
 * queue could not be read), never zero: zero would claim the worker is down.
 */
export async function readCorpusQueueCounts(
  boss: Pick<ReturnType<typeof getBoss>, "getQueueSize">
): Promise<CorpusQueueCounts | null> {
  try {
    // `before` counts states below it: created < retry < active < completed.
    const [waiting, open] = await Promise.all([
      boss.getQueueSize(IMPORT_CORPUS_QUEUE, { before: "active" }),
      boss.getQueueSize(IMPORT_CORPUS_QUEUE, { before: "completed" }),
    ]);
    if (typeof waiting !== "number" || typeof open !== "number") return null;
    return { waiting, running: Math.max(0, open - waiting) };
  } catch {
    return null;
  }
}
