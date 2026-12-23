import { describe, expect, it } from "vitest";
import { buildProposalSummary } from "./permission-check.js";

/**
 * An agent's HAND-OFF proposal names the session and the agent it goes to —
 * not "Assign agent Session …", which never said WHO gets the work. The
 * payload is the one `gateAgentHandOff` sends (`agentName` is display-only),
 * pinned end-to-end in `agent-hand-off.pglite.test.ts`.
 */
describe("buildProposalSummary — handing a session to an agent", () => {
  it("names the session and the agent", () => {
    expect(
      buildProposalSummary("focus_session", "assign_agent", {
        id: "s",
        goal: "Fix the worker",
        addAgentId: "a",
        agentName: "Claude Code devbox",
      })
    ).toBe('Hand session "Fix the worker" to Claude Code devbox');
  });

  it("an unnamed agent still reads as a hand-off", () => {
    expect(
      buildProposalSummary("focus_session", "assign_agent", {
        id: "s",
        goal: null,
        addAgentId: "a",
        agentName: null,
      })
    ).toBe("Hand a session to another agent");
  });

  it("its other half (`remove_agent`) names who is taken off", () => {
    expect(
      buildProposalSummary("focus_session", "remove_agent", {
        id: "s",
        goal: "Fix the worker",
        removeAgentId: "a",
        agentName: "Claude Code devbox",
      })
    ).toBe('Take Claude Code devbox off session "Fix the worker"');
  });

  it("a REASSIGN (one hand-off carrying the removal) names both agents, never reads as a removal", () => {
    expect(
      buildProposalSummary("focus_session", "assign_agent", {
        id: "s",
        goal: "Fix the worker",
        addAgentId: "a",
        agentName: "Codex",
        removeAgentId: "b",
        removedAgentName: "Claude Code devbox",
      })
    ).toBe(
      'Hand session "Fix the worker" to Codex in place of Claude Code devbox'
    );
    // CONTROL: a removal filed under the hand-off door before it had its own
    // (no `addAgentId`) still reads as a removal.
    expect(
      buildProposalSummary("focus_session", "assign_agent", {
        id: "s",
        goal: "Fix the worker",
        removeAgentId: "b",
        agentName: "Claude Code devbox",
      })
    ).toBe('Take Claude Code devbox off session "Fix the worker"');
  });

  it("a hand that names a role says it: the role travels with the hand-off", () => {
    expect(
      buildProposalSummary("focus_session", "assign_agent", {
        id: "s",
        goal: "Fix the worker",
        addAgentId: "a",
        agentName: "Claude Code devbox",
        handedRole: { slug: "reviewer", label: "Reviewer" },
      })
    ).toBe('Hand session "Fix the worker" to Claude Code devbox as Reviewer');
  });

  it("a proposed start that hands its agents a role says it too", () => {
    expect(
      buildProposalSummary("focus_session", "create", {
        goal: "Review the change",
        agentIds: ["a"],
        handedRole: { slug: "reviewer", label: "Reviewer" },
      })
    ).toBe('Start session "Review the change", its agents handed as Reviewer');
  });

  it("control: a start with no role reads as before", () => {
    expect(
      buildProposalSummary("focus_session", "create", {
        goal: "Review the change",
        agentIds: ["a"],
      })
    ).toBe('Start session "Review the change"');
  });
});
