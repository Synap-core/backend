/**
 * A live source in a frame (frame contract 62): who may read it, what a
 * published page carries, what fits the bridge, and the ask to connect one.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_MAX_ANSWER_CHARS,
  CELL_BRIDGE_PERSON_ONLY_READ_OPS,
  SOURCE_IMAGE_MAX_BYTES,
  SOURCE_LIVE_CURSOR_MAX_CHARS,
  cellBridgeAnswer,
  parseFrameConnectSource,
  parseFrameOpen,
  pickBridgeParams,
  publishedReadRefusal,
} from "./index.js";

describe("the reads of a live source", () => {
  it("a published page never carries one", () => {
    for (const op of CELL_BRIDGE_PERSON_ONLY_READ_OPS) {
      expect(publishedReadRefusal({ op })).toContain("published");
    }
  });

  it("a page cannot name a connection or an address: both are dropped", () => {
    expect(
      pickBridgeParams("source.image", {
        provider: "acme",
        kind: "record.playlist",
        id: "p1",
        connectionId: "c1",
        url: "https://evil.example/x",
      })
    ).toEqual({ provider: "acme", kind: "record.playlist", id: "p1" });
  });

  it("a service's long cursor is kept whole, never dropped (the first page again)", () => {
    const cursor = "c".repeat(SOURCE_LIVE_CURSOR_MAX_CHARS);
    expect(pickBridgeParams("source.live", { cursor })).toEqual({ cursor });
  });

  it("the largest picture fits the bridge", () => {
    const base64 = "A".repeat(Math.ceil(SOURCE_IMAGE_MAX_BYTES / 3) * 4);
    const answer = { status: "ok", id: "p1", mimeType: "image/jpeg", base64 };
    expect(JSON.stringify(answer).length).toBeLessThan(
      CELL_BRIDGE_MAX_ANSWER_CHARS
    );
    expect(cellBridgeAnswer("1", answer, "source.image")).toHaveProperty(
      "data"
    );
  });
});

describe("parseFrameConnectSource", () => {
  const ask = (surface: unknown) => ({ type: "synap:surface:open", surface });

  it("keeps the two names and drops anything else the page added", () => {
    expect(
      parseFrameConnectSource(
        ask({
          kind: "connect-source",
          sourceKind: "record.playlist",
          provider: "acme-music",
          url: "https://evil.example",
          return: "//evil.example",
        })
      )
    ).toEqual({ sourceKind: "record.playlist", provider: "acme-music" });
    expect(
      parseFrameConnectSource(
        ask({ kind: "connect-source", sourceKind: "record.playlist" })
      )
    ).toEqual({ sourceKind: "record.playlist" });
  });

  it.each([
    ["no source kind", { kind: "connect-source" }],
    ["a path as kind", { kind: "connect-source", sourceKind: "../x" }],
    [
      "an address as provider",
      { kind: "connect-source", sourceKind: "a", provider: "https://x.test" },
    ],
    ["an object open", { kind: "object", sourceKind: "a" }],
    ["no surface", null],
  ])("%s: dropped", (_n, surface) => {
    expect(parseFrameConnectSource(ask(surface))).toBeNull();
  });

  it("is not an object open: the two never answer the same message", () => {
    expect(
      parseFrameOpen(ask({ kind: "connect-source", sourceKind: "a" }))
    ).toBeNull();
  });
});
