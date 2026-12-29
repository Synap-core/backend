/**
 * An AI's automation that reaches OUTSIDE the pod asks ONCE (finding a959d0a3,
 * lab v1.2.11: an agent's manual automation sending a message landed as a
 * silent draft; no proposal, needs_you 0). Its create, its switch-on and its
 * edit of what runs are forced to one proposal in every pod mode, read with
 * the review's own reach reader (`automationReachesOutside` → `flowReach`).
 *
 * Driven through the real router with the gate captured (its verdict is the
 * engine's, pinned elsewhere): the assertion is what the door ASKS the gate.
 * Rows, each ruling out a wrong outcome:
 *  - create / activate / flow edit of a flow with a webhook: `forcePropose`,
 *    with the host named in the why (rules out the silent draft);
 *  - the same doors on a flow that stays inside: no force (rules out asking
 *    on every automation of an Optimistic pod);
 *  - a switch-on of a definition its owner approved, unchanged, and a rename:
 *    no force (its runs act on that approval, no second ask).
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

const h = vi.hoisted(() => ({
  gateCalls: [] as Array<Record<string, unknown>>,
  automation: {} as Record<string, unknown>,
  inserted: undefined as Record<string, unknown> | undefined,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const { NO_USERS } = await import("../__tests__/no-users-db.js");
  return {
    ...actual,
    getDb: async () => ({
      ...NO_USERS,
      // The status door runs in a transaction.
      transaction: async function (
        fn: (tx: unknown) => Promise<unknown>
      ): Promise<unknown> {
        return fn(this);
      },
      query: {
        ...(NO_USERS as { query?: Record<string, unknown> }).query,
        automations: { findFirst: async () => h.automation },
      },
      insert: () => {
        const chain = {
          values: (v: Record<string, unknown>) => {
            h.inserted = v;
            return chain;
          },
          onConflictDoNothing: () => chain,
          returning: async () => [{ id: "created-1" }],
        };
        return chain;
      },
      update: () => ({
        set: () => ({
          where: () => {
            const rows = Promise.resolve([{ id: "row" }]) as Promise<
              unknown[]
            > & { returning: () => Promise<unknown[]> };
            rows.returning = async () => [{ id: "row" }];
            return rows;
          },
        }),
      }),
    }),
  };
});

vi.mock("../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: async () => undefined,
}));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
// Proposed, so no door goes on to write: what is under test is the ask.
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
    h.gateCalls.push(opts);
    return { granted: false, proposalId: "proposal-1" };
  },
}));

import { automationDefinitionHash, runWithActingAgent } from "@synap/database";
import { automationsRouter } from "./automations.js";
import type { Context } from "../types/context.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const TRIGGER = {
  id: "n1",
  type: "trigger",
  position: { x: 0, y: 0 },
  data: { triggerType: "manual", label: "Manual", config: {} },
};
/** Sends run data to an outside address. */
const OUTWARD_FLOW = {
  nodes: [
    TRIGGER,
    {
      id: "n2",
      type: "output",
      position: { x: 0, y: 100 },
      data: {
        outputType: "webhook",
        config: { url: "https://notify.example/hook" },
      },
    },
  ],
  edges: [{ id: "e1", source: "n1", target: "n2" }],
};
/** Stays inside: no step reaches outside. */
const INSIDE_FLOW = { nodes: [TRIGGER], edges: [] };

const CONTRACT = {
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

function caller() {
  return automationsRouter.createCaller({
    authenticated: true,
    userId: PERSON,
  } as unknown as Context);
}

function row(flowDefinition: unknown, approved = false) {
  const def = {
    flowDefinition,
    triggerType: "manual",
    triggerConfig: {},
    workspaceId: null,
  };
  return {
    id: ID,
    name: "Tell the client",
    workspaceId: null,
    createdBy: PERSON,
    agentUserId: AGENT,
    status: "draft",
    triggerType: "manual",
    triggerConfig: {},
    flowDefinition,
    metadata: {},
    version: 1,
    approvedByUserId: approved ? PERSON : null,
    approvedDefinitionHash: approved ? automationDefinitionHash(def) : null,
  };
}

const create = (flowDefinition: unknown) =>
  runWithActingAgent(AGENT, () =>
    caller().create({
      agentUserId: AGENT,
      name: "Tell the client",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: flowDefinition as never,
      metadata: { dataContract: CONTRACT },
    })
  );

beforeEach(() => {
  h.gateCalls.length = 0;
  h.inserted = undefined;
});

describe("an agent's automation that reaches outside asks once", () => {
  it("create: the gate is told to propose, the host named in the why; nothing is written", async () => {
    const result = await create(OUTWARD_FLOW);
    expect(result).toMatchObject({ status: "proposed", id: null });
    const gate = h.gateCalls.find((c) => c.action === "create");
    expect(gate).toMatchObject({
      subjectType: "automation",
      agentUserId: AGENT,
      forcePropose: true,
    });
    expect(String(gate!.forcedForMemberReason)).toContain("notify.example");
    expect(h.inserted).toBeUndefined();
  });

  it("switch-on of an outward draft: forced", async () => {
    h.automation = row(OUTWARD_FLOW);
    await runWithActingAgent(AGENT, () => caller().activate({ id: ID }));
    expect(h.gateCalls[0]).toMatchObject({
      action: "activate",
      forcePropose: true,
    });
  });

  it("an edit that adds an outward step to an inside automation: forced", async () => {
    h.automation = { ...row(INSIDE_FLOW), status: "active" };
    await runWithActingAgent(AGENT, () =>
      caller().update({ id: ID, flowDefinition: OUTWARD_FLOW as never })
    );
    expect(h.gateCalls[0]).toMatchObject({
      action: "update",
      forcePropose: true,
    });
  });
});

describe("what stays inside, or was already approved, asks nothing more", () => {
  it("create of an inside flow: no force (the pod's mode decides)", async () => {
    await create(INSIDE_FLOW);
    const gate = h.gateCalls.find((c) => c.action === "create");
    expect(gate).toBeDefined();
    expect(gate!.forcePropose).toBeUndefined();
  });

  it("switch-on of an inside draft: no force", async () => {
    h.automation = row(INSIDE_FLOW);
    await runWithActingAgent(AGENT, () => caller().activate({ id: ID }));
    expect(h.gateCalls[0]!.action).toBe("activate");
    expect(h.gateCalls[0]!.forcePropose).toBeUndefined();
  });

  it("switch-on of an outward definition its owner approved, unchanged: no force", async () => {
    h.automation = { ...row(OUTWARD_FLOW, true), status: "paused" };
    await runWithActingAgent(AGENT, () => caller().activate({ id: ID }));
    expect(h.gateCalls[0]!.forcePropose).toBeUndefined();
  });

  it("a rename of an outward automation: no force (what runs is unchanged)", async () => {
    h.automation = { ...row(OUTWARD_FLOW), status: "active" };
    await runWithActingAgent(AGENT, () =>
      caller().update({ id: ID, name: "Renamed" })
    );
    expect(h.gateCalls[0]!.action).toBe("update");
    expect(h.gateCalls[0]!.forcePropose).toBeUndefined();
  });
});
