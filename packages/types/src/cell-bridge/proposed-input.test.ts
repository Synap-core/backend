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
} from "./index.js";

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
