/**
 * A page's reads, kept between visits (founder, 22 Dec 2026: "they always
 * reload when I reload, when I go back… show the old data while the new
 * data is being fetched"). Measured that day: the Builder work page reopened
 * 6 times in 12 minutes, each load asking the pod the same 20 reads again,
 * 11 to 33 s from its first read to its last, behind a blank page.
 *
 * Now each running page (`HtmlFrame`, one {@link KeptPageReads} per frame
 * load) reads through the console's ONE query cache, under the key the frame
 * read door's answers are kept under (`frameReadQueryKey`):
 *
 *   - a read this browser already holds an answer to is answered with it AT
 *     ONCE (stale-while-revalidate), and asked again of the pod behind it;
 *     the page's next reads, which wait on that one, follow at once too, so
 *     every refresh of the load runs together instead of in a chain;
 *   - a read with no kept answer goes to the pod and is kept;
 *   - when every refresh of the load has settled, the load says what it
 *     learned (`KeptPageState`): nothing moved (`fresh`), an answer moved
 *     (`changed`: the host runs the page again, now answered from the new
 *     answers), the pod REFUSED a kept read (`refused`: the kept answer is
 *     dropped, so the run again shows the pod's refusal, never data the
 *     reader may no longer see), or a refresh failed (`failed`: the drawn
 *     data stays, said as old, with Retry; a failed refresh keeps the rows
 *     already shown, `rules/read-performance`).
 *
 * Answers outlive a reload through the console's stored cache
 * (`lib/query-persist.ts`, which keeps a frame read unless it is too big:
 * `STORED_ANSWER_MAX_CHARS`). Nothing here decides access: every answer
 * came from the door, as this viewer, and every kept one is asked again.
 */

import { hashKey, type QueryClient } from "@tanstack/react-query";
import SuperJSON from "superjson";
import { noteStoredAnswerSize } from "../../../../lib/query-persist";
import { frameReadQueryKey, type FrameReadInput } from "./frame-read-cache";

/** The console's query cache, as far as a kept page read uses it. */
export type KeptReadCache = Pick<
  QueryClient,
  "fetchQuery" | "getQueryState" | "removeQueries"
>;

/**
 * An answer kept for less than this is handed out as it is, with no refresh:
 * the page run again after a refresh changed it reads what was just fetched,
 * and asking it again would run the page again on every change (a page over
 * live sessions would never settle). A revisit within it asks nothing.
 */
export const KEPT_ANSWER_FRESH_MS = 30_000;

/** What a load learned from refreshing the answers it was handed from memory. */
export type KeptPageState =
  /** Nothing was answered from memory, or every refresh matched. */
  | { state: "fresh" }
  /** Answered from memory; the pod is asked again. `since`: the oldest answer's time. */
  | { state: "refreshing"; since: number }
  /** A refreshed answer differs from the one the page drew. */
  | { state: "changed"; since: number }
  /** A refresh failed (not a refusal): the page draws data from `since`. */
  | { state: "failed"; since: number }
  /** The pod refused a read it had answered before: its kept answer is gone. */
  | { state: "refused" };

export interface KeptPageReads {
  /** When this load began: a run again after it hands out what it fetched with no refresh. */
  readonly startedAt: number;
  /** One read of the page: the kept answer at once, else the pod's. */
  read(
    input: FrameReadInput,
    run: (input: FrameReadInput) => Promise<unknown>
  ): Promise<unknown>;
  /** Where this load stands. */
  state(): KeptPageState;
  /** Called whenever `state()` may have changed; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/** Same data, by its serialized form (Dates and Maps included, key order as sent). */
export function sameAnswer(a: unknown, b: unknown): boolean {
  return SuperJSON.stringify(a) === SuperJSON.stringify(b);
}

/** The pod said no to this read (not a failure to answer): 400, 403, 404. */
export function isRefusedRead(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const data = (err as { data?: unknown }).data;
  if (!data || typeof data !== "object") return false;
  const code = (data as { code?: unknown }).code;
  return code === "FORBIDDEN" || code === "NOT_FOUND" || code === "BAD_REQUEST";
}

/** One frame load's kept reads. A new load (the page run again) makes a new one. */
export function createKeptPageReads(
  cache: KeptReadCache,
  options: {
    now?: () => number;
    /**
     * The start of the load this one runs again after (`startedAt`): an
     * answer read since was fetched by that load's refresh, however long it
     * took, and is handed out with no refresh. Without it a refresh slower
     * than {@link KEPT_ANSWER_FRESH_MS} would leave its first answers stale
     * again in the run it caused, and a page over live data would never
     * settle.
     */
    freshSince?: number;
  } = {}
): KeptPageReads {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const listeners = new Set<() => void>();
  const refreshed = new Set<string>();
  let served = 0;
  let pending = 0;
  let since = Number.POSITIVE_INFINITY;
  let changed = false;
  let failed = false;
  let refused = false;
  const notify = () => {
    for (const listener of listeners) listener();
  };

  const ask = (
    queryKey: ReturnType<typeof frameReadQueryKey>,
    input: FrameReadInput,
    run: (input: FrameReadInput) => Promise<unknown>
  ) =>
    cache.fetchQuery({
      queryKey,
      // Always the pod: a kept answer is handed out by `read`, never here.
      staleTime: 0,
      // The page's own bridge re-sends an unanswered read; a refresh is not
      // asked twice on a busy pod.
      retry: false,
      queryFn: async () => {
        const answer = await run(input);
        noteStoredAnswerSize(hashKey(queryKey), answer);
        return answer;
      },
    });

  return {
    startedAt,
    read(input, run) {
      const queryKey = frameReadQueryKey(input);
      const held = cache.getQueryState(queryKey);
      if (!held || held.data === undefined) return ask(queryKey, input, run);
      const drawn = held.data;
      if (
        now() - held.dataUpdatedAt < KEPT_ANSWER_FRESH_MS ||
        (options.freshSince !== undefined &&
          held.dataUpdatedAt >= options.freshSince)
      ) {
        return Promise.resolve(drawn);
      }
      served += 1;
      since = Math.min(since, held.dataUpdatedAt);
      const hash = hashKey(queryKey);
      if (!refreshed.has(hash)) {
        refreshed.add(hash);
        pending += 1;
        ask(queryKey, input, run)
          .then((fresh: unknown) => {
            if (!sameAnswer(drawn, fresh)) changed = true;
          })
          .catch((err: unknown) => {
            if (isRefusedRead(err)) {
              refused = true;
              cache.removeQueries({ queryKey, exact: true });
            } else {
              // The kept answer stays in the cache (a failed fetch keeps data).
              failed = true;
            }
          })
          .finally(() => {
            pending -= 1;
            notify();
          });
        notify();
      }
      return Promise.resolve(drawn);
    },
    state() {
      if (served === 0) return { state: "fresh" };
      // A refusal is acted on at once, never after the slowest refresh: the
      // page must stop drawing what the reader may no longer see.
      if (refused) return { state: "refused" };
      if (pending > 0) return { state: "refreshing", since };
      if (changed) return { state: "changed", since };
      if (failed) return { state: "failed", since };
      return { state: "fresh" };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
