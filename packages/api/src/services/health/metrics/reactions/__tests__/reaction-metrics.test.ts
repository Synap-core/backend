/**
 * Pod health, REACTIONS & AUTOMATIONS: the pure mark/shape functions (no
 * DB). Each row is there to rule out one wrong rule: a guard skip read as a
 * failure, a budget stop read as a failure, a paused rule read as dead, a
 * missing population read as 0, a threshold off by one boundary.
 */
import { describe, it, expect } from "vitest";
import { MAX_REACTION_DEPTH } from "@synap/jobs/utils/reactions.js";
import { REACTION_METRICS } from "../index.js";
import {
  RULE_FAILURE_DEGRADED_SHARE,
  shapeRuleOutcomes,
} from "../rule-outcomes.js";
import { shapeDeadRules } from "../dead-rules.js";
import { shapeChainDepth } from "../chain-depth.js";
import {
  AUTOMATION_SUCCESS_ATTENTION,
  AUTOMATION_SUCCESS_OK,
  shapeAutomationSuccess,
  type AutomationRunTally,
} from "../automation-success.js";
import { shapeNeverRan } from "../never-ran.js";
import { shapeAiCaps } from "../ai-caps.js";
import type { ReactionLogCount } from "../reaction-log-counts.js";

const c = (
  reactionId: string,
  outcome: string,
  n: number,
  code = "",
  maxDepth: number | null = null
): ReactionLogCount => ({ reactionId, outcome, code, n, maxDepth });
const titles = new Map([
  ["r1", "Close the deal when it is won"],
  ["r2", "Pause the session when a run stops"],
]);

describe("REACTION_METRICS", () => {
  it("registers the seven metrics in display order, in the reactions section", () => {
    expect(REACTION_METRICS.map((m) => m.key)).toEqual([
      "reactions.rule_outcomes",
      "reactions.dead_rules",
      "reactions.chain_depth",
      "reactions.automation_success",
      "reactions.never_ran",
      "reactions.ai_caps",
      "reactions.unfiltered_hooks",
    ]);
    for (const m of REACTION_METRICS) expect(m.section).toBe("reactions");
    expect(
      Object.fromEntries(REACTION_METRICS.map((m) => [m.key, m.subject]))
    ).toEqual({
      "reactions.rule_outcomes": "event",
      "reactions.dead_rules": "event",
      "reactions.chain_depth": "event",
      "reactions.automation_success": "automation",
      "reactions.never_ran": "automation",
      "reactions.ai_caps": "automation",
      "reactions.unfiltered_hooks": "automation",
    });
  });
});

describe("shapeRuleOutcomes", () => {
  it("nothing fired: value null (not measured), never 0", () => {
    const v = shapeRuleOutcomes([], titles);
    expect(v.value).toBeNull();
    expect(v.mark).toBe("neutral");
  });

  it("a guard's skip is not a failure: only the `failed` code counts", () => {
    const v = shapeRuleOutcomes(
      [
        c("r1", "applied", 50),
        c("r1", "skipped", 30, "same_write"),
        c("r2", "skipped", 20, "paused"),
      ],
      titles
    );
    expect(v.value).toBe(0);
    expect(v.mark).toBe("ok");
    expect(v.numerator).toBe(0);
    expect(v.denominator).toBe(100);
    expect(v.breakdown).toMatchObject({
      applied: 50,
      skipped: 50,
      failed: 0,
      skipped_same_write: 30,
      skipped_paused: 20,
    });
    expect(v.sample).toBeUndefined();
  });

  it("a failed share below the degraded default is attention", () => {
    const v = shapeRuleOutcomes(
      [
        c("r1", "applied", 98),
        c("r1", "proposed", 1),
        c("r1", "skipped", 1, "failed"),
      ],
      titles
    );
    expect(v.value).toBeCloseTo(0.01);
    expect(v.mark).toBe("attention");
  });

  it("at the degraded default the mark is degraded; the sample is worst first, by title", () => {
    const v = shapeRuleOutcomes(
      [
        c("r1", "applied", 90),
        c("r2", "skipped", 2, "failed"),
        c("r1", "skipped", 3, "failed"),
        c("r3", "applied", 5),
      ],
      titles
    );
    expect(v.denominator).toBe(100);
    expect(v.numerator).toBe(5);
    expect(v.value).toBe(RULE_FAILURE_DEGRADED_SHARE);
    expect(v.mark).toBe("degraded");
    expect(v.sample?.map((s) => s.label)).toEqual([
      "Close the deal when it is won",
      "Pause the session when a run stops",
    ]);
    expect(v.sample?.[0]).toMatchObject({
      kind: "reaction",
      id: "r1",
      note: "3 of 93 attempts failed",
    });
    expect(v.reason).not.toMatch(/r1|r2/);
  });

  it("per ATTEMPT: failed, failed, then applied on one move is 2 failed of 3", () => {
    const v = shapeRuleOutcomes(
      [c("r1", "skipped", 2, "failed"), c("r1", "applied", 1)],
      titles
    );
    expect(v.numerator).toBe(2);
    expect(v.denominator).toBe(3);
    expect(v.reason).toContain("2 of the rules' 3 attempts");
  });

  it("a rule the list no longer declares is named in words, never by id", () => {
    const v = shapeRuleOutcomes([c("x:9", "skipped", 1, "failed")], titles);
    expect(v.sample?.[0].label).toBe("A rule that is no longer declared");
  });
});

