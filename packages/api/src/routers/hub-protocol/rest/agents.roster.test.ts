/**
 * Hub Protocol REST — the person's roster and their orchestrator (0534):
 *
 *   GET /agents/roster        lean by default (what an orchestrator, the
 *                             intelligence service first, reads to choose who
 *                             takes work), `detail=full` for every field; read
 *                             for the PERSON the key acts for, hand-offs
 *                             previewed from the calling agent;
 *   PUT /agents/orchestrator  a PERSON's act: an agent key and the IS
 *                             internal key are refused before anything is read
 *                             or written; a key's grant bounds a person's key.
 *
 * The roster read itself is pinned on PGlite (`agents-for-handoff.pglite`);
 * the service's checks in `orchestrator.pglite.test.ts`.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const HUMAN = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
/** The persona the IS runs as: an agent of HUMAN's. */
const PERSONA = "33333333-3333-4333-8333-333333333333";
/** Someone else's agent. */
const FOREIGN = "44444444-4444-4444-8444-444444444444";
/** Another agent of HUMAN's, NOT the one the pod signed the IS turn for. */
const SIBLING = "55555555-5555-4555-8555-555555555555";
/** The stored IS key's own agent user (the legacy delegated-operator path). */
const IS_KEY_OWNER = "66666666-6666-4666-8666-666666666666";

const h = vi.hoisted(() => ({
  rosterCalls: [] as Array<{ userId: string; opts: unknown }>,
  setCalls: [] as unknown[],
  setFail: null as Error | null,
  grantDenial: null as string | null,
}));

const ROSTER = {
  agents: [
    {
      agentUserId: AGENT,
      name: "Claude Code",
      agentType: "claude-code",
      duty: { slug: "developer", label: "Developer", sentence: "Writes code." },
      roles: {
        default: {
          slug: "developer",
          label: "Developer",
          sentence: "Writes code.",
        },
        also: [{ slug: "reviewer", label: "Reviewer", sentence: "Reads." }],
      },
      orchestrator: true,
      computer: { agentUserId: "m1", name: "devbox", belongsTo: "agent" },
      lastSeenOn: null,
      reach: "pull",
      canTakeYourWork: true,
      whyNot: null,
      live: true,
      paused: false,
      lastSeenAt: null,
      servedAt: null,
      nobodyRuns: false,
      open: null,
      template: null,
      wake: { state: "awake", how: "runner", why: null },
      allowedWork: [],
      handOff: "direct",
      handOffReason: null,
    },
  ],
  computers: [
    { agentUserId: "m1", name: "devbox", belongsTo: "agent", agents: 1 },
  ],
  orchestrator: { agentUserId: AGENT, synapAi: false },
};

vi.mock(
  "../../../services/agent-dispatch/agents-for-handoff.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/agent-dispatch/agents-for-handoff.js")
    >()),
    readAgentsForHandoff: async (userId: string, opts: unknown) => {
      h.rosterCalls.push({ userId, opts });
      return ROSTER;
    },
  })
);
vi.mock("../agent-belongs-to.js", () => ({
  agentBelongsTo: async (userId: string, agentUserId: string) =>
    userId === HUMAN && (agentUserId === PERSONA || agentUserId === SIBLING),
}));
vi.mock("../../../services/agent-dispatch/orchestrator.js", () => ({
  setOrchestrator: async (p: unknown) => {
    h.setCalls.push(p);
    if (h.setFail) throw h.setFail;
    return { orchestratorAgentId: AGENT, synapAi: false };
  },
}));
vi.mock("../../../utils/grant-write-check.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/grant-write-check.js")
  >()),
  grantWriteDenial: async () => h.grantDenial,
}));

import { registerAgentsRoutes } from "./agents.js";
import type { HubHono, HubVariables } from "./_shared.js";
import {
  runWithActingAgent,
  runWithDelegatedTurnAgent,
} from "@synap/database";

/**
 * `"agent"` = an agent key (the acting-agent scope entered, as the key door
 * does); `"is"` = the IS internal key (no agentUserId); `"is-turn"` = a
 * pod-signed IS turn whose `act.sub` is PERSONA (`runWithDelegatedTurnAgent`,
 * as `authenticateIsDelegation` enters it); `"is-legacy"` = the stored IS key
 * with a delegated operator (its key owner set AND entered as the acting
 * agent, as the auth middleware does).
 */
function buildApp(
  as: "person" | "agent" | "is" | "is-turn" | "is-legacy" = "person"
): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", HUMAN);
    if (as === "agent") {
      c.set("agentUserId", AGENT);
      return runWithActingAgent(AGENT, () => next());
    }
    if (as !== "person") c.set("keyType", "is_internal");
    if (as === "is-turn")
      return runWithDelegatedTurnAgent(
        { operatorUserId: HUMAN, agentUserId: PERSONA },
        () => next()
      );
    if (as === "is-legacy") {
      c.set("agentUserId", IS_KEY_OWNER);
      return runWithActingAgent(IS_KEY_OWNER, () => next());
    }
    await next();
  });
  registerAgentsRoutes(app);
  return app;
}

const put = (body: unknown) => ({
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  h.rosterCalls = [];
  h.setCalls = [];
  h.setFail = null;
  h.grantDenial = null;
});

