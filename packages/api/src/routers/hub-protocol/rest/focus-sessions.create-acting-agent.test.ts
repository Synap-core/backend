/**
 * Hub `POST /focus-sessions` is governed as the SAME acting agent as PATCH
 * (`actingAgentUserId`): the IS (an `is_internal` key, which names no agent)
 * names the persona it runs in the body, and the create — with any `agentIds`
 * it carries — is that agent's, decided by the service's hand-off gate. Before,
 * the body's `agentUserId` was dropped and an IS start that handed agents was
 * the person's ungoverned add.
 *
 * The doors enter the REAL request scopes the auth middleware enters: an
 * agent key's acting agent (`runWithActingAgent`), a pod-signed IS turn's
 * agent (`runWithDelegatedTurnAgent`), and the stored IS key's own agent on
 * the legacy delegated-operator path (both set and entered). A pod-signed
 * turn may name only the agent the pod signed for it (`hubActingAgent`).
 *
 * No database: the service is mocked at its module seam and `agentBelongsTo`
 * at its own (the rule `hubActingAgent` applies is the code under test). The
 * service's gate run THROUGH this route, unmocked, is
 * `focus-sessions.create-hand-off.pglite.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { HubHono, HubVariables } from "./_shared.js";

const USER_ID = "user-1";
const KEY_AGENT = "0a0a0a0a-1111-4bbb-8ccc-000000000001";
const PERSONA = "0b0b0b0b-1111-4bbb-8ccc-000000000002";
const FOREIGN = "0c0c0c0c-1111-4bbb-8ccc-000000000003";
const WORKER = "0d0d0d0d-1111-4bbb-8ccc-000000000004";
/** Another agent of the person's, NOT the one the pod signed the turn for. */
const SIBLING = "0e0e0e0e-1111-4bbb-8ccc-000000000005";
/** The stored IS key's own agent user (legacy delegated-operator path). */
const IS_KEY_OWNER = "0f0f0f0f-1111-4bbb-8ccc-000000000006";

const h = vi.hoisted(() => ({
  created: [] as Array<Record<string, unknown>>,
  /** Extra fields the mocked service answers a `created` start with. */
  extra: {} as Record<string, unknown>,
}));

// A person's team role (interaction acts) is not under test here: nobody's
// role says anything. Pinned in role-interaction.pglite.test.ts.
vi.mock("../../../utils/role-interaction.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertRoleMayInteract: async () => undefined,
  assertRoleMayPostToChannel: async () => undefined,
  assertRoleMayAnswerSession: async () => undefined,
}));
vi.mock("../../../services/focus-sessions/create-session.js", async () => ({
  createFocusSession: async (p: Record<string, unknown>) => {
    h.created.push(p);
    return { status: "created", session: { id: "s-1" }, ...h.extra };
  },
}));
vi.mock("../agent-belongs-to.js", () => ({
  agentBelongsTo: async (_userId: string, agentUserId: string) =>
    agentUserId === PERSONA || agentUserId === SIBLING,
}));

const { registerFocusSessionsRoutes } = await import("./focus-sessions.js");
const { runWithActingAgent, runWithDelegatedTurnAgent } =
  await import("@synap/database");

type As = "is" | "agent" | "is-turn" | "is-legacy";

function app(as: As): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("/*", async (c, next) => {
    c.set("userId", USER_ID);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    if (as === "agent") {
      c.set("agentUserId", KEY_AGENT);
      return runWithActingAgent(KEY_AGENT, () => next());
    }
    c.set("keyType", "is_internal");
    if (as === "is-turn")
      return runWithDelegatedTurnAgent(
        { operatorUserId: USER_ID, agentUserId: PERSONA },
        () => next()
      );
    if (as === "is-legacy") {
      c.set("agentUserId", IS_KEY_OWNER);
      return runWithActingAgent(IS_KEY_OWNER, () => next());
    }
    await next();
  });
  registerFocusSessionsRoutes(a);
  return a;
}

const post = (as: As, extra: Record<string, unknown>) =>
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
  h.extra = {};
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

  it("a pod-signed IS turn names the agent it was signed for: the start is that agent's", async () => {
    const res = await post("is-turn", { agentUserId: PERSONA });
    expect(res.status).toBe(200);
    expect(h.created[0]?.agentUserId).toBe(PERSONA);
  });

  it("a pod-signed IS turn naming ANOTHER agent of the same person is refused 403, nothing created", async () => {
    const res = await post("is-turn", { agentUserId: SIBLING });
    expect(res.status).toBe(403);
    expect(h.created).toHaveLength(0);
  });

  it("the stored IS key (legacy): its own agent, entered as the acting agent, governs the start, never the person's ungoverned add", async () => {
    const res = await post("is-legacy", { agentUserId: PERSONA });
    expect(res.status).toBe(200);
    expect(h.created[0]?.agentUserId).toBe(IS_KEY_OWNER);
  });
});

describe("Hub POST /focus-sessions — the reply says each hand-off and the binding", () => {
  it("a proposed hand-off rides the reply with its proposal, a denied one with its reason; the binding line too", async () => {
    h.extra = {
      handOffs: [
        {
          status: "proposed",
          agentId: WORKER,
          proposalId: "p-77",
          reviewUrl: "https://pod.test/open/p-77",
        },
        { status: "denied", agentId: SIBLING, reason: "Not their work." },
      ],
      warnings: ["An ask on a slot that is not the person's was dropped."],
      binding: "Bound to Review a change: the subject is a pull request.",
    };
    const res = await post("is-turn", {
      agentUserId: PERSONA,
      agentIds: [WORKER, SIBLING],
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.id).toBe("s-1");
    expect(json.handOffs).toEqual(h.extra.handOffs);
    expect(json.warnings).toEqual(h.extra.warnings);
    expect(json.binding).toBe(h.extra.binding);
  });

  it("control: a start with no hand-off carries neither field", async () => {
    const res = await post("is", {});
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).not.toHaveProperty("handOffs");
    expect(json).not.toHaveProperty("warnings");
    expect(json).not.toHaveProperty("binding");
  });
});