describe("shapeDeadRules", () => {
  const rules = [
    { id: "r1", title: "Fires often", enabled: true },
    { id: "r2", title: "Quiet rule", enabled: true },
    { id: "r3", title: "Paused rule", enabled: false },
  ];

  it("counts enabled rules with no log row; a paused rule is never dead", () => {
    const v = shapeDeadRules(rules, [{ reactionId: "r1", n: 4 }]);
    expect(v.value).toBe(1);
    expect(v.mark).toBe("neutral");
    expect(v.sample).toEqual([
      expect.objectContaining({
        kind: "reaction",
        id: "r2",
        label: "Quiet rule",
      }),
    ]);
    expect(v.breakdown).toEqual({ enabledRules: 2, pausedRules: 1 });
  });

  it("a quiet rule that changed nothing is not dead: it logs nothing then", () => {
    const v = shapeDeadRules(
      [
        { id: "r1", title: "Fires often", enabled: true },
        {
          id: "q1",
          title: "Retires what a move made moot",
          enabled: true,
          quiet: true,
        },
      ],
      [{ reactionId: "r1", n: 4 }]
    );
    expect(v.value).toBe(0);
    expect(v.breakdown).toEqual({ enabledRules: 1, pausedRules: 0 });
  });

  it("no rule switched on: value null", () => {
    const v = shapeDeadRules(
      [{ id: "r3", title: "Paused", enabled: false }],
      []
    );
    expect(v.value).toBeNull();
  });
});

describe("shapeChainDepth", () => {
  it("counts only chain_depth skips, keeps the deepest chain", () => {
    const v = shapeChainDepth(
      [
        c("r1", "applied", 10, "", 2),
        c("r1", "skipped", 3, "failed", 1),
        c("r2", "skipped", 2, "chain_depth", MAX_REACTION_DEPTH + 1),
      ],
      titles
    );
    expect(v.value).toBe(2);
    expect(v.mark).toBe("attention");
    expect(v.breakdown).toEqual({
      chainDepthSkips: 2,
      maxDepth: MAX_REACTION_DEPTH + 1,
      maxAllowedDepth: MAX_REACTION_DEPTH,
    });
    expect(v.sample?.map((s) => s.label)).toEqual([
      "Pause the session when a run stops",
    ]);
  });

  it("no stop: ok with 0; nothing fired: null", () => {
    expect(shapeChainDepth([c("r1", "applied", 1)], titles)).toMatchObject({
      value: 0,
      mark: "ok",
    });
    expect(shapeChainDepth([], titles).value).toBeNull();
  });
});

