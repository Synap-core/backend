/**
 * Who a request may name: itself, or its own agent (which acts as its person);
 * only the pod's own service keys name somebody else. At the two doors that
 * make something for the person named: `POST /agent-skills/import` and
 * `POST /workspaces/from-definition`. And which agent a write may be filed
 * under: one of that person's (`writeAgentOf`). And whose connection
 * `POST /connectors/connect` and `/connectors/session` read and start.
 *
 * Real: the routes and the rules (`_shared.ts`). Stood in for: the writes
 * behind them (what they are handed is read), the governance gate, the lookups.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  madeFor: [] as unknown[],
  /** The agent each write was judged as. */
  judgedAs: [] as unknown[],
  /** Whose agent the one that is looked up is. */
  agentOf: null as string | null,
  /** Whose connections the broker was asked about, or to start. */
  connectedFor: [] as unknown[],
  /** Is the id looked up somebody's? */
  known: true,
  /** Does the AI service's roster list the agent? */
  listed: false,
  /** Is the person named in the space? */
  inSpace: true,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const none = {
    from: () => none,
    where: () => none,
    limit: async () => [],
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db: {
      select: () => none,
      query: {
        users: {
          findFirst: async () =>
            h.known
              ? {
                  id: "u",
                  agentMetadata: null,
                  createdByUserId: h.agentOf,
                  createdVia: null,
                  isPersonalAgent: false,
                }
              : undefined,
        },
        agents: {
          findFirst: async () => (h.listed ? { id: "a" } : undefined),
        },
        artifacts: {
          findFirst: async () => ({ id: ROW, userId: "u", workspaceId: SPACE }),
        },
        apiKeys: { findFirst: async () => undefined },
        workspaceMembers: {
          findFirst: async () => (h.inSpace ? { id: "m" } : undefined),
        },
      },
    },
    getDb: async () => ({}),
    getWorkspaceMembership: async () => ({ role: "editor" }),
    ownerAndActor: async (_db: unknown, ownerId: string, agent?: string) => ({
      ownerId,
      agentUserId: agent ?? null,
    }),
  };
});
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (input: {
    subjectType: string;
    agentUserId?: string;
  }) => {
    if (input.subjectType !== "artifact") return { granted: true };
    h.judgedAs.push(input.agentUserId);
    return { proposalId: "p-1" };
  },
}));
vi.mock(
  "../../../services/focus-sessions/assert-may-record-output.js",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    assertMayRecordOutput: async () => undefined,
  })
);
vi.mock("../../skills.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  insertSkillGoverned: async (input: { userId: string }) => {
    h.madeFor.push(input.userId);
    return { status: "proposed", proposalId: "p-1" };
  },
}));
vi.mock("../../../services/skills/reserved-slug.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reservedSkillSlugReason: async () => null,
}));
vi.mock("../../../services/skills/skill-write-authority.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  defaultSkillScope: async () => "user",
}));
vi.mock("../../../services/template-apply/index.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  applyTemplate: async (input: { actor: { userId: string } }) => {
    h.madeFor.push(input.actor.userId);
    return {
      workspaceId: "ws-new",
      outcome: "created",
      materializeStatus: "created",
      dependencies: [],
      layer2: { status: "skipped" },
      finished: null,
      warning: null,
    };
  },
}));
vi.mock("../../../services/workspace-creation-service.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  checkOneSpacePerDomain: async () => ({ action: "create" }),
}));
vi.mock("../../../services/projects/place-double.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  spaceDoublesProject: async () => null,
}));

vi.mock("../../../services/capabilities/connection-replacement.js", () => ({
  cancelConnectionReplacements: async () => undefined,
  requestConnectionReplacement: async () => true,
  readPendingReplacements: async () => [],
  REPLACEMENT_WINDOW_MINUTES: 30,
}));
vi.mock("../../../connectors/team-tools.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  teamToolRefusal: async () => null,
}));
vi.mock("../../../connectors/index.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveBroker: async () => ({
    ok: true,
    broker: {
      mode: "nango",
      listIntegrationsResult: async () => ({
        ok: true,
        integrations: [
          { uniqueKey: "gmail", provider: "gmail", displayName: "Gmail" },
        ],
      }),
      listConnectionsResult: async (userId: string) => {
        h.connectedFor.push(userId);
        return { ok: true, connections: [] };
      },
      createSession: async (userId: string) => {
        h.connectedFor.push(userId);
        return { redirectUrl: "https://x.test/s", sessionToken: "t" };
      },
    },
  }),
}));

