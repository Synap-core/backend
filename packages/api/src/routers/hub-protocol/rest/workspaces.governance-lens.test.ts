/**
 * GET /workspaces/:workspaceId/governance reads the SAME lens as
 * `synap_governance`: the agent named in the query, else the calling agent
 * key, else every AI agent. Before, this door always read the every-agent
 * lens, so an agent asking here and through MCP got two answers.
 *
 * Drives the REAL route through `registerWorkspacesRoutes`; only the
 * membership read, the policy read and the dry run are replaced, and the
 * assertions are on what reached the policy read.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  policyCalls: [] as Array<[string, Record<string, unknown> | undefined]>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      query: {
        workspaceMembers: { findFirst: async () => ({ role: "member" }) },
      },
    },
    getDb: async () => ({}),
  };
});

vi.mock("@synap/storage", () => ({ storage: {} }));

vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dryRunAgentGovernanceDecision: async () => ({
    outcome: "auto",
    rung: "default-auto-approve",
    reason: "",
    winningRule: null,
  }),
}));

vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getEffectiveGovernance: async (
      workspaceId: string,
      opts?: Record<string, unknown>
    ) => {
      h.policyCalls.push([workspaceId, opts]);
      return { workspaceId, effective: {} };
    },
  };
});

const { registerWorkspacesRoutes } = await import("./workspaces.js");

const USER = "11111111-1111-4111-8111-111111111111";
const CALLER_AGENT = "22222222-2222-4222-8222-222222222222";
const NAMED_AGENT = "33333333-3333-4333-8333-333333333333";
const WS = "44444444-4444-4444-8444-444444444444";

function appAs(agentUserId?: string) {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    c.set("scopes" as never, ["hub-protocol.read"] as never);
    c.set("userId" as never, USER as never);
    if (agentUserId) c.set("agentUserId" as never, agentUserId as never);
    await next();
  });
  registerWorkspacesRoutes(app as never);
  return app;
}

async function get(app: OpenAPIHono, query = "") {
  const res = await app.request(`/workspaces/${WS}/governance${query}`);
  expect(res.status).toBe(200);
  return h.policyCalls.at(-1)!;
}

beforeEach(() => {
  h.policyCalls = [];
});

describe("GET /workspaces/:id/governance — the lens", () => {
  it("an agent key asking about itself reads its own lens", async () => {
    expect(await get(appAs(CALLER_AGENT))).toEqual([
      WS,
      { agentUserId: CALLER_AGENT, userId: USER },
    ]);
  });

  it("an agent named in the query wins over the caller", async () => {
    expect(
      await get(appAs(CALLER_AGENT), `?agentUserId=${NAMED_AGENT}`)
    ).toEqual([WS, { agentUserId: NAMED_AGENT, userId: USER }]);
  });

  it("a person's key with no agent reads every agent's lens", async () => {
    expect(await get(appAs())).toEqual([
      WS,
      { agentUserId: null, userId: USER },
    ]);
  });
});
