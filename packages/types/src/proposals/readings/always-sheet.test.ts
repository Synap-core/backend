/**
 * The "Always" sheet around the ONE derivation (`deriveAlwaysRuleOptions`):
 * its input for a request, whether there is a sheet, the waiting per level,
 * and the order saving goes in. Moved from the desktop's copy (app-bases
 * `proposal-types/alwaysRules.test.ts`) on 4 Dec 2026; pod admin's render
 * test (`always-sheet.test.tsx`) draws the same model.
 */
import { describe, expect, it } from "vitest";
import {
  alwaysContextOf,
  alwaysOffered,
  alwaysOptionsOf,
  alwaysRefused,
  saveAlways,
  waitingFor,
  type AlwaysRuleRequest,
} from "./always-sheet.js";

/** A pending update of a "change" record filed by an AI (the #83 case, unfloored). */
const UPDATE: AlwaysRuleRequest = {
  id: "11111111-1111-4111-8111-111111111111",
  targetType: "entity",
  proposalType: "update",
  agentUserId: "agent-1",
  request: { data: { properties: { session: "s-1" } } },
  governanceReason: null,
};

describe("the Always sheet reads the ONE derivation", () => {
  it("offers this AI first, then your AIs, pod-wide on this action × kind", () => {
    const o = alwaysOptionsOf(UPDATE, {
      agentName: "Claude Code",
      kind: "change",
    });
    expect(o.approve.map((x) => [x.level, x.label])).toEqual([
      ["agent", "Always let Claude Code update changes"],
      ["pod", "Always let your AIs update changes"],
    ]);
    expect(o.approve[0]!.rule).toMatchObject({
      principalKind: "agent",
      agentUserId: "agent-1",
      scopeKind: "pod",
      targetPattern: "entity.update",
      targetProfile: "change",
      verdict: "auto",
      sourceProposalId: UPDATE.id,
    });
    expect(o.reject.map((x) => x.label)).toEqual([
      "Never let Claude Code update changes",
      "Never let your AIs update changes",
    ]);
  });

  it("an entity write offers nothing until the pod named its kind", () => {
    const o = alwaysOptionsOf(UPDATE, { agentName: "Claude Code" });
    expect(o.approve).toEqual([]);
    expect(o.reject).toEqual([]);
  });

  it("the payload's kind stands in until the pod answers", () => {
    const ctx = alwaysContextOf({
      ...UPDATE,
      request: { data: { profileSlug: "task" } },
    });
    expect(ctx.profileSlug).toBe("task");
    expect(ctx.eventKey).toBe("entity.update");
  });

  it("a dotted proposal type is read once, never doubled", () => {
    expect(
      alwaysContextOf({ ...UPDATE, proposalType: "entity.update" }).eventKey
    ).toBe("entity.update");
  });

  it("a floored request offers no approve, names its floor, keeps the never", () => {
    const floored = { ...UPDATE, governanceReason: "SCOPE_IDENTITY_CHANGE" };
    const o = alwaysOptionsOf(floored, {
      agentName: "Claude Code",
      kind: "change",
    });
    expect(o.approve).toEqual([]);
    expect(o.reject.length).toBe(2);
    expect(alwaysRefused(floored)?.code).toBe("SCOPE_IDENTITY_CHANGE");
    expect(alwaysRefused(UPDATE)).toBeNull();
  });

  it("no AI, no sheet; a wildcard act, no sheet", () => {
    expect(alwaysOffered(UPDATE)).toBe(true);
    expect(alwaysOffered({ ...UPDATE, agentUserId: null })).toBe(false);
    expect(
      alwaysOffered({
        ...UPDATE,
        targetType: "capability",
        proposalType: "run",
      })
    ).toBe(false);
  });

  it("never on an import: the import door never asks a rule (S3 run 6121331d)", () => {
    const data = {
      source: "markdown",
      sourceDocumentIds: ["d1"],
      reimport: { files: 239 },
      operations: [],
    };
    const importRow = {
      ...UPDATE,
      targetType: "entity",
      proposalType: "capture.graph",
      data,
      request: { data },
    };
    expect(alwaysOffered(importRow)).toBe(false);
    // An agent's capture of the same type still offers its sheet.
    const capture = { ...data, graphSource: "capture" };
    expect(
      alwaysOffered({ ...importRow, data: capture, request: { data: capture } })
    ).toBe(true);
  });

  it("the waiting ones are per level, never this request", () => {
    const answer = {
      kind: "change",
      covered: [
        { level: "agent" as const, proposalIds: ["a", "b"] },
        { level: "pod" as const, proposalIds: ["a", "b", "c"] },
      ],
    };
    expect(waitingFor(answer, "agent")).toEqual(["a", "b"]);
    expect(waitingFor(answer, "pod")).toEqual(["a", "b", "c"]);
    expect(waitingFor(null, "pod")).toEqual([]);
  });
});

describe("saveAlways keeps every receipt true", () => {
  const options = alwaysOptionsOf(UPDATE, {
    agentName: "Claude Code",
    kind: "change",
  });

  function doors(opts: { decided?: boolean; ruleFails?: boolean } = {}) {
    const calls: string[] = [];
    return {
      calls,
      doors: {
        decide: async () => {
          calls.push("decide");
          return opts.decided ?? true;
        },
        saveRule: async () => {
          calls.push("rule");
          if (opts.ruleFails) throw new Error("refused");
          return "rule-1";
        },
        approveWaiting: async (ids: string[]) => {
          calls.push(`waiting:${ids.join(",")}`);
        },
      },
    };
  }

  it("approve: the request first, then the rule, then the waiting ones only when ticked", async () => {
    const a = doors();
    const saved = await saveAlways(
      {
        option: options.approve[0]!,
        alsoWaiting: true,
        waitingIds: ["x", "y"],
      },
      a.doors
    );
    expect(a.calls).toEqual(["decide", "rule", "waiting:x,y"]);
    expect(saved).toEqual({
      state: "saved",
      ruleId: "rule-1",
      waitingApproved: 2,
    });

    const b = doors();
    await saveAlways(
      { option: options.approve[0]!, alsoWaiting: false, waitingIds: ["x"] },
      b.doors
    );
    expect(b.calls).toEqual(["decide", "rule"]);
  });

  it("a refused approval saves no rule", async () => {
    const a = doors({ decided: false });
    const saved = await saveAlways(
      { option: options.approve[0]!, alsoWaiting: true, waitingIds: ["x"] },
      a.doors
    );
    expect(a.calls).toEqual(["decide"]);
    expect(saved.state).toBe("not-decided");
  });

  it("reject: the rule first, then the request; a refused rule rejects nothing", async () => {
    const a = doors();
    await saveAlways(
      { option: options.reject[0]!, alsoWaiting: true, waitingIds: ["x"] },
      a.doors
    );
    expect(a.calls).toEqual(["rule", "decide"]);

    const b = doors({ ruleFails: true });
    const saved = await saveAlways(
      { option: options.reject[0]!, alsoWaiting: false, waitingIds: [] },
      b.doors
    );
    expect(b.calls).toEqual(["rule"]);
    expect(saved.state).toBe("rule-failed");
  });
});
