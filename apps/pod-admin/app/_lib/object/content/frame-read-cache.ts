/**
 * A MAP's frame read, kept in the console's query cache (founder, 11 Dec
 * 2026: "when I go back to the page after going on another page, it's still
 * loading a lot"). Data, Engine and the Entities map each draw one whole-pod
 * read (`data.kinds`, `engine.map`, `graph.skeleton`) in a frame that is
 * built anew on every visit; before this, every visit asked the pod again
 * (1.7 MB for the founder's whole graph) and the Engine page asked it TWICE
 * (its panel's `useQuery` and its frame), each behind a spinner.
 *
 * Now a map read goes through the console's ONE query cache, under the same
 * key the page's panel reads it with (`surfaces.frameRead` + its input):
 *
 *   - a revisit within {@link FRAME_MAP_FRESH_MS} draws the kept answer at
 *     once, with no request;
 *   - the panel and the frame share one read, in flight and kept;
 *   - past that, the pod is asked again; the whole graph sends the
 *     `version` it holds, and the pod answers `{ unchanged: true }` instead
 *     of the data when nothing moved (frame contract 20): the kept answer is
 *     handed to the frame, never "unchanged" (the frame did not ask with a
 *     version);
 *   - a write through a console mutation hook (`useMutation`) or from a
 *     module frame marks every kept map read stale (`markFrameReadsStale`):
 *     the next visit after such a change reads anew; an answer restored from
 *     this browser's store is stale at once (`frameMapStaleTime`).
 *
 * Only the map ops are kept: every other frame read goes to the pod each
 * time, as before. A frame that asks with its OWN `version` (the graph asks
 * again when it comes back into view) is passed through, so it gets the
 * pod's own "unchanged" or the new answer; a new answer is kept.
 */

import type { QueryClient } from "@tanstack/react-query";
import type { CellBridgeReadOp } from "@synap-core/types/cell-bridge";

/**
 * How long a map's answer is drawn from memory before the pod is asked again:
 * a revisit "within a few minutes" (warm data, `rules/read-performance`
 * "cache by data class"). A write marks it stale sooner.
 */
export const FRAME_MAP_FRESH_MS = 5 * 60_000;

/** When this page was loaded: an answer kept from before (restored from disk) is stale. */
const PAGE_LOADED_AT = Date.now();

/**
 * How fresh a kept map answer is, for `fetchQuery` and the panels' `useQuery`:
 * {@link FRAME_MAP_FRESH_MS} for one read in this page life; 0 for one this
 * browser restored from its store (`lib/query-persist.ts`), so a reload asks
 * the pod again instead of drawing a map up to 5 minutes old as current.
 */
export function frameMapStaleTime(query: {
  state: { dataUpdatedAt: number };
}): number {
  return query.state.dataUpdatedAt < PAGE_LOADED_AT ? 0 : FRAME_MAP_FRESH_MS;
}

/** The frame read ops kept in the cache: one whole map each. */
export const FRAME_CACHED_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>([
    "graph.skeleton",
    "engine.map",
    "data.kinds",
    // The Data map's bubbles (frame contract 40): one whole map too.
    "data.spaces",
  ]);

/** What `surfaces.frameRead` is asked with (as `readThroughFrameDoor` builds it). */
export interface FrameReadInput {
  surface: unknown;
  op: CellBridgeReadOp;
  params: Record<string, unknown>;
  workspaceId?: string | null;
  projectId?: string;
  projectFilter?: string;
  documentId?: string;
  withMyData?: boolean;
}

/** The console's query cache, as far as a frame read uses it. */
export type FrameReadCache = Pick<
  QueryClient,
  "fetchQuery" | "getQueryData" | "setQueryData" | "invalidateQueries"
>;

/** The tRPC path of the frame read door, as the query cache keys it. */
export const FRAME_READ_PATH = ["surfaces", "frameRead"] as const;

/**
 * Fields of a read that say WHICH frame load asked (logged by the door,
 * never part of what is read): never part of the key, or no two loads
 * would share an answer.
 */
const LOAD_FIELDS = ["loadId", "depth"] as const;

