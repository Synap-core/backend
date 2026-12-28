/**
 * A heading line is read in one pass over a bounded length, so a very long
 * line never holds the event loop, and the nearest heading above an ask
 * block is still found.
 */
import { describe, it, expect } from "vitest";
import { documentAskAnchor } from "./slot-anchor.js";

// Generous for a cold CI runner.
const BUDGET_MS = 1000;
const P = { documentId: "doc-1", sessionId: "sess-1", key: "k1" };
const ASK = `:::synap-ask slot="k1" session="sess-1"`;

describe("a heading line is read in linear time", () => {
  it("reads a heading line with 200,000 spaces in it within the budget", () => {
    const md = `# a${" ".repeat(200_000)}x\n\n${ASK}\n`;
    const started = performance.now();
    const anchor = documentAskAnchor(md, P);
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
    expect(anchor).toMatchObject({
      kind: "document",
      blockRef: { kind: "heading" },
    });
  });

  it("still anchors an ask to the nearest heading above it", () => {
    const md = [
      "# Plan ##",
      "",
      "  ## Next steps  ",
      "",
      "####### not a heading",
      "",
      ASK,
    ].join("\n");
    expect(documentAskAnchor(md, P)).toEqual({
      kind: "document",
      documentId: "doc-1",
      blockRef: { kind: "heading", text: "Next steps", occurrence: 0 },
    });
    expect(documentAskAnchor(`# Plan ##\n\n${ASK}`, P)).toMatchObject({
      blockRef: { text: "Plan" },
    });
  });
});
