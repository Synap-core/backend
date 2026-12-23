/**
 * `agentUsers.setOrchestrator` — the person-only door (0534, founder
 * decisions of 15 Dec 2026): an AI never appoints the orchestrator. An agent
 * key and the intelligence service's internal key are refused BEFORE
 * anything is read or written; a key's grant bounds a person's key too; a
 * person's call reaches the one service (`setOrchestrator`) for themselves.
 *
 * NOT covered here: the service's own checks (owned, not paused, not a
 * computer or an app) — `services/agent-dispatch/__tests__/orchestrator.pglite.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";
import type { Context } from "../context.js";

const AGENT = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  calls: [] as unknown[],
  grantDenial: null as string | null,
}));

vi.mock("../services/agent-dispatch/orchestrator.js", () => ({
  setOrchestrator: async (p: unknown) => {
    h.calls.push(p);
    return { orchestratorAgentId: null, synapAi: true };
  },
}));
vi.mock("../utils/assert-key-may-write.js", () => ({
  assertKeyMayWrite: async () => {
    if (h.grantDenial)
      throw new TRPCError({ code: "FORBIDDEN", message: h.grantDenial });
  },
}));

// A mutation runs the read-only guard and the audit middleware, which read
// the database; this suite has none (as the sibling agent-users suites).
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: () => {} }));

import { agentUsersRouter } from "./agent-users.js";

const caller = (ctx: Record<string, unknown>) =>
  agentUsersRouter.createCaller({
    authenticated: true,
    ...ctx,
  } as unknown as Context);

beforeEach(() => {
  h.calls = [];
  h.grantDenial = null;
});

describe("agentUsers.setOrchestrator", () => {
  it("a person names one of their agents: the service is asked, for them", async () => {
    await caller({ userId: "u1" }).setOrchestrator({ agentUserId: AGENT });
    expect(h.calls).toEqual([{ callerId: "u1", agentUserId: AGENT }]);
  });

  it("a person clears it (null): back to Synap AI", async () => {
    expect(
      await caller({ userId: "u1" }).setOrchestrator({ agentUserId: null })
    ).toEqual({ orchestratorAgentId: null, synapAi: true });
    expect(h.calls).toEqual([{ callerId: "u1", agentUserId: null }]);
  });

  it("an agent key is refused, and nothing is asked of the service", async () => {
    await expect(
      caller({ userId: "u1", agentUserId: AGENT }).setOrchestrator({
        agentUserId: AGENT,
      })
    ).rejects.toThrow("never an agent's");
    expect(h.calls).toEqual([]);
  });

  it("the intelligence service's internal key is refused too", async () => {
    await expect(
      caller({ userId: "u1", keyType: "is_internal" }).setOrchestrator({
        agentUserId: null,
      })
    ).rejects.toThrow("never an agent's");
    expect(h.calls).toEqual([]);
  });

  it("a person's key whose grant does not allow it is refused", async () => {
    h.grantDenial = 'This key\'s grant does not allow "agent.update".';
    await expect(
      caller({ userId: "u1", apiKeyId: "k1" }).setOrchestrator({
        agentUserId: AGENT,
      })
    ).rejects.toThrow("agent.update");
    expect(h.calls).toEqual([]);
  });
});