/**
 * The key `trpc.surfaces.frameRead.useQuery(input)` caches under
 * (`@trpc/react-query` v11 `getQueryKeyInternal`): the same key, so the
 * Data and Engine panels and their frames share one read (in the pod's and
 * a space's lens; a project's panel and frame read different inputs).
 */
export function frameReadQueryKey(
  input: FrameReadInput
): readonly [readonly string[], { input: FrameReadInput; type: "query" }] {
  const keyed: Record<string, unknown> = { ...input };
  for (const field of LOAD_FIELDS) delete keyed[field];
  return [
    [...FRAME_READ_PATH],
    { input: keyed as unknown as FrameReadInput, type: "query" },
  ];
}

/** Is this read one the cache keeps? A map op the frame asked without a version. */
export function isCachedFrameRead(input: FrameReadInput): boolean {
  return FRAME_CACHED_OPS.has(input.op) && !("version" in input.params);
}

/** Is this answer the pod's "unchanged" (frame contract 20)? */
function isUnchangedAnswer(answer: unknown): boolean {
  return (
    !!answer &&
    typeof answer === "object" &&
    (answer as { unchanged?: unknown }).unchanged === true
  );
}

/** The `version` of a kept whole-graph answer, when it is one. */
function heldVersion(held: unknown): string | null {
  if (!held || typeof held !== "object") return null;
  const answer = held as { version?: unknown; unchanged?: unknown };
  if (answer.unchanged === true) return null;
  return typeof answer.version === "string" && answer.version.length > 0
    ? answer.version
    : null;
}

/**
 * One frame read: from the cache for a map op, else straight to `run` (the
 * pod). A failed read is never kept: the next ask goes to the pod.
 */
export function cachedFrameRead(
  cache: FrameReadCache | null | undefined,
  input: FrameReadInput,
  run: (input: FrameReadInput) => Promise<unknown>
): Promise<unknown> {
  if (!cache) return run(input);
  if (!isCachedFrameRead(input)) {
    if (!FRAME_CACHED_OPS.has(input.op)) return run(input);
    // A map the frame asks again with its own version (the graph, back in
    // view): its own answer, and a NEW graph is kept for the next visit.
    return run(input).then((answer) => {
      if (!isUnchangedAnswer(answer) && heldVersion(answer)) {
        const params = Object.fromEntries(
          Object.entries(input.params).filter(([k]) => k !== "version")
        );
        cache.setQueryData(frameReadQueryKey({ ...input, params }), answer);
      }
      return answer;
    });
  }
  const queryKey = frameReadQueryKey(input);
  return cache.fetchQuery({
    queryKey,
    staleTime: frameMapStaleTime,
    // The frame never retried a read by itself; a whole-pod map on a busy
    // pod is not asked twice (the client's default is one retry).
    retry: false,
    queryFn: async () => {
      if (input.op !== "graph.skeleton") return run(input);
      // The whole graph: ask with the version held, so an unchanged graph
      // costs a few bytes instead of megabytes.
      const held = cache.getQueryData(queryKey);
      const version = heldVersion(held);
      if (!version) return run(input);
      const answer = await run({
        ...input,
        params: { ...input.params, version },
      });
      if (!isUnchangedAnswer(answer)) return answer;
      // The frame asked without a version: it gets the data, never
      // "unchanged". An "unchanged" for another version is read again whole.
      return (answer as { version?: unknown }).version === version
        ? held
        : run(input);
    },
  });
}

/**
 * Every kept MAP read is stale from now: the next ask of each goes to the
 * pod. Nothing is fetched now (`refetchType: "none"`): a page that is open
 * keeps what it draws, and the next visit reads anew. Other frame reads are
 * not kept, so they are left alone.
 */
export function markFrameReadsStale(
  cache: Pick<QueryClient, "invalidateQueries"> | null | undefined
): void {
  if (!cache) return;
  void cache.invalidateQueries({
    queryKey: [[...FRAME_READ_PATH]],
    predicate: (query) => {
      const op = (query.queryKey[1] as { input?: { op?: unknown } } | undefined)
        ?.input?.op;
      return FRAME_CACHED_OPS.has(op as CellBridgeReadOp);
    },
    refetchType: "none",
  });
}
