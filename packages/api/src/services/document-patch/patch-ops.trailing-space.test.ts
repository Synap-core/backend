/**
 * `append` drops the trailing whitespace of the document and of the body,
 * each read in one pass.
 */
import { describe, expect, it } from "vitest";
import { renderDocumentPatch } from "./patch-ops.js";

const append = (content: string, body: string) =>
  renderDocumentPatch(content, [{ op: "append", body }], {
    writer: { isMachine: false },
  } as never).markdown;

describe("append and trailing whitespace", () => {
  it("a long run of spaces inside the text is read in one pass", () => {
    const run = "a" + " ".repeat(40_000) + "x";
    const start = performance.now();
    append(run, run);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("joins the two with one blank line", () => {
    expect(append("# Title \t\r\n\n\u00a0", "\n\nmore  \n\n")).toBe(
      "# Title\n\nmore\n"
    );
  });
});
