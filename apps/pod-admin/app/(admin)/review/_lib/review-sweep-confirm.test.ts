import { describe, expect, it } from "vitest";
import {
  eligibleCount,
  runConfirmed,
  runSweepOf,
  sweepConfirmOf,
} from "./review-sweep-confirm";
import {
  reviewRows,
  type ProposalFacts,
  type ReviewSignal,
} from "./review-rows";
import type { SweepRow } from "../../../_lib/object/views/proposed-sweep";

function cluster(id: string, over: Partial<ReviewSignal> = {}): ReviewSignal {
  return {
    id,
    kind: "proposal-cluster",
    title: id,
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-12-20T10:00:00.000Z",
    category: "governance",
    class: "objectWork",
    target: { kind: "proposal", id: `${id}-p` },
    proposalIds: [`${id}-p`],
    ...over,
  } as ReviewSignal;
}

function fact(id: string, over: Partial<ProposalFacts> = {}): ProposalFacts {
  return {
    id: `${id}-p`,
    proposalType: "create",
    targetType: "track",
    targetName: `Goal ${id}`,
    viewerCanReview: true,
    revisionHistory: [1, 2],
    class: "objectWork",
    revertable: true,
    ...over,
  };
}

const RELEASE = (step: string) => ({
  repo: "Synap-core/app-bases",
  branch: "main",
  commitSha: "a524c103ef9b2d7c",
  step,
  targetHost: "devplane.synap.live",
  deployCommand: "x",
  gateReport: { passed: true },
});

/** Eight signals: five taken (two releases among them) and three that stay. */
const SIGNALS: ReviewSignal[] = [
  cluster("a", { package: "data-changes", sessionProjectId: "pr1" }),
  cluster("b", { package: "data-changes", sessionProjectId: "pr1" }),
  cluster("push", { package: "releases" }),
  cluster("dep", { package: "releases" }),
  cluster("gone", { package: "data-changes" }),
  // Stays: needs the person's input.
  cluster("imp", { package: "knowledge" }),
  // Stays: a question, never a proposal.
  {
    id: "ask",
    kind: "owed-slot",
    title: "Which?",
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-12-20T10:00:00.000Z",
    category: "ai",
    target: null,
  } as ReviewSignal,
  // Stays: the viewer may not decide it.
  cluster("nope", { package: "data-changes" }),
];

/** A re-import: the person ticks what comes in, so a sweep leaves it. */
const IMPORT = {
  source: "markdown",
  sourceDocumentIds: ["d1"],
  reimport: { files: 13 },
  operations: [],
};

const FACTS = new Map<string, ProposalFacts>([
  ["a-p", fact("a", { revisionHistory: [1] })],
  ["b-p", fact("b", { revertable: false, revisionHistory: [1, 2, 3] })],
  [
    "push-p",
    fact("push", {
      proposalType: "dev.deploy_approval",
      targetType: "focus_session",
      data: RELEASE("push"),
    }),
  ],
  [
    "dep-p",
    fact("dep", {
      proposalType: "dev.deploy_approval",
      targetType: "focus_session",
      data: RELEASE("deploy"),
    }),
  ],
  ["gone-p", fact("gone", { proposalType: "delete", targetType: "entity" })],
  [
    "imp-p",
    fact("imp", {
      proposalType: "capture.graph",
      targetType: "entity",
      data: IMPORT,
    }),
  ],
  ["nope-p", fact("nope", { viewerCanReview: false })],
]);

const rows = reviewRows(SIGNALS, FACTS);
const pending = [...FACTS.values()] as unknown as SweepRow[];

