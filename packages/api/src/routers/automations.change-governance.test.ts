/**
 * automations.update / delete / pause — governed like create.
 *
 * Before: the three doors ran `assertWorkspaceWrite` only, so an agent key
 * edited, paused or deleted an automation directly, and a narrow human key was
 * never bounded by its grant. Now every key is bounded by its grant
 * (`assertKeyMayWrite`), and an acting agent goes through
 * `checkPermissionOrPropose` (`automation.update` and `automation.delete`;
 * pause is de-escalation and applies at once, still bounded by the grant), whose proposal the `automation/update|delete`
 * executor replays. A rule edit's own rewrite (`governedByParentWrite`) is not
 * proposed twice.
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
  deletes: 0,
  gateCalls: [] as Array<Record<string, unknown>>,
  gateResult: {
    granted: false,
    proposalId: "proposal-1",
    proposalType: "automation.update",
  } as Record<string, unknown>,
  automation: {} as Record<string, unknown>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const { automations } = await import("@synap/database/schema");
  return {
    ...actual,
    getDb: async () => {
      const handle: Record<string, unknown> = {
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
        // Counts the automation's own delete; the `starter` sync's delete on
        // `playbook_automations` always runs and is not what this test counts.
        delete: (table: unknown) => ({
          where: async () => {
            if (table === automations) h.deletes++;
          },
        }),
      };
      // The delete and flow-update doors run their write and the `starter`
      // sync in one transaction (`syncPlaybookRunStarters`).
      handle.transaction = async (fn: (tx: unknown) => Promise<unknown>) =>
        fn(handle);
      return handle;
    },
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

import {
  runWithActingAgent,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import { automationsRouter } from "./automations.js";
import type { Context } from "../types/context.js";

const AGENT = "22222222-2222-4222-8222-222222222222";
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS = "11111111-1111-4111-8111-111111111111";

function caller(extra: Record<string, unknown> = {}) {
  return automationsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    workspaceId: WS,
    ...extra,
  } as unknown as Context);
}

const grantOf = (permissions: string[]) =>
  ({ scopes: [{ permissions }] }) as unknown as KeyGrant;

beforeEach(() => {
  h.updates.length = 0;
  h.deletes = 0;
  h.gateCalls.length = 0;
  h.automation = {
    id: ID,
    name: "Daily recap",
    workspaceId: WS,
    createdBy: "user-1",
    status: "active",
    triggerType: "manual",
    triggerConfig: {},
    flowDefinition: { nodes: [], edges: [] },
    metadata: {},
    version: 1,
  };
});

describe("an acting agent proposes instead of writing", () => {
  it("update → automation.update proposal carrying the edit", async () => {
    const result = await runWithActingAgent(AGENT, () =>
      caller().update({ id: ID, name: "Renamed" })
    );
    expect(result).toMatchObject({
      status: "proposed",
      proposalId: "proposal-1",
    });
    expect(h.gateCalls[0]).toMatchObject({
      agentUserId: AGENT,
      workspaceId: WS,
      subjectType: "automation",
      action: "update",
      data: { automationId: ID, update: { id: ID, name: "Renamed" } },
    });
    expect(h.updates).toEqual([]);
  });

  it("pause is de-escalation: it applies at once, never waits for review", async () => {
    const result = await runWithActingAgent(AGENT, () =>
      caller().pause({ id: ID })
    );
    expect(result).toMatchObject({ status: "paused" });
    expect(h.gateCalls).toEqual([]);
    expect(h.updates).toHaveLength(1);
  });

  it("delete → automation.delete proposal, nothing deleted", async () => {
    const result = await runWithActingAgent(AGENT, () =>
      caller().delete({ id: ID })
    );
    expect(result).toMatchObject({ status: "proposed" });
    expect(h.gateCalls[0]).toMatchObject({
      action: "delete",
      data: { automationId: ID },
    });
    expect(h.deletes).toBe(0);
  });

  it("a denial from the gate is a FORBIDDEN, nothing written", async () => {
    h.gateResult = { denied: true, reason: "no" };
    await expect(
      runWithActingAgent(AGENT, () => caller().delete({ id: ID }))
    ).rejects.toThrow("no");
    expect(h.deletes).toBe(0);
  });

  it("a rule edit's own rewrite is not proposed twice", async () => {
    const result = await runWithActingAgent(AGENT, () =>
      caller({ governedByParentWrite: "rule.update" }).update({
        id: ID,
        name: "Renamed",
      })
    );
    expect(result).toMatchObject({ status: "updated" });
    expect(h.gateCalls).toEqual([]);
  });
});

describe("a person writes directly", () => {
  it("update, pause and delete run ungated", async () => {
    await caller().update({ id: ID, name: "Renamed" });
    await caller().pause({ id: ID });
    await caller().delete({ id: ID });
    expect(h.gateCalls).toEqual([]);
    expect(h.updates).toHaveLength(2);
    expect(h.deletes).toBe(1);
  });
});

describe("an archived automation", () => {
  it("is not revived through update: activate is the way back", async () => {
    h.automation.status = "archived";
    await expect(caller().update({ id: ID, status: "active" })).rejects.toThrow(
      /archived/
    );
    expect(h.updates).toEqual([]);
  });
});

describe("a key that is not an agent is bounded by its grant", () => {
  it("refuses update / pause / delete / activate the grant does not name", async () => {
    const g = grantOf(["automation.read", "automation.create"]);
    // D1 (S7, 2026-10-20): editing or arming a flow is owner authority — a
    // person's scoped key is refused before its grant is even read.
    await expect(
      runWithGrant(g, () => caller().update({ id: ID, name: "x" }))
    ).rejects.toThrow(/acts on everything you own/);
    await expect(
      runWithGrant(g, () => caller().pause({ id: ID }))
    ).rejects.toThrow(/automation\.update/);
    await expect(
      runWithGrant(g, () => caller().delete({ id: ID }))
    ).rejects.toThrow(/automation\.delete/);
    h.automation.status = "draft";
    await expect(
      runWithGrant(g, () => caller().activate({ id: ID }))
    ).rejects.toThrow(/acts on everything you own/);
    expect(h.updates).toEqual([]);
    expect(h.deletes).toBe(0);
  });

  it("writes when the grant names the verb", async () => {
    const g = grantOf(["automation.update", "automation.delete"]);
    await runWithGrant(g, () => caller().pause({ id: ID }));
    await runWithGrant(g, () => caller().delete({ id: ID }));
    expect(h.updates).toHaveLength(1);
    expect(h.deletes).toBe(1);
  });
});

describe("an agent's edit says why (synap_update_automation, Hub PATCH)", () => {
  it("the reason reaches the gate and stays out of the replayed change", async () => {
    h.gateResult = {
      granted: false,
      proposalId: "proposal-2",
      proposalType: "automation.update",
    };
    const result = await runWithActingAgent(AGENT, () =>
      caller().update({
        id: ID,
        name: "Renamed",
        reasoning: "The founder asked for a shorter name.",
      })
    );
    expect(result).toMatchObject({
      status: "proposed",
      proposalId: "proposal-2",
    });
    expect(h.gateCalls[0]).toMatchObject({
      action: "update",
      reasoning: "The founder asked for a shorter name.",
    });
    const replayed = (
      h.gateCalls[0]!.data as { update: Record<string, unknown> }
    ).update;
    expect(replayed).toEqual({ id: ID, name: "Renamed" });
  });
});
