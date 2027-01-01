/**
 * What an import's filing does with the rule's answers for the records its
 * ops would change or attach to (`applyFilingVerdicts`, pure): an answer of
 * `held` leaves the op out with everything that names its ref; no answer is
 * not `own`.
 */
import { describe, it, expect } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { applyFilingVerdicts, type MatchVerdict } from "./private-landing.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const pinned = (ref: string, id: string): CompositeProposalOperation => ({
  op: "create_entity",
  ref,
  profileSlug: "person",
  title: ref,
  existingEntityId: id,
});
const verdicts = (v: Record<string, MatchVerdict>) =>
  new Map(Object.entries(v));

describe("applyFilingVerdicts", () => {
  it("a record the rule gave no answer for takes its pin off: a new record, never the owner's own", () => {
    const out = applyFilingVerdicts([pinned("a", A)], verdicts({}));
    expect(out.operations).toEqual([
      expect.objectContaining({ ref: "a", existingEntityId: undefined }),
    ]);
    expect(out.held).toBe(0);
  });

  it("an update on a record the rule gave no answer for is left out", () => {
    const update: CompositeProposalOperation = {
      op: "update_entity",
      ref: "u",
      entityId: A,
      patch: { title: "x" },
    };
    const out = applyFilingVerdicts([update], verdicts({}));
    expect(out.operations).toEqual([]);
    expect(out.held).toBe(1);
  });

  it("an update on a record others read is left out, one on the owner's own stays", () => {
    const upd = (
      ref: string,
      entityId: string
    ): CompositeProposalOperation => ({
      op: "update_entity",
      ref,
      entityId,
      patch: { title: ref },
    });
    const out = applyFilingVerdicts(
      [upd("u1", A), upd("u2", B)],
      verdicts({ [A]: "held", [B]: "own" })
    );
    expect(out.operations.map((o) => (o as { ref: string }).ref)).toEqual([
      "u2",
    ]);
    expect(out.held).toBe(1);
  });

  it("everything that names a left-out item's ref goes with it: its edge and its document", () => {
    const ops: CompositeProposalOperation[] = [
      pinned("a", A),
      { op: "create_entity", ref: "c", profileSlug: "company", title: "Acme" },
      {
        op: "create_relation",
        sourceRef: "a",
        targetRef: "c",
        type: "works_at",
      },
      {
        op: "create_document",
        ref: "d",
        title: "Notes",
        content: "x",
        entityRef: "a",
      },
    ];
    const out = applyFilingVerdicts(ops, verdicts({ [A]: "held" }));
    expect(out.operations.map((o) => (o as { ref?: string }).ref)).toEqual([
      "c",
    ]);
    expect(out.held).toBe(1);
  });

  it("an item and the fill-in change on its record count as one item left alone", () => {
    const fill: CompositeProposalOperation = {
      op: "update_entity",
      ref: "fill",
      entityId: A,
      patch: { title: "x" },
    };
    const out = applyFilingVerdicts(
      [pinned("a", A), fill],
      verdicts({ [A]: "held" })
    );
    expect(out.operations).toEqual([]);
    expect(out.held).toBe(1);
    // With no match the item is a new record: nothing was left alone.
    expect(applyFilingVerdicts([pinned("a", A), fill], verdicts({})).held).toBe(
      0
    );
  });

  it("a facet declared on a left-out item goes with it", () => {
    const op: CompositeProposalOperation = {
      ...pinned("a", A),
      facets: [{ profileSlug: "contact" }],
    } as CompositeProposalOperation;
    const out = applyFilingVerdicts([op], verdicts({ [A]: "held" }));
    expect(out.operations).toEqual([]);
  });
});
