/**
 * An agent's archive of a knowledge key ALWAYS waits for a person. A runbook
 * kept by name is recalled by every agent; archiving it takes it out of every
 * agent's recall. Its reach is `destroy-soft` (the row stays), but the
 * `@internal` class never opens it (`INTERNAL_CLASS_WITHHELD_DOORS`), so the
 * destructive floor (rung 2.5) holds in every mode: no rule, no owned space,
 * no held draft and no optimistic pod applies one.
 *
 * CONTROL, in the test itself: the same widener applies the UPDATE of a key
 * (not destructive, opened by the class), so the "propose" asserted here is
 * the floor, not a widener that opens nothing.
 */
import { describe, expect, it } from "vitest";
import {
  GATE_DOOR_REACH,
  INTERNAL_CLASS_EVENT_KEYS,
  decideAgentPolicy,
  isSoftDestroyWrite,
  nonWidenableFloorFor,
  type AgentPolicyInput,
} from "./index.js";

type Widener = Omit<AgentPolicyInput, "subjectType" | "action">;

const EVERY_SWITCH = {
  agentDefinesKinds: true,
  agentBuildsStructure: true,
  internal: true,
} as const;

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
    { governanceRuleVerdict: "auto", floorsYield: EVERY_SWITCH },
  ],
  [
    "it lands as a held draft",
    { heldAsDraft: true, heldBeforeAnyEffect: true },
  ],
];
const ALL: Widener = Object.assign({}, ...WIDENERS.map(([, w]) => w));

describe("an agent's archive of a knowledge key: always a person's yes", () => {
  it("non-vacuity: a soft archive by its reach, withheld from the class", () => {
    expect(GATE_DOOR_REACH["knowledgeKey/archive"]).toBe("destroy-soft");
    expect(INTERNAL_CLASS_EVENT_KEYS).not.toContain("knowledgeKey.archive");
    expect(isSoftDestroyWrite("knowledgeKey.archive")).toBe(false);
  });

  it("every widener, alone and all at once, still proposes (DESTRUCTIVE_HARD_FLOOR)", () => {
    for (const [label, w] of [...WIDENERS, ["all at once", ALL] as const]) {
      const d = decideAgentPolicy({
        ...w,
        subjectType: "knowledgeKey",
        action: "archive",
      });
      expect(d.verdict, label).toBe("propose");
      expect(d.verdict === "propose" ? d.reasonCode : null, label).toBe(
        "DESTRUCTIVE_HARD_FLOOR"
      );
    }
  });

  it("no rule, mode or switch can widen it", () => {
    expect(
      nonWidenableFloorFor("knowledgeKey.archive", EVERY_SWITCH)
    ).not.toBeNull();
  });

  it("CONTROL: the optimistic pod applies the update of a key", () => {
    const optimistic = WIDENERS[3]![1];
    expect(INTERNAL_CLASS_EVENT_KEYS).toContain("knowledgeKey.update");
    expect(
      decideAgentPolicy({
        ...optimistic,
        subjectType: "knowledgeKey",
        action: "update",
      }).verdict
    ).toBe("execute");
  });
});
