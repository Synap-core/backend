/**
 * An agent's ask that a cell reach websites ALWAYS waits for a person (founder,
 * 30 and 31 Dec 2026, decision 5085b77b): a website allowed can receive what
 * the cell reads. No rule, owned space, held draft or optimistic pod answers.
 *
 * NEGATIVE CONTROL, in the test itself: off the floor, the same rule applies it.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  HUMAN_GATE_EVENT_KEYS,
  INTERNAL_CLASS_EVENT_KEYS,
  decideAgentPolicy,
  nonWidenableFloorFor,
  type AgentPolicyInput,
} from "./index.js";

const KEY = "cell.allow_sites";
const WRITE = { subjectType: "cell", action: "allow_sites" };
const SWITCHES = {
  agentDefinesKinds: true,
  agentBuildsStructure: true,
  internal: true,
};
const NAMING_RULE: Partial<AgentPolicyInput> = {
  governanceRuleVerdict: "auto",
  governanceRuleNamesWrite: true,
  governanceRuleId: "rule-exact",
};

describe("the websites a cell reaches: always a person's yes", () => {
  const floor = HUMAN_GATE_EVENT_KEYS as string[];
  afterEach(() => {
    if (!floor.includes(KEY)) floor.push(KEY);
  });

  it.each<[string, Partial<AgentPolicyInput>]>([
    ["a rule naming the write", NAMING_RULE],
    ["the agent's own space", { isAgentOwnedWorkspace: true }],
    [
      "the optimistic pod, every switch on",
      { governanceRuleVerdict: "auto", floorsYield: SWITCHES },
    ],
    ["a held draft", { heldAsDraft: true, heldBeforeAnyEffect: true }],
  ])("%s does not answer for them", (_who, widener) => {
    expect(decideAgentPolicy({ ...widener, ...WRITE })).toMatchObject({
      verdict: "propose",
      reasonCode: "HUMAN_GATE",
    });
  });

  it("no rule can be made from it, and the optimistic pod's class leaves it out", () => {
    expect(nonWidenableFloorFor(KEY, SWITCHES)).toBe("HUMAN_GATE");
    expect(INTERNAL_CLASS_EVENT_KEYS).not.toContain(KEY);
  });

  it("off the floor, the same rule applies it", () => {
    floor.splice(floor.indexOf(KEY), 1);
    expect(decideAgentPolicy({ ...NAMING_RULE, ...WRITE }).verdict).toBe(
      "execute"
    );
  });
});
