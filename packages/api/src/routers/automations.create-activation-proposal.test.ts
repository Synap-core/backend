/**
 * B2a: an agent's create is born `draft`; it files the existing
 * `automation/activate` proposal so a person is asked to switch it on.
 * B3c: the reply for an unbound declared webhook source names
 * `inbound_source.connect`.
 */
// No compiled start owns the automation under test: this file is not about the
// process-owns-starts guard (`automations.compiled-start-guard.pglite.test.ts`).
vi.mock("../services/playbooks/playbook-automation-links.js", async (orig) => ({
  ...(await orig<
    typeof import("../services/playbooks/playbook-automation-links.js")
  >()),
  readCompiledStartOwner: async () => null,
}));

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./hub-protocol/agent-belongs-to.js", () => ({
  agentBelongsTo: async () => true,
}));

const { mockGetDb, mockCheckPermission } = vi.hoisted(() => ({
  mockGetDb: vi.fn(),
  mockCheckPermission: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, getDb: mockGetDb };
});
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: mockCheckPermission,
}));

import { automationsRouter } from "./automations.js";
import { NO_USERS } from "../__tests__/no-users-db.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function insertChain(captured: { values?: Record<string, unknown> }) {
  const chain = {
    values: vi.fn((v: Record<string, unknown>) => {
      captured.values = v;
      return chain;
    }),
    onConflictDoNothing: vi.fn(() => chain),
    returning: vi.fn(async () => [{ id: "auto-created-1" }]),
  };
  return chain;
}

const DATA_CONTRACT = {
  version: 1 as const,
  mode: "react" as const,
  gets: [
    {
      id: "manual-input",
      label: "Manual request",
      origin: "manual" as const,
      event: "Operator starts the automation",
      nodeIds: ["n1"],
    },
  ],
  stores: [],
  reacts: [
    {
      id: "run-process",
      label: "Run the process",
      kind: "process" as const,
      nodeIds: ["n1"],
    },
  ],
};

const FLOW = {
  nodes: [
    {
      id: "n1",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { triggerType: "manual", label: "Manual", config: {} },
    },
  ],
  edges: [],
};

function base(status?: "draft" | "active") {
  return {
    agentUserId: AGENT,
    name: "Agent automation",
    triggerType: "manual" as const,
    triggerConfig: {},
    flowDefinition: FLOW,
    ...(status ? { status } : {}),
    metadata: { dataContract: DATA_CONTRACT },
  };
}

function caller() {
  return automationsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
  } as never);
}

describe("automation create: agent draft files the activate proposal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDb.mockResolvedValue({
      ...NO_USERS,
      insert: vi.fn(() => insertChain({})),
    });
  });

  it("files subjectType automation / action activate for the new draft", async () => {
    mockCheckPermission
      .mockResolvedValueOnce({ granted: true }) // create (auto-approved)
      .mockResolvedValueOnce({
        proposalId: "prop-1",
        proposalType: "automation/activate",
      });
    const result = await caller().create(base());
    expect(mockCheckPermission).toHaveBeenCalledTimes(2);
    expect(mockCheckPermission.mock.calls[1]![0]).toMatchObject({
      subjectType: "automation",
      action: "activate",
      agentUserId: AGENT,
      data: { automationId: "auto-created-1" },
    });
    expect(result).toMatchObject({
      status: "created",
      activationProposalId: "prop-1",
    });
    expect(result.message).toContain("activation proposed");
  });

  it("an explicit draft request files no activation card", async () => {
    mockCheckPermission.mockResolvedValue({ granted: true });
    const result = await caller().create(base("draft"));
    expect(mockCheckPermission).toHaveBeenCalledTimes(1);
    expect(result).not.toHaveProperty("activationProposalId");
  });

  it("a person's own create files no activation card", async () => {
    const { agentUserId: _a, ...person } = base("active");
    await caller().create(person);
    expect(mockCheckPermission).not.toHaveBeenCalled();
  });
});
