/**
 * Focused contract test for `automations.create`'s cron `nextRunAt` computation.
 *
 * The cron scheduler (packages/jobs/src/workers/automation-cron-scheduler.ts)
 * only selects automations WHERE status='active' AND nextRunAt <= now. So a cron
 * automation born `active` (a direct operator create, OR an agent-proposed create
 * materialized through the shared preparation path) MUST carry a non-null
 * `nextRunAt`, or it silently never fires. This test pins that:
 *   • create({status:'active', triggerType:'cron', triggerConfig:{expression}})
 *     inserts a NON-NULL nextRunAt (so the scheduler's WHERE would select it).
 *   • a non-cron active create leaves nextRunAt unset (only cron needs it).
 *
 * DB is mocked (no live Postgres in CI); assertions are on the values handed to
 * the INSERT, which is where nextRunAt is stamped.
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

const { mockGetDb } = vi.hoisted(() => ({ mockGetDb: vi.fn() }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, getDb: mockGetDb };
});

// The `create` mutation runs the read-only-guard middleware first, which calls
// isPodReadOnly() against the eager `db` singleton (real Postgres). No live PG in
// CI → stub it to "writable" so the test exercises create's own logic.
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import {
  automationsRouter,
  materializeAutomationForPrincipal,
} from "./automations.js";
import { NO_USERS } from "../__tests__/no-users-db.js";

/** insert(...).values(capturedValues).onConflictDoNothing().returning() → [{ id }] */
function insertChain(
  captured: { values?: Record<string, unknown> },
  rows: Array<{ id: string }> = [{ id: "auto-created-1" }]
) {
  const chain = {
    values: vi.fn((v: Record<string, unknown>) => {
      captured.values = v;
      return chain;
    }),
    onConflictDoNothing: vi.fn(() => chain),
    returning: vi.fn().mockResolvedValue(rows),
  };
  return chain;
}

function callerCtx() {
  return { authenticated: true, userId: "user-1" } as never;
}

