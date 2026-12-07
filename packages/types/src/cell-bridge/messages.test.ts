/**
 * Every message a module frame sends its host, parsed once
 * (`parseCellFrameMessage`). What is not ours, or is malformed, is null.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_FRAME_MAX_ERROR_CHARS,
  parseCellBridgeMessage,
  parseCellFrameMessage,
} from "./index.js";

describe("the module frame's messages", () => {
  it("the handshake: ready and mounted", () => {
    expect(parseCellFrameMessage({ type: "synap:ready" })).toEqual({
      type: "synap:ready",
    });
    expect(parseCellFrameMessage({ type: "synap:mounted", extra: 1 })).toEqual({
      type: "synap:mounted",
    });
  });

  it("a resize is a height in (0, 10000]", () => {
    expect(
      parseCellFrameMessage({ type: "synap:resize", height: 320 })
    ).toEqual({ type: "synap:resize", height: 320 });
    expect(
      parseCellFrameMessage({ type: "synap:resize", height: 10_000 })
    ).toEqual({ type: "synap:resize", height: 10_000 });
    for (const height of [0, -1, 10_001, Infinity, Number.NaN, "x", null])
      expect(
        parseCellFrameMessage({ type: "synap:resize", height }),
        String(height)
      ).toBe(null);
  });

  it("an error is cut at 500 characters, and never empty", () => {
    const long = parseCellFrameMessage({
      type: "synap:error",
      message: "x".repeat(2_000),
    });
    expect(long?.type).toBe("synap:error");
    expect((long as { message: string }).message).toHaveLength(
      CELL_FRAME_MAX_ERROR_CHARS
    );
    expect(parseCellFrameMessage({ type: "synap:error" })).toEqual({
      type: "synap:error",
      message: "The view reported an error.",
    });
  });

  it("an error keeps a known reason and drops any other", () => {
    expect(
      parseCellFrameMessage({
        type: "synap:error",
        message: "Not a list",
        reason: "not-drawn",
      })
    ).toEqual({
      type: "synap:error",
      message: "Not a list",
      reason: "not-drawn",
    });
    expect(
      parseCellFrameMessage({
        type: "synap:error",
        message: "x",
        reason: "evil",
      })
    ).toEqual({ type: "synap:error", message: "x" });
  });

  it("an error keeps needs-subject: a renderer opened without the one object it draws", () => {
    expect(
      parseCellFrameMessage({
        type: "synap:error",
        message: "This renderer was opened without anything to show.",
        reason: "needs-subject",
      })
    ).toEqual({
      type: "synap:error",
      message: "This renderer was opened without anything to show.",
      reason: "needs-subject",
    });
  });

  it("navigate carries a typed target, nothing else", () => {
    expect(
      parseCellFrameMessage({
        type: "synap:navigate",
        target: { type: "entity", id: "e1", secret: "x" },
      })
    ).toEqual({ type: "synap:navigate", target: { type: "entity", id: "e1" } });
    expect(
      parseCellFrameMessage({
        type: "synap:navigate",
        target: { type: "shell" },
      })
    ).toBe(null);
    expect(parseCellFrameMessage({ type: "synap:navigate", target: "x" })).toBe(
      null
    );
  });

  it("navigate opens https URLs only: javascript:, data: and http: are refused", () => {
    const nav = (url: string) =>
      parseCellFrameMessage({
        type: "synap:navigate",
        target: { type: "url", url },
      });
    expect(nav("https://example.com/a?b=1")).toEqual({
      type: "synap:navigate",
      target: { type: "url", url: "https://example.com/a?b=1" },
    });
    for (const url of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://example.com",
      "//example.com",
      "not a url",
      `https://example.com/${"x".repeat(2048)}`,
    ])
      expect(nav(url), url).toBe(null);
  });

  it("a toast's level is info unless it says error", () => {
    expect(
      parseCellFrameMessage({
        type: "synap:toast",
        message: "Saved",
        level: "warn",
      })
    ).toEqual({ type: "synap:toast", message: "Saved", level: "info" });
    expect(
      parseCellFrameMessage({
        type: "synap:toast",
        message: "No",
        level: "error",
      })
    ).toEqual({ type: "synap:toast", message: "No", level: "error" });
    expect(parseCellFrameMessage({ type: "synap:toast", message: " " })).toBe(
      null
    );
  });

  it("open-panel, surface:open and context-update keep their shapes", () => {
    expect(
      parseCellFrameMessage({
        type: "synap:open-panel",
        id: "1",
        panelType: "entity",
        resourceId: "e1",
      })
    ).toEqual({
      type: "synap:open-panel",
      id: "1",
      panelType: "entity",
      resourceId: "e1",
    });
    expect(
      parseCellFrameMessage({
        type: "synap:open-panel",
        id: "1",
        panelType: "settings",
        resourceId: "e1",
      })
    ).toBe(null);
    expect(
      parseCellFrameMessage({
        type: "synap:surface:open",
        surface: { kind: "object", objectKind: "entity", objectId: "e1" },
      })
    ).toEqual({
      type: "synap:surface:open",
      surface: { kind: "object", objectKind: "entity", objectId: "e1" },
    });
    expect(
      parseCellFrameMessage({ type: "synap:surface:open", surface: [] })
    ).toBe(null);
    expect(
      parseCellFrameMessage({ type: "synap:context-update", meta: { a: 1 } })
    ).toEqual({ type: "synap:context-update", meta: { a: 1 } });
  });

  it("the bridge messages are the page bridge's own parse (a subset, one rule)", () => {
    for (const data of [
      { type: "synap:query", id: "q1", operation: "entities.list", params: {} },
      {
        type: "synap:mutate",
        id: "m1",
        operation: "create_entity",
        payload: {},
      },
      { type: "synap:query", id: "", operation: "entities.list" },
      { type: "synap:query", id: "q1", operation: "x".repeat(101) },
    ])
      expect(parseCellFrameMessage(data)).toEqual(parseCellBridgeMessage(data));
  });

  it("anything else is not ours", () => {
    for (const data of [
      null,
      "synap:ready",
      [],
      { type: "synap:init" },
      { type: "webpackOk" },
      { type: 42 },
    ])
      expect(parseCellFrameMessage(data)).toBe(null);
  });
});
