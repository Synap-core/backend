/**
 * One Approve all press over a list of pending proposals (`proposed-sweep.ts`):
 * which rows it takes, in what order, bound to which revision, and what a
 * refused item does to the rest.
 */
import { describe, expect, it } from "vitest";
import { PROPOSAL_BATCH_MAX } from "@synap-core/types/proposals";
import {
  requestReading,
  runSweep,
  sweepMarkOf,
  sweepPlan,
  type SweepRow,
} from "./proposed-sweep";
import { PresenceDeclined } from "../../presence/presence-model";
import { summarizeBatch } from "../../../(admin)/review/_lib/review-rows";

const row = (id: string, over: Partial<SweepRow> = {}): SweepRow => ({
  id,
  proposalType: "create",
  targetType: "document",
  targetName: `Doc ${id}`,
  data: {},
  createdAt: "2026-12-04T10:00:00.000Z",
  viewerCanReview: true,
  revisionHistory: [],
  class: "objectWork",
  revertable: true,
  ...over,
});

describe("sweepPlan — what one press takes", () => {
  it("takes everything the viewer may decide but what needs input or gives access (d3bf0b7b, 46d7b423)", () => {
    const twin = {
      duplicateCheck: {
        status: "possible",
        subject: "entity",
        candidates: [
          {
            ref: "record",
            id: "ent-ada",
            kind: "person",
            title: "Ada Lovelace",
            why: "same_name",
          },
        ],
      },
    };
    const plan = sweepPlan(
      [
        row("doc"),
        row("skill", { targetType: "skill" }),
        row("delete", { targetType: "entity", proposalType: "delete" }),
        row("archive", { targetType: "entity", proposalType: "archive" }),
        row("grant", { class: "access" }),
        row("send", { revertable: false }),
        row("pack", {
          targetType: "entity",
          proposalType: "update_pack",
          revertable: false,
          data: { data: { schema: 1, batchId: "b-1", items: [] } },
        }),
        row("twin", { targetType: "entity", data: twin }),
        row("theirs", { viewerCanReview: false }),
        row("unloaded", { revisionHistory: undefined }),
        // Its class's lifetime passed: history the pod has not swept yet.
        row("lapsed", {
          createdAt: "2020-01-01T10:00:00.000Z",
          lifetimeHours: 168,
        }),
      ],
      null
    );
    expect(plan.sweep.map((r) => r.id).sort()).toEqual(
      ["archive", "delete", "doc", "pack", "send", "skill"].sort()
    );
    expect(plan.apart.map((a) => [a.row.id, a.reason])).toEqual([
      ["grant", "access"],
      ["twin", "needs_input"],
      ["theirs", "undecidable"],
      ["unloaded", "not_loaded"],
      ["lapsed", "expired"],
    ]);
  });

  it("never takes an import: its row opens its review (finding c0f85980)", () => {
    const imported = row("import", {
      proposalType: "capture.graph",
      targetType: "entity",
      data: {
        source: "markdown",
        sourceDocumentIds: ["d1"],
        reimport: { files: 13 },
        operations: [],
      },
    });
    const plan = sweepPlan([imported], null);
    expect(plan.sweep).toEqual([]);
    expect(plan.apart).toEqual([{ row: imported, reason: "needs_input" }]);
  });

  it("marks an irreversible or high-risk row, for the reader only", () => {
    expect(sweepMarkOf(row("send", { revertable: false }))).toBe(
      "irreversible"
    );
    expect(
      sweepMarkOf(
        row("delete", { targetType: "entity", proposalType: "delete" })
      )
    ).toBe("high_risk");
    expect(sweepMarkOf(row("doc"))).toBeNull();
  });

  it("proves a sensitive item up front, in the call that carries it", async () => {
    const plan = sweepPlan(
      [
        row("doc"),
        row("delete", { targetType: "entity", proposalType: "delete" }),
      ],
      null
    );
    const sent: Array<{ upFrontIds?: string[] }> = [];
    await runSweep(plan, async (input) => {
      sent.push(input);
      return {
        results: input.proposalIds.map((proposalId) => ({
          proposalId,
          success: true,
        })),
      };
    });
    expect(plan.upFrontIds).toEqual(["delete"]);
    expect(sent[0]!.upFrontIds).toEqual(["delete"]);
  });

  // Review 8a3cf0d7 must-fix 1: a request titled only "Update" was approved
  // from a list, its change unseen.
  it("never sweeps a request whose title names nothing: it is decided where it is drawn", () => {
    const unnamed = row("update", {
      proposalType: "update",
      targetType: "entity",
      targetName: null,
      data: { data: { properties: { session: "c70a1d86" } } },
      request: { data: { properties: { session: "c70a1d86" } } },
    });
    const named = { ...unnamed, id: "named", targetName: "backend#1950" };
    expect(requestReading(unnamed)).toMatchObject({ named: false });
    expect(requestReading(named)).toMatchObject({ named: true });
    expect(requestReading(named).heading).toContain("backend#1950");
    const plan = sweepPlan([unnamed, named], null);
    expect(plan.sweep.map((r) => r.id)).toEqual(["named"]);
    expect(plan.apart.map((a) => [a.row.id, a.reason])).toEqual([
      ["update", "unnamed"],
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

  it("a declined confirmation ends the run: no later call asks again", async () => {
    const plan = sweepPlan(
      Array.from({ length: PROPOSAL_BATCH_MAX * 2 + 1 }, (_, i) =>
        row(`p${i}`)
      ),
      null
    );
    const run = async (err: Error) => {
      let calls = 0;
      const results = await runSweep(plan, async () => {
        calls += 1;
        throw err;
      });
      expect(results).toHaveLength(plan.sweep.length);
      expect(results.every((r) => !r.success)).toBe(true);
      return calls;
    };
    expect(await run(new PresenceDeclined("no"))).toBe(1);
    // Any other failure is that call's own: the run goes on.
    expect(await run(new Error("network"))).toBe(3);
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
      notNeeded: 0,
      failures: [
        {
          title: "Doc a",
          error: "This proposal changed since you reviewed it",
        },
      ],
    });
  });
});
