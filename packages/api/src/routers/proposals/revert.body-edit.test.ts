/**
 * A composite that rewrote entity bodies (a re-import's `update_entity` with
 * `patch.body`) carries each body's undo record (`documentEdits`): the whole
 * revert and the one-item revert both put the body back.
 */
import { describe, it, expect } from "vitest";
import { planProposalOpRevert, planProposalRevert } from "./revert.js";

const ENTITY = "11111111-1111-4111-8111-111111111111";
const DOC = "22222222-2222-4222-8222-222222222222";
const edit = {
  documentId: DOC,
  granularity: "body" as const,
  changes: [{ sectionId: null, title: null, before: "old", after: "new" }],
};

const proposal = {
  status: "approved",
  targetType: "entity",
  targetId: ENTITY,
  proposalType: "capture.graph",
  data: {
    operations: [
      {
        op: "update_entity",
        ref: "t1",
        entityId: ENTITY,
        patch: { body: { content: "new", baseRevision: 3 } },
      },
    ],
    materialized: {
      entityIds: [],
      relationIds: [],
      propertyDiffs: [],
      documentEdits: [edit],
      byOp: {
        t1: { op: "update_entity", entityId: ENTITY, documentEdit: edit },
      },
    },
  },
};

describe("revert of a body rewrite", () => {
  it("the whole proposal puts the body back", () => {
    const plan = planProposalRevert(proposal);
    expect(plan.kind).toBe("delete-creations");
    if (plan.kind === "delete-creations") {
      expect(plan.documentEdits).toEqual([edit]);
    }
  });

  it("one item puts its own body back", () => {
    const plan = planProposalOpRevert(proposal, "t1");
    expect(plan.kind).toBe("op");
    if (plan.kind === "op") expect(plan.plan.documentEdits).toEqual([edit]);
  });
});
