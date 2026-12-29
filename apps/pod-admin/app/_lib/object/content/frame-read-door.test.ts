/**
 * Pod admin's page frames read through THE frame read door (Surfaces P6a):
 * a running HTML page's `synap:query` (`createPageFrameHost`, what
 * `HtmlFrame` runs) goes to `surfaces.frameRead` named as the surface the
 * frame draws, never to a procedure the console picks itself:
 *
 *   - a stored page reads as `{kind: "document", id}`, with no lens of its
 *     own (the door reads it in the page's own space);
 *   - an HTML cell reads as `{kind: "cell", typeKey}`, in the host's space;
 *   - the frame's own `workspaceId` never reaches the door;
 *   - a refusal of the door (403 FRAME_READ_UNDECLARED) reaches the page as
 *     an ERROR, never as an empty answer;
 *   - a frame whose surface the host cannot name reads nothing;
 *   - every read carries the frame LOAD the leaf host stamped (`loadId`,
 *     `depth`): one id per host, depth 2 for a read asked after another
 *     answered (rules out "the host measures, the door never hears it").
 *
 * The module frame's twin rows live in `module-frame.test.tsx`.
 */
import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { CELL_FRAME_NO_READS } from "@synap-core/types/cell-bridge";

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
  },
}));

import { createPageFrameHost } from "./html-frame";
import {
  frameReviewKey,
  frameSurfaceKey,
  frameSurfaceOfKey,
  isProjectFilterRefusal,
  frameReadFor,
  readThroughFrameDoor,
  reviewLens,
  type FrameSurface,
} from "./frame-read-door";
import type { BridgeClient } from "./html-bridge-reads";
import {
  KEPT_ANSWER_FRESH_MS,
  createKeptPageReads,
  type KeptPageReads,
} from "./kept-page-reads";

const DOC = "11111111-1111-4111-8111-111111111111";
const REFUSED =
  'This page does not declare the read "entities.list" with these params, so the pod refuses it.';

function harness(
  surface: FrameSurface | null,
  refuse = false,
  /** This load's kept reads (`kept-page-reads.ts`), as `HtmlFrame` hands them. */
  kept: KeptPageReads | null = null,
  /** The pod never answers (a stalled pod). */
  hang = false
) {
  const posted: Record<string, unknown>[] = [];
  const frame = {
    postMessage: (message: unknown) =>
      posted.push(message as Record<string, unknown>),
  };
  const calls: Array<[string, unknown]> = [];
  const procedure =
    (name: string) =>
    async (input: unknown): Promise<unknown> => {
      calls.push([name, input]);
      if (hang) return new Promise(() => {});
      if (refuse) throw new Error(REFUSED);
      return { items: [{ id: "e-1" }] };
    };
  // Every procedure the console could have picked itself is here: a read
  // that skipped the door would be recorded under its own name.
  const client = {
    surfaces: { frameRead: { query: procedure("surfaces.frameRead") } },
    entities: {
      list: { query: procedure("entities.list") },
      get: { query: procedure("entities.get") },
    },
  } as unknown as BridgeClient;
  const onMessage = createPageFrameHost({
    frameWindow: () => frame,
    client,
    surface,
    workspaceId: "ws-1",
    kept,
  });

  // The frame's document hands over its reply port first (`frame-channel.ts`
  // in the types leaf): every answer reaches it there, never on its window.
  void onMessage({
    source: frame,
    origin: "null",
    data: { type: "synap:hello" },
    ports: [
      {
        postMessage: (m: unknown) => {
          if ((m as { type?: unknown }).type !== "synap:channel:ready")
            frame.postMessage(m);
        },
      },
    ],
  });
  const read = () =>
    onMessage({
      source: frame,
      origin: "null",
      data: {
        type: "synap:query",
        id: "q1",
        operation: "entities.list",
        params: { profileSlug: "deal", workspaceId: "someone-elses-space" },
      },
    });
  return { posted, calls, read };
}

