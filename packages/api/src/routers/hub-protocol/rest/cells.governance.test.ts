/**
 * POST /cells/define governance — the Hub door must apply the SAME
 * `{subjectType: "cell", action: "define"}` gate the MCP door
 * (`mcp/adapter.ts` synap_create_cell) already applies. Two doors, one gate.
 *
 * Proven here:
 *  1. An AGENT caller (body.agentUserId) is gated — on "proposed" NOTHING is
 *     written to widget_definitions and the proposal envelope is returned.
 *  2. The context-injected agentUserId (agent API key) gates identically, so an
 *     agent cannot dodge the gate by omitting the body field.
 *  3. A gate denial is a 403, not a silent write.
 *  4. A PERSON's own key (no agentUserId — the CLI `synap cell push` path)
 *     goes through the SAME gate since 7 Dec 2026 (founder: only an owner or
 *     admin of the space makes a cell version live), branded `api`: granted
 *     (an owner or admin) it writes directly; an editor's push comes back
 *     `proposed` and writes NOTHING. It keeps its workspace-access check. The
 *     gate's own role rule (`manage` of a person) is pinned in
 *     `utils/permission-check.cell-live.test.ts`.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  defineCalls: [] as Array<Record<string, unknown>>,
  /** The one writer refuses, as it does an agent whose door was not granted. */
  defineRefuses: false,
  gateCalls: [] as Array<Record<string, unknown>>,
  gateResult: { granted: true } as Record<string, unknown>,
  workspaceAccess: true,
  /** The request's key grant (`getRequestGrant`); undefined = a session. */
  grant: undefined as
    { scopes: Array<Record<string, unknown>>; clientId: null } | undefined,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    // The grant rung (utils/grant-write-check.ts) reads the request's grant.
    db: {},
    getRequestGrant: () => h.grant,
    getDb: async () => ({
      query: { widgetDefinitions: { findMany: async () => [] } },
      // The define-time check reads the stored row only for a source it
      // refuses (is it kept as builtin / mcp-app, does it hold an egress grant):
      // none here.
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [] }) }),
      }),
    }),
    and: (...c: unknown[]) => ({ op: "and", c }),
    eq: (a: unknown, b: unknown) => ({ op: "eq", a, b }),
    isNull: (a: unknown) => ({ op: "isNull", a }),
    or: (...c: unknown[]) => ({ op: "or", c }),
    // The route's import chain now reaches `services/status/status-facts.ts`
    // (domain-event-bridge → status-floor → status-facts), which names
    // `drizzleSql` as a binding; a total mock must define it. Never called here.
    drizzleSql: Object.assign(() => ({ op: "sql" }), {
      join: () => ({ op: "sql" }),
      raw: () => ({ op: "sql" }),
    }),
  })
);

// PARTIAL mock: the route also reads `CONTENT_KINDS` (it builds its
// `contentKind` zod enum from that runtime SSOT). A TOTAL replacement dropped
// it, so every test in this file died at the first request with
// "No CONTENT_KINDS export is defined on the mock" — a governance guard that
// cannot run is not a guard. Spread the real module so a NEW export added to
// the schema can never silently blind this file again, and keep the
// column-stub override the query assertions rely on.
vi.mock("@synap/database/schema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database/schema")>()),
  widgetDefinitions: {
    typeKey: "typeKey",
    workspaceId: "workspaceId",
    rendererType: "rendererType",
    isActive: "isActive",
    name: "name",
  },
}));

vi.mock("../../../services/cells/define-cell.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../services/cells/define-cell.js")
  >("../../../services/cells/define-cell.js");
  return {
    validateDeps: actual.validateDeps,
    // The REAL define-time check: it runs before the gate, and reads nothing
    // for a source that mounts.
    assertCellSourceMounts: actual.assertCellSourceMounts,
    CellDefinitionError: actual.CellDefinitionError,
    AgentCellRequiresProposalError: actual.AgentCellRequiresProposalError,
    defineCell: async (input: Record<string, unknown>) => {
      if (h.defineRefuses) {
        throw new actual.AgentCellRequiresProposalError(String(input.name));
      }
      h.defineCalls.push(input);
      return { typeKey: "generated:my-cell", changeType: "created" as const };
    },
  };
});

vi.mock("./_shared.js", () => ({
  // Considered fallback (total-mock-missing-export ratchet): `importOriginal`
  // cannot load the real `_shared.js` here — this file's TOTAL
  // `@synap/database` mock lacks exports its module graph reads. The route's
  // catch imports the status mapper; these tests never exercise a mapped
  // error, so it answers the old blanket 500.
  httpStatusForTrpcError: () => 500,
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  hasScope: (scopes: string[], scope: string) => scopes.includes(scope),
  verifyWorkspaceReadAccess: async () => h.workspaceAccess,
}));

// Total, for the same reason as `_shared.js` above: the door's module graph
// reads `@synap/database` exports this file's total mock lacks.
vi.mock("../../../access/door.js", () => ({
  canRead: async () => h.workspaceAccess,
  canWrite: async () => h.workspaceAccess,
  userPrincipal: (userId: string) => ({ userId, grant: null }),
}));