const CRON_FLOW = {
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

describe("automations.create — cron nextRunAt", () => {
  beforeEach(() => vi.clearAllMocks());

  it("stamps a non-null nextRunAt on an active cron automation", async () => {
    const captured: { values?: Record<string, unknown> } = {};
    mockGetDb.mockResolvedValue({
      ...NO_USERS,
      insert: vi.fn(() => insertChain(captured)),
    });

    const caller = automationsRouter.createCaller(callerCtx());
    const result = await caller.create({
      name: "Daily client recap",
      triggerType: "cron",
      // Every day at 09:00 — the `activate` proc reads triggerConfig.expression.
      triggerConfig: { expression: "0 9 * * *" },
      flowDefinition: CRON_FLOW,
      status: "active",
    });

    expect(result.status).toBe("created");
    // The scheduler filters on a non-null nextRunAt — assert one was stamped.
    const nextRunAt = captured.values?.nextRunAt;
    expect(nextRunAt).toBeInstanceOf(Date);
    // And it is in the FUTURE, so `nextRunAt <= now` becomes true at fire time.
    expect((nextRunAt as Date).getTime()).toBeGreaterThan(Date.now());
  });

  it("an agent's cron automation a person approved is born active with its next slot", async () => {
    const captured: { values?: Record<string, unknown> } = {};
    const database = {
      ...NO_USERS,
      insert: vi.fn(() => insertChain(captured)),
    };
    await materializeAutomationForPrincipal({
      createdBy: "person-1",
      agentUserId: "agent-1",
      personApproved: true,
      database: database as never,
      definition: {
        name: "Approved daily recap",
        triggerType: "cron",
        triggerConfig: { expression: "0 9 * * *" },
        flowDefinition: CRON_FLOW,
        source: "user",
      },
    });
    expect(captured.values?.status).toBe("active");
    expect(captured.values?.nextRunAt).toBeInstanceOf(Date);
  });

  it("reads the expression in the trigger's own zone (ticket 592930c8)", async () => {
    // 06:50 Asia/Kolkata is 01:20 UTC; the zone used to be stored and never
    // read, so the rule fired at 06:50 on the worker's clock. (A zone no dev
    // box or CI runner sits in: the process clock cannot pass by luck.)
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-15T00:00:00Z"));
    try {
      const captured: { values?: Record<string, unknown> } = {};
      mockGetDb.mockResolvedValue({
        ...NO_USERS,
        insert: vi.fn(() => insertChain(captured)),
      });

      const caller = automationsRouter.createCaller(callerCtx());
      await caller.create({
        name: "Morning brief, Kolkata",
        triggerType: "cron",
        triggerConfig: { expression: "50 6 * * *", timezone: "Asia/Kolkata" },
        flowDefinition: CRON_FLOW,
        status: "active",
      });

      expect((captured.values?.nextRunAt as Date).toISOString()).toBe(
        "2026-01-15T01:20:00.000Z"
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a time zone the cron clock does not know, and writes nothing", async () => {
    const insert = vi.fn(() => insertChain({}));
    mockGetDb.mockResolvedValue({ ...NO_USERS, insert });

    const caller = automationsRouter.createCaller(callerCtx());
    await expect(
      caller.create({
        name: "Morning brief, nowhere",
        triggerType: "cron",
        triggerConfig: { expression: "50 6 * * *", timezone: "Mars/Olympus" },
        flowDefinition: CRON_FLOW,
        status: "active",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining('Unknown time zone "Mars/Olympus"'),
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it("leaves nextRunAt unset for a non-cron (event) active automation", async () => {
    const captured: { values?: Record<string, unknown> } = {};
    mockGetDb.mockResolvedValue({
      ...NO_USERS,
      insert: vi.fn(() => insertChain(captured)),
    });

    const caller = automationsRouter.createCaller(callerCtx());
    await caller.create({
      name: "On new person",
      triggerType: "event",
      triggerConfig: { eventPattern: "entity.create.completed" },
      flowDefinition: CRON_FLOW,
      status: "active",
    });

    expect(captured.values).toBeDefined();
    expect(captured.values?.nextRunAt).toBeUndefined();
  });

  it("leaves nextRunAt unset for a cron automation created as draft", async () => {
    const captured: { values?: Record<string, unknown> } = {};
    mockGetDb.mockResolvedValue({
      ...NO_USERS,
      insert: vi.fn(() => insertChain(captured)),
    });

    const caller = automationsRouter.createCaller(callerCtx());
    await caller.create({
      name: "Draft cron",
      triggerType: "cron",
      triggerConfig: { expression: "0 9 * * *" },
      flowDefinition: CRON_FLOW,
      status: "draft",
    });

    // Not active yet → not scheduled; `activate` will compute nextRunAt later.
    expect(captured.values?.nextRunAt).toBeUndefined();
  });

  it("converges a replayed proposal create on its pre-minted automation id", async () => {
    const captured: { values?: Record<string, unknown> } = {};
    const database = {
      ...NO_USERS,
      insert: vi.fn(() => insertChain(captured, [])),
    };
    const proposedAutomationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

    const result = await materializeAutomationForPrincipal({
      createdBy: "person-1",
      personApproved: true,
      database: database as never,
      agentUserId: "agent-1",
      stableId: proposedAutomationId,
      definition: {
        name: "Governed automation",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: CRON_FLOW,
        status: "draft",
        source: "ai",
        metadata: {
          dataContract: {
            version: 1,
            mode: "react",
            gets: [
              {
                id: "manual-input",
                label: "Manual request",
                origin: "manual",
                event: "Operator starts the automation",
                nodeIds: ["n1"],
              },
            ],
            stores: [],
            reacts: [
              {
                id: "run-process",
                label: "Run the process",
                kind: "process",
                nodeIds: ["n1"],
              },
            ],
          },
        },
      },
    });

    expect(captured.values?.id).toBe(proposedAutomationId);
    // The person the proposal was filed for owns it; the agent is its actor.
    expect(captured.values?.createdBy).toBe("person-1");
    expect(captured.values?.agentUserId).toBe("agent-1");
    expect(result).toBe(proposedAutomationId);
  });
});
