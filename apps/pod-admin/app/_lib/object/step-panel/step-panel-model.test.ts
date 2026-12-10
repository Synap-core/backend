/**
 * The step panel's model: which step a selection names inside its page's
 * object, and what the panel says of it. Each row rules out one way the
 * panel would lie: a step drawn from another object's selection, a failed
 * read shown as "makes nothing", a status token leaked, a trigger counted as
 * a step.
 */
import { describe, expect, it } from "vitest";
import type { ProcessRead, ProcessStep } from "@synap-core/types/processes";
import {
  automationStepDetail,
  processStepDetail,
  stepClosesBeside,
  stepMakesOf,
} from "./step-panel-model";

const step = (key: string, over: Partial<ProcessStep> = {}): ProcessStep => ({
  key,
  name: key,
  goal: null,
  category: "work",
  runner: null,
  runnerKind: "ai",
  tools: [],
  requires: [],
  gate: null,
  subjectStatus: null,
  onApproved: null,
  ...over,
});

const READ: Pick<ProcessRead, "steps" | "moves"> = {
  steps: [
    step("read-marks"),
    step("look-closer"),
    step("file-pack", {
      name: "File one pack",
      goal: "One call with every justified item.",
      tools: ["gh pr view --json state"],
      requires: ["pod_hygiene"],
      subjectStatus: "in_review",
      onApproved: "not_in_lifecycle",
    }),
    step("report"),
  ],
  moves: {
    profileSlug: "finding",
    states: [
      { key: "in_review", label: "In review", category: "active", ownedBy: [] },
    ],
  } as unknown as ProcessRead["moves"],
};

describe("processStepDetail", () => {
  it("finds the step a `step` selection names, with its place among the steps", () => {
    const d = processStepDetail(READ, { type: "step", id: "file-pack" });
    expect(d?.step.name).toBe("File one pack");
    expect([d?.index, d?.total]).toEqual([3, 4]);
  });

  it("is no panel for another selection type, an unknown key, or none", () => {
    // A `playbook` selection whose id equals a step key is still not a step.
    expect(
      processStepDetail(READ, { type: "playbook", id: "file-pack" })
    ).toBeNull();
    expect(processStepDetail(READ, { type: "step", id: "gone" })).toBeNull();
    expect(processStepDetail(READ, null)).toBeNull();
  });

  it("lists what it uses (tools, then requires), a command kept as written", () => {
    const d = processStepDetail(READ, { type: "step", id: "file-pack" })!;
    expect(d.uses.map((u) => [u.key, u.command])).toEqual([
      ["gh pr view --json state", true],
      ["pod_hygiene", false],
    ]);
    expect(d.uses[0]!.label).toBe("gh pr view --json state");
  });

  it("says a status in the kind's word, and humanizes one the lifecycle does not name", () => {
    const d = processStepDetail(READ, { type: "step", id: "file-pack" })!;
    expect(d.movesTo).toBe("In review");
    expect(d.onceApproved).toBe("Not in lifecycle");
    const none = processStepDetail(READ, { type: "step", id: "report" })!;
    expect([none.movesTo, none.onceApproved]).toEqual([null, null]);
    // A failed lifecycle read (moves null) still never leaks the token.
    const bare = processStepDetail(
      { steps: READ.steps, moves: null },
      { type: "step", id: "file-pack" }
    )!;
    expect(bare.movesTo).toBe("In review");
  });
});

