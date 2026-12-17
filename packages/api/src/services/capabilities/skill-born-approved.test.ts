/**
 * The born-approved rule's rule 4 (the optimistic pod, founder 17 Dec 2026):
 * an agent's PROSE skill no person reviewed is born on only when the pod's
 * `@internal` row is on. Rows chosen where the rules disagree: the same prose
 * skill off on a careful pod and on on an optimistic one; a skill that runs
 * code or calls a provider off in both, since only prose rides rule 4.
 */
import { describe, expect, it } from "vitest";
import { skillBornApproved } from "./skill-born-approved.js";

const agentProse = {
  kind: "instruction",
  code: null,
  providerSpec: null,
  agentUserId: "agent-1",
  executionMode: null,
  metadata: {},
  requiredTools: [],
} as const;

describe("skillBornApproved, rule 4 (the optimistic pod)", () => {
  it("an agent's prose skill is born off on a careful pod", () => {
    expect(skillBornApproved({ ...agentProse })).toBe(false);
    expect(
      skillBornApproved({ ...agentProse, podInternalDefaultOn: false })
    ).toBe(false);
  });

  it("the same prose skill is born on on an optimistic pod", () => {
    expect(
      skillBornApproved({ ...agentProse, podInternalDefaultOn: true })
    ).toBe(true);
  });

  it("an agent's skill that runs or calls out is not prose: off on an optimistic pod too", () => {
    expect(
      skillBornApproved({
        ...agentProse,
        kind: "instruction",
        providerSpec: { method: "GET", url: "https://example.com" },
        podInternalDefaultOn: true,
      })
    ).toBe(false);
    expect(
      skillBornApproved({
        ...agentProse,
        kind: "code",
        executionMode: "box",
        code: "console.log(1)",
        podInternalDefaultOn: true,
      })
    ).toBe(false);
  });
});