const { registerAgentSkillsRoutes } = await import("./agent-skills.js");
const { registerWorkspacesRoutes } = await import("./workspaces.js");
const { registerArtifactsRoutes } = await import("./artifacts.js");
const { registerCellsRoutes } = await import("./cells.js");
const { writeAgentOf } = await import("./_shared.js");
const { registerConnectorsRoutes } = await import("./connectors.js");

const MEMBER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const SPACE = "44444444-4444-4444-8444-444444444444";
const ROW = "55555555-5555-4555-8555-555555555555";

/** Who is asking, as the auth middleware leaves it. */
const key = (keyType: string, agentUserId?: string) => ({
  userId: MEMBER,
  apiKeyId: "k-1",
  keyType,
  ...(agentUserId ? { agentUserId } : {}),
});
type Caller = Record<string, unknown>;

const DOORS = [
  {
    path: "/agent-skills/import",
    body: (named: string) => ({
      userId: named,
      skill: { slug: "s", name: "S" },
    }),
  },
  {
    path: "/workspaces/from-definition",
    body: (named: string) => ({
      ownerUserId: named,
      proposalId: "idem-1",
      workspaceName: "W",
      name: "W",
    }),
  },
];

beforeEach(() => {
  h.madeFor.length = 0;
  h.judgedAs.length = 0;
  h.agentOf = null;
  h.connectedFor.length = 0;
  h.inSpace = true;
  h.known = true;
  h.listed = false;
});

const post = async (
  caller: Caller,
  path: string,
  body: unknown,
  method = "POST"
) => {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    c.set("scopes" as never, ["hub-protocol.write"] as never);
    for (const [k, v] of Object.entries(caller)) c.set(k as never, v as never);
    await next();
  });
  registerAgentSkillsRoutes(app as never);
  registerWorkspacesRoutes(app as never);
  registerArtifactsRoutes(app as never);
  registerCellsRoutes(app as never);
  registerConnectorsRoutes(app as never);
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { error?: string } };
};

describe.each(DOORS)("POST $path", ({ path, body }) => {
  const ask = async (caller: Caller, named: string) =>
    (await post(caller, path, body(named))).status;

  it.each<[string, Caller]>([
    ["a person's own key", key("user_pat")],
    ["an agent's key", key("hub_inbound", AGENT)],
    ["a service key", key("service")],
    ["a signed-in person", { userId: MEMBER }],
  ])("%s naming a pod admin makes nothing", async (_who, caller) => {
    expect(await ask(caller, ADMIN)).toBe(403);
    expect(h.madeFor).toEqual([]);
  });

  it.each<[string, Caller, string]>([
    ["a person's own key names its person", key("user_pat"), MEMBER],
    ["an agent's key names its person", key("hub_inbound", AGENT), MEMBER],
    ["an agent's key names itself", key("hub_inbound", AGENT), AGENT],
  ])("%s: made for that person", async (_what, caller, named) => {
    expect(await ask(caller, named)).toBeLessThan(300);
    expect(h.madeFor).toEqual([MEMBER]);
  });

  it.each(["is_internal", "system"])(
    "the pod's own %s key makes it for the person it names",
    async (keyType) => {
      expect(await ask(key(keyType), ADMIN)).toBeLessThan(300);
      expect(h.madeFor).toEqual([ADMIN]);
    }
  );
});