describe("a page frame reads through THE frame read door", () => {
  it("a stored page reads as its document, in its own space", async () => {
    const h = harness({ kind: "document", id: DOC });
    await h.read();
    expect(h.calls).toEqual([
      [
        "surfaces.frameRead",
        {
          surface: { kind: "document", id: DOC },
          op: "entities.list",
          params: { profileSlug: "deal" },
          loadId: expect.any(String),
          depth: 1,
        },
      ],
    ]);
    expect(h.posted).toEqual([
      {
        type: "synap:query:result",
        id: "q1",
        data: { items: [{ id: "e-1" }] },
      },
    ]);
  });

  it("an HTML cell reads as its type, in the host's space", async () => {
    const h = harness({ kind: "cell", typeKey: "generated:q3-report" });
    await h.read();
    expect(h.calls).toEqual([
      [
        "surfaces.frameRead",
        {
          surface: { kind: "cell", typeKey: "generated:q3-report" },
          op: "entities.list",
          params: { profileSlug: "deal" },
          workspaceId: "ws-1",
          loadId: expect.any(String),
          depth: 1,
        },
      ],
    ]);
  });

  it("a read the door refuses reaches the page as an error, never as data", async () => {
    const h = harness({ kind: "document", id: DOC }, true);
    await h.read();
    expect(h.posted).toEqual([
      { type: "synap:query:result", id: "q1", error: REFUSED },
    ]);
  });

  it("a frame with no surface reads nothing: the door is never asked", async () => {
    const h = harness(null);
    await h.read();
    expect(h.calls).toEqual([]);
    expect(h.posted).toEqual([
      { type: "synap:query:result", id: "q1", error: CELL_FRAME_NO_READS },
    ]);
  });

  it("every read carries its frame load: one id per host, depth 2 once a read answered, a new host a new load", async () => {
    const h = harness({ kind: "document", id: DOC });
    await h.read();
    await h.read();
    const again = harness({ kind: "document", id: DOC });
    await again.read();
    const loads = [...h.calls, ...again.calls].map(([, input]) => {
      const { loadId, depth } = input as { loadId: string; depth: number };
      return { loadId, depth };
    });
    expect(loads.map((l) => l.depth)).toEqual([1, 2, 1]);
    expect(loads[0]!.loadId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(loads[1]!.loadId).toBe(loads[0]!.loadId);
    expect(loads[2]!.loadId).not.toBe(loads[0]!.loadId);
  });
});

describe("the host's project filter rides the door for a cell in a space only", () => {
  const WS = "22222222-2222-4222-8222-222222222222";
  const PROJECT = "33333333-3333-4333-8333-333333333333";
  const door = async (
    surface: FrameSurface,
    lens: Parameters<typeof readThroughFrameDoor>[4]
  ) => {
    const seen: unknown[] = [];
    const client = {
      surfaces: {
        frameRead: {
          query: async (input: unknown) => {
            seen.push(input);
            return { items: [] };
          },
        },
      },
    } as unknown as BridgeClient;
    await readThroughFrameDoor(client, surface, "entities.list", {}, lens);
    return seen[0] as Record<string, unknown>;
  };

  it("a cell sends projectFilter beside its space", async () => {
    const sent = await door(
      { kind: "cell", typeKey: "cell:x:y" },
      { workspaceId: WS, projectFilter: PROJECT }
    );
    expect(sent).toMatchObject({ workspaceId: WS, projectFilter: PROJECT });
    expect(sent).not.toHaveProperty("projectId");
  });

  it("a project lens WITH a project filter is refused loudly, nothing is read", async () => {
    await expect(
      door(
        { kind: "cell", typeKey: "cell:x:y" },
        { workspaceId: WS, projectId: PROJECT, projectFilter: PROJECT }
      )
    ).rejects.toThrow(/project lens .* project filter/);
  });

  it("never for a page, never without one", async () => {
    const page = await door(
      { kind: "document", id: DOC },
      { workspaceId: WS, projectFilter: PROJECT }
    );
    expect(page).not.toHaveProperty("projectFilter");
    const none = await door(
      { kind: "cell", typeKey: "cell:x:y" },
      { workspaceId: WS }
    );
    expect(none).not.toHaveProperty("projectFilter");
  });
});

describe("the document a cell is drawn for rides its comments read only (frame contract 68)", () => {
  const WS = "22222222-2222-4222-8222-222222222222";
  const door = async (
    surface: FrameSurface,
    op: Parameters<typeof readThroughFrameDoor>[2],
    lens: Parameters<typeof readThroughFrameDoor>[4]
  ) => {
    const seen: unknown[] = [];
    const client = {
      surfaces: {
        frameRead: {
          query: async (input: unknown) => {
            seen.push(input);
            return {};
          },
        },
      },
    } as unknown as BridgeClient;
    await readThroughFrameDoor(client, surface, op, {}, lens);
    return seen[0] as Record<string, unknown>;
  };

  it("a cell's comments.threads names the host's document beside its space", async () => {
    const sent = await door(
      { kind: "cell", typeKey: "cell:synap:document" },
      "comments.threads",
      { workspaceId: WS, documentId: DOC }
    );
    expect(sent).toMatchObject({ workspaceId: WS, documentId: DOC });
  });

  it("no other read carries it, a page never does, and none without one", async () => {
    const other = await door(
      { kind: "cell", typeKey: "cell:synap:document" },
      "documents.get",
      { workspaceId: WS, documentId: DOC }
    );
    expect(other).not.toHaveProperty("documentId");
    const page = await door({ kind: "document", id: DOC }, "comments.threads", {
      workspaceId: WS,
      documentId: DOC,
    });
    expect(page).not.toHaveProperty("documentId");
    const none = await door(
      { kind: "cell", typeKey: "cell:synap:document" },
      "comments.threads",
      { workspaceId: WS }
    );
    expect(none).not.toHaveProperty("documentId");
  });
});

describe("the command bar's pod-wide read (frame contract 39)", () => {
  const WS = "22222222-2222-4222-8222-222222222222";
  const PROJECT = "33333333-3333-4333-8333-333333333333";
  const BAR = {
    kind: "cell" as const,
    typeKey: "cell:synap-renderers:command-bar",
  };
  const recording = () => {
    const seen: Record<string, unknown>[] = [];
    const client = {
      surfaces: {
        frameRead: {
          query: async (input: Record<string, unknown>) => {
            seen.push(input);
            return { hits: [], found: 0 };
          },
        },
      },
    } as unknown as BridgeClient;
    return { client, seen };
  };

  it("an asked pod-wide read stamps podWide, keeps the page's space to name the cell, and carries no project", async () => {
    const { client, seen } = recording();
    const read = frameReadFor(client, BAR, {
      workspaceId: WS,
      projectId: PROJECT,
    });
    await read("search.records", { query: "acme" }, undefined, {
      podWide: true,
    });
    expect(seen[0]).toMatchObject({
      op: "search.records",
      workspaceId: WS,
      podWide: true,
    });
    expect(seen[0]).not.toHaveProperty("projectId");
  });

  it("a read the host did not stamp carries no podWide", async () => {
    const { client, seen } = recording();
    await frameReadFor(client, BAR, { workspaceId: WS })("search.records", {
      query: "acme",
    });
    expect(seen[0]).not.toHaveProperty("podWide");
  });

  it("a page never reads pod-wide", async () => {
    const { client, seen } = recording();
    await readThroughFrameDoor(
      client,
      { kind: "document", id: DOC },
      "search.records",
      { query: "x" },
      { workspaceId: WS, podWide: true }
    );
    expect(seen[0]).not.toHaveProperty("podWide");
  });
});

describe("one surface key and one review opt-in, for both frames (review round, 8 Dec 2026)", () => {
  it("a surface goes to its key and back, whatever its id holds", () => {
    const surfaces: FrameSurface[] = [
      { kind: "cell", typeKey: "generated:company-card" },
      { kind: "document", id: "11111111-1111-4111-8111-111111111111" },
      { kind: "cell-version", cellId: "c@1", version: 4 },
      // A local pack's cell reads as the person's draft (`local-pack/`).
      { kind: "draft", draftId: "6f1c1f3e-8b1a-4c3e-9d1e-2a3b4c5d6e7f" },
    ];
    for (const surface of surfaces) {
      expect(frameSurfaceOfKey(frameSurfaceKey(surface))).toEqual(surface);
    }
    // The page frame's mark keeps its spelling.
    expect(frameSurfaceKey(surfaces[0]!)).toBe("cell:generated:company-card");
    expect(frameSurfaceKey(surfaces[2]!)).toBe("cell-version:c@1@4");
    for (const bad of [
      "",
      "cell:",
      "draft:",
      "view:v1",
      "cell-version:c@0",
      "x",
    ]) {
      expect(frameSurfaceOfKey(bad)).toBeNull();
    }
  });

  it("only this pod's candidate, with the person's yes, runs on their data", () => {
    const sample = async () => ({});
    expect(frameReviewKey(null)).toBe("");
    expect(frameReviewKey({ source: "pod", sample })).toBe("pod:sample");
    expect(frameReviewKey({ source: "pod", sample, withMyData: true })).toBe(
      "pod:mine"
    );
    expect(frameReviewKey({ source: "outside", sample })).toBe(
      "outside:sample"
    );
    expect(reviewLens({ source: "pod", sample, withMyData: true })).toEqual({
      withMyData: true,
    });
    expect(reviewLens({ source: "pod", sample, withMyData: false })).toEqual(
      {}
    );
    expect(reviewLens({ source: "outside", sample })).toEqual({});
    expect(reviewLens(undefined)).toEqual({});
  });
});

describe("isProjectFilterRefusal", () => {
  it("is the pod's typed refusal of the project filter, and nothing else", () => {
    expect(
      isProjectFilterRefusal({
        data: {
          code: "BAD_REQUEST",
          reasonCode: "FRAME_PROJECT_FILTER_UNSUPPORTED",
        },
      })
    ).toBe(true);
    for (const other of [
      { data: { code: "BAD_REQUEST", reasonCode: "FRAME_READ_UNDECLARED" } },
      { data: { code: "FORBIDDEN", reasonCode: "FRAME_PROJECT_NOT_IN_SPACE" } },
      { data: { code: "BAD_REQUEST" } },
      new Error("FRAME_PROJECT_FILTER_UNSUPPORTED"),
      null,
      "FRAME_PROJECT_FILTER_UNSUPPORTED",
    ]) {
      expect(isProjectFilterRefusal(other)).toBe(false);
    }
  });
});

/**
 * A map's read is kept between visits (founder, 11 Dec 2026: "when I go back
 * to the page ... it's still loading a lot"). The door is handed the
 * console's query cache: a map op asked again within its window costs no
 * request; any other op goes to the pod every time. Rules out "a revisit
 * downloads the whole graph again" and "every read is now cached".
 */
describe("a map read is kept in the console's cache between visits", () => {
  const ENGINE = {
    kind: "cell",
    typeKey: "cell:synap-renderers:engine-map",
  } as const;
  const GRAPH = {
    kind: "cell",
    typeKey: "cell:synap-renderers:entity-graph",
  } as const;
  const POD = { workspaceId: null };
  const pod = (answer: (input: Record<string, unknown>) => unknown) => {
    const asked: Record<string, unknown>[] = [];
    const client = {
      surfaces: {
        frameRead: {
          query: async (input: Record<string, unknown>) => {
            asked.push(input);
            return answer(input);
          },
        },
      },
    } as unknown as BridgeClient;
    return { client, asked };
  };
  const cacheOf = () =>
    new QueryClient({ defaultOptions: { queries: { retry: false } } });

  it("a second visit to the Engine map draws the kept answer, with no request", async () => {
    const { client, asked } = pod(() => ({ nodes: [1] }));
    const cache = cacheOf();
    const first = await readThroughFrameDoor(
      client,
      ENGINE,
      "engine.map",
      {},
      POD,
      cache
    );
    const again = await readThroughFrameDoor(
      client,
      ENGINE,
      "engine.map",
      {},
      POD,
      cache
    );
    expect(again).toEqual(first);
    expect(asked).toHaveLength(1);
  });

  it("the page's panel and its frame share one key: the panel's read is the frame's", async () => {
    const { client, asked } = pod(() => ({ kinds: ["note"] }));
    const cache = cacheOf();
    const input = {
      surface: { kind: "cell", typeKey: "cell:synap-renderers:data-map" },
      op: "data.kinds",
      params: {},
      workspaceId: null,
    };
    // What `trpc.surfaces.frameRead.useQuery(input)` caches under.
    cache.setQueryData([["surfaces", "frameRead"], { input, type: "query" }], {
      kinds: ["from-the-panel"],
    });
    const read = await readThroughFrameDoor(
      client,
      { kind: "cell", typeKey: "cell:synap-renderers:data-map" },
      "data.kinds",
      {},
      POD,
      cache
    );
    expect(read).toEqual({ kinds: ["from-the-panel"] });
    expect(asked).toHaveLength(0);
  });

  it("CONTROL: any other read goes to the pod every time", async () => {
    const { client, asked } = pod(() => ({ items: [] }));
    const cache = cacheOf();
    await readThroughFrameDoor(client, ENGINE, "entities.list", {}, POD, cache);
    await readThroughFrameDoor(client, ENGINE, "entities.list", {}, POD, cache);
    expect(asked).toHaveLength(2);
  });

  it("a stale whole graph is asked with the version held; 'unchanged' hands the frame the kept data", async () => {
    // Only the clock is faked: the query cache's own timers run as usual.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const graph = { kinds: ["note"], nodes: { id: ["a"] }, version: "v1" };
      const { client, asked } = pod((input) =>
        (input.params as { version?: string }).version === "v1"
          ? { unchanged: true, version: "v1" }
          : graph
      );
      const cache = cacheOf();
      expect(
        await readThroughFrameDoor(
          client,
          GRAPH,
          "graph.skeleton",
          {},
          POD,
          cache
        )
      ).toEqual(graph);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      const again = await readThroughFrameDoor(
        client,
        GRAPH,
        "graph.skeleton",
        {},
        POD,
        cache
      );
      expect(asked).toHaveLength(2);
      expect(asked[0]!.params).toEqual({});
      expect(asked[1]!.params).toEqual({ version: "v1" });
      // The frame asked without a version: it gets the data, never "unchanged".
      expect(again).toEqual(graph);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a frame that asks with its own version gets the pod's own answer", async () => {
    const { client, asked } = pod(() => ({ unchanged: true, version: "v9" }));
    const cache = cacheOf();
    const read = await readThroughFrameDoor(
      client,
      GRAPH,
      "graph.skeleton",
      { version: "v9" },
      POD,
      cache
    );
    expect(read).toEqual({ unchanged: true, version: "v9" });
    await readThroughFrameDoor(
      client,
      GRAPH,
      "graph.skeleton",
      { version: "v9" },
      POD,
      cache
    );
    expect(asked).toHaveLength(2);
  });

  it("a failed read is never kept: the next visit asks again", async () => {
    let fail = true;
    const { client, asked } = pod(() => {
      if (fail) throw new Error("pod down");
      return { nodes: [] };
    });
    const cache = cacheOf();
    await expect(
      readThroughFrameDoor(client, ENGINE, "engine.map", {}, POD, cache)
    ).rejects.toThrow("pod down");
    fail = false;
    await expect(
      readThroughFrameDoor(client, ENGINE, "engine.map", {}, POD, cache)
    ).resolves.toEqual({ nodes: [] });
    expect(asked).toHaveLength(2);
  });

  it("after a write, the next visit reads anew", async () => {
    const { client, asked } = pod(() => ({ nodes: [] }));
    const cache = cacheOf();
    await readThroughFrameDoor(client, ENGINE, "engine.map", {}, POD, cache);
    // What `markFrameReadsStale` does after a write (console or frame).
    await cache.invalidateQueries({
      queryKey: [["surfaces", "frameRead"]],
      refetchType: "none",
    });
    await readThroughFrameDoor(client, ENGINE, "engine.map", {}, POD, cache);
    expect(asked).toHaveLength(2);
  });
});

describe("a page reopened draws what it read last time (kept reads, 22 Dec 2026)", () => {
  it("through the page host: the second load is answered from the kept answer while the pod has not answered", async () => {
    const cache = new QueryClient();
    const first = harness(
      { kind: "document", id: DOC },
      false,
      createKeptPageReads(cache)
    );
    await first.read();
    expect(first.posted).toEqual([
      {
        type: "synap:query:result",
        id: "q1",
        data: { items: [{ id: "e-1" }] },
      },
    ]);
    // Reopened later, on a pod that does not answer.
    const later = () => Date.now() + KEPT_ANSWER_FRESH_MS + 60_000;
    const kept = createKeptPageReads(cache, { now: later });
    const again = harness({ kind: "document", id: DOC }, false, kept, true);
    await again.read();
    expect(again.posted).toEqual([
      {
        type: "synap:query:result",
        id: "q1",
        data: { items: [{ id: "e-1" }] },
      },
    ]);
    // The pod is asked again behind it, as the door's same read.
    expect(again.calls.map(([name]) => name)).toEqual(["surfaces.frameRead"]);
    expect(kept.state().state).toBe("refreshing");
  });

  it("a review surface never reads kept answers: every read asks the pod", async () => {
    const cache = new QueryClient();
    const surface: FrameSurface = {
      kind: "cell-version",
      cellId: "c-1",
      version: 2,
    };
    const first = harness(surface, false, createKeptPageReads(cache));
    await first.read();
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
  });

  it("a live source is never kept: every read asks the pod, nothing stays in the cache", async () => {
    const cache = new QueryClient();
    const asked: unknown[] = [];
    const client = {
      surfaces: {
        frameRead: {
          query: async (input: unknown) => {
            asked.push(input);
            return { status: "ok", items: [], nextCursor: null };
          },
        },
      },
    } as unknown as BridgeClient;
    for (let i = 0; i < 2; i++) {
      await readThroughFrameDoor(
        client,
        { kind: "document", id: DOC },
        "source.live",
        { provider: "acme-music", kind: "record.playlist" },
        { workspaceId: null },
        cache,
        undefined,
        createKeptPageReads(cache)
      );
    }
    expect(asked).toHaveLength(2);
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
  });
});
