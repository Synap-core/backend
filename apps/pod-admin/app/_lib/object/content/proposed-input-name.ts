import type {
  CellFrameInput,
  CellFrameProposed,
} from "@synap-core/types/cell-bridge";

/**
 * The input a proposed state needs the cell to have DECLARED (frame contract
 * 54): a document edit (a stored body to draw, `content.before`) needs
 * `proposed-edit`; every other proposed state needs `proposed`. A cell that
 * declared only `proposed` would draw an edit as the live editor read-only
 * with no marks, so it is never handed one (the page keeps its own drawing).
 */
export function proposedInputOf(proposed: CellFrameProposed): CellFrameInput {
  return proposed.content?.before !== undefined ? "proposed-edit" : "proposed";
}
