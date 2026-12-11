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
  readThroughFrameDoor,
  reviewLens,
  type FrameSurface,
} from "./frame-read-door";
import type { BridgeClient } from "./html-bridge-reads";

const DOC = "11111111-1111-4111-8111-111111111111";
const REFUSED =
  'This page does not declare the read "entities.list" with these params, so the pod refuses it.';

function harness(surface: FrameSurface | null, refuse = false) {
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
