/**
 * Hub `PATCH /focus-sessions/:id` `removeAgentId`: ONE agent off the roster,
 * through the ONE detach door (`detachSessionAgent`), never the wholesale
 * `agentIds` replace. An agent removing ITSELF (a worker refusing the
 * session) and a person apply at once and never reach the membrane; an agent
 * removing ANOTHER agent takes the hand-off's governance (`gateAgentRemoval`)
 * and, proposed, leaves the roster alone. The MCP door's half is pinned in
 * `agent-hand-off.pglite.test.ts` (real database); here the doors are
 * stubbed and observed, the route is real.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@synap/database";
import type { HubHono, HubVariables } from "./_shared.js";

const USER_ID = "user-1";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_AGENT = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  gated: [] as Array<Record<string, unknown>>,
  removals: [] as Array<Record<string, unknown>>,
  detached: [] as Array<Record<string, unknown>>,
  removal: (_p: Record<string, unknown>): Record<string, unknown> => ({
    status: "proposed",
    agentId: "44444444-4444-4444-8444-444444444444",
    proposalId: "55555555-5555-4555-8555-555555555555",
    proposalType: "assign_agent",
    summary: "Take Worker off",
  }),
}));

vi.mock("../../../utils/permission-check.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  checkPermissionOrPropose: async (p: Record<string, unknown>) => {
    h.gated.push(p);
    return { denied: true, reason: "stop here" };
  },
}));
vi.mock("../../../services/focus-sessions/agent-hand-off.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  gateAgentRemoval: async (p: Record<string, unknown>) => {
    h.removals.push(p);
    return h.removal(p);
  },
}));
vi.mock(
  "../../../services/focus-sessions/attach-session-agent.js",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    detachSessionAgent: async (p: { agentId: string }) => {
      h.detached.push(p);
      return {
        status: "detached",
        agentIds: [AGENT_ID, OTHER_AGENT].filter((a) => a !== p.agentId),
        removed: true,
      };
    },
  })
);

const { registerFocusSessionsRoutes } = await import("./focus-sessions.js");

function app(keyAgent?: string): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("/*", async (c, next) => {
    c.set("userId", USER_ID);
    if (keyAgent) c.set("agentUserId", keyAgent);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerFocusSessionsRoutes(a);
  return a;
}

const patch = (body: unknown, keyAgent?: string) =>
  app(keyAgent).request(`/focus-sessions/${SESSION_ID}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("Hub PATCH removeAgentId — one agent off the roster", () => {
  let findFirstSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    h.gated = [];
    h.removals = [];
    h.detached = [];
    findFirstSpy = vi
      .spyOn(db.query.focusSessions, "findFirst")
      .mockResolvedValue({
        id: SESSION_ID,
        userId: USER_ID,
        workspaceId: null,
        title: "Shell work",
        goal: "Ship the work shell",
        status: "active",
        agentIds: [AGENT_ID, OTHER_AGENT],
        criteria: [],
        expectedOutputs: [],
      } as never);
  });
  afterEach(() => findFirstSpy.mockRestore());

  it("an agent removing ITSELF is detached at once; no gate, no membrane", async () => {
    const res = await patch({ removeAgentId: AGENT_ID }, AGENT_ID);
    expect(res.status).toBe(200);
    expect(h.detached).toEqual([
      { sessionId: SESSION_ID, agentId: AGENT_ID, userId: USER_ID },
    ]);
    expect(h.removals).toHaveLength(0);
    expect(h.gated).toHaveLength(0);
    expect(((await res.json()) as { agentIds: string[] }).agentIds).toEqual([
      OTHER_AGENT,
    ]);
  });

  it("an agent removing ANOTHER agent asks the hand-off's gate; proposed, nothing is detached", async () => {
    const res = await patch({ removeAgentId: OTHER_AGENT }, AGENT_ID);
    expect(h.removals).toEqual([
      expect.objectContaining({
        agentUserId: AGENT_ID,
        sessionId: SESSION_ID,
        agentId: OTHER_AGENT,
      }),
    ]);
    expect(h.detached).toHaveLength(0);
    expect(h.gated).toHaveLength(0);
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: "55555555-5555-4555-8555-555555555555",
    });
  });

  it("a PERSON removes directly, through the detach door", async () => {
    const res = await patch({ removeAgentId: OTHER_AGENT });
    expect(res.status).toBe(200);
    expect(h.removals).toHaveLength(0);
    expect(h.detached).toEqual([
      { sessionId: SESSION_ID, agentId: OTHER_AGENT, userId: USER_ID },
    ]);
  });
});
