/**
 * A board change's shapes as rows the reader can leave out
 * (`boardShapeRows`): what the change does to each, in words, and whether
 * the pod holds it left out.
 */
import { describe, expect, it } from "vitest";
import { boardShapeRows } from "./board-shapes-model";

describe("boardShapeRows", () => {
  it("a removal reads removed; a change reads what it changes", () => {
    const rows = boardShapeRows(
      [
        { path: "shape:a", op: "remove", drift: "unknown", requestId: "r" },
        {
          path: "shape:b",
          op: "change",
          after: { h: 2, props: { text: "  Hi  " } },
          drift: "unknown",
          requestId: "r",
        },
      ],
      { dispositions: { "shape:a": { status: "reject" } } }
    );
    expect(rows).toEqual([
      { ref: "shape:a", n: 1, text: null, verbs: ["removed"], leftOut: true },
      {
        ref: "shape:b",
        n: 2,
        text: "Hi",
        verbs: ["resized", "restyled"],
        leftOut: false,
      },
    ]);
  });
});
