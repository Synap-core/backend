/**
 * D2 — an AGENT switching an automation on always proposes; a person does not.
 *
 * Before: `automations.activate` and `automations.update({status:"active"})`
 * only ran `assertWorkspaceWrite`, so an agent key (hub REST
 * `POST /automations/:id/activate`, `PATCH /automations/:id`, hub tRPC
 * `activateAutomation`/`updateAutomation`) undid the forced-draft create in one
 * call. The agent is read from the request's acting-agent scope — driven here
 * with the REAL `runWithActingAgent`, the same entry the key-auth doors use.
 *
 * Definition edits with no status transition are gated as `automation.update`
 * (`automations.change-governance.test.ts`).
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

const h = vi.hoisted(() => ({
  updates: [] as Array<Record<string, unknown>>,
  gateCalls: [] as Array<Record<string, unknown>>,
  gateResult: {
    granted: false,
    proposalId: "proposal-1",
    proposalType: "automation.activate",
  } as Record<string, unknown>,
  automation: {} as Record<string, unknown>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    // The automation is the agent's; the caller is the person it works for.
    personOfOwner: async (_db: unknown, ownerId: string) =>
      ownerId === "22222222-2222-4222-8222-222222222222" ? "user-1" : ownerId,
    // The owner rule asks the one helper (`ownedByPerson`), which reads the
    // person through its own module: the same reading, stubbed here too.
    ownedByPerson: async (_db: unknown, ownerId: string, personId?: string) =>
      !!personId &&
      (ownerId === personId ||
        (ownerId === "22222222-2222-4222-8222-222222222222"
          ? "user-1"
          : ownerId) === personId),
    getDb: async () => ({
      // The status door runs in a transaction.
      transaction: async function (
        fn: (tx: unknown) => Promise<unknown>
      ): Promise<unknown> {
        return fn(this);
      },
      query: { automations: { findFirst: async () => h.automation } },
      update: () => ({
        set: (v: Record<string, unknown>) => ({
          // Awaited directly, or with `.returning()` (the status door).
          where: () => {
            h.updates.push(v);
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

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
    h.gateCalls.push(opts);
    return h.gateResult;
  },
  proposedMessageFor: (_t: unknown, fallback: string) => fallback,
}));

import { runWithActingAgent } from "@synap/database";
import { automationsRouter } from "./automations.js";
import type { Context } from "../types/context.js";

const AGENT = "22222222-2222-4222-8222-222222222222";
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function caller() {
  return automationsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    workspaceId: "11111111-1111-4111-8111-111111111111",
  } as unknown as Context);
}

beforeEach(() => {
  h.updates.length = 0;
  h.gateCalls.length = 0;
  h.automation = {
    id: ID,
    name: "Daily recap",
    workspaceId: "11111111-1111-4111-8111-111111111111",
    createdBy: AGENT,
    status: "draft",
    triggerType: "manual",
    triggerConfig: {},
    flowDefinition: { nodes: [], edges: [] },
    metadata: {},
    version: 1,
  };
});

describe("automations.activate — acting agent", () => {
  it("proposes automation.activate and writes nothing", async () => {
    const result = await runWithActingAgent(AGENT, () =>
      caller().activate({ id: ID })
    );
    expect(result).toMatchObject({
      status: "proposed",
      proposalId: "proposal-1",
    });
    expect(h.gateCalls).toHaveLength(1);
    expect(h.gateCalls[0]).toMatchObject({
      agentUserId: AGENT,
      subjectType: "automation",
      action: "activate",
      data: { automationId: ID },
    });
    expect(h.updates).toEqual([]);
  });

  it("a person (no acting agent) activates directly, ungated", async () => {
    const result = await caller().activate({ id: ID });
    expect(result).toMatchObject({ status: "activated" });
    expect(h.gateCalls).toEqual([]);
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]).toMatchObject({ status: "active" });
  });
});

describe("automations.update — acting agent", () => {
  it("status draft → active proposes the whole update and writes nothing", async () => {
    const result = await runWithActingAgent(AGENT, () =>
      caller().update({ id: ID, name: "Renamed", status: "active" })
    );
    expect(result).toMatchObject({ status: "proposed" });
    expect(h.gateCalls[0]).toMatchObject({
      action: "activate",
      data: {
        automationId: ID,
        update: { id: ID, name: "Renamed", status: "active" },
      },
    });
    expect(h.updates).toEqual([]);
  });

  it("an edit with no status transition is gated as automation.update", async () => {
    const result = await runWithActingAgent(AGENT, () =>
      caller().update({ id: ID, name: "Renamed" })
    );
    expect(result).toMatchObject({ status: "proposed" });
    expect(h.gateCalls[0]).toMatchObject({ action: "update" });
    expect(h.updates).toEqual([]);
  });
});

describe("automations.update — validate first, then govern", () => {
  it("an activation whose definition is invalid is refused, nothing proposed", async () => {
    await expect(
      runWithActingAgent(AGENT, () =>
        caller().update({
          id: ID,
          status: "active",
          triggerType: "event",
          triggerConfig: { eventPattern: "entities.create.validated" },
        })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.gateCalls).toEqual([]);
    expect(h.updates).toEqual([]);
  });
});

describe("automations.update — expectedVersion", () => {
  it("a stale version is refused with the current one, nothing proposed or written", async () => {
    h.automation.version = 4;
    const err = await runWithActingAgent(AGENT, () =>
      caller().update({ id: ID, name: "Renamed", expectedVersion: 3 })
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "CONFLICT" });
    expect((err as { message: string }).message).toContain("version 4");
    expect((err as { cause: { currentVersion: number } }).cause).toMatchObject({
      currentVersion: 4,
    });
    expect(h.gateCalls).toEqual([]);
    expect(h.updates).toEqual([]);
  });

  it("the current version goes on to governance as before", async () => {
    h.automation.version = 4;
    const result = await runWithActingAgent(AGENT, () =>
      caller().update({ id: ID, name: "Renamed", expectedVersion: 4 })
    );
    expect(result).toMatchObject({ status: "proposed" });
  });
});
