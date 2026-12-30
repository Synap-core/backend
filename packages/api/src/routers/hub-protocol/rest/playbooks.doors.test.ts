/**
 * Hub REST playbook doors (`POST /playbooks`, `POST /playbooks/:id/run`) reach
 * the SAME shared door and the SAME governed procedures as MCP.
 *
 * Drives the REAL REST routes → real `playbook-doors.ts` → real
 * `playbooksRouter.create` / `.run` (workspace floor, D3 preflight, gate call).
 * Replaced: the DB, the governance gate (records what reached it), the access
 * layer's single-row load, the unenabled-skill lookup and the enable-proposal
 * filer — the assertions are on what reached them and what came back.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const WS = "33333333-3333-4333-8333-333333333333";
const PB = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  gateCalls: [] as Array<Record<string, unknown>>,
  enableCalls: [] as Array<Record<string, unknown>>,
  unenabled: [] as Array<{ id: string; name: string }>,
  handOffs: [] as Array<Record<string, unknown>>,
}));

// A person's team role (interaction acts) is not under test here: nobody's
// role says anything. Pinned in role-interaction.pglite.test.ts.
vi.mock("../../../utils/role-interaction.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertRoleMayInteract: async () => undefined,
  assertRoleMayPostToChannel: async () => undefined,
  assertRoleMayAnswerSession: async () => undefined,
}));
// A person's team role (write acts) is not under test here either: the check
// is pinned in team-role-writes.real-gate.pglite.test.ts.
vi.mock("../../../utils/team-role-write-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertTeamRoleMayWrite: async () => undefined,
  teamRoleWriteDenial: async () => null,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const chain = {
    from: vi.fn(() => chain),
    where: vi.fn(() => chain),
    orderBy: vi.fn(() => chain),
    limit: vi.fn(async () => []),
    // Drizzle's query builder is THENABLE — awaiting it WITHOUT `.limit()`
    // executes the query. `playbooks.create`'s near-duplicate overlap scan
    // does exactly that, so without this the builder object itself reached
    // `rankByTerms` ("candidates.map is not a function") and every agent
    // create came back 500. Resolves EMPTY: no playbook pre-exists in these
    // fixtures, so the scan must find no overlap and the create must proceed
    // to the gate — which is precisely what this file asserts.
    then: (resolve: (v: unknown) => unknown) => resolve([]),
  };
  const fakeDb = {
    select: vi.fn(() => chain),
    query: {
      workspaceMembers: { findFirst: vi.fn(async () => ({ role: "editor" })) },
      workspaces: { findFirst: vi.fn(async () => ({ archivedAt: null })) },
      entities: { findFirst: vi.fn(async () => null) },
      focusSessions: { findFirst: vi.fn(async () => null) },
      // `playbooks.update` loads the row by id before gating (PATCH below).
      playbooks: {
        findFirst: vi.fn(async () => ({
          id: "44444444-4444-4444-8444-444444444444",
          workspaceId: "33333333-3333-4333-8333-333333333333",
        })),
      },
    },
    insert: vi.fn(() => {
      throw new Error("an agent write must not insert a row");
    }),
  };
  return {
    ...actual,
    db: fakeDb,
    getDb: vi.fn(async () => fakeDb),
    // The person the agent works for may create here (an editor, as the seat
    // above says); the role check itself: team-roles tests.
    teamRoleAllows: async () => ({ allowed: true }),
  };
});

vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../../../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    previewPermissionDecision: vi.fn(async () => ({ decision: "propose" })),
    checkPermissionOrPropose: vi.fn(async (opts: Record<string, unknown>) => {
      h.gateCalls.push(opts);
      return { proposalId: "prop-pb", proposalType: "playbook.create" };
    }),
  };
});

vi.mock("../../../access/index.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    scopedDb: vi.fn(() => ({
      findFirst: vi.fn(async () => ({
        id: PB,
        name: "Research a Question",
        workspaceId: WS,
      })),
    })),
  };
});

vi.mock("../../../services/playbooks/playbook-skill-preflight.js", () => ({
  findUnenabledPlaybookSkills: vi.fn(async () => h.unenabled),
}));

vi.mock(
  "../../../services/capabilities/propose-capability-enable.js",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      proposeCapabilityEnable: vi.fn(async (input: Record<string, unknown>) => {
        h.enableCalls.push(input);
        return [
          {
            status: "proposed",
            proposalId: "enable-1",
            reviewUrl: "/open/enable-1",
            title: "Enable Research methods",
            skills: h.unenabled,
            originalActionRan: false,
            message: "Nothing ran.",
          },
        ];
      }),
    };
  }
);

vi.mock(
  "../../../services/playbooks/resolve-playbook-name.js",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      resolvePlaybookByIdVisible: vi.fn(async () => ({
        id: PB,
        workspaceId: WS,
      })),
    };
  }
);

// The run-choice resolver (a users + route read) records what reached it; its
// own refusals are pinned on PGlite (`playbooks.run-hand-off.pglite.test.ts`,
// `playbooks.run-choice.pglite.test.ts`).
vi.mock(
  "../../../services/playbooks/run-playbook.js",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      // The run-choice rule (slice 5a) is what the door asks now; it reads
      // the hand-off for a named agent.
      resolveRunChoice: vi.fn(async (input: Record<string, unknown>) => {
        const { userId, agentUserId, handToAgentId } = input;
        h.handOffs.push({ userId, agentUserId, handToAgentId });
        return {
          handOff: { agentUserId: handToAgentId, reach: "pull" },
          runOn: { via: "named" },
        };
      }),
    };
  }
);

vi.mock("./_shared.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // The act-as grant lookup is a DB read; identity is not what this tests.
    resolveActorId: vi.fn(
      async (agentUserId: string | undefined, userId: string) => ({
        actorId: agentUserId ?? userId,
      })
    ),
  };
});

const { registerPlaybooksRoutes } = await import("./playbooks.js");
// MCP runs a playbook with `synap_start_session` `launch: true` (its old
// name `synap_run_playbook` maps onto it, `define-tool.ts`).
const { sessionHandlers } = await import("../../mcp/handlers/session.js");

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";

function appAs(agentUserId?: string) {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    c.set(
      "scopes" as never,
      ["hub-protocol.read", "hub-protocol.write"] as never
    );
    c.set("userId" as never, USER as never);
    if (agentUserId) c.set("agentUserId" as never, agentUserId as never);
    await next();
  });
  registerPlaybooksRoutes(app as never);
  return app;
}

async function post(app: OpenAPIHono, path: string, body: unknown) {
  const res = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

beforeEach(() => {
  h.gateCalls.length = 0;
  h.enableCalls.length = 0;
  h.handOffs.length = 0;
  h.unenabled = [];
});

describe("POST /playbooks — governed create through the shared door", () => {
  it("an agent key gets 202 `proposed` with a review link; the gate saw the agent", async () => {
    const { status, body } = await post(appAs(AGENT), "/playbooks", {
      workspaceId: WS,
      name: "Weekly review",
      goalTemplate: "Review the week", // undeclared {{x}} is refused (1c6193456)
    });
    expect(status).toBe(202);
    expect(body).toMatchObject({
      status: "proposed",
      proposalId: "prop-pb",
      playbook: null,
    });
    expect(String(body.reviewUrl)).toContain("prop-pb");
    expect(h.gateCalls).toHaveLength(1);
    expect(h.gateCalls[0]).toMatchObject({
      agentUserId: AGENT,
      workspaceId: WS,
      subjectType: "playbook",
      action: "create",
    });
  });

  it("a missing workspace is a 400, never a membership guess", async () => {
    const { status } = await post(appAs(AGENT), "/playbooks", {
      name: "Weekly review",
      goalTemplate: "Review",
    });
    expect(status).toBe(400);
    expect(h.gateCalls).toEqual([]);
  });
});

describe("POST /playbooks/:id/run — the D3 preflight reaches Hub REST", () => {
  it("an agent run of a playbook using unenabled skills returns `blocked` + enableProposals; nothing ran", async () => {
    h.unenabled = [{ id: "skill-1", name: "exa_search" }];
    const { status, body } = await post(
      appAs(AGENT),
      `/playbooks/${PB}/run`,
      {}
    );
    expect(status).toBe(200);
    expect(body).toMatchObject({
      status: "blocked",
      run: null,
      unenabledSkills: [{ name: "exa_search" }],
      enableProposals: [{ status: "proposed", proposalId: "enable-1" }],
    });
    expect(h.enableCalls[0]).toMatchObject({
      agentUserId: AGENT,
      workspaceId: WS,
    });
    // Blocked BEFORE the run gate — no run proposal that could only fail.
    expect(h.gateCalls).toEqual([]);
  });

  it("a human run of the same playbook is a 412 naming the skills (no proposal filed)", async () => {
    h.unenabled = [{ id: "skill-1", name: "exa_search" }];
    const { status, body } = await post(appAs(), `/playbooks/${PB}/run`, {});
    expect(status).toBe(412);
    expect(String(body.error)).toContain("exa_search");
    expect(h.enableCalls).toEqual([]);
  });

  it("an agent run with everything enabled gets 202 `proposed` from the run gate", async () => {
    const { status, body } = await post(
      appAs(AGENT),
      `/playbooks/${PB}/run`,
      {}
    );
    expect(status).toBe(202);
    expect(body).toMatchObject({ status: "proposed", proposalId: "prop-pb" });
    expect(h.gateCalls[0]).toMatchObject({
      agentUserId: AGENT,
      subjectType: "playbook",
      action: "run",
    });
  });

  it("MCP synap_start_session launch returns the SAME blocked shape (one door)", async () => {
    h.unenabled = [{ id: "skill-1", name: "exa_search" }];
    const rest = await post(appAs(AGENT), `/playbooks/${PB}/run`, {});
    const mcp = await sessionHandlers.synap_start_session!({
      toolName: "synap_start_session",
      args: { launch: true, templateId: PB },
      userId: USER,
      apiKeyScopes: ["mcp.write"],
      agentUserId: AGENT,
      caller: {} as never,
      lensCaller: {} as never,
      workspaceAccessible: true,
    });
    const mcpBody = JSON.parse(
      (mcp.content as Array<{ text: string }>)[0].text
    );
    expect(mcpBody.status).toBe("blocked");
    expect(mcpBody.enableProposals).toEqual(rest.body.enableProposals);
    expect(mcpBody.unenabledSkills).toEqual(rest.body.unenabledSkills);
  });
});

describe("POST /playbooks/:id/run — handToAgentId reaches the governed run (REST and MCP)", () => {
  it("REST: the hand-off is resolved for the caller and rides on the run proposal", async () => {
    const { status, body } = await post(appAs(AGENT), `/playbooks/${PB}/run`, {
      handToAgentId: AGENT,
    });
    expect(status).toBe(202);
    expect(body).toMatchObject({ status: "proposed" });
    expect(h.handOffs).toEqual([
      { userId: USER, agentUserId: AGENT, handToAgentId: AGENT },
    ]);
    expect(h.gateCalls[0]).toMatchObject({
      subjectType: "playbook",
      action: "run",
      data: { playbookId: PB, handToAgentId: AGENT },
    });
  });

  it("REST: a handToAgentId that is not an agent id is a 400, nothing asked", async () => {
    const { status, body } = await post(appAs(), `/playbooks/${PB}/run`, {
      handToAgentId: "claude-code",
    });
    expect(status).toBe(400);
    expect(String(body.error)).toContain("handToAgentId");
    expect(h.handOffs).toEqual([]);
    expect(h.gateCalls).toEqual([]);
  });

  it("REST control: no handToAgentId names no agent and stores none", async () => {
    await post(appAs(AGENT), `/playbooks/${PB}/run`, {});
    // The one read is the safe-run check asking who the playbook's own runner
    // picks: no agent is named to it.
    expect(h.handOffs).toEqual([
      { userId: USER, agentUserId: AGENT, handToAgentId: undefined },
    ]);
    expect(h.gateCalls[0]!.data).not.toHaveProperty("handToAgentId");
  });

  it("MCP synap_start_session launch carries it through the same door", async () => {
    await sessionHandlers.synap_start_session!({
      toolName: "synap_start_session",
      args: { launch: true, templateId: PB, handToAgentId: ` ${AGENT} ` },
      userId: USER,
      apiKeyScopes: ["mcp.write"],
      agentUserId: AGENT,
      caller: {} as never,
      lensCaller: {} as never,
      workspaceAccessible: true,
    });
    expect(h.handOffs).toEqual([
      { userId: USER, agentUserId: AGENT, handToAgentId: AGENT },
    ]);
    expect(h.gateCalls[0]).toMatchObject({
      data: { playbookId: PB, handToAgentId: AGENT },
    });
  });
});

describe("POST /playbooks/:id/run — a runner chosen at Run reaches the governed run (REST and MCP)", () => {
  it("REST: one agent named as the runner becomes the run's hand-off", async () => {
    const { status } = await post(appAs(AGENT), `/playbooks/${PB}/run`, {
      runner: { agentId: AGENT },
    });
    expect(status).toBe(202);
    expect(h.handOffs).toEqual([
      { userId: USER, agentUserId: AGENT, handToAgentId: AGENT },
    ]);
    expect(h.gateCalls[0]).toMatchObject({
      data: { playbookId: PB, handToAgentId: AGENT },
    });
  });

  it("REST: a misspelled runner is a 400, nothing asked", async () => {
    const { status } = await post(appAs(), `/playbooks/${PB}/run`, {
      runner: { agent: AGENT },
    });
    expect(status).toBe(400);
    expect(h.gateCalls).toEqual([]);
  });

  it("MCP synap_start_session launch carries it through the same door", async () => {
    await sessionHandlers.synap_start_session!({
      toolName: "synap_start_session",
      args: { launch: true, templateId: PB, runner: { agentId: AGENT } },
      userId: USER,
      apiKeyScopes: ["mcp.write"],
      agentUserId: AGENT,
      caller: {} as never,
      lensCaller: {} as never,
      workspaceAccessible: true,
    });
    expect(h.handOffs).toEqual([
      { userId: USER, agentUserId: AGENT, handToAgentId: AGENT },
    ]);
  });
});

describe("PATCH /playbooks/:id — forwards every field the governed update takes", () => {
  it("`scope` reaches the gate (a Hub caller can make a playbook a project METHOD)", async () => {
    const res = await appAs(AGENT).request(`/playbooks/${PB}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "project", description: "Run as a track" }),
    });
    // Proposed answers 202 on every hub door (jsonGoverned, 86d6125ba).
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: "proposed" });
    expect(h.gateCalls).toHaveLength(1);
    expect(h.gateCalls[0]).toMatchObject({
      subjectType: "playbook",
      action: "update",
      data: { id: PB, scope: "project", description: "Run as a track" },
    });
  });
});

/**
 * A METHOD carries its own onboarding through Hub REST (2026-09-28). The POST
 * body was a hand copy of the definition that stripped `params` + `criteria`;
 * it now `.pick`s the ONE schema. PATCH forwarded `params` but dropped
 * `criteria`. Asserted on what reaches the governance gate — the stored
 * proposal data the approval replays.
 */