// The route destructures BOTH `checkPermissionOrPropose` AND
// `proposedMessageFor` from this module; a total replacement that listed only
// the first turned every agent-path request into a 500 (swallowed by the
// mocked logger) — the governed branch these tests exist to prove never ran.
// This module cannot be partially mocked here (importOriginal pulls the real
// db-bound module and the mock factory fails to resolve), so both exports are
// declared. `proposedMessageFor` mirrors the real one: passthrough unless the
// gate filed a workspace-JOIN instead of the requested write.
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
    h.gateCalls.push(opts);
    return h.gateResult;
  },
  proposedMessageFor: (proposalType: string | undefined, msg: string) =>
    proposalType === "join" ? "join gate" : msg,
}));

import { registerCellsRoutes } from "./cells.js";
import type { HubHono, HubVariables } from "./_shared.js";

const WS = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";

function buildApp(vars: Partial<HubVariables>): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", vars.scopes ?? ["hub-protocol.write"]);
    c.set("userId", vars.userId ?? "user-1");
    if (vars.agentUserId) c.set("agentUserId", vars.agentUserId);
    await next();
  });
  registerCellsRoutes(app);
  return app;
}

function defineBody(extra: Record<string, unknown> = {}) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "My Cell",
      rendererSource: "export default () => null",
      workspaceId: WS,
      ...extra,
    }),
  };
}

beforeEach(() => {
  h.defineCalls.length = 0;
  h.defineRefuses = false;
  h.gateCalls.length = 0;
  h.gateResult = { granted: true };
  h.workspaceAccess = true;
  h.grant = undefined;
});

describe("POST /cells/define — agent caller is governed", () => {
  it("routes an agent define to a proposal and writes NOTHING", async () => {
    h.gateResult = {
      granted: false,
      proposalId: "proposal-1",
      proposalType: "cell.define",
      summary: 'Define cell "My Cell"',
      reasoning: "needed a chart",
      reviewPath: "/open/proposal-1",
      reviewUrl: "https://pod.example/open/proposal-1",
    };

    const app = buildApp({});
    const res = await app.request(
      "/cells/define",
      defineBody({ agentUserId: AGENT, reasoning: "needed a chart" })
    );

    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: "proposal-1",
      reviewPath: "/open/proposal-1",
    });
    // The renderer source never reached widget_definitions.
    expect(h.defineCalls).toHaveLength(0);
  });

  it("uses the SAME {cell, define} pair as the MCP door and carries the source", async () => {
    h.gateResult = {
      granted: false,
      proposalId: "proposal-2",
      proposalType: "cell.define",
      summary: "s",
      reasoning: "r",
      reviewPath: "/open/proposal-2",
      reviewUrl: "u",
    };

    const app = buildApp({});
    await app.request("/cells/define", defineBody({ agentUserId: AGENT }));

    expect(h.gateCalls[0]).toMatchObject({
      subjectType: "cell",
      action: "define",
      agentUserId: AGENT,
      workspaceId: WS,
      // Agent-authored AI work is branded "intelligence" (matches automation
      // doors), not "api" — consistent provenance for the governed write.
      source: "intelligence",
    });
    // The full define input rides in `data` so the `cell/define` approve-executor
    // can materialize a real cell on approval.
    expect(h.gateCalls[0]?.data).toMatchObject({
      name: "My Cell",
      rendererSource: "export default () => null",
      workspaceId: WS,
    });
  });

  it("gates on the context-injected agentUserId when the body omits it", async () => {
    const app = buildApp({ agentUserId: AGENT });
    await app.request("/cells/define", defineBody());

    expect(h.gateCalls).toHaveLength(1);
    expect(h.gateCalls[0]).toMatchObject({ agentUserId: AGENT });
  });

  it("returns 403 (not a silent write) when the gate denies", async () => {
    h.gateResult = { denied: true, reason: "Permission denied" };

    const app = buildApp({});
    const res = await app.request(
      "/cells/define",
      defineBody({ agentUserId: AGENT })
    );

    expect(res.status).toBe(403);
    expect(h.defineCalls).toHaveLength(0);
  });

  it("applies inline when the gate grants (operator authority via an agent key)", async () => {
    const app = buildApp({});
    const res = await app.request(
      "/cells/define",
      defineBody({ agentUserId: AGENT })
    );

    expect(res.status).toBe(201);
    expect(h.defineCalls).toHaveLength(1);
    // The writer refuses an acting agent whose door was not granted it.
    expect(h.defineCalls[0]?.permissionGranted).toBe(true);
  });

  it("a caller cannot say it was granted: only the gate's answer does", async () => {
    h.gateResult = {};
    const app = buildApp({});
    await app.request(
      "/cells/define",
      defineBody({ agentUserId: AGENT, permissionGranted: true })
    );

    expect(h.defineCalls).toHaveLength(1);
    expect(h.defineCalls[0]).not.toHaveProperty("permissionGranted");
  });

  it("the writer's refusal of an agent is a 403 in its own words, never a 500", async () => {
    h.defineRefuses = true;
    const app = buildApp({});
    const res = await app.request(
      "/cells/define",
      defineBody({ agentUserId: AGENT })
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      code: "AGENT_CELL_REQUIRES_PROPOSAL",
      error: expect.stringContaining("synap_create_cell"),
    });
  });
});