describe("the confirm's counts come from the plan the sweep sends", () => {
  const c = sweepConfirmOf(rows, pending, null);

  it("counts what the press approves, and what stays", () => {
    expect(c.total).toBe(5);
    expect(c.stays).toBe(3);
    expect([...c.ids].sort()).toEqual(
      ["a-p", "b-p", "dep-p", "gone-p", "push-p"].sort()
    );
  });

  it("counts by type, naming pushes, deploys and what cannot be undone", () => {
    expect(c.pushes).toBe(1);
    expect(c.deploys).toBe(1);
    expect(c.publishes).toBe(0);
    expect(c.irreversible).toBe(1);
    // Named, not only counted: b is the one that cannot be undone.
    expect(c.irreversibleTitles).toEqual([expect.stringContaining("Goal b")]);
    expect(c.highRisk).toBe(1);
    expect(c.byPackage).toEqual(
      expect.arrayContaining([
        { package: "data-changes", n: 3 },
        { package: "releases", n: 2 },
      ])
    );
    expect(c.byPackage.reduce((n, g) => n + g.n, 0)).toBe(c.total);
  });

  it("counts a scope on its own (one project's rows)", () => {
    const one = sweepConfirmOf(
      rows.filter((r) => r.projectId === "pr1"),
      pending,
      null
    );
    expect(one.total).toBe(2);
    expect(one.stays).toBe(0);
    expect(one.pushes + one.deploys).toBe(0);
  });

  it("a request the page could not read is said as unread, never as waiting on the person", () => {
    const without = new Map([...FACTS].filter(([id]) => id !== "a-p"));
    const c2 = sweepConfirmOf(
      reviewRows(SIGNALS, without),
      [...without.values()] as unknown as SweepRow[],
      null
    );
    expect(c.unread).toBe(0);
    expect(c2.unread).toBe(1);
    expect(c2.stays).toBe(c.stays);
    expect(c2.total).toBe(c.total - 1);
  });

  it("offers the button only when two things are eligible", () => {
    expect(eligibleCount(rows)).toBe(5);
    expect(eligibleCount(rows.filter((r) => r.key === "a"))).toBe(1);
  });
});

describe("one press sends every eligible id, bound to its revision", () => {
  it("batchApprove gets each taken id with its expected revision, never an input-needing one", async () => {
    const calls: Array<{
      proposalIds: string[];
      expectedRevisions: Record<string, number>;
    }> = [];
    const results = await runSweepOf(rows, pending, null, async (input) => {
      calls.push(input);
      return {
        results: input.proposalIds.map((proposalId) => ({
          proposalId,
          success: true,
        })),
      };
    });
    expect(calls).toHaveLength(1);
    const sent = calls[0]!;
    expect([...sent.proposalIds].sort()).toEqual(
      ["a-p", "b-p", "dep-p", "gone-p", "push-p"].sort()
    );
    expect(sent.expectedRevisions).toEqual({
      "a-p": 1,
      "b-p": 3,
      "push-p": 2,
      "dep-p": 2,
      "gone-p": 2,
    });
    // None of the three that stay.
    for (const id of ["imp-p", "nope-p"])
      expect(sent.proposalIds).not.toContain(id);
    expect(results.every((r) => r.success)).toBe(true);
  });

  it("sends more than one batch's worth in calls of its own", async () => {
    const many = Array.from({ length: 120 }, (_, i) => `m${i}`);
    const sigs = many.map((id) => cluster(id, { package: "data-changes" }));
    const f = new Map(many.map((id) => [`${id}-p`, fact(id)]));
    const big = reviewRows(sigs, f);
    const sizes: number[] = [];
    await runSweepOf(
      big,
      [...f.values()] as unknown as SweepRow[],
      null,
      async (input) => {
        sizes.push(input.proposalIds.length);
        return {
          results: input.proposalIds.map((proposalId) => ({
            proposalId,
            success: true,
          })),
        };
      }
    );
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(120);
    expect(sizes.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(50);
  });

  it("a refused id is reported, the others still go", async () => {
    const results = await runSweepOf(rows, pending, null, async (input) => ({
      results: input.proposalIds.map((proposalId) => ({
        proposalId,
        success: proposalId !== "b-p",
        ...(proposalId === "b-p" ? { error: "changed" } : {}),
      })),
    }));
    expect(results.filter((r) => !r.success).map((r) => r.proposalId)).toEqual([
      "b-p",
    ]);
    expect(results.filter((r) => r.success)).toHaveLength(4);
  });
});

describe("the confirmed press sends what the confirm counted", () => {
  it("a request edited while the confirm is open keeps the revision the person was told about", async () => {
    const list = pending.map((p) => ({ ...p }));
    const confirm = sweepConfirmOf(rows, list, null);
    // The poll reads a newer version of one of them, in place.
    const edited = list.find((p) => p.id === "b-p")!;
    edited.revisionHistory = [
      ...(edited.revisionHistory as unknown[]),
      { edited: true },
    ];
    const sent: Record<string, number> = {};
    await runConfirmed(confirm, async (input) => {
      Object.assign(sent, input.expectedRevisions);
      return {
        results: input.proposalIds.map((proposalId) => ({
          proposalId,
          success: true,
        })),
      };
    });
    expect(sent["b-p"]).toBe(3);
    expect(Object.keys(sent).sort()).toEqual([...confirm.ids].sort());
  });
});
