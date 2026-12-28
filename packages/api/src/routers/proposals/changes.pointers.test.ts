/**
 * An entity update's own columns beside its fields: the home space and the
 * cleared properties. Each is a row the review card can draw, with the before
 * the snapshot recorded — never a row naming raw keys.
 */

import { describe, expect, it } from "vitest";
import { buildProposalChanges } from "./changes.js";

const SPACE = "7d4f6c0e-6a1b-4a8e-9a53-3f2b1c0d9e11";

describe("buildProposalChanges — home space", () => {
  it("is one row, its before the recorded one (null = was in none)", () => {
    expect(
      buildProposalChanges(
        { id: "x", homeWorkspaceId: SPACE },
        "update",
        undefined,
        { homeWorkspaceId: null }
      )
    ).toEqual([
      {
        path: "homeWorkspaceId",
        label: "Filed in",
        operation: "update",
        before: null,
        after: SPACE,
        valueType: "string",
      },
    ]);
  });

  it("with no snapshot, an applied row never reads the live home as its before", () => {
    const [row] = buildProposalChanges({ homeWorkspaceId: SPACE }, "update", {
      homeWorkspaceId: SPACE,
    });
    expect(row!.before).toBeUndefined();
  });
});

describe("buildProposalChanges — cleared properties", () => {
  it("is a removal of each field, and a key also set stays a set", () => {
    const rows = buildProposalChanges(
      { properties: { b: "new" }, deleteProperties: ["a", "b"] },
      "update",
      undefined,
      { properties: { a: "old", b: null } }
    );
    expect(rows.map((r) => [r.path, r.operation, r.before])).toEqual([
      ["properties.b", "update", null],
      ["properties.a", "delete", "old"],
    ]);
  });
});
