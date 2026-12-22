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
  parseProposedDecisions,
  proposedDecisionsMeta,
  proposedDocumentCreate,
  proposedDocumentEdit,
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

describe("proposedDocumentEdit: a document a request would change (contract 53)", () => {
  const hunks = [
    { id: "h1", old: "one", new: "uno" },
    { id: "h2", old: "two", new: "dos" },
  ];

  it("carries the body now, the body once approved and the hunks, no field", () => {
    expect(
      proposedDocumentEdit({ before: "one two", after: "uno dos", hunks })
    ).toEqual({
      op: "update",
      fields: [],
      content: {
        format: "markdown",
        before: "one two",
        after: "uno dos",
        hunks,
      },
    });
  });

  it("sends no hunks when the host decides the change whole", () => {
    for (const none of [null, []]) {
      const built = proposedDocumentEdit({
        before: "a",
        after: "b",
        hunks: none,
      });
      expect(built.content).toEqual({
        format: "markdown",
        before: "a",
        after: "b",
      });
      expect("hunks" in built.content!).toBe(false);
    }
  });

  it("round-trips through JSON and the frame's reader", () => {
    const built = proposedDocumentEdit({ before: "x", after: "y", hunks });
    expect(readCellFrameProposed(JSON.parse(JSON.stringify(built)))).toEqual(
      built
    );
    const whole = proposedDocumentEdit({ before: "", after: "y", hunks: null });
    expect(readCellFrameProposed(JSON.parse(JSON.stringify(whole)))).toEqual(
      whole
    );
  });

  it("a create keeps its shape: no before, no hunks", () => {
    const created = proposedDocumentCreate({ title: "T", markdown: "m" });
    expect(created.content).toEqual({ format: "markdown", after: "m" });
    expect(readCellFrameProposed(created)).toEqual(created);
  });

  it("refuses a body it cannot read whole, never half of it", () => {
    const base = { op: "update", fields: [] };
    for (const content of [
      { format: "markdown", after: "b", before: 3 },
      { format: "markdown", after: "b", hunks: [] },
      { format: "markdown", after: "b", before: "a", hunks: "h1" },
      {
        format: "markdown",
        after: "b",
        before: "a",
        hunks: [{ id: "", old: "a", new: "b" }],
      },
      {
        format: "markdown",
        after: "b",
        before: "a",
        hunks: [{ id: "h1", old: "a" }],
      },
      {
        format: "markdown",
        after: "b",
        before: "a",
        hunks: [
          { id: "h1", old: "a", new: "b" },
          { id: "h1", old: "c", new: "d" },
        ],
      },
    ]) {
      expect(readCellFrameProposed({ ...base, content })).toBeNull();
    }
  });
});

describe("parseProposedDecisions: what an edit frame tells the host", () => {
  it("reads the full map and the unplaced hunks the frame posts", () => {
    const meta = proposedDecisionsMeta({ h1: "accept", h2: "reject" }, ["h3"]);
    expect(parseProposedDecisions(JSON.parse(JSON.stringify(meta)))).toEqual({
      decisions: { h1: "accept", h2: "reject" },
      unplaced: ["h3"],
    });
  });

  it("an empty map is a real post (everything un-staged), unplaced defaults to none", () => {
    expect(parseProposedDecisions({ proposedDecisions: {} })).toEqual({
      decisions: {},
      unplaced: [],
    });
    expect(parseProposedDecisions(proposedDecisionsMeta({}))).toEqual({
      decisions: {},
      unplaced: [],
    });
  });

  it("says nothing for another key, and ignores a malformed post whole", () => {
    expect(
      parseProposedDecisions({ mapSelection: { type: "space", id: "a" } })
    ).toBeUndefined();
    for (const bad of [
      undefined,
      null,
      "x",
      [],
      { proposedDecisions: null },
      { proposedDecisions: [] },
      { proposedDecisions: { h1: "maybe" } },
      { proposedDecisions: { h1: true } },
      { proposedDecisions: { "": "accept" } },
      { proposedDecisions: { ["h".repeat(201)]: "accept" } },
      { proposedDecisions: {}, proposedUnplaced: "h1" },
      { proposedDecisions: {}, proposedUnplaced: [1] },
      { proposedDecisions: {}, proposedUnplaced: [""] },
    ]) {
      expect(parseProposedDecisions(bad)).toBeUndefined();
    }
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
    expect(parseCellFrameInputs(["proposed", "proposed-edit"])).toEqual({
      ok: true,
      value: ["proposed", "proposed-edit"],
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
      ["proposed-edit", "proposed-edit"],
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

  it("proposed and proposed-edit are declared apart: one never stands for the other", () => {
    const onlyProposed = def({ inputs: ["proposed"] });
    const onlyEdit = def({ inputs: ["proposed-edit"] });
    expect(cellDeclaresInput(onlyProposed, "proposed-edit")).toBe(false);
    expect(cellDeclaresInput(onlyEdit, "proposed")).toBe(false);
    expect(cellDeclaresInput(onlyEdit, "proposed-edit")).toBe(true);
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
