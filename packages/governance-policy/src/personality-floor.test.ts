/**
 * An agent's personality write ALWAYS waits for a person (founder decision
 * 689e87e9, 22 Dec 2026, option A). A personality's instructions are prompt
 * text every agent that wears it follows, so `personality.create`,
 * `personality.update` and `personality.archive` sit on the human-gate floor
 * (rung 2.05, `HUMAN_GATE_EVENT_KEYS`): no rule naming the write, no broad
 * rule, no owned space, no held draft and no optimistic pod (`@internal`
 * with every switch) applies one.
 *
 * NEGATIVE CONTROL, in the test itself: with a key taken OFF the floor, the
 * same widener executes the create and the edit. So the "propose" asserted
 * here is the floor, not a widener that opens nothing. (Archive keeps a
 * second guard without the floor: it is withheld from `@internal` and a
 * destructive verb, rung 2.5; that is asserted too.)
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  GATE_WRITE_DOORS,
  HUMAN_GATE_EVENT_KEYS,
  INTERNAL_CLASS_EVENT_KEYS,
  POD_CLASS_REACHABLE_EVENT_KEYS,
  decideAgentPolicy,
  isSoftDestroyWrite,
  nonWidenableFloorFor,
  type AgentPolicyInput,
} from "./index.js";

const KEYS = [
  "personality.create",
  "personality.update",
  "personality.archive",
] as const;

const split = (key: string) => {
  const dot = key.indexOf(".");
  return { subjectType: key.slice(0, dot), action: key.slice(dot + 1) };
};

type Widener = Omit<AgentPolicyInput, "subjectType" | "action">;

/** Every input that can make the engine execute a write. */
const WIDENERS: Array<[string, Widener]> = [
  [
    "a rule naming the write says auto",
    {
      governanceRuleVerdict: "auto",
      governanceRuleNamesWrite: true,
      governanceRuleId: "rule-exact",
    },
  ],
  ["a broad auto rule", { governanceRuleVerdict: "auto" }],
  ["the agent owns the space", { isAgentOwnedWorkspace: true }],
  [
    "the optimistic pod: its @internal row and every switch",
    {
      governanceRuleVerdict: "auto",
      floorsYield: {
        agentDefinesKinds: true,
        agentBuildsStructure: true,
        internal: true,
      },
    },
  ],
  [
    "it lands as a held draft",
    { heldAsDraft: true, heldBeforeAnyEffect: true },
  ],
];
const ALL: Widener = Object.assign({}, ...WIDENERS.map(([, w]) => w));

describe("personality writes: always a person's approval", () => {
  it("non-vacuity: the three are real gate doors, each on the human-gate floor", () => {
    for (const key of KEYS) {
      expect(Object.keys(GATE_WRITE_DOORS), key).toContain(
        key.replace(".", "/")
      );
      expect(HUMAN_GATE_EVENT_KEYS, key).toContain(key);
    }
  });

  it("every widener, alone and all at once, still proposes (HUMAN_GATE)", () => {
    for (const key of KEYS)
      for (const [label, w] of [...WIDENERS, ["all at once", ALL] as const]) {
        const d = decideAgentPolicy({ ...w, ...split(key) });
        expect(d.verdict, `${key} / ${label}`).toBe("propose");
        expect(d.reasonCode, `${key} / ${label}`).toBe("HUMAN_GATE");
      }
  });

  it("no rule, mode or switch can widen it: 'make a rule from this' is refused", () => {
    for (const key of KEYS)
      expect(
        nonWidenableFloorFor(key, {
          agentDefinesKinds: true,
          agentBuildsStructure: true,
          internal: true,
        }),
        key
      ).toBe("HUMAN_GATE");
  });

  it("the optimistic pod never opens one by its class row", () => {
    for (const key of KEYS)
      expect(INTERNAL_CLASS_EVENT_KEYS, key).not.toContain(key);
    // An archive keeps its row, but it is no soft delete @internal yields.
    expect(isSoftDestroyWrite("personality.archive")).toBe(false);
    // The ask-first posture still covers it (derived from the reach).
    expect(POD_CLASS_REACHABLE_EVENT_KEYS).toContain("personality.archive");
  });
});

describe("negative control: off the floor, the same widener applies it", () => {
  const floor = HUMAN_GATE_EVENT_KEYS as string[];
  let removed: string[] = [];
  const takeOff = (key: string) => {
    const at = floor.indexOf(key);
    expect(at, `${key} must be on the floor to be taken off`).toBeGreaterThan(
      -1
    );
    floor.splice(at, 1);
    removed.push(key);
    // The mutation landed: the key is no longer on the floor.
    expect(HUMAN_GATE_EVENT_KEYS).not.toContain(key);
  };
  afterEach(() => {
    floor.push(...removed);
    removed = [];
  });

  it("a rule naming the create or the edit executes it once the key leaves the floor", () => {
    for (const key of ["personality.create", "personality.update"]) {
      const naming: Widener = WIDENERS[0]![1];
      expect(decideAgentPolicy({ ...naming, ...split(key) }).verdict).toBe(
        "propose"
      );
      takeOff(key);
      expect(
        decideAgentPolicy({ ...naming, ...split(key) }).verdict,
        `${key} off the floor`
      ).toBe("execute");
    }
  });

  it("the archive still proposes off the floor: withheld from @internal, destructive at 2.5", () => {
    takeOff("personality.archive");
    expect(
      decideAgentPolicy({ ...ALL, ...split("personality.archive") }).verdict
    ).toBe("propose");
  });

  it("restores the floor after each control", () => {
    for (const key of KEYS) expect(HUMAN_GATE_EVENT_KEYS).toContain(key);
  });
});