const PARAMS = [
  { name: "funder", label: "Which funder?", type: "text", required: true },
];
const CRITERIA = [
  {
    key: "submitted",
    statement: "The application was submitted",
    check: { kind: "human" },
  },
];

describe("params + criteria reach the gate from Hub REST", () => {
  it("POST /playbooks carries declared params and criteria", async () => {
    const { status } = await post(appAs(AGENT), "/playbooks", {
      workspaceId: WS,
      name: "Grant application",
      goalTemplate: "Apply to {funder}", // declared in PARAMS
      scope: "project",
      params: PARAMS,
      criteria: CRITERIA,
    });
    expect(status).toBe(202);
    expect(h.gateCalls[0]).toMatchObject({
      subjectType: "playbook",
      action: "create",
      data: { scope: "project", params: PARAMS, criteria: CRITERIA },
    });
  });

  it("POST /playbooks carries who runs it and the tools it needs (0416)", async () => {
    const runner = [
      { role: "video-render", computer: "mac" },
      { engine: "claude-code" },
    ];
    const { status } = await post(appAs(AGENT), "/playbooks", {
      workspaceId: WS,
      name: "Edit a video",
      goalTemplate: "Edit it",
      runner,
      requires: ["media-ffmpeg"],
    });
    expect(status).toBe(202);
    expect(h.gateCalls[0]).toMatchObject({
      subjectType: "playbook",
      action: "create",
      data: { runner, requires: ["media-ffmpeg"] },
    });
  });

  it("PATCH /playbooks/:id carries runner and requires", async () => {
    const res = await appAs(AGENT).request(`/playbooks/${PB}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runner: "synap_ai", requires: ["media-ffmpeg"] }),
    });
    expect(res.status).toBe(202);
    expect(h.gateCalls[0]).toMatchObject({
      data: { runner: "synap_ai", requires: ["media-ffmpeg"] },
    });
  });

  it("POST and PATCH /playbooks carry its declared work type (0501); an unknown one is refused", async () => {
    const { status } = await post(appAs(AGENT), "/playbooks", {
      workspaceId: WS,
      name: "Fix a bug",
      goalTemplate: "Fix it",
      work: "code",
    });
    expect(status).toBe(202);
    expect(h.gateCalls[0]).toMatchObject({
      action: "create",
      data: { work: "code" },
    });
    const res = await appAs(AGENT).request(`/playbooks/${PB}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ work: "work-folder" }),
    });
    expect(res.status).toBe(202);
    expect(h.gateCalls[1]).toMatchObject({
      action: "update",
      data: { id: PB, work: "work-folder" },
    });
    const bad = await post(appAs(AGENT), "/playbooks", {
      workspaceId: WS,
      name: "Fix a bug",
      goalTemplate: "Fix it",
      work: "playbook",
    });
    expect(bad.status).toBe(400);
    expect(String(bad.body.error)).toContain("work");
    expect(h.gateCalls).toHaveLength(2);
  });

  it("POST /playbooks refuses a malformed criterion (400) — never strips it", async () => {
    const { status, body } = await post(appAs(AGENT), "/playbooks", {
      workspaceId: WS,
      name: "Grant application",
      goalTemplate: "Apply",
      criteria: [
        { key: "Not A Slug", statement: "x", check: { kind: "human" } },
      ],
    });
    expect(status).toBe(400);
    expect(String(body.error)).toContain("criteria");
    expect(h.gateCalls).toHaveLength(0);
  });

  it("PATCH /playbooks/:id carries criteria", async () => {
    const res = await appAs(AGENT).request(`/playbooks/${PB}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ params: PARAMS, criteria: CRITERIA }),
    });
    expect(res.status).toBe(202);
    expect(h.gateCalls[0]).toMatchObject({
      action: "update",
      data: { id: PB, params: PARAMS, criteria: CRITERIA },
    });
  });
});
