import { describe, expect, it } from "vitest";
import {
  proposedDocumentCreate,
  proposedDocumentEdit,
} from "@synap-core/types/cell-bridge";
import { proposedInputOf } from "./proposed-input-name";

describe("proposedInputOf: which declaration a proposed state needs", () => {
  it("a document edit needs proposed-edit (a cell that declared only proposed gets the page's own drawing)", () => {
    expect(
      proposedInputOf(
        proposedDocumentEdit({ before: "a", after: "b", hunks: null })
      )
    ).toBe("proposed-edit");
  });
  it("a create and any other proposed state need proposed", () => {
    expect(
      proposedInputOf(proposedDocumentCreate({ title: "T", markdown: "x" }))
    ).toBe("proposed");
    expect(proposedInputOf({ op: "update", fields: [] })).toBe("proposed");
  });
});
