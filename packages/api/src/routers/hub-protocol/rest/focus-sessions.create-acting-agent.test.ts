/**
 * Hub `POST /focus-sessions` is governed as the SAME acting agent as PATCH
 * (`actingAgentUserId`): the IS (an `is_internal` key, which names no agent)
 * names the persona it runs in the body, and the create — with any `agentIds`
 * it carries — is that agent's, decided by the service's hand-off gate. Before,
 * the body's `agentUserId` was dropped and an IS start that handed agents was
 * the person's ungoverned add.
 *
 * No database: the service is mocked at its module seam and `agentBelongsTo`
 * at its own (the rule `actingAgentUserId` applies is the code under test).
 * What it does NOT cover: the service's gate itself (`gateAgentHandOff`, held
 * by `create-session` tests).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { HubHono, HubVariables } from "./_shared.js";

const USER_ID = "user-1";
const KEY_AGENT = "0a0a0a0a-1111-4bbb-8ccc-000000000001";
const PERSONA = "0b0b0b0b-1111-4bbb-8ccc-000000000002";
const FOREIGN = "0c0c0c0c-1111-4bbb-8ccc-000000000003";
const WORKER = "0d0d0d0d-1111-4bbb-8ccc-000000000004";

const h = vi.hoisted(() => ({
  created: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../services/focus-sessions/create-session.js", async () => ({
  createFocusSession: async (p: Record<string, unknown>) => {
    h.created.push(p);
    return { status: "created", session: { id: "s-1" } };
  },
}));
vi.mock("../agent-belongs-to.js", () => ({
  agentBelongsTo: async (_userId: string, agentUserId: string) =>
    agentUserId === PERSONA,
}));

const { registerFocusSessionsRoutes } = await import("./focus-sessions.js");

function app(as: "is" | "agent"): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("/*", async (c, next) => {
    c.set("userId", USER_ID);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    if (as === "is") c.set("keyType", "is_internal");
    else c.set("agentUserId", KEY_AGENT);
    await next();
  });
  registerFocusSessionsRoutes(a);
  return a;
}

const post = (as: "is" | "agent", extra: Record<string, unknown>) =>
  app(as).request("/focus-sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userId: USER_ID,
      projectId: "p-1",
      goal: "Review #12",
      agentIds: [WORKER],
      ...extra,
    }),
  });

beforeEach(() => {
  h.created = [];
});

describe("Hub POST /focus-sessions — the acting agent is PATCH's", () => {
  it("the IS names its persona: the create (and its agentIds) is that agent's", async () => {
    const res = await post("is", { agentUserId: PERSONA });
    expect(res.status).toBe(200);
    expect(h.created).toHaveLength(1);
    expect(h.created[0]?.agentUserId).toBe(PERSONA);
    expect(h.created[0]?.agentIds).toEqual([WORKER]);
    // The session-first flags stay keyed on the KEY's own agent.
    expect(h.created[0]?.requireCriteria).toBe(false);
  });

  it("an agent that is not the key's person's is refused 403, nothing created", async () => {
    const res = await post("is", { agentUserId: FOREIGN });
    expect(res.status).toBe(403);
    expect(h.created).toHaveLength(0);
  });

  it("an agent key's own identity wins over a body agent", async () => {
    const res = await post("agent", { agentUserId: PERSONA });
    expect(res.status).toBe(200);
    expect(h.created[0]?.agentUserId).toBe(KEY_AGENT);
  });

  it("the IS naming no agent stays the person's start (unchanged)", async () => {
    const res = await post("is", {});
    expect(res.status).toBe(200);
    expect(h.created[0]?.agentUserId).toBeUndefined();
  });
});