describe("GET /agents/roster", () => {
  it("lean by default: role slugs on each row, their words once, the orchestrator marked", async () => {
    const res = await buildApp("is").request("/agents/roster");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      agents: [
        {
          agentUserId: AGENT,
          name: "Claude Code",
          agentType: "claude-code",
          computer: "devbox",
          role: "developer",
          also: ["reviewer"],
          live: true,
          nobodyRuns: false,
          wake: "awake",
          canTakeYourWork: true,
          handOff: "direct",
          orchestrator: true,
        },
      ],
      computers: [{ agentUserId: "m1", name: "devbox", agents: 1 }],
      roles: [
        { slug: "developer", label: "Developer", sentence: "Writes code." },
        { slug: "reviewer", label: "Reviewer", sentence: "Reads." },
      ],
      orchestrator: { agentUserId: AGENT, synapAi: false },
    });
    // The PERSON's roster; the IS key names no calling agent.
    expect(h.rosterCalls).toEqual([
      { userId: HUMAN, opts: { callerAgentUserId: null } },
    ]);
  });

  it("detail=full is the whole roster; an agent key previews ITS hand-offs", async () => {
    const res = await buildApp("agent").request("/agents/roster?detail=full");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ROSTER);
    expect(h.rosterCalls).toEqual([
      { userId: HUMAN, opts: { callerAgentUserId: AGENT } },
    ]);
  });

  it("the IS names its persona: the rows preview THAT agent's hand-offs", async () => {
    const res = await buildApp("is").request(
      `/agents/roster?agentUserId=${PERSONA}`
    );
    expect(res.status).toBe(200);
    expect(h.rosterCalls).toEqual([
      { userId: HUMAN, opts: { callerAgentUserId: PERSONA } },
    ]);
  });

  it("an agent that is not the key's person's is refused 403, nothing read", async () => {
    const res = await buildApp("is").request(
      `/agents/roster?agentUserId=${FOREIGN}`
    );
    expect(res.status).toBe(403);
    expect(h.rosterCalls).toEqual([]);
  });

  it("an agent key's own identity wins over a named agent", async () => {
    const res = await buildApp("agent").request(
      `/agents/roster?agentUserId=${PERSONA}`
    );
    expect(res.status).toBe(200);
    expect(h.rosterCalls).toEqual([
      { userId: HUMAN, opts: { callerAgentUserId: AGENT } },
    ]);
  });

  it("a pod-signed IS turn names the agent it was signed for: its hand-offs are previewed", async () => {
    const res = await buildApp("is-turn").request(
      `/agents/roster?agentUserId=${PERSONA}`
    );
    expect(res.status).toBe(200);
    expect(h.rosterCalls).toEqual([
      { userId: HUMAN, opts: { callerAgentUserId: PERSONA } },
    ]);
  });

  it("a pod-signed IS turn naming ANOTHER agent of the same person is refused 403, nothing read", async () => {
    const res = await buildApp("is-turn").request(
      `/agents/roster?agentUserId=${SIBLING}`
    );
    expect(res.status).toBe(403);
    expect(h.rosterCalls).toEqual([]);
  });

  it("control: with no signed turn, that same agent of the person is accepted", async () => {
    const res = await buildApp("is").request(
      `/agents/roster?agentUserId=${SIBLING}`
    );
    expect(res.status).toBe(200);
    expect(h.rosterCalls).toEqual([
      { userId: HUMAN, opts: { callerAgentUserId: SIBLING } },
    ]);
  });

  it("the stored IS key (legacy): its own agent, entered as the acting agent, wins over a named one", async () => {
    const res = await buildApp("is-legacy").request(
      `/agents/roster?agentUserId=${PERSONA}`
    );
    expect(res.status).toBe(200);
    expect(h.rosterCalls).toEqual([
      { userId: HUMAN, opts: { callerAgentUserId: IS_KEY_OWNER } },
    ]);
  });

  it("an unknown detail is refused, never read as lean", async () => {
    const res = await buildApp().request("/agents/roster?detail=huge");
    expect(res.status).toBe(400);
    expect(h.rosterCalls).toEqual([]);
  });
});

describe("PUT /agents/orchestrator", () => {
  it("a person names one of their agents", async () => {
    const res = await buildApp().request(
      "/agents/orchestrator",
      put({ agentUserId: AGENT })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      orchestratorAgentId: AGENT,
      synapAi: false,
    });
    expect(h.setCalls).toEqual([{ callerId: HUMAN, agentUserId: AGENT }]);
  });

  it("a person clears it with null", async () => {
    const res = await buildApp().request(
      "/agents/orchestrator",
      put({ agentUserId: null })
    );
    expect(res.status).toBe(200);
    expect(h.setCalls).toEqual([{ callerId: HUMAN, agentUserId: null }]);
  });

  for (const as of ["agent", "is"] as const) {
    it(`an ${as === "agent" ? "agent key" : "IS internal key"} is refused, nothing asked of the service`, async () => {
      const res = await buildApp(as).request(
        "/agents/orchestrator",
        put({ agentUserId: AGENT })
      );
      expect(res.status).toBe(403);
      expect((await res.json()).error).toMatch(/never an agent's/);
      expect(h.setCalls).toEqual([]);
    });
  }

  it("a person's key whose grant does not allow it is refused", async () => {
    h.grantDenial = 'This key\'s grant does not allow "agent.update".';
    const res = await buildApp().request(
      "/agents/orchestrator",
      put({ agentUserId: AGENT })
    );
    expect(res.status).toBe(403);
    expect(h.setCalls).toEqual([]);
  });

  it("an agent that is not theirs: the service's refusal, with its status", async () => {
    h.setFail = new TRPCError({
      code: "FORBIDDEN",
      message: "Only one of your own agents can orchestrate your work.",
    });
    const res = await buildApp().request(
      "/agents/orchestrator",
      put({ agentUserId: AGENT })
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your own agents/);
  });

  it("a body that names no agent field is refused", async () => {
    const res = await buildApp().request("/agents/orchestrator", put({}));
    expect(res.status).toBe(400);
    expect(h.setCalls).toEqual([]);
  });
});
