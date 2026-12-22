/**
 * The decisions door of a document edit's frame (contract 54): only the
 * frame's own window, only a well-formed context-update, and a frame's other
 * messages stay the link door's.
 */
import { describe, expect, it } from "vitest";
import {
  proposedDecisionsMeta,
  type ProposedDecisions,
} from "@synap-core/types/cell-bridge";
import { handleFrameDecisions } from "./frame-decisions";

const FRAME = { id: "the-editor" };
const OTHER = { id: "another-window" };

function door() {
  const calls: ProposedDecisions[] = [];
  return { door: { report: (d: ProposedDecisions) => calls.push(d) }, calls };
}
const update = (meta: unknown) => ({
  type: "synap:context-update",
  meta,
});

describe("handleFrameDecisions", () => {
  it("reports what the frame staged and what it could not place", () => {
    const { door: d, calls } = door();
    expect(
      handleFrameDecisions(
        {
          source: FRAME,
          data: update(
            proposedDecisionsMeta({ "hunk-0": "accept" }, ["hunk-1"])
          ),
        },
        FRAME,
        d
      )
    ).toBe(true);
    expect(calls).toEqual([
      { decisions: { "hunk-0": "accept" }, unplaced: ["hunk-1"] },
    ]);
  });

  it("an empty map is a report too (everything taken back), not 'nothing'", () => {
    const { door: d, calls } = door();
    expect(
      handleFrameDecisions(
        { source: FRAME, data: update(proposedDecisionsMeta({})) },
        FRAME,
        d
      )
    ).toBe(true);
    expect(calls).toEqual([{ decisions: {}, unplaced: [] }]);
  });

  it("ignores another window, a malformed post and other context updates", () => {
    const { door: d, calls } = door();
    const good = update(proposedDecisionsMeta({ a: "reject" }));
    expect(handleFrameDecisions({ source: OTHER, data: good }, FRAME, d)).toBe(
      false
    );
    expect(
      handleFrameDecisions(
        { source: FRAME, data: update({ proposedDecisions: { a: "maybe" } }) },
        FRAME,
        d
      )
    ).toBe(false);
    expect(
      handleFrameDecisions(
        { source: FRAME, data: update({ mapSelection: null }) },
        FRAME,
        d
      )
    ).toBe(false);
    expect(
      handleFrameDecisions(
        { source: FRAME, data: { type: "synap:toast" } },
        FRAME,
        d
      )
    ).toBe(false);
    expect(handleFrameDecisions({ source: FRAME, data: good }, null, d)).toBe(
      false
    );
    expect(calls).toEqual([]);
  });
});
