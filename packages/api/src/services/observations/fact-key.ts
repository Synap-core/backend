/**
 * The ONE dedupe key of an observed fact (pipeline-health plan 12d8dab9 W1,
 * findings a32021b9, 66e1e526).
 *
 * The same dev-loop fact reaches the pod from several producers — the org
 * webhook's automation (`source: github-webhook`), the backend workflow
 * (`github-actions`), the devbox gap-filler — and from one producer twice (a
 * redelivery, a re-run job). Without a key each copy is a new event, and the
 * bridge (which dedupes by event id) wakes the session once per copy. The key
 * names the fact in the WORLD, from fields every producer reads off GitHub the
 * same way, never from who sent it or when the pod heard it:
 *
 *   dev.pr_merged  repo#n @ occurredAt          a PR merges once, at merged_at
 *                                                 (the time every producer
 *                                                 sends); no time = repo#n
 *   dev.pr_opened  repo#n @ occurredAt          opened (created_at) and each
 *   dev.pr_closed  repo#n @ occurredAt            reopen / close (updated_at,
 *                                                 closed_at) is its own fact
 *   dev.merge_queued repo#n @ occurredAt        each entry into the queue
 *   ci.finished    repo@sha · run · status      run = the run url, else the
 *                                                 workflow name
 *   ci.started     repo@sha · run @ occurredAt  a re-run attempt of one run
 *                                                 (same url) starts again
 *
 * `null` = no key: the fact is recorded as it comes (a snapshot, where the
 * newest wins; `dev.deployed`, where the same sha deployed again after a
 * rollback is a new fact; every free-form type).
 *
 * A merge was keyed on the PR number alone before 0555, so a forged or weaker
 * copy for `repo#n` claimed it for good. It is keyed on its time now, which a
 * forger posting ahead of the real merge cannot know. A row keyed the old way
 * still dedupes: `observationLegacyFactKey` names it, and the writer reads a
 * merge as a copy of it (record-observation).
 *
 * What it cannot see, stated: a producer that omits `occurredAt` (or the run
 * url) keys the fact differently from one that sends it, so those two copies
 * are both recorded. Every producer named above sends both.
 */
import { DEV_LOOP_EVENT_TYPES } from "@synap-core/types";

export function observationFactKey(
  type: string,
  data: Record<string, unknown>,
  occurredAt?: Date
): string | null {
  const repo = typeof data.repo === "string" ? data.repo.toLowerCase() : null;
  if (!repo) return null;
  switch (type) {
    case DEV_LOOP_EVENT_TYPES.prMerged:
    case DEV_LOOP_EVENT_TYPES.prOpened:
    case DEV_LOOP_EVENT_TYPES.prClosed:
    case DEV_LOOP_EVENT_TYPES.mergeQueued: {
      const number = Number(data.number);
      if (!Number.isSafeInteger(number) || number <= 0) return null;
      const pr = `${type}:${repo}#${number}`;
      return occurredAt ? `${pr}@${occurredAt.toISOString()}` : pr;
    }
    case DEV_LOOP_EVENT_TYPES.ciFinished:
    case DEV_LOOP_EVENT_TYPES.ciStarted: {
      const sha = typeof data.sha === "string" ? data.sha.toLowerCase() : null;
      if (!sha) return null;
      const run =
        typeof data.url === "string" && data.url
          ? data.url
          : typeof data.workflow === "string"
            ? data.workflow
            : "";
      if (type === DEV_LOOP_EVENT_TYPES.ciStarted) {
        const start = `${type}:${repo}@${sha}:${run}`;
        return occurredAt ? `${start}@${occurredAt.toISOString()}` : start;
      }
      const status = typeof data.status === "string" ? data.status : null;
      if (!status) return null;
      return `${type}:${repo}@${sha}:${run}:${status}`;
    }
    default:
      return null;
  }
}

/**
 * The key a merge had before it was keyed on its time (`dev.pr_merged:repo#n`),
 * for the one case where it differs from `observationFactKey`: a merge that
 * carries `occurredAt`. A row under it is a copy of the same merge, so the
 * writer dedupes against it. `null` = no older spelling (any other type, or a
 * merge with no time, whose key already is that spelling).
 */
export function observationLegacyFactKey(
  type: string,
  data: Record<string, unknown>,
  occurredAt?: Date
): string | null {
  if (type !== DEV_LOOP_EVENT_TYPES.prMerged || !occurredAt) return null;
  return observationFactKey(type, data);
}
