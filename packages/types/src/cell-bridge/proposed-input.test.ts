/**
 * The proposed input (frame contract v9): a cell's declaration is parsed by
 * one rule, and a host reads it from the installed cell's stored config
 * only. Anything it cannot read is "not declared": a cell that did not say
 * it draws a proposed state never gets one (it would draw it as real).
 */
import { describe, expect, it } from "vitest";
import {
  CELL_FRAME_INPUTS_CONFIG_KEY,
  cellDeclaresInput,
  parseCellFrameInputs,
  proposedDocumentCreate,
  readCellFrameProposed,
} from "./index.js";

describe("proposedDocumentCreate: a document a request would create (contract 11)", () => {
  it("carries its title as the field it sets and its whole markdown body", () => {
    expect(
      proposedDocumentCreate({
        title: " Lane report ",
        markdown: "# Hi\n\nBody",
      })
    ).toEqual({
      op: "create",
      fields: [
        { path: "title", op: "add", after: "Lane report", drift: "unchanged" },
      ],
      content: { format: "markdown", after: "# Hi\n\nBody" },
    });
  });

  it("sets no title field when the request names none", () => {
    expect(
      proposedDocumentCreate({ title: null, markdown: "" }).fields
    ).toEqual([]);
  });
});

describe("readCellFrameProposed: what a frame reads from its init", () => {
  it("reads what the host builds, body included", () => {
    const built = proposedDocumentCreate({ title: "T", markdown: "text" });
    expect(readCellFrameProposed(JSON.parse(JSON.stringify(built)))).toEqual(
      built
    );
    const move = {
      op: "move",
      fields: [],
      move: { from: "open", to: "done", final: true },
    };
    expect(readCellFrameProposed(move)).toEqual(move);
  });

  it("refuses anything it cannot read as a proposed state, never half of it", () => {
    for (const bad of [
      undefined,
      null,
      "create",
      { op: "create" },
      { op: "draft", fields: [] },
      { op: "create", fields: [{ op: "add" }] },
      { op: "create", fields: [{ path: "title", op: "set" }] },
      { op: "move", fields: [], move: { from: "a" } },
      { op: "create", fields: [], content: { format: "html", after: "<p>" } },
      { op: "create", fields: [], content: { format: "markdown" } },
      { op: "create", fields: [], content: null },
      { op: "update", fields: [], requestId: 7 },
      { op: "update", fields: [], requestId: "" },
      {
        op: "update",
        fields: [{ path: "shape:a", op: "remove", requestId: 3 }],
      },
    ]) {
      expect(readCellFrameProposed(bad)).toBeNull();
    }
  });

  it("keeps the requests of several waiting at once (a board)", () => {
    const several = {
      op: "update",
      requestId: "r1",
      fields: [
        {
          path: "shape:a",
          op: "change",
          after: { x: 10 },
          drift: "unknown",
          requestId: "r1",
        },
        { path: "shape:b", op: "remove", drift: "unknown", requestId: "r2" },
      ],
    };
    expect(readCellFrameProposed(JSON.parse(JSON.stringify(several)))).toEqual(
      several
    );
  });
});

describe("parseCellFrameInputs", () => {
  it("reads a list of known inputs", () => {
    expect(parseCellFrameInputs(["proposed"])).toEqual({
      ok: true,
      value: ["proposed"],
    });
    expect(parseCellFrameInputs([])).toEqual({ ok: true, value: [] });
  });

  it("refuses what is not a list of known inputs, each once", () => {
    for (const bad of [
      undefined,
      null,
      "proposed",
      { proposed: true },
      ["draft"],
      [1],
      ["proposed", "proposed"],
    ]) {
      expect(parseCellFrameInputs(bad).ok).toBe(false);
    }
  });
});

describe("cellDeclaresInput: the installed cell's own declaration", () => {
  const def = (config: unknown) => ({
    typeKey: "cell:synap-renderers:entity-detail",
    defaultConfig: config,
  });

  it("is true only when its stored config names the input", () => {
    expect(CELL_FRAME_INPUTS_CONFIG_KEY).toBe("inputs");
    expect(cellDeclaresInput(def({ inputs: ["proposed"] }), "proposed")).toBe(
      true
    );
    expect(
      cellDeclaresInput(
        def({ editorSchema: 4, inputs: ["proposed"] }),
        "proposed"
      )
    ).toBe(true);
  });

  it("anything else is not a declaration", () => {
    for (const d of [
      undefined,
      null,
      "cell",
      {},
      def(undefined),
      def(null),
      def({}),
      def({ inputs: [] }),
      def({ inputs: "proposed" }),
      def({ inputs: ["proposed", "draft"] }),
      def({ editorSchema: 4 }),
      // The declaration is the definition's config, never a top-level word.
      { inputs: ["proposed"] },
    ]) {
      expect(cellDeclaresInput(d, "proposed")).toBe(false);
    }
  });
});
