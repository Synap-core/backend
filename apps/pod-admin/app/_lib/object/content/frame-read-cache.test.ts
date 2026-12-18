/**
 * Which frame reads the console keeps (`frame-read-cache.ts`), under which
 * key, and how a write makes them stale. The door's behaviour with a cache
 * (revisit, shared key, version, failure) is in `frame-read-door.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  FRAME_CACHED_OPS,
  FRAME_MAP_FRESH_MS,
  cachedFrameRead,
  frameMapStaleTime,
  frameReadQueryKey,
  isCachedFrameRead,
  markFrameReadsStale,
  type FrameReadInput,
} from "./frame-read-cache";

const input = (
  op: FrameReadInput["op"],
  params: Record<string, unknown> = {}
): FrameReadInput => ({
  surface: { kind: "cell", typeKey: "cell:synap-renderers:engine-map" },
  op,
  params,
  workspaceId: null,
});

describe("the frame reads the console keeps", () => {
  it("the maps, a few minutes", () => {
    expect([...FRAME_CACHED_OPS].sort()).toEqual([
      "data.kinds",
      "data.spaces",
      "engine.map",
      "graph.skeleton",
    ]);
    expect(FRAME_MAP_FRESH_MS).toBe(5 * 60_000);
  });

  it("a map op without a version is kept; with the frame's own version, or another op, it is not", () => {
    expect(isCachedFrameRead(input("engine.map"))).toBe(true);
    expect(isCachedFrameRead(input("graph.skeleton"))).toBe(true);
    expect(isCachedFrameRead(input("graph.skeleton", { version: "v1" }))).toBe(
      false
    );
    expect(isCachedFrameRead(input("entities.list"))).toBe(false);
  });

  it("the key is the tRPC query key of surfaces.frameRead with that input", () => {
    expect(frameReadQueryKey(input("engine.map"))).toEqual([
      ["surfaces", "frameRead"],
      { input: input("engine.map"), type: "query" },
    ]);
  });

  it("a write marks every kept frame read stale, and nothing else", async () => {
    const cache = new QueryClient();
    cache.setQueryData(frameReadQueryKey(input("engine.map")), { a: 1 });
    cache.setQueryData([["signals", "count"], { type: "query" }], 3);
    markFrameReadsStale(cache);
    await Promise.resolve();
    const state = (key: readonly unknown[]) =>
      cache.getQueryCache().find({ queryKey: key, exact: true })!.state;
    expect(state(frameReadQueryKey(input("engine.map"))).isInvalidated).toBe(
      true
    );
    expect(state([["signals", "count"], { type: "query" }]).isInvalidated).toBe(
      false
    );
    // Kept, not dropped: a page that is open keeps what it draws.
    expect(cache.getQueryData(frameReadQueryKey(input("engine.map")))).toEqual({
      a: 1,
    });
  });

  it("a frame read of another op is never marked: it is not kept", async () => {
    const cache = new QueryClient();
    const other = frameReadQueryKey(input("entities.list"));
    cache.setQueryData(other, { items: [] });
    markFrameReadsStale(cache);
    await Promise.resolve();
    expect(
      cache.getQueryCache().find({ queryKey: other, exact: true })!.state
        .isInvalidated
    ).toBe(false);
  });

  it("a frame load's own stamp is never part of the key", () => {
    const stamped = {
      ...input("engine.map"),
      loadId: "load-1",
      depth: 0,
    } as FrameReadInput;
    expect(frameReadQueryKey(stamped)).toEqual(
      frameReadQueryKey(input("engine.map"))
    );
  });
});

describe("how long a kept map is drawn without asking", () => {
  it("one read in this page life: 5 minutes; one restored from before the page loaded: stale", () => {
    expect(frameMapStaleTime({ state: { dataUpdatedAt: Date.now() } })).toBe(
      FRAME_MAP_FRESH_MS
    );
    expect(frameMapStaleTime({ state: { dataUpdatedAt: 1_000 } })).toBe(0);
  });

  it("a failed map read is asked once, whatever the client's retry default", async () => {
    // The console's client retries a query once by default (providers.tsx).
    const cache = new QueryClient({
      defaultOptions: { queries: { retry: 1 } },
    });
    let asked = 0;
    await expect(
      cachedFrameRead(cache, input("engine.map"), async () => {
        asked += 1;
        throw new Error("pod busy");
      })
    ).rejects.toThrow("pod busy");
    expect(asked).toBe(1);
  });

  it("a new graph the frame read with its own version is kept for the next visit", async () => {
    const cache = new QueryClient();
    const graph = { kinds: [], nodes: { id: [] }, version: "v2" };
    const asked: FrameReadInput[] = [];
    const run = async (i: FrameReadInput) => {
      asked.push(i);
      return graph;
    };
    await cachedFrameRead(
      cache,
      input("graph.skeleton", { version: "v1" }),
      run
    );
    expect(
      cache.getQueryData(frameReadQueryKey(input("graph.skeleton")))
    ).toEqual(graph);
    // The next visit (no version) draws it with no request.
    expect(await cachedFrameRead(cache, input("graph.skeleton"), run)).toEqual(
      graph
    );
    expect(asked).toHaveLength(1);
  });

  it("an 'unchanged' for another version is read again whole, never handed on", async () => {
    const cache = new QueryClient();
    const key = frameReadQueryKey(input("graph.skeleton"));
    cache.setQueryData(
      key,
      { nodes: { id: [] }, version: "v1" },
      { updatedAt: 1 }
    );
    const whole = { nodes: { id: ["a"] }, version: "v3" };
    const run = async (i: FrameReadInput) =>
      "version" in i.params ? { unchanged: true, version: "v2" } : whole;
    expect(await cachedFrameRead(cache, input("graph.skeleton"), run)).toEqual(
      whole
    );
  });
});