describe("POST /cells/define — a person's own key goes through the gate", () => {
  it("granted (an owner or admin): writes directly, the gate asked as the person", async () => {
    const app = buildApp({});
    const res = await app.request("/cells/define", defineBody());

    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      success: true,
      typeKey: "generated:my-cell",
    });
    expect(h.gateCalls).toHaveLength(1);
    expect(h.gateCalls[0]).toMatchObject({
      subjectType: "cell",
      action: "define",
      workspaceId: WS,
      source: "api",
    });
    expect(h.gateCalls[0]?.agentUserId).toBeUndefined();
    expect(h.defineCalls).toHaveLength(1);
  });

  it("an editor's push comes back proposed and writes NOTHING", async () => {
    h.gateResult = {
      granted: false,
      proposalId: "proposal-editor",
      proposalType: "cell.define",
      summary: "s",
      reviewPath: "/open/proposal-editor",
      reviewUrl: "u",
    };
    const app = buildApp({});
    const res = await app.request("/cells/define", defineBody());

    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: "proposal-editor",
      message: expect.stringContaining("only an owner or admin"),
    });
    expect(h.defineCalls).toHaveLength(0);
  });

  it("refused with the route when nobody else could approve it: 403, nothing written", async () => {
    h.gateResult = {
      denied: true,
      reason:
        "Only an owner or admin of this space can make a cell version live.",
    };
    const app = buildApp({});
    const res = await app.request("/cells/define", defineBody());

    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain(
      "owner or admin"
    );
    expect(h.defineCalls).toHaveLength(0);
  });

  it("still enforces workspace access on the operator path", async () => {
    h.workspaceAccess = false;

    const app = buildApp({});
    const res = await app.request("/cells/define", defineBody());

    expect(res.status).toBe(403);
    expect(h.defineCalls).toHaveLength(0);
  });
});

function grantOf(permissions: string[]) {
  return {
    scopes: [
      { permissions, workspaceIds: null, projectIds: null, entityIds: null },
    ],
    clientId: null,
  };
}

describe("POST /cells/define — a key that is not an agent is bounded by its grant", () => {
  it("refuses a narrow human key whose grant does not name cell.define — nothing written", async () => {
    h.grant = grantOf(["entity"]);
    const app = buildApp({});
    const res = await app.request("/cells/define", defineBody());

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("cell.define"),
    });
    expect(h.defineCalls).toHaveLength(0);
    expect(h.gateCalls).toHaveLength(0);
  });

  it("lets a Full access (`*`) human key define directly", async () => {
    h.grant = grantOf(["*"]);
    const app = buildApp({});
    const res = await app.request("/cells/define", defineBody());

    expect(res.status).toBe(201);
    expect(h.defineCalls).toHaveLength(1);
  });

  it("lets a key whose grant names cell.define in that space define", async () => {
    h.grant = grantOf(["cell.define"]);
    const app = buildApp({});
    const res = await app.request("/cells/define", defineBody());

    expect(res.status).toBe(201);
    expect(h.defineCalls).toHaveLength(1);
  });
});

describe("POST /cells/define — a source that cannot mount is refused before the gate", () => {
  const RECHARTS =
    'import { LineChart } from "recharts";\nexport default () => null;';

  it("an agent's define is a 400 naming the line and the fix: no proposal, nothing written", async () => {
    h.gateResult = { granted: false, proposalId: "never" };
    const app = buildApp({});
    const res = await app.request(
      "/cells/define",
      defineBody({ agentUserId: AGENT, rendererSource: RECHARTS })
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('Line 1 imports "recharts"');
    expect(body.error).toContain("--bundle-deps");
    expect(h.gateCalls).toHaveLength(0);
    expect(h.defineCalls).toHaveLength(0);
  });

  it("an operator's define is refused the same way", async () => {
    const app = buildApp({});
    const res = await app.request(
      "/cells/define",
      defineBody({ deps: { recharts: "2.12.0" } })
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain(
      "`deps` names recharts"
    );
    expect(h.defineCalls).toHaveLength(0);
  });

  it("advice rides on the proposal reply and never blocks it", async () => {
    h.gateResult = {
      granted: false,
      proposalId: "proposal-9",
      proposalType: "cell.define",
      summary: "s",
      reasoning: "r",
      reviewPath: "/open/proposal-9",
      reviewUrl: "u",
    };
    const app = buildApp({});
    const res = await app.request(
      "/cells/define",
      defineBody({
        agentUserId: AGENT,
        rendererSource:
          'export default () => <p style={{ color: "#ff0000" }}>hi</p>;',
      })
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as { advice?: Array<{ code: string }> };
    expect(body.advice?.map((a) => a.code)).toEqual(["raw_colour"]);
    expect(h.gateCalls).toHaveLength(1);
  });
});
