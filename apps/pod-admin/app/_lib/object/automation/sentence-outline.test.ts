/**
 * What an automation RUNS, read off its stored steps (founder, 19 Dec 2026:
 * "we don't know what it runs"; "it don't showcase everything that we see on
 * the map"). Driven from two automations as the founder's pod stores them:
 *   - cd806df5 starts ONE process: the step names it from the names the page
 *     read, never from its stored label ("Run process") and never as "Run";
 *     a process the read cannot find, or a read that failed, says so;
 *   - 1b287593 is three nested conditions: each is an "If", its steps one
 *     level in, and nothing is left to the map; its When (an outside fact,
 *     `dev.pr_merged`) reads as its trigger's own label.
 * And the cap: a graph deeper than the outline draws says so, never claims.
 */
import { describe, expect, it } from "vitest";
import {
  OUTLINE_MAX_DEPTH,
  readAutomationSentence,
  type AutomationSentenceSource,
  type OutlineLine,
  type ProcessNames,
} from "./sentence-model";
import {
  COLLECTER_PLAYBOOK_ID,
  COLLECTER_PLAYBOOK_NAME,
  COLLECTER_SOIREES,
  MERGED_PR_SETTLES,
} from "./sentence.fixture";

const READ: ProcessNames = {
  state: "ready",
  byId: new Map([[COLLECTER_PLAYBOOK_ID, COLLECTER_PLAYBOOK_NAME]]),
};

const steps = (lines: OutlineLine[]) =>
  lines.flatMap((l) => (l.kind === "step" ? [l] : []));

describe("a step that starts a process names it (cd806df5)", () => {
  it("names the process the page read, as the shared rule words it, never its stored label", () => {
    const read = readAutomationSentence(COLLECTER_SOIREES, READ);
    const [step] = steps(read.outline);
    expect(step?.words).toBe(`Run “${COLLECTER_PLAYBOOK_NAME}”`);
    expect(step?.process).toEqual({
      id: COLLECTER_PLAYBOOK_ID,
      name: COLLECTER_PLAYBOOK_NAME,
      state: "named",
    });
    expect(step?.words).not.toContain("Run playbook");
    // The editable line reads the same words.
    expect(read.then.map((l) => l.words)).toEqual([step?.words]);
    expect(read.partial).toBeNull();
  });

  it("a process the read did not find is said to be gone, never named by a stale label", () => {
    const gone = readAutomationSentence(COLLECTER_SOIREES, {
      state: "ready",
      byId: new Map(),
    });
    const [step] = steps(gone.outline);
    expect(step?.process).toEqual({
      id: COLLECTER_PLAYBOOK_ID,
      name: null,
      state: "gone",
    });
    // The verb alone: the page adds "a process that no longer exists…".
    expect(step?.words).toBe("Run");
  });

  it("a failed names read is not an empty one", () => {
    const failed = readAutomationSentence(COLLECTER_SOIREES, {
      state: "failed",
    });
    expect(steps(failed.outline)[0]?.process?.state).toBe("unread");
    const loading = readAutomationSentence(COLLECTER_SOIREES, {
      state: "loading",
    });
    expect(steps(loading.outline)[0]?.process?.state).toBe("loading");
  });

  it("a name stored on the step does not stand in for one the read did not confirm", () => {
    const stale: AutomationSentenceSource = {
      ...COLLECTER_SOIREES,
      flowDefinition: {
        ...(COLLECTER_SOIREES.flowDefinition as object),
        nodes: (
          COLLECTER_SOIREES.flowDefinition as {
            nodes: { id: string; data: Record<string, unknown> }[];
          }
        ).nodes.map((n) =>
          n.id === "run"
            ? { ...n, data: { ...n.data, playbookName: "An old name" } }
            : n
        ),
      },
    };
    const [step] = steps(
      readAutomationSentence(stale, { state: "ready", byId: new Map() }).outline
    );
    expect(step?.words).toBe("Run");
    expect(step?.process?.state).toBe("gone");
  });
});

describe("nested conditions are drawn, each step one level in (1b287593)", () => {
  const read = readAutomationSentence(MERGED_PR_SETTLES, READ);

  it("its When is the trigger's own words, never the humanized event token", () => {
    expect(read.when.words).toBe("A pull request merged");
    expect(read.when.words).not.toMatch(/is recorded/);
  });

  it("draws If → its steps → If → If → the change, and leaves nothing to the map", () => {
    expect(
      read.outline.map((l) => [
        l.kind,
        l.depth,
        l.kind === "step" ? l.words : "label" in l ? l.label : null,
      ])
    ).toEqual([
      ["if", 0, "It merged into the default branch"],
      ["step", 1, "Its change"],
      ["if", 1, "It has a change"],
      ["if", 2, "Its change is not Merged yet"],
      ["step", 3, "The change is Merged"],
    ]);
    expect(read.partial).toBeNull();
    // A branched flow is read-only: no step of it is edited in place.
    expect(read.then).toEqual([]);
    expect(steps(read.outline).every((l) => l.edit === null)).toBe(true);
  });
});

describe("the outline's cap", () => {
  it("a graph deeper than the cap stops there and says the rest is on the map", () => {
    // A chain of conditions, each one level deeper than the last.
    const depth = OUTLINE_MAX_DEPTH + 3;
    const ids = Array.from({ length: depth }, (_, i) => `c${i}`);
    const deep: AutomationSentenceSource = {
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: {
        nodes: [
          { id: "t", type: "trigger", position: { x: 0, y: 0 }, data: {} },
          ...ids.map((id, i) => ({
            id,
            type: "condition",
            position: { x: 0, y: i + 1 },
            data: { label: `Check ${i}`, expression: "true" },
          })),
        ],
        edges: [
          { id: "e-t", source: "t", target: "c0" },
          ...ids.slice(1).map((id, i) => ({
            id: `e${i}`,
            source: ids[i]!,
            target: id,
            sourceHandle: "yes",
          })),
        ],
      },
    };
    const read = readAutomationSentence(deep, READ);
    expect(read.partial).toBe("deeper");
    expect(Math.max(...read.outline.map((l) => l.depth))).toBe(
      OUTLINE_MAX_DEPTH
    );
  });

  it("a step no path from the trigger reaches is never claimed", () => {
    const orphan: AutomationSentenceSource = {
      ...COLLECTER_SOIREES,
      flowDefinition: {
        ...(COLLECTER_SOIREES.flowDefinition as object),
        nodes: [
          ...(COLLECTER_SOIREES.flowDefinition as { nodes: unknown[] }).nodes,
          {
            id: "lost",
            type: "output",
            position: { x: 0, y: 300 },
            data: { label: "Tell someone", outputType: "notification" },
          },
        ],
      },
    };
    const read = readAutomationSentence(orphan, READ);
    expect(read.partial).toBe("steps");
    expect(read.outline.some((l) => "nodeId" in l && l.nodeId === "lost")).toBe(
      false
    );
  });
});
