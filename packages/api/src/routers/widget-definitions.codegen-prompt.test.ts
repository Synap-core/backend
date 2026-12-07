/**
 * The cell generation prompt tells the model how a cell looks: the host owns
 * the frame, the cell owns its content, and it draws only with token names
 * the host declares (founder, 7 Dec 2026: "a lot of cells we generate are
 * WHITE"; diagnosis 906929e9-7620-4ad7-af76-7fca174cc56b).
 *
 * The token names it teaches are checked against the design-token layer the
 * frame receives (`isFrameTokenName`), so a prompt that names a token no host
 * declares fails here, not in a generated cell. What it does NOT see: whether
 * a model follows the prompt.
 */
import { describe, expect, it } from "vitest";
import { isFrameTokenName } from "@synap-core/types/cell-bridge";
import {
  CELL_CODEGEN_LOOK_RULES,
  buildCellCodegenPrompt,
} from "./widget-definitions.js";

describe("buildCellCodegenPrompt — how a generated cell looks", () => {
  it("every prompt carries the look rules, for both languages and for an edit", () => {
    for (const language of ["react", "module"] as const) {
      expect(
        buildCellCodegenPrompt("a deal board", language, undefined)
      ).toContain(CELL_CODEGEN_LOOK_RULES);
      expect(
        buildCellCodegenPrompt("make it blue", language, "export default 1")
      ).toContain(CELL_CODEGEN_LOOK_RULES);
    }
  });

  it("says the host owns the frame, never a hard-coded background, and sets a text colour", () => {
    expect(CELL_CODEGEN_LOOK_RULES).toContain(
      "the host owns the frame, you own the content"
    );
    expect(CELL_CODEGEN_LOOK_RULES).toContain("Never hard-code a background");
    expect(CELL_CODEGEN_LOOK_RULES).toContain("color: var(--synap-color)");
  });

  it("every token it tells the model to draw with is one the host declares", () => {
    const told = CELL_CODEGEN_LOOK_RULES.slice(
      CELL_CODEGEN_LOOK_RULES.indexOf("Draw only with"),
      CELL_CODEGEN_LOOK_RULES.indexOf("Never --synap-bg")
    );
    const names = [...told.matchAll(/--synap-[a-z0-9-]+/g)].map((m) => m[0]);
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((n) => !isFrameTokenName(n))).toEqual([]);
  });
});
