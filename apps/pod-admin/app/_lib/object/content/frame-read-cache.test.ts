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
  it("the three maps, a few minutes", () => {
    expect([...FRAME_CACHED_OPS].sort()).toEqual([
      "data.kinds",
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
});
