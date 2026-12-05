/**
 * A person's automation an AI's change set off (the confused-deputy guard,
 * `checkAutomationWriteOrPropose` in `@synap/jobs`) is filed with its OWN
 * reason, `AGENT_SET_OFF_AUTOMATION`, at rung 2.1. It used to fall back to
 * `SCOPE_IDENTITY_CHANGE` ("Changes its kind") on a plain field patch, which
 * was false (finding 1ea9774b). Words only: the verdict is the force's.
 */
import { describe, expect, it } from "vitest";
import {
  ADMIN_ACTIONS,
  DENIED_BY_RULE,
  PROPOSE_REASON,
  decideAgentPolicy,
  type AgentPolicyInput,
} from "./index.js";
// Test-only SOURCE imports: the mark and the reach table live in
// `@synap-core/types`, which cannot import the engine.
import { governanceReasonMark } from "../../types/src/proposals/governance-policy-sentences.js";
import { ruleCanReachReason } from "../../types/src/trust-ladder/index.js";

const setOff: AgentPolicyInput = {
  subjectType: "entity",
  action: "update",
  forcePropose: true,
  setOffAutomation: true,
};

describe("AGENT_SET_OFF_AUTOMATION", () => {
  it("names the automation an AI set off, not a change of kind", () => {
    expect(decideAgentPolicy(setOff)).toEqual({
      verdict: "propose",
      reason: PROPOSE_REASON.AGENT_SET_OFF_AUTOMATION,
      reasonCode: "AGENT_SET_OFF_AUTOMATION",
    });
    expect(governanceReasonMark("AGENT_SET_OFF_AUTOMATION")).toEqual({
      code: "AGENT_SET_OFF_AUTOMATION",
      label: "Set off by an AI",
      sentence: PROPOSE_REASON.AGENT_SET_OFF_AUTOMATION,
    });
    expect(PROPOSE_REASON.AGENT_SET_OFF_AUTOMATION).toMatch(/automation/);
    expect(PROPOSE_REASON.AGENT_SET_OFF_AUTOMATION).not.toMatch(/kind/i);
  });

  it("is a floor: no `auto` rule reaches it, even one naming the write", () => {
    expect(
      decideAgentPolicy({
        ...setOff,
        governanceRuleVerdict: "auto",
        governanceRuleNamesWrite: true,
      })
    ).toMatchObject({
      verdict: "propose",
      reasonCode: "AGENT_SET_OFF_AUTOMATION",
    });
    expect(ruleCanReachReason("AGENT_SET_OFF_AUTOMATION")).toBe(false);
  });

  it("ranks where the force ranks: a deny rule and the admin floor still win", () => {
    expect(
      decideAgentPolicy({ ...setOff, governanceRuleVerdict: "deny" })
    ).toMatchObject({ verdict: "deny", reasonCode: DENIED_BY_RULE });
    const admin = ADMIN_ACTIONS.find((k) => k.includes("."))!;
    const dot = admin.lastIndexOf(".");
    expect(
      decideAgentPolicy({
        ...setOff,
        subjectType: admin.slice(0, dot),
        action: admin.slice(dot + 1),
      })
    ).toMatchObject({ verdict: "propose", reasonCode: "ADMIN" });
  });

  it("a real scope change and a filing keep their own reasons", () => {
    expect(
      decideAgentPolicy({ ...setOff, setOffAutomation: undefined })
    ).toMatchObject({ reasonCode: "SCOPE_IDENTITY_CHANGE" });
    expect(
      decideAgentPolicy({
        subjectType: "project",
        action: "file_entities",
        forcePropose: true,
        setOffAutomation: true,
      })
    ).toMatchObject({ reasonCode: "PROJECT_FILING" });
  });

  it("words only: without the force it changes no verdict", () => {
    const plain = { subjectType: "entity", action: "update" };
    expect(decideAgentPolicy({ ...plain, setOffAutomation: true })).toEqual(
      decideAgentPolicy(plain)
    );
  });
});