describe("the agent a write is filed under", () => {
  const artifact = {
    workspaceId: SPACE,
    userId: MEMBER,
    kind: "url",
    title: "A",
    agentUserId: AGENT,
  };
  const cell = {
    workspaceId: SPACE,
    name: "C",
    rendererSource: "export default () => null",
    agentUserId: AGENT,
  };

  it.each([
    ["/artifacts", artifact],
    ["/cells/define", cell],
  ])("POST %s refuses somebody else's", async (path, body) => {
    h.agentOf = ADMIN;
    const answer = await post(key("user_pat"), path, body);
    expect(answer.status).toBe(403);
    expect(answer.body.error).toMatch(/Not authorized to act as this agent/);
    expect(h.judgedAs).toEqual([]);
  });

  it("PATCH /artifacts/:id refuses somebody else's", async () => {
    h.agentOf = ADMIN;
    const patch = { state: "kept", agentUserId: AGENT };
    const ask = () =>
      post(key("user_pat"), `/artifacts/${ROW}`, patch, "PATCH");
    expect((await ask()).status).toBe(403);
    expect(h.judgedAs).toEqual([]);
    h.agentOf = MEMBER;
    expect((await ask()).status).toBeLessThan(300);
    expect(h.judgedAs).toEqual([AGENT]);
  });

  it.each<[string, Caller, string, string | undefined]>([
    ["a person names one of theirs", key("user_pat"), AGENT, AGENT],
    ["an agent's key names none", key("hub_inbound", AGENT), "", AGENT],
    ["a person names none", key("user_pat"), "", undefined],
  ])("%s: the key's own, else the one named", async (_w, who, named, as) => {
    h.agentOf = MEMBER;
    expect(
      await writeAgentOf({ get: (k: string) => who[k] }, named, MEMBER)
    ).toEqual({ ok: true, agentUserId: as });
  });

  it("an agent's key stays itself when it names another of its person's", async () => {
    h.agentOf = MEMBER;
    const caller = key("hub_inbound", ADMIN);
    await post(caller, "/artifacts", artifact);
    expect(h.judgedAs).toEqual([ADMIN]);
  });

  it("the AI service names a persona its roster lists, and no other", async () => {
    h.agentOf = ADMIN;
    const service = key("is_internal");
    expect((await post(service, "/artifacts", artifact)).status).toBe(403);
    h.listed = true;
    expect((await post(service, "/artifacts", artifact)).status).toBe(202);
    expect(h.judgedAs).toEqual([AGENT]);
  });

  it("who made an output is the person who asks, one of their agents, or plain words", async () => {
    const made = (actorId: string) =>
      post(key("user_pat"), "/artifacts", {
        ...artifact,
        agentUserId: undefined,
        actorId,
      });
    h.agentOf = ADMIN;
    expect((await made(AGENT)).status).toBe(403);
    expect((await made(MEMBER)).status).toBe(202);
    h.agentOf = MEMBER;
    expect((await made(AGENT)).status).toBe(202);
    h.known = false;
    expect((await made("a script")).status).toBe(202);
  });
});

describe.each([
  ["/connectors/connect", { provider: "gmail" }],
  ["/connectors/session", { providerId: "gmail" }],
])("POST %s", (path, service) => {
  const connect = async (caller: Caller, onBehalfOfUserId?: string) =>
    (
      await post(caller, path, {
        ...service,
        workspaceId: SPACE,
        onBehalfOfUserId,
      })
    ).status;

  it.each<[string, Caller]>([
    ["a person's own key", key("user_pat")],
    ["a service key", key("service")],
    ["a signed-in person", { userId: MEMBER }],
  ])("%s naming another member reads and starts nothing", async (_w, who) => {
    expect(await connect(who, ADMIN)).toBe(403);
    expect(h.connectedFor).toEqual([]);
  });

  it.each([undefined, MEMBER])(
    "a person's own key (naming %s) connects for that person",
    async (named) => {
      expect(await connect(key("user_pat"), named)).toBe(200);
      expect(new Set(h.connectedFor)).toEqual(new Set([MEMBER]));
    }
  );

  it("a system key connects for the member it names, never for an outsider", async () => {
    expect(await connect(key("system"), ADMIN)).toBe(200);
    expect(new Set(h.connectedFor)).toEqual(new Set([ADMIN]));
    h.connectedFor.length = 0;
    h.inSpace = false;
    expect(await connect(key("system"), ADMIN)).toBe(403);
    expect(h.connectedFor).toEqual([]);
  });
});