describe("shapeAutomationSuccess", () => {
  const t = (
    automationId: string,
    completed: number,
    failed: number,
    more: Partial<AutomationRunTally> = {}
  ): AutomationRunTally => ({
    automationId,
    name: `Automation ${automationId}`,
    completed,
    failed,
    budgetStops: 0,
    inFlight: 0,
    skipped: 0,
    cancelled: 0,
    blockedByPolicy: 0,
    ...more,
  });

  it("budget stops, skips, cancels and policy blocks never count as finished", () => {
    const v = shapeAutomationSuccess([
      t("a", 19, 1, {
        budgetStops: 50,
        skipped: 40,
        cancelled: 3,
        blockedByPolicy: 2,
      }),
    ]);
    expect(v.numerator).toBe(19);
    expect(v.denominator).toBe(20);
    expect(v.value).toBe(0.95);
    expect(v.mark).toBe("ok");
    expect(v.breakdown).toMatchObject({ budgetStops: 50, skipped: 40 });
  });

  it("marks at the defaults: ok / attention / degraded", () => {
    expect(AUTOMATION_SUCCESS_OK).toBe(0.95);
    expect(AUTOMATION_SUCCESS_ATTENTION).toBe(0.8);
    expect(shapeAutomationSuccess([t("a", 94, 6)]).mark).toBe("attention");
    expect(shapeAutomationSuccess([t("a", 80, 20)]).mark).toBe("attention");
    expect(shapeAutomationSuccess([t("a", 79, 21)]).mark).toBe("degraded");
  });

  it("nothing finished: null; the sample is the automations with the most failures", () => {
    expect(
      shapeAutomationSuccess([t("a", 0, 0, { skipped: 5 })]).value
    ).toBeNull();
    const v = shapeAutomationSuccess([
      t("a", 10, 1),
      t("b", 10, 4),
      t("c", 10, 0),
    ]);
    expect(v.sample?.map((s) => s.id)).toEqual(["b", "a"]);
    expect(v.sample?.[0]).toMatchObject({
      kind: "automation",
      label: "Automation b",
      note: "4 of 14 runs failed",
    });
  });
});

describe("shapeNeverRan", () => {
  it("none → neutral 0; any → attention with the automations", () => {
    expect(shapeNeverRan([])).toMatchObject({ value: 0, mark: "neutral" });
    const v = shapeNeverRan([
      { automationId: "a", name: "Weekly report", ageDays: 40 },
    ]);
    expect(v).toMatchObject({ value: 1, mark: "attention" });
    expect(v.sample?.[0]).toMatchObject({
      kind: "automation",
      label: "Weekly report",
      note: "Switched on 40 days ago and never ran",
    });
  });
});

describe("shapeAiCaps", () => {
  const f = (
    automationId: string,
    used: number,
    cap: number,
    status = "active"
  ) => ({
    automationId,
    name: `Automation ${automationId}`,
    status,
    aiDispatches24h: used,
    aiDispatchCapPerDay: cap,
  });

  it("at the cap counts, below it does not; worst ratio first", () => {
    const v = shapeAiCaps([f("a", 9, 10), f("b", 10, 10), f("c", 30, 10)]);
    expect(v).toMatchObject({ value: 2, mark: "attention" });
    expect(v.sample?.map((s) => s.id)).toEqual(["c", "b"]);
    expect(shapeAiCaps([f("a", 1, 10)])).toMatchObject({
      value: 0,
      mark: "ok",
    });
  });

  it("an automation switched off (paused, archived) over its cap is not counted", () => {
    const v = shapeAiCaps([
      f("a", 50, 10, "archived"),
      f("b", 12, 10, "paused"),
      f("c", 10, 10),
    ]);
    expect(v.value).toBe(1);
    expect(v.sample?.map((s) => s.id)).toEqual(["c"]);
    expect(v.breakdown).toEqual({
      automationsRunIn7Days: 3,
      atCapSwitchedOff: 2,
    });
  });

  it("no pod owner to read as: value null, never 0", () => {
    expect(shapeAiCaps(null).value).toBeNull();
  });
});
