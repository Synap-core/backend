import { describe, expect, it } from "vitest";
import { bulkEligibility, type BulkFacts } from "./bulk-eligibility.js";
import { proposalNeedsItsPage } from "./page-only.js";
import { sensitiveApprovalReason } from "../presence/index.js";

/** An ordinary, undoable write the reader loaded and may decide. */
const ok: BulkFacts = {
  proposalId: "p-1",
  count: 1,
  revisionKnown: true,
  undecidable: false,
  pageOnly: false,
  sensitive: false,
  highRisk: false,
  irreversible: false,
};

describe("bulkEligibility — what one Approve all press may sweep in", () => {
  it("sweeps an ordinary document create", () => {
    const doc = { targetType: "document", proposalType: "create", data: {} };
    expect(
      bulkEligibility({
        ...ok,
        pageOnly: proposalNeedsItsPage(doc),
        sensitive: sensitiveApprovalReason(doc) !== null,
      })
    ).toEqual({ selectable: true, sweep: true });
  });

  it("never sweeps a page-only item: a skill create is decided on its page", () => {
    const skill = { targetType: "skill", proposalType: "create", data: {} };
    expect(proposalNeedsItsPage(skill)).toBe(true);
    expect(
      bulkEligibility({ ...ok, pageOnly: proposalNeedsItsPage(skill) })
    ).toEqual({ selectable: false, reason: "page_only" });
  });

  it("never sweeps a sensitive item: an entity delete asks its own proof", () => {
    const del = { targetType: "entity", proposalType: "delete" };
    expect(
      bulkEligibility({
        ...ok,
        sensitive: sensitiveApprovalReason(del) !== null,
      })
    ).toEqual({ selectable: true, sweep: false, reason: "sensitive" });
  });

  it("never sweeps a removal or an access grant", () => {
    expect(bulkEligibility({ ...ok, highRisk: true })).toEqual({
      selectable: true,
      sweep: false,
      reason: "high_risk",
    });
  });

  it("never sweeps what can't be undone", () => {
    expect(bulkEligibility({ ...ok, irreversible: true })).toEqual({
      selectable: true,
      sweep: false,
      reason: "irreversible",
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
