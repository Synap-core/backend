/**
 * Hub `PATCH /focus-sessions/:id` `removeAgentId`: ONE agent off the roster,
 * through the ONE removal path the MCP door calls too (`removeSessionAgent`:
 * a person and an agent removing ITSELF detach at once, an agent removing
 * ANOTHER agent asks `focus_session/remove_agent`), never the wholesale
 * `agentIds` replace, never the membrane. What that path decides is pinned in
 * `agent-hand-off.pglite.test.ts` (real database); here it is stubbed and
 * observed, the route is real: what it passes (the caller, the session, the
 * reasoning) and how it answers each outcome.
 *
 * And a PERSON's `addAgentId` of an agent that does not take the session's
 * work is refused in the hand-off's words (`sessionHandOffRefusal`, the
 * route's refusal the person's tRPC door asks too), 400.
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
  removed: (p: {
    agentUserId?: string | null;
    agentId: string;
  }): Record<string, unknown> =>
    p.agentUserId && p.agentUserId !== p.agentId
      ? {
          removal: {
            status: "proposed",
            agentId: p.agentId,
            proposalId: "55555555-5555-4555-8555-555555555555",
            proposalType: "remove_agent",
            summary: "Take Worker off",
          },
          agentIds: [
            "33333333-3333-4333-8333-333333333333",
            "44444444-4444-4444-8444-444444444444",
          ],
        }
      : {
          agentIds: [
            "33333333-3333-4333-8333-333333333333",
            "44444444-4444-4444-8444-444444444444",
          ].filter((a) => a !== p.agentId),
        },
  misfit: null as string | null,
  fitAsked: [] as Array<Record<string, unknown>>,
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
  removeSessionAgent: async (p: {
    agentUserId?: string | null;
    agentId: string;
  }) => {
    h.removals.push(p as Record<string, unknown>);
    return h.removed(p);
  },
  sessionHandOffRefusal: async (p: Record<string, unknown>) => {
    h.fitAsked.push(p);
    return h.misfit ? { reason: "wrong_work", line: h.misfit } : null;
  },
}));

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
    h.misfit = null;
    h.fitAsked = [];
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

  it("an agent removing ITSELF: the one removal path, the roster it answers; no membrane", async () => {
    const res = await patch({ removeAgentId: AGENT_ID }, AGENT_ID);
    expect(res.status).toBe(200);
    expect(h.removals).toEqual([
      expect.objectContaining({
        userId: USER_ID,
        agentUserId: AGENT_ID,
        agentId: AGENT_ID,
        session: expect.objectContaining({ id: SESSION_ID }),
      }),
    ]);
    expect(h.gated).toHaveLength(0);
    expect(((await res.json()) as { agentIds: string[] }).agentIds).toEqual([
      OTHER_AGENT,
    ]);
  });

  it("an agent removing ANOTHER agent: the same path, with the caller's reasoning; proposed is the answer", async () => {
    const res = await patch(
      { removeAgentId: OTHER_AGENT, reasoning: "It finished its part" },
      AGENT_ID
    );
    expect(h.removals).toEqual([
      expect.objectContaining({
        agentUserId: AGENT_ID,
        agentId: OTHER_AGENT,
        reasoning: "It finished its part",
        session: expect.objectContaining({ id: SESSION_ID }),
      }),
    ]);
    expect(h.gated).toHaveLength(0);
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: "55555555-5555-4555-8555-555555555555",
    });
  });

  it("a PERSON removes through the same path, as no agent", async () => {
    const res = await patch({ removeAgentId: OTHER_AGENT });
    expect(res.status).toBe(200);
    expect(h.removals).toEqual([
      expect.objectContaining({ userId: USER_ID, agentId: OTHER_AGENT }),
    ]);
    expect(h.removals[0]!.agentUserId ?? null).toBeNull();
  });
});

describe("Hub PATCH addAgentId — a PERSON's own add", () => {
  let findFirstSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    h.gated = [];
    h.misfit = null;
    h.fitAsked = [];
    findFirstSpy = vi
      .spyOn(db.query.focusSessions, "findFirst")
      .mockResolvedValue({
        id: SESSION_ID,
        userId: USER_ID,
        workspaceId: null,
        title: "Shell work",
        goal: "Ship the work shell",
        status: "active",
        agentIds: [],
        criteria: [],
        expectedOutputs: [],
      } as never);
  });
  afterEach(() => findFirstSpy.mockRestore());

  it("an agent that does not take the session's work is refused in the hand-off's words, nothing written", async () => {
    h.misfit =
      "Folder agent does not take code work: it takes playbook runs over pod data only. Hand it to an agent that takes it (synap_list_agents).";
    const res = await patch({ addAgentId: OTHER_AGENT });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: h.misfit });
    expect(h.fitAsked).toEqual([
      { ownerId: USER_ID, agentId: OTHER_AGENT, sessionId: SESSION_ID },
    ]);
    expect(h.gated).toHaveLength(0);
  });
});
