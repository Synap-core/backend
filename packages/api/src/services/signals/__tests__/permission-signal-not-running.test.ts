/**
 * The needs-you row of a session handed to an agent nobody runs
 * (`signalFromPermissionSession`, wait kind `agent_not_running`) names that
 * agent (`notRunningAgent`), so pod admin's card says why it can't start and
 * offers the fix (lane U2). Rules out the agent read by
 * `listSessionsNobodyRuns` dropped on the way to the row, and an agent
 * stamped on a terminal wait (the same signal kind, another row).
 */
import { describe, expect, it } from "vitest";
import { resolveCannotRunLine } from "@synap-core/types/vocabulary";
import { signalFromPermissionSession } from "../needs-you-union.js";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const row = {
  id: "5e551011-0000-4000-8000-000000000001",
  title: "Ship the journey",
  goal: null,
  since: new Date("2026-12-10T11:00:00.000Z"),
};

describe("signalFromPermissionSession — the agent nobody runs", () => {
  it("names the agent on an agent_not_running row", () => {
    const s = signalFromPermissionSession(
      {
        ...row,
        runnerState: null,
        notRunning: { agentUserId: "agent-1", agentName: "Claude" },
      },
      NOW
    );
    expect(s.waitKind).toBe("agent_not_running");
    expect(s.notRunningAgent).toEqual({
      agentUserId: "agent-1",
      name: "Claude",
    });
  });

  it("a HELD cannot-run reason (0557): the row's why is the vocabulary's line, and it carries the code and its door", () => {
    const s = signalFromPermissionSession(
      {
        ...row,
        runnerState: null,
        notRunning: {
          agentUserId: "agent-1",
          agentName: "Codex",
          cannotRun: "GITHUB_PUSH_NOT_GRANTED",
        },
      },
      NOW
    );
    expect(s.waitKind).toBe("agent_not_running");
    expect(s.why).toBe(
      resolveCannotRunLine({ code: "GITHUB_PUSH_NOT_GRANTED" })
    );
    expect(s.notRunningAgent).toEqual({
      agentUserId: "agent-1",
      name: "Codex",
      cannotRun: {
        code: "GITHUB_PUSH_NOT_GRANTED",
        door: "pod-admin:settings/review#github-push",
      },
    });
  });

  it("a transient code is never a reason: 'Agent not running', no door", () => {
    const s = signalFromPermissionSession(
      {
        ...row,
        runnerState: null,
        notRunning: {
          agentUserId: "agent-1",
          agentName: "Codex",
          cannotRun: "GITHUB_MINT_FAILED",
        },
      },
      NOW
    );
    expect(s.why).toBe("Agent not running");
    expect(s.notRunningAgent).toEqual({
      agentUserId: "agent-1",
      name: "Codex",
    });
  });

  it("a FINISHED run reads ready to review, never 'Agent not running', and offers no start (finding 78c71db2)", () => {
    const s = signalFromPermissionSession(
      {
        ...row,
        runnerState: null,
        finished: { agentUserId: "agent-1", agentName: "Hermes" },
      },
      NOW
    );
    expect(s.waitKind).toBe("try_it");
    expect(s.why).toBe("Ready to review");
    expect(s).not.toHaveProperty("notRunningAgent");
  });

  it("a terminal wait names no agent", () => {
    const s = signalFromPermissionSession(
      { ...row, runnerState: "needs_permission" },
      NOW
    );
    expect(s.waitKind).not.toBe("agent_not_running");
    expect(s).not.toHaveProperty("notRunningAgent");
  });
});
