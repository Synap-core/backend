/**
 * "Approve all" takes everything a reader may decide, except an item that
 * needs their input (founder, 15 Dec 2026, decision d3bf0b7b).
 */
import { describe, expect, it } from "vitest";
import { bulkEligibility, type BulkFacts } from "./bulk-eligibility.js";
import { proposalNeedsInput } from "./page-only.js";

/** A row the reader loaded and may decide. */
const ok: BulkFacts = {
  proposalId: "p-1",
  count: 1,
  revisionKnown: true,
  undecidable: false,
  needsInput: false,
};

const sweep = { selectable: true, sweep: true };

describe("bulkEligibility — what one Approve all press takes", () => {
  it("takes an ordinary write", () => {
    const doc = { targetType: "document", proposalType: "create", data: {} };
    expect(
      bulkEligibility({ ...ok, needsInput: proposalNeedsInput(doc) })
    ).toEqual(sweep);
  });

  it("takes what used to be held apart: a skill create, a delete, an update pack", () => {
    for (const p of [
      // Page-only (acts on its own): swept in, bound to the revision seen.
      { targetType: "skill", proposalType: "create", data: {} },
      // Sensitive and high risk: the pod still asks its proof, per item.
      { targetType: "entity", proposalType: "delete", data: {} },
      // Irreversible (the pod says it can't be undone).
      {
        targetType: "entity",
        proposalType: "update_pack",
        data: { data: { schema: 1, batchId: "b-1", items: [] } },
      },
    ]) {
      expect(
        bulkEligibility({ ...ok, needsInput: proposalNeedsInput(p) })
      ).toEqual(sweep);
    }
  });

  it("leaves out an item that needs the person's input", () => {
    expect(bulkEligibility({ ...ok, needsInput: true })).toEqual({
      selectable: false,
      reason: "needs_input",
    });
  });

  it("a cluster, a question, an undecidable or unloaded row is not selectable", () => {
    expect(bulkEligibility({ ...ok, count: 4 })).toEqual({
      selectable: false,
      reason: "cluster",
    });
    expect(bulkEligibility({ ...ok, proposalId: null })).toEqual({
      selectable: false,
      reason: "not_a_proposal",
    });
    expect(bulkEligibility({ ...ok, undecidable: true })).toEqual({
      selectable: false,
      reason: "undecidable",
    });
    expect(bulkEligibility({ ...ok, revisionKnown: false })).toEqual({
      selectable: false,
      reason: "not_loaded",
    });
  });
});
