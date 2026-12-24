/**
 * The batch's automation caller hands the door the status the op asked for
 * only when a person approved the batch; a batch no person reviewed (a direct
 * capture, an import) writes drafts whatever its ops say.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const calls: Array<Record<string, unknown>> = [];
vi.mock("../routers/automations.js", () => ({
  materializeAutomationForPrincipal: async (args: Record<string, unknown>) => {
    calls.push(args);
    return "auto-1";
  },
}));

const { buildRuleLoopCallers } = await import("./rule-loop-callers.js");

function callerFor(personApproved: boolean) {
  return buildRuleLoopCallers({
    database: {} as never,
    userId: "person-1",
    workspaceId: "ws-1",
    auditSource: "test",
    skillAuthor: { agentUserId: null, personApproved },
  }).automationCaller;
}

const op = {
  name: "Weekly recap",
  triggerType: "manual" as const,
  flowDefinition: { nodes: [], edges: [] },
};

const statusOfLastCall = () =>
  (calls.at(-1)!.definition as { status?: string }).status;

beforeEach(() => {
  calls.length = 0;
});

describe("rule-loop automation caller", () => {
  it("a batch no person reviewed writes a draft, even when the op asks enabled", async () => {
    await callerFor(false).create({ ...op, enabled: true });
    expect(statusOfLastCall()).toBe("draft");
    expect(calls.at(-1)).toMatchObject({ personApproved: false });
  });

  it("a person's approval hands the asked status to the door, none when none was asked", async () => {
    await callerFor(true).create({ ...op, enabled: true });
    expect(statusOfLastCall()).toBe("active");
    await callerFor(true).create(op);
    expect(statusOfLastCall()).toBeUndefined();
    expect(calls.at(-1)).toMatchObject({ personApproved: true });
  });
});

describe("rule-loop automation caller — the door's whole body", () => {
  it("passes metadata (dataContract) and state through, never a server-owned key", async () => {
    const dataContract = { mode: "reacts", gets: [], stores: [], sends: [] };
    await callerFor(true).create({
      ...op,
      metadata: { dataContract, installedByPackage: "forged", note: "kept" },
      state: { cursor: 3 },
    });
    const definition = calls.at(-1)!.definition as Record<string, unknown>;
    expect(definition.metadata).toEqual({ dataContract, note: "kept" });
    expect(definition.state).toEqual({ cursor: 3 });
  });

  it("reads the op's own triggerConfig first, else the flow's", async () => {
    await callerFor(true).create({
      ...op,
      triggerType: "cron",
      triggerConfig: { expression: "0 7 * * *" },
      flowDefinition: {
        nodes: [],
        edges: [],
        triggerConfig: { expression: "0 9 * * *" },
      } as never,
    });
    expect(
      (calls.at(-1)!.definition as { triggerConfig: unknown }).triggerConfig
    ).toEqual({ expression: "0 7 * * *" });
    await callerFor(true).create({
      ...op,
      triggerType: "cron",
      flowDefinition: {
        nodes: [],
        edges: [],
        triggerConfig: { expression: "0 9 * * *" },
      } as never,
    });
    expect(
      (calls.at(-1)!.definition as { triggerConfig: unknown }).triggerConfig
    ).toEqual({ expression: "0 9 * * *" });
  });
});
