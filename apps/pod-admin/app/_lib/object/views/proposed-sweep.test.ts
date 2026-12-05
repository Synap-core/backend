/**
 * One Approve all press over a list of pending proposals (`proposed-sweep.ts`):
 * which rows it takes, in what order, bound to which revision, and what a
 * refused item does to the rest.
 */
import { describe, expect, it } from "vitest";
import { PROPOSAL_BATCH_MAX } from "@synap-core/types/proposals";
import { runSweep, sweepPlan, type SweepRow } from "./proposed-sweep";
import { summarizeBatch } from "../../../(admin)/review/_lib/review-rows";

const row = (id: string, over: Partial<SweepRow> = {}): SweepRow => ({
  id,
  proposalType: "create",
  targetType: "document",
  data: {},
  createdAt: "2026-12-04T10:00:00.000Z",
  viewerCanReview: true,
  revisionHistory: [],
  class: "objectWork",
  revertable: true,
  ...over,
});

describe("sweepPlan — what one press takes", () => {
  it("takes ordinary, undoable writes and lists every other row apart with why", () => {
    const plan = sweepPlan(
      [
        row("doc"),
        row("skill", { targetType: "skill" }),
        row("delete", { targetType: "entity", proposalType: "delete" }),
        row("archive", { targetType: "entity", proposalType: "archive" }),
        row("grant", { class: "access" }),
        row("send", { revertable: false }),
        row("theirs", { viewerCanReview: false }),
        row("unloaded", { revisionHistory: undefined }),
      ],
      null
    );
    expect(plan.sweep.map((r) => r.id)).toEqual(["doc"]);
    expect(plan.apart.map((a) => [a.row.id, a.reason])).toEqual([
      ["skill", "page_only"],
      ["delete", "sensitive"],
      ["archive", "high_risk"],
      ["grant", "high_risk"],
      ["send", "irreversible"],
      ["theirs", "undecidable"],
      ["unloaded", "not_loaded"],
    ]);
  });

  it("orders structure first and binds each id to the revision the page rendered", () => {
    const plan = sweepPlan(
      [
        row("note", { createdAt: "2026-12-04T09:00:00.000Z" }),
        row("kind", {
          targetType: "profile",
          revisionHistory: [{}, {}],
          createdAt: "2026-12-04T11:00:00.000Z",
        }),
      ],
      null
    );
    expect(plan.sweep.map((r) => r.id)).toEqual(["kind", "note"]);
    expect(plan.expectedRevisions).toEqual({ kind: 2, note: 0 });
  });
});

describe("runSweep — merge-queue style", () => {
  it("sends every swept id with its revision, in calls the pod accepts", async () => {
    const rows = Array.from({ length: PROPOSAL_BATCH_MAX + 1 }, (_, i) =>
      row(`p${i}`, { revisionHistory: i === 0 ? [{}] : [] })
    );
    const plan = sweepPlan(rows, null);
    const sent: Array<{
      proposalIds: string[];
      expectedRevisions: Record<string, number>;
    }> = [];
    await runSweep(plan, async (input) => {
      sent.push(input);
      return {
        results: input.proposalIds.map((proposalId) => ({
          proposalId,
          success: true,
        })),
      };
    });
    expect(sent.map((c) => c.proposalIds.length)).toEqual([
      PROPOSAL_BATCH_MAX,
      1,
    ]);
    for (const call of sent) {
      expect(Object.keys(call.expectedRevisions)).toEqual(call.proposalIds);
    }
    expect(sent[0]!.expectedRevisions.p0).toBe(1);
  });

  it("each refused item is named; the pod's answers for the others are kept", async () => {
    const plan = sweepPlan([row("a"), row("b"), row("c")], null);
    const results = await runSweep(plan, async (input) => ({
      results: input.proposalIds.map((proposalId) =>
        proposalId === "a"
          ? {
              proposalId,
              success: false,
              error: "This proposal changed since you reviewed it",
            }
          : { proposalId, success: true }
      ),
    }));
    expect(results.filter((r) => r.success).map((r) => r.proposalId)).toEqual([
      "b",
      "c",
    ]);
    const outcome = summarizeBatch(
      plan.sweep.map((r) => ({ title: `Doc ${r.id}`, batchIds: [r.id] })),
      results
    );
    expect(outcome).toEqual({
      approved: 2,
      failures: [
        {
          title: "Doc a",
          error: "This proposal changed since you reviewed it",
        },
      ],
    });
  });
});
