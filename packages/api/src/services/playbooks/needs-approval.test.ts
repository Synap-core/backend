import { describe, it, expect, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDb: async () => ({}) };
});
const seeded: unknown[][] = [];
vi.mock("@synap/database/agent-governance", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    seedHostRules: async (_tx: unknown, rows: unknown[]) => {
      seeded.push(rows);
    },
  };
});

import {
  needsRuleRows,
  planNeedsRules,
  writeNeedsRules,
  type NeedsApprovalPlan,
} from "./needs-approval.js";

const PB = "33333333-3333-4333-8333-333333333333";
const WS = "11111111-1111-4111-8111-111111111111";
const manifest = {
  verbIds: ["a.read", "b.out", "c.public", "d.out"],
  unresolved: [],
};
const may = new Map([
  ["a.read", true],
  ["b.out", true],
  ["c.public", false],
  ["d.out", true],
]);
const outward = new Set(["b.out", "c.public", "d.out"]);

describe("planNeedsRules: below the floors, outward by name", () => {
  it("allows inward verbs, asks each time for outward ones not ticked", () => {
    const p = planNeedsRules({
      manifest,
      outward,
      mayRunOnItsOwn: may,
      ticked: [],
    });
    expect(p.allowed).toEqual(["a.read"]);
    expect(p.asksEachTime).toEqual([
      { verbId: "b.out", reason: "outward" },
      { verbId: "c.public", reason: "always_asks" },
      { verbId: "d.out", reason: "outward" },
    ]);
  });

  it("a tick names ONE outward verb: only that one is allowed", () => {
    const p = planNeedsRules({
      manifest,
      outward,
      mayRunOnItsOwn: may,
      ticked: ["b.out"],
    });
    expect(p.allowed).toEqual(["a.read", "b.out"]);
    expect(p.asksEachTime.map((a) => a.verbId)).toEqual(["c.public", "d.out"]);
  });

  it("a tick never lifts a floor (a verb no rule may widen)", () => {
    const p = planNeedsRules({
      manifest,
      outward,
      mayRunOnItsOwn: may,
      ticked: ["c.public"],
    });
    expect(p.allowed).not.toContain("c.public");
    expect(p.asksEachTime).toContainEqual({
      verbId: "c.public",
      reason: "always_asks",
    });
  });

  it("a verb whose floor answer is unknown is not allowed (fail closed)", () => {
    const p = planNeedsRules({
      manifest: { verbIds: ["x"], unresolved: [] },
      outward: new Set(),
      mayRunOnItsOwn: new Map(),
      ticked: [],
    });
    expect(p.allowed).toEqual([]);
  });
});

const plan: NeedsApprovalPlan = {
  playbookId: PB,
  version: 4,
  workspaceId: WS,
  allowed: ["a.read", "b.out"],
  asksEachTime: [],
  changed: null,
  unresolved: [],
};

describe("needsRuleRows / writeNeedsRules", () => {
  it("rows are auto capability rules pinned to the playbook version and the person", () => {
    const rows = needsRuleRows(plan, "user-1");
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r).toMatchObject({
        principalKind: "any",
        scopeKind: "workspace",
        workspaceId: WS,
        targetKind: "capability",
        targetSubjectId: PB,
        targetSubjectVersion: 4,
        principalOwnerId: "user-1",
        verdict: "auto",
      });
      expect(r.createdBy).toBe("system:needs-approval:user-1");
    }
    expect(rows.map((r) => r.targetPattern)).toEqual(["a.read", "b.out"]);
  });

  it("takes the earlier rows back, then inserts, in the caller's handle", async () => {
    const calls: string[] = [];
    const tx = {
      select: () => ({}),
      update: () => ({
        set: (v: Record<string, unknown>) => ({
          where: async () => {
            calls.push(`update:${String(v.revokedReason)}`);
          },
        }),
      }),
      insert: () => ({
        values: (rows: unknown[]) => ({
          returning: async () => {
            calls.push(`insert:${rows.length}`);
            return rows;
          },
        }),
      }),
    };
    await writeNeedsRules(tx as never, plan, "user-1");
    expect(calls).toEqual(["update:needs_approval_ended", "insert:2"]);
    expect(seeded).toHaveLength(1);
  });

  it("a plan that allows nothing only takes the earlier rows back", async () => {
    const calls: string[] = [];
    const tx = {
      select: () => ({}),
      update: () => ({
        set: () => ({ where: async () => void calls.push("update") }),
      }),
      insert: () => {
        calls.push("insert");
        throw new Error("no insert expected");
      },
    };
    await writeNeedsRules(tx as never, { ...plan, allowed: [] }, "user-1");
    expect(calls).toEqual(["update"]);
  });
});