describe("stepMakesOf", () => {
  const playbook = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Analyze pod health",
    stages: [
      {
        key: "file-pack",
        name: "File one pack",
        goal: "g",
        expectedOutputs: [
          { key: "pack", kind: "proposal_set", label: "Cleanup pack" },
          { kind: "output", label: "A note" },
        ],
      },
      { key: "report", name: "Report", goal: "g" },
    ],
  };

  it("reads the selected step's outputs; the read's default kind adds nothing", () => {
    const makes = stepMakesOf({ data: playbook, isError: false }, "file-pack");
    expect(makes).toEqual({
      state: "ready",
      outputs: [
        { key: "pack", label: "Cleanup pack", kind: "Proposal set" },
        { key: "1:A note", label: "A note", kind: null },
      ],
    });
  });

  it("a step that makes nothing is ready and empty, never failed", () => {
    expect(stepMakesOf({ data: playbook, isError: false }, "report")).toEqual({
      state: "ready",
      outputs: [],
    });
  });

  it("a failed read, or an answer that is no playbook, is failed, never empty", () => {
    expect(
      stepMakesOf({ data: undefined, isError: true }, "file-pack")
    ).toEqual({ state: "failed" });
    expect(
      stepMakesOf({ data: { nope: true }, isError: false }, "file-pack")
    ).toEqual({ state: "failed" });
  });

  it("a read still out is loading, not empty", () => {
    expect(
      stepMakesOf({ data: undefined, isError: false }, "file-pack")
    ).toEqual({ state: "loading" });
  });
});

describe("automationStepDetail", () => {
  const FLOW = {
    nodes: [
      { id: "t", type: "trigger", data: { label: "GitHub posts an event" } },
      {
        id: "which",
        type: "switch",
        data: {
          label: "Which GitHub event",
          expression: "{{trigger.payload.event}}",
          cases: [
            { value: "pull_request", label: "A pull request" },
            { value: "workflow_run" },
            { label: "no value" },
          ],
        },
      },
      { id: "cond", type: "condition", data: {} },
      "not a node",
    ],
    edges: [],
  };

  it("finds the node by its id: its words, what it looks at, its branches", () => {
    const d = automationStepDetail(FLOW, { type: "step", id: "which" })!;
    expect(d.title).toBe("Which GitHub event");
    expect(d.kind).toBe("Switch");
    expect(d.looksAt).toBe("{{trigger.payload.event}}");
    expect(d.branches).toEqual([
      { value: "pull_request", label: "A pull request" },
      { value: "workflow_run", label: "workflow_run" },
    ]);
  });

  it("counts steps without what starts the automation", () => {
    const which = automationStepDetail(FLOW, { type: "step", id: "which" })!;
    expect([which.index, which.total]).toEqual([1, 2]);
    const trigger = automationStepDetail(FLOW, { type: "step", id: "t" })!;
    expect([trigger.index, trigger.total]).toEqual([null, 2]);
  });

  it("a node with no label is named by its kind; no fields is no fields", () => {
    const d = automationStepDetail(FLOW, { type: "step", id: "cond" })!;
    expect([d.title, d.kind]).toEqual(["Condition", "Condition"]);
    expect([d.looksAt, d.branches]).toEqual([null, []]);
  });

  it("is no panel for another type, an unknown id, or a flow that is not one", () => {
    expect(
      automationStepDetail(FLOW, { type: "automation", id: "which" })
    ).toBeNull();
    expect(automationStepDetail(FLOW, { type: "step", id: "gone" })).toBeNull();
    expect(
      automationStepDetail(undefined, { type: "step", id: "which" })
    ).toBeNull();
  });
});

describe("stepClosesBeside (one side per screen)", () => {
  it("a step selected while an object is open beside closes it", () => {
    expect(
      stepClosesBeside(
        { type: "step", id: "file-pack" },
        "?beside=playbook%3Aabc"
      )
    ).toBe(true);
  });

  it("nothing open beside, a cleared step, or another selection closes nothing", () => {
    expect(
      stepClosesBeside({ type: "step", id: "file-pack" }, "?tab=runs")
    ).toBe(false);
    expect(stepClosesBeside(null, "?beside=playbook%3Aabc")).toBe(false);
    expect(
      stepClosesBeside({ type: "playbook", id: "p" }, "?beside=playbook%3Aabc")
    ).toBe(false);
  });
});
