/**
 * APP CONNECT — the register → connect → approve → key flow, plus the negative
 * control that `/apps/:id/key` refuses a caller who is NOT the app's owner.
 *
 * WHY HANDLER-LEVEL WITH MOCKED SEAMS: these prove what the ROUTE decides (the
 * wire contract the shipped CLI depends on) and, critically, that a non-owner
 * is refused BEFORE any key is minted or grant attached. Postgres is down in
 * CI-less sessions, and a self-skipping live suite proves nothing when it
 * skips. The seams that are mocked are exactly the side-effect doors the route
 * calls through the ONE service `services/app-connect.ts`
 * (`ApiKeyRepository.create`, `attachGrantsOrRevoke`, `revokeApiKeys`,
 * `createPendingProposal`, `auditLog`) and `AppRepository` (the one write
 * door) — so the assertions read the arguments those doors actually receive.
 *
 * WIRE CONTRACT (CLI c5d6cfa): `:id` is the PUBLIC id; register returns
 * `{ app: { public_id } }`; `/key` returns `{ apiKey, keyId }`.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "0aaaaaaa-0000-4000-8000-000000000001";
const OTHER = "0bbbbbbb-0000-4000-8000-000000000002";
const AGENT = "0ccccccc-0000-4000-8000-000000000003";
const APP_UUID = "1e1e1e1e-0000-4000-8000-0000000000aa";
const PUBLIC_ID = "app_1e1e1e1e-0000-4000-8000-0000000000aa";
const WORKSPACE_ID = "2f2f2f2f-0000-4000-8000-0000000000bb";
const PROPOSAL_ID = "3a3a3a3a-0000-4000-8000-0000000000cc";
const APP_AGENT = "0ddddddd-0000-4000-8000-000000000004";

function makeApp(overrides: Record<string, unknown> = {}) {
  return {
    id: APP_UUID,
    ownerUserId: OWNER,
    publicId: PUBLIC_ID,
    name: "synap.live",
    description: null,
    logoUrl: null,
    mode: "specific",
    approvedRequests: null as Array<{
      permission: string;
      workspaceId: string;
    }> | null,
    metadata: {},
    lastUsedAt: null,
    createdAt: new Date("2026-10-06T00:00:00Z"),
    revokedAt: null as Date | null,
    removedAt: null as Date | null,
    ...overrides,
  };
}

const state = {
  app: makeApp(),
  registered: null as Record<string, unknown> | null,
  proposalInput: null as Record<string, unknown> | null,
  grantArgs: null as Record<string, unknown> | null,
  keyInput: null as Record<string, unknown> | null,
  revokedKeyCalls: [] as Array<Record<string, unknown>>,
  revokedGrantKeyIdCalls: [] as string[][],
  approvedWrites: [] as Array<{ appId: string; requests: unknown }>,
  existingKeyIds: [] as string[],
  workspaceIds: [WORKSPACE_ID],
  selectResult: [] as Array<Record<string, unknown>>,
  events: [] as Array<Record<string, unknown>>,
  ambientGrant: undefined as unknown,
  takenName: null as string | null,
  renamedTo: null as string | null,
  removed: false,
  /** Order of the app-agent steps: create → posture → link. */
  agentSteps: [] as string[],
  /** Pending `app/connect` proposal ids a revoke withdraws. */
  pendingIds: [] as string[],
  withdrawCalls: [] as string[],
  reviewedEmits: [] as string[],
};

function chain(result: unknown): any {
  const c: any = {
    from: () => c,
    where: () => c,
    limit: () => Promise.resolve(result),
    orderBy: () => c,
    set: () => c,
    values: () => c,
    returning: () => Promise.resolve(result),
    onConflictDoNothing: () => c,
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(res, rej),
  };
  return c;
}

const fakeDb: any = {
  // The proposal door's one statement (`WITH … UPDATE`).
  $with: () => ({ as: () => ({}) }),
  with() {
    return this;
  },
  select: () => chain(state.selectResult),
  update: () => chain([]),
  insert: () => chain([]),
  delete: () => chain([]),
  transaction: async (cb: (tx: unknown) => Promise<unknown>) => cb(fakeDb),
  // The tRPC middlewares (guest containment, read-only guard) look the caller
  // up through the relational API: an unknown row is a plain signed-in human.
  query: new Proxy(
    {},
    {
      get: () => ({
        findFirst: async () => undefined,
        findMany: async () => [],
      }),
    }
  ),
};

class FakeAppRepository {
  constructor(_db: unknown) {}
  async register(input: Record<string, unknown>) {
    state.registered = input;
    return state.app;
  }
  async get(_id: string) {
    return state.app;
  }
  async getByPublicId(publicId: string) {
    if (publicId !== state.app.publicId) return null;
    return {
      app: state.app,
      lastUsedAt: null,
      grants: [],
      pendingRequest: null,
    };
  }
  async listForOwner(_owner: string) {
    return [
      { app: state.app, lastUsedAt: null, grants: [], pendingRequest: null },
    ];
  }
  async keyIdsFor(_publicId: string) {
    return state.existingKeyIds;
  }
  async setApprovedRequests(appId: string, requests: unknown) {
    state.approvedWrites.push({ appId, requests });
    return state.app;
  }
  async revoke(_id: string) {
    return state.app;
  }
  async withdrawPendingRequests(appId: string, _by: string, _end: unknown) {
    state.withdrawCalls.push(appId);
    return state.pendingIds;
  }
  async linkAgentUser(_appId: string, agentUserId: string) {
    state.agentSteps.push(`link:${agentUserId}`);
    return agentUserId;
  }
  async rename(_id: string, name: string) {
    if (name === state.takenName) {
      const { AppNameTakenError } = await import("@synap/database");
      throw new AppNameTakenError(name);
    }
    state.renamedTo = name;
    return state.app;
  }
  async remove(_id: string) {
    state.removed = true;
    return state.app;
  }
}

class FakeApiKeyRepository {
  constructor(_db: unknown, _events: unknown) {}
  async create(input: Record<string, unknown>, _userId: string) {
    state.keyInput = input;
    return { id: "key-0001" };
  }
}

/** The ONE grant write door — the cascade a rotate/revoke owes. */
class FakeGrantRepository {
  constructor(_db: unknown) {}
  async revokeForKeys(apiKeyIds: string[], _revokedBy: string | null) {
    state.revokedGrantKeyIdCalls.push(apiKeyIds);
    return apiKeyIds.length;
  }
}

class FakeEventRepository {
  constructor(_sql: unknown) {}
}

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: fakeDb,
    AppRepository: FakeAppRepository,
    ApiKeyRepository: FakeApiKeyRepository,
    GrantRepository: FakeGrantRepository,
    EventRepository: FakeEventRepository,
    getRequestGrant: () => state.ambientGrant,
  };
});

// The mint and its fact have their own test (owe-links-members-keys).
vi.mock("../../../../services/owing-key-create.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  owingKeyStore: () => ({
    store: new FakeApiKeyRepository(null, null),
    deliver: async () => undefined,
  }),
}));
vi.mock("../../../../utils/audit-log.js", () => ({
  auditLog: async (opts: Record<string, unknown>) => {
    state.events.push(opts);
    return null;
  },
}));

vi.mock("@synap/database/api-key-revocation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@synap/database/api-key-revocation")>();
  return {
    ...actual,
    revokeApiKeys: async (_db: unknown, params: Record<string, unknown>) => {
      state.revokedKeyCalls.push(params);
      return [];
    },
  };
});

vi.mock("../../../proposals/apply-approval.js", () => ({
  emitProposalReviewed: (id: string, _ws: unknown, status: string) => {
    state.reviewedEmits.push(`${id}:${status}`);
  },
}));

vi.mock("../../../../utils/permission-check.js", () => ({
  createPendingProposal: async (input: Record<string, unknown>) => {
    state.proposalInput = input;
    return { id: PROPOSAL_ID };
  },
}));

vi.mock("../../../../services/agent-identity-service.js", () => ({
  findOrCreateServiceAgentUser: async (opts: Record<string, unknown>) => {
    state.agentSteps.push(`create:${opts.agentType}:${opts.createdVia}`);
    return { agentUserId: APP_AGENT, email: "a@synap.agent" };
  },
}));

vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyAgentPosture: async (input: {
    agentUserId: string;
    posture: string;
  }) => {
    state.agentSteps.push(`posture:${input.agentUserId}:${input.posture}`);
    return { posture: input.posture, writesRequireProposal: true };
  },
}));

vi.mock("../../../../services/key-grant.js", async (importOriginal) => ({
  // The pure grant algebra (`grantWithinLive`) stays real: the connect door
  // bounds a scoped caller's request with it.
  ...(await importOriginal<Record<string, unknown>>()),
  attachGrantsOrRevoke: async (args: Record<string, unknown>) => {
    state.grantArgs = args;
  },
}));

vi.mock(
  "../../../../utils/workspace-membership.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getUserWorkspaceIds: async (_userId: string) => state.workspaceIds,
  })
);

// Proof of presence (review of 6 Nov, backend#874): the routes ask the gate,
// whose behaviour is tested in services/presence. Here it lets every call
// through as a pod in `report` mode does, with a real pass the services
// accept, so these tests keep reading what the ROUTE and the SERVICE decide.
vi.mock("../../../../services/presence/gate.js", async () => {
  const { mintPresencePass } =
    await import("../../../../services/presence/pass.js");
  return {
    passPresenceForAction: async (args: { path: never; userId: string }) => ({
      verdict: null,
      pass: mintPresencePass(args.path, args.userId, false),
    }),
    // The tRPC apps router asks it for an app approved for the whole pod
    // (`apps.adminApprovePodApp`); `report` mode: no verdict, no refusal.
    assertPresenceForRequest: async () => null,
  };
});

const { registerAppsRoutes } = await import("../apps.js");
const { renameApp, removeApp } =
  await import("../../../../services/app-connect.js");
const { registerAppExecutors } =
  await import("../../../proposals/executors/app.js");
const { proposalExecRegistry } =
  await import("../../../proposals/execution-registry.js");
const { appsRouter } = await import("../../../apps.js");
const { router } = await import("../../../../trpc.js");
const { runWithActingAgent } = await import("@synap/database");

function makeApp_(vars: Record<string, unknown>) {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    for (const [k, v] of Object.entries(vars)) {
      if (v !== undefined) c.set(k as never, v as never);
    }
    await next();
  });
  registerAppsRoutes(app as never);
  return app;
}

const WRITE = ["hub-protocol.write"];

const post = (app: OpenAPIHono, path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });

beforeEach(() => {
  state.app = makeApp();
  state.registered = null;
  state.proposalInput = null;
  state.grantArgs = null;
  state.keyInput = null;
  state.revokedKeyCalls = [];
  state.revokedGrantKeyIdCalls = [];
  state.approvedWrites = [];
  state.existingKeyIds = [];
  state.workspaceIds = [WORKSPACE_ID];
  state.selectResult = [{ id: WORKSPACE_ID, name: "Operations" }];
  state.events = [];
  state.ambientGrant = undefined;
  state.takenName = null;
  state.renamedTo = null;
  state.removed = false;
  state.agentSteps = [];
  state.pendingIds = [];
  state.withdrawCalls = [];
  state.reviewedEmits = [];
});

/** The app lifecycle events recorded, as `<subject>.<action>` + app id. */
const recorded = () =>
  state.events.map((e) => `${e.subjectType}.${e.action}@${e.appId}`);

describe("POST /apps — register", () => {
  it("returns the app with a snake_case public_id (the CLI reads it)", async () => {
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(app, "/apps", {
      name: "synap.live",
      mode: "specific",
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { app: Record<string, unknown> };
    expect(json.app.public_id).toBe(PUBLIC_ID);
    expect(json.app.id).toBe(APP_UUID);
    expect(state.registered).toMatchObject({
      ownerUserId: OWNER,
      name: "synap.live",
      mode: "specific",
    });
  });
});

describe("POST /apps/:id/connect — always files one proposal", () => {
  it("resolves the workspace NAME and files app/connect", async () => {
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(app, `/apps/${PUBLIC_ID}/connect`, {
      requests: [
        { permission: "entity.person.create", workspace: "Operations" },
      ],
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      proposalId: string;
      reviewUrl: string;
    };
    expect(json.proposalId).toBe(PROPOSAL_ID);
    expect(typeof json.reviewUrl).toBe("string");
    expect(state.proposalInput).toMatchObject({
      targetType: "app",
      proposalType: "connect",
      workspaceId: null,
    });
    expect((state.proposalInput!.data as any).requests).toEqual([
      {
        permission: "entity.person.create",
        scope: "space",
        workspaceId: WORKSPACE_ID,
        workspaceName: "Operations",
      },
    ]);
    // On the app's own timeline.
    expect(recorded()).toEqual([`app.request@${PUBLIC_ID}`]);
  });

  it("fails loud on an unknown workspace name", async () => {
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(app, `/apps/${PUBLIC_ID}/connect`, {
      requests: [{ permission: "entity.person.create", workspace: "Nope" }],
    });
    expect(res.status).toBe(400);
    expect(state.proposalInput).toBeNull();
  });
});

describe("POST /apps/:id/key — mint after approval", () => {
  it("NEGATIVE CONTROL: refuses a caller who is NOT the app's owner", async () => {
    state.app = makeApp({
      approvedRequests: [
        { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
      ],
    });
    const app = makeApp_({ scopes: WRITE, userId: OTHER });

    const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});

    expect(res.status).toBe(404);
    // Nothing minted, nothing granted, nothing rotated.
    expect(state.keyInput).toBeNull();
    expect(state.grantArgs).toBeNull();
    expect(state.revokedKeyCalls).toHaveLength(0);
  });

  it("mints for the owner with the approved reach and client_id = public_id", async () => {
    state.app = makeApp({
      approvedRequests: [
        { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
      ],
    });
    state.existingKeyIds = ["old-key-1"];
    const app = makeApp_({ scopes: WRITE, userId: OWNER });

    const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});

    expect(res.status).toBe(200);
    const json = (await res.json()) as { apiKey: string; keyId: string };
    expect(typeof json.apiKey).toBe("string");
    expect(json.apiKey.length).toBeGreaterThan(10);
    expect(json.keyId).toBe("key-0001");
    // Rotated the app's existing key first.
    expect(state.revokedKeyCalls).toHaveLength(1);
    // …AND revoked that key's grant at the ONE grant write door, so the
    // superseded key can never leave an active grant behind.
    expect(state.revokedGrantKeyIdCalls).toEqual([["old-key-1"]]);
    // The app acts as its OWN agent: created per app (type = public id),
    // made ask-first BEFORE the app is linked to it.
    expect(state.agentSteps).toEqual([
      `create:${PUBLIC_ID}:cli`,
      `posture:${APP_AGENT}:ask-first`,
      `link:${APP_AGENT}`,
    ]);
    // The key is held by that agent and acts for the owner — an agent key.
    expect(state.keyInput).toMatchObject({
      userId: APP_AGENT,
      linkedUserId: OWNER,
    });
    // Granted exactly the approved reach, tagged with the app's public id.
    expect(state.grantArgs).toMatchObject({
      clientId: PUBLIC_ID,
      onBehalfOf: OWNER,
      principalUserId: APP_AGENT,
      grants: [
        {
          permissions: ["entity.person.create"],
          workspaceIds: [WORKSPACE_ID],
        },
      ],
    });
  });

  it("splits a two-workspace approval into one grant per workspace (no cross product)", async () => {
    const FINANCE = "4b4b4b4b-0000-4000-8000-0000000000dd";
    state.app = makeApp({
      approvedRequests: [
        { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
        { permission: "entity.note.read", workspaceId: FINANCE },
      ],
    });
    const app = makeApp_({ scopes: WRITE, userId: OWNER });

    const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});

    expect(res.status).toBe(200);
    // Since W2 the pairs lift to v2: reads in their spaces, writes in theirs
    // (reads listed first). Still never the cross product.
    const grants = (state.grantArgs as { grants: unknown[] }).grants;
    expect(grants).toHaveLength(2);
    expect(grants).toEqual(
      expect.arrayContaining([
        { permissions: ["entity.person.create"], workspaceIds: [WORKSPACE_ID] },
        { permissions: ["entity.note.read"], workspaceIds: [FINANCE] },
      ])
    );
    // "Key issued" on the app's timeline — never the plaintext.
    expect(recorded()).toEqual([`app.issue_key@${PUBLIC_ID}`]);
    expect(JSON.stringify(state.events)).not.toContain(
      ((await res.json()) as { apiKey: string }).apiKey
    );
  });

  it("refuses a SCOPED key (an app key must never mint app keys)", async () => {
    state.app = makeApp({
      approvedRequests: [
        { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
      ],
    });
    state.ambientGrant = {
      scopes: [{ permissions: ["entity.person.create"] }],
      clientId: PUBLIC_ID,
    };
    const app = makeApp_({ scopes: WRITE, userId: OWNER });

    const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});

    expect(res.status).toBe(403);
    expect(state.keyInput).toBeNull();
    expect(state.revokedKeyCalls).toHaveLength(0);
  });

  it("refuses when nothing is approved yet — no key, no grant", async () => {
    state.app = makeApp({ approvedRequests: null });
    const app = makeApp_({ scopes: WRITE, userId: OWNER });

    const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});

    expect(res.status).toBe(409);
    expect(state.keyInput).toBeNull();
    expect(state.grantArgs).toBeNull();
  });

  it("refuses an agent credential outright", async () => {
    state.app = makeApp({
      approvedRequests: [
        { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
      ],
    });
    const app = makeApp_({ scopes: WRITE, userId: OWNER, agentUserId: AGENT });

    const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});

    expect(res.status).toBe(403);
    expect(state.keyInput).toBeNull();
  });
});

describe("DELETE /apps/:id — revoke cascades the keys' grants", () => {
  it("revokes the app's grants, then its keys, then soft-deletes the app", async () => {
    state.app = makeApp();
    state.existingKeyIds = ["old-key-1", "old-key-2"];
    const app = makeApp_({ scopes: WRITE, userId: OWNER });

    const res = await app.request(`/apps/${PUBLIC_ID}`, { method: "DELETE" });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { revoked: boolean; public_id: string };
    expect(json).toMatchObject({ revoked: true, public_id: PUBLIC_ID });
    // The app's grants are revoked at the ONE grant write door…
    expect(state.revokedGrantKeyIdCalls).toEqual([["old-key-1", "old-key-2"]]);
    // …and the keys themselves.
    expect(state.revokedKeyCalls).toHaveLength(1);
    expect(recorded()).toEqual([`app.revoke@${PUBLIC_ID}`]);
  });

  it("withdraws a request still waiting for review — it leaves every queue", async () => {
    state.app = makeApp();
    state.pendingIds = [PROPOSAL_ID];
    const app = makeApp_({ scopes: WRITE, userId: OWNER });

    const res = await app.request(`/apps/${PUBLIC_ID}`, { method: "DELETE" });

    expect(res.status).toBe(200);
    expect(state.withdrawCalls).toEqual([APP_UUID]);
    // The bell + every review surface drop it (realtime + notification clear).
    expect(state.reviewedEmits).toEqual([`${PROPOSAL_ID}:withdrawn`]);
  });

  it("NEGATIVE CONTROL: a non-owner revokes nothing — no grant, no key", async () => {
    state.app = makeApp();
    state.existingKeyIds = ["old-key-1"];
    const app = makeApp_({ scopes: WRITE, userId: OTHER });

    const res = await app.request(`/apps/${PUBLIC_ID}`, { method: "DELETE" });

    expect(res.status).toBe(404);
    expect(state.revokedGrantKeyIdCalls).toHaveLength(0);
    expect(state.revokedKeyCalls).toHaveLength(0);
  });
});

describe("approve executor — app/connect writes approved_requests", () => {
  it("records the approved requests and writes NOTHING else (no key)", async () => {
    registerAppExecutors();
    const executor = proposalExecRegistry.resolveExact("app/connect");
    expect(executor).toBeDefined();

    // One row for every select: not an already-approved proposal (no
    // status), and the owner's own space (`assertOwnerMayGrant` reads the
    // spaces the owner may edit in — the real rule is pinned on PGlite).
    state.selectResult = [{ id: WORKSPACE_ID }];
    const result = await executor!.execute({
      proposal: {
        id: PROPOSAL_ID,
        targetType: "app",
        targetId: APP_UUID,
        proposalType: "connect",
        workspaceId: null,
        sessionId: null,
        projectId: null,
        agentUserId: null,
        sourceMessageId: null,
        data: {
          appId: APP_UUID,
          publicId: PUBLIC_ID,
          name: "synap.live",
          requests: [
            { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
          ],
        },
      },
      payload: null,
      userId: OWNER,
      input: { proposalId: PROPOSAL_ID },
      ctx: {} as never,
      deps: {
        emitProposalReviewed: () => {},
        reportProposalOutcome: () => {},
      } as never,
    });

    expect(result.success).toBe(true);
    expect(state.approvedWrites).toEqual([
      {
        appId: APP_UUID,
        requests: [
          {
            permission: "entity.person.create",
            workspaceId: WORKSPACE_ID,
            scope: "space",
          },
        ],
      },
    ]);
    // The executor mints NOTHING — the key is a separate, human-driven door.
    expect(state.keyInput).toBeNull();
    expect(state.grantArgs).toBeNull();
    // "Approved by you" on the app's timeline.
    expect(recorded()).toEqual([`app.approve@${PUBLIC_ID}`]);
  });

  it("refuses approval from someone who is not the app's owner", async () => {
    registerAppExecutors();
    const executor = proposalExecRegistry.resolveExact("app/connect")!;
    state.selectResult = [];

    await expect(
      executor.execute({
        proposal: {
          id: PROPOSAL_ID,
          targetType: "app",
          targetId: APP_UUID,
          proposalType: "connect",
          workspaceId: null,
          sessionId: null,
          projectId: null,
          agentUserId: null,
          sourceMessageId: null,
          data: {
            appId: APP_UUID,
            publicId: PUBLIC_ID,
            name: "synap.live",
            requests: [
              { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
            ],
          },
        },
        payload: null,
        userId: OTHER,
        input: { proposalId: PROPOSAL_ID },
        ctx: {} as never,
        deps: {
          emitProposalReviewed: () => {},
          reportProposalOutcome: () => {},
        } as never,
      })
    ).rejects.toThrow(/owner/i);
    expect(state.approvedWrites).toHaveLength(0);
    expect(state.events).toHaveLength(0);
  });

  it("refuses approving a request for a REVOKED app — no reach handed back", async () => {
    registerAppExecutors();
    const executor = proposalExecRegistry.resolveExact("app/connect")!;
    state.selectResult = [];
    state.app = makeApp({ revokedAt: new Date("2026-10-07T00:00:00Z") });

    await expect(
      executor.execute({
        proposal: {
          id: PROPOSAL_ID,
          targetType: "app",
          targetId: APP_UUID,
          proposalType: "connect",
          workspaceId: null,
          sessionId: null,
          projectId: null,
          agentUserId: null,
          sourceMessageId: null,
          data: {
            appId: APP_UUID,
            publicId: PUBLIC_ID,
            name: "synap.live",
            requests: [
              { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
            ],
          },
        },
        payload: null,
        userId: OWNER,
        input: { proposalId: PROPOSAL_ID },
        ctx: {} as never,
        deps: {
          emitProposalReviewed: () => {},
          reportProposalOutcome: () => {},
        } as never,
      })
    ).rejects.toThrow(/revoked/i);
    expect(state.approvedWrites).toHaveLength(0);
    expect(state.events).toHaveLength(0);
  });
});

describe("app-connect service — rename and remove for good (tRPC doors)", () => {
  it("rename records { from, to } on the app's timeline", async () => {
    await renameApp({
      publicId: PUBLIC_ID,
      ownerUserId: OWNER,
      name: "Landing",
    });
    expect(state.renamedTo).toBe("Landing");
    expect(recorded()).toEqual([`app.rename@${PUBLIC_ID}`]);
    expect(state.events[0]!.data).toMatchObject({
      from: "synap.live",
      to: "Landing",
    });
  });

  it("a taken name is a clean CONFLICT, not a 500, and records nothing", async () => {
    state.takenName = "intake";
    await expect(
      renameApp({ publicId: PUBLIC_ID, ownerUserId: OWNER, name: "intake" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state.events).toHaveLength(0);
  });

  it("remove refuses a LIVE app (revoke it first) and hides nothing", async () => {
    await expect(
      removeApp({ publicId: PUBLIC_ID, ownerUserId: OWNER })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state.removed).toBe(false);
  });

  it("remove hides a REVOKED app and records it", async () => {
    state.app = makeApp({ revokedAt: new Date("2026-10-07T09:14:00Z") });
    await removeApp({ publicId: PUBLIC_ID, ownerUserId: OWNER });
    expect(state.removed).toBe(true);
    expect(recorded()).toEqual([`app.remove_for_good@${PUBLIC_ID}`]);
  });

  it("NEGATIVE CONTROL: a non-owner can neither rename nor remove", async () => {
    state.app = makeApp({ revokedAt: new Date() });
    await expect(
      renameApp({ publicId: PUBLIC_ID, ownerUserId: OTHER, name: "x" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      removeApp({ publicId: PUBLIC_ID, ownerUserId: OTHER })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.removed).toBe(false);
    expect(state.renamedTo).toBeNull();
  });
});

/**
 * Every app-lifecycle WRITE refuses an agent credential and a scoped key
 * (`assertOwnerCredential`) — an agent key resolves `userId` to the human it
 * acts for, so the owner floor alone let it revoke the owner's apps or revive
 * a revoked one. Per door: refused for an agent and for a scoped key, with
 * NOTHING written; allowed for the owner signed in as themselves.
 */
describe("app lifecycle writes — the owner's own credential only", () => {
  const SCOPED = {
    scopes: [{ permissions: ["entity.person.create"] }],
    clientId: PUBLIC_ID,
  };
  const nothingWritten = () => {
    expect(state.registered).toBeNull();
    expect(state.revokedKeyCalls).toHaveLength(0);
    expect(state.revokedGrantKeyIdCalls).toHaveLength(0);
    expect(state.withdrawCalls).toHaveLength(0);
    expect(state.renamedTo).toBeNull();
    expect(state.removed).toBe(false);
    expect(state.events).toHaveLength(0);
  };

  it("REST POST /apps refuses an agent credential (no revive)", async () => {
    state.app = makeApp({ revokedAt: new Date("2026-10-07T00:00:00Z") });
    const app = makeApp_({ scopes: WRITE, userId: OWNER, agentUserId: AGENT });
    const res = await post(app, "/apps", { name: "synap.live" });
    expect(res.status).toBe(403);
    nothingWritten();
  });

  it("REST POST /apps refuses a scoped key", async () => {
    state.ambientGrant = SCOPED;
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(app, "/apps", { name: "synap.live" });
    expect(res.status).toBe(403);
    nothingWritten();
  });

  it("REST DELETE /apps/:id refuses an agent credential (cannot revoke its parent)", async () => {
    state.existingKeyIds = ["old-key-1"];
    state.pendingIds = [PROPOSAL_ID];
    const app = makeApp_({ scopes: WRITE, userId: OWNER, agentUserId: AGENT });
    const res = await app.request(`/apps/${PUBLIC_ID}`, { method: "DELETE" });
    expect(res.status).toBe(403);
    nothingWritten();
  });

  it("REST DELETE /apps/:id refuses a scoped key", async () => {
    state.existingKeyIds = ["old-key-1"];
    state.ambientGrant = SCOPED;
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await app.request(`/apps/${PUBLIC_ID}`, { method: "DELETE" });
    expect(res.status).toBe(403);
    nothingWritten();
  });

  // Mounted under its root key, so each procedure runs with its full path
  // (`apps.issueKey`): the step-up middleware reads the path to ask the gate.
  const caller = () =>
    router({ apps: appsRouter }).createCaller({
      authenticated: true,
      userId: OWNER,
    } as never).apps;
  const trpcDoors: Array<[string, () => Promise<unknown>]> = [
    ["apps.create", () => caller().create({ name: "synap.live" })],
    [
      "apps.rename",
      () => caller().rename({ publicId: PUBLIC_ID, name: "Landing" }),
    ],
    ["apps.revoke", () => caller().revoke({ publicId: PUBLIC_ID })],
    ["apps.remove", () => caller().remove({ publicId: PUBLIC_ID })],
    ["apps.issueKey", () => caller().issueKey({ publicId: PUBLIC_ID })],
  ];

  for (const [door, call] of trpcDoors) {
    it(`tRPC ${door} refuses an agent principal`, async () => {
      state.app = makeApp({
        revokedAt: door === "apps.remove" ? new Date() : null,
        approvedRequests: [
          { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
        ],
      });
      state.existingKeyIds = ["old-key-1"];
      await expect(runWithActingAgent(AGENT, call)).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringMatching(/^An agent credential cannot /),
      });
      nothingWritten();
      expect(state.keyInput).toBeNull();
    });

    it(`tRPC ${door} refuses a scoped key`, async () => {
      state.app = makeApp({
        revokedAt: door === "apps.remove" ? new Date() : null,
        approvedRequests: [
          { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
        ],
      });
      state.existingKeyIds = ["old-key-1"];
      state.ambientGrant = SCOPED;
      await expect(call()).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringMatching(/^A scoped key cannot /),
      });
      nothingWritten();
      expect(state.keyInput).toBeNull();
    });
  }

  it("the owner signed in as themselves passes every tRPC door", async () => {
    state.app = makeApp({
      approvedRequests: [
        { permission: "entity.person.create", workspaceId: WORKSPACE_ID },
      ],
    });
    await expect(
      caller().create({ name: "synap.live" })
    ).resolves.toMatchObject({ public_id: PUBLIC_ID });
    expect(state.registered).toMatchObject({ ownerUserId: OWNER });
    await caller().rename({ publicId: PUBLIC_ID, name: "Landing" });
    expect(state.renamedTo).toBe("Landing");
    await expect(
      caller().issueKey({ publicId: PUBLIC_ID })
    ).resolves.toMatchObject({ keyId: "key-0001" });
    await expect(caller().revoke({ publicId: PUBLIC_ID })).resolves.toEqual({
      revoked: true,
      publicId: PUBLIC_ID,
    });
    state.app = makeApp({ revokedAt: new Date() });
    await caller().remove({ publicId: PUBLIC_ID });
    expect(state.removed).toBe(true);
  });
});

/**
 * P5 (2026-10-11) gave EVERY minted key an explicit grant — the person's own
 * CLI key (`connectIntegration`) carries the full-access `*`. The owner
 * credential check was written (2026-10-07) when such keys had no grant, so
 * it refused ANY ambient grant: the owner's own unbounded key could no longer
 * register, mint or revoke from the CLI. The discriminating rows: an
 * unbounded `*` (the person's full reach) passes; the SAME `*` pinned to one
 * workspace is a scoped key (S1) and is still refused.
 */
describe("app lifecycle writes — the owner's own full-access key (P5 `*`)", () => {
  const FULL = { scopes: [{ permissions: ["*"] }], clientId: null };
  const PINNED = {
    scopes: [{ permissions: ["*"], workspaceIds: [WORKSPACE_ID] }],
    clientId: null,
  };

  it("REST POST /apps registers with the owner's unbounded key", async () => {
    state.ambientGrant = FULL;
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(app, "/apps", { name: "synap.live" });
    expect(res.status).toBe(201);
    expect(state.registered).toMatchObject({ ownerUserId: OWNER });
  });

  it("REST POST /apps/:id/key mints with the owner's unbounded key", async () => {
    state.ambientGrant = FULL;
    state.app = makeApp({
      approvedRequests: [
        { permission: "entity.person.read", workspaceId: WORKSPACE_ID },
      ],
    });
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});
    expect(res.status).toBe(200);
    expect(state.keyInput).toMatchObject({ userId: APP_AGENT });
  });

  it("REST DELETE /apps/:id revokes with the owner's unbounded key", async () => {
    state.ambientGrant = FULL;
    state.existingKeyIds = ["old-key-1"];
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await app.request(`/apps/${PUBLIC_ID}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(state.revokedGrantKeyIdCalls).toEqual([["old-key-1"]]);
  });

  it("a `*` pinned to one workspace is a scoped key — still refused", async () => {
    state.ambientGrant = PINNED;
    state.app = makeApp({
      approvedRequests: [
        { permission: "entity.person.read", workspaceId: WORKSPACE_ID },
      ],
    });
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});
    expect(res.status).toBe(403);
    expect(state.keyInput).toBeNull();
  });

  // The owner hit "A scoped key cannot register an app — use your own sign-in
  // or CLI key." holding a key they believed was theirs: the refusal named no
  // limit and no fix. It must say WHAT bounds the key and WHERE to get one
  // that is not bounded.
  it("the refusal names the key's limit and the fix (a pinned space)", async () => {
    state.ambientGrant = PINNED;
    const caller = appsRouter.createCaller({
      authenticated: true,
      userId: OWNER,
    } as never);
    await expect(caller.create({ name: "synap.live" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining(
        `this key is limited to 1 space (${WORKSPACE_ID})`
      ),
    });
    await expect(caller.create({ name: "synap.live" })).rejects.toMatchObject({
      message: expect.stringContaining("Pod Admin → Keys"),
    });
    expect(state.registered).toBeNull();
  });

  it("the refusal names a permission-narrowed grant (no `*`)", async () => {
    state.ambientGrant = {
      scopes: [{ permissions: ["entity.person.create"] }],
      clientId: null,
    };
    const caller = appsRouter.createCaller({
      authenticated: true,
      userId: OWNER,
    } as never);
    await expect(caller.create({ name: "synap.live" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining(
        "this key is not granted `*` (it allows: entity.person.create)"
      ),
    });
    expect(state.registered).toBeNull();
  });
});

/**
 * Invariant 1 at the ASKING door: a request is never wider than the reach of
 * the credential that files it. The owner's own unbounded key may ask for
 * anything in their spaces (`resolveRequests` already bounds that); an AGENT
 * or a scoped key may ask only for what its live grant already covers — else
 * an agent (or an app's own key, re-asking for its own app) could launder a
 * wider credential through one approval click. And an agent's request is
 * filed AS the agent (`agentUserId` / `createdBy`), never disguised as the
 * person's own: the reviewer must see who is asking.
 */
describe("POST /apps/:id/connect — a scoped or agent caller asks within its own reach", () => {
  const READ_OPS = {
    scopes: [{ permissions: ["entity.*.read"], workspaceIds: [WORKSPACE_ID] }],
    clientId: null,
  };
  const ask = (permission: string) => ({
    requests: [{ permission, workspace: "Operations" }],
  });

  it("an agent asking within its grant files the proposal AS the agent", async () => {
    state.ambientGrant = READ_OPS;
    const app = makeApp_({ scopes: WRITE, userId: OWNER, agentUserId: AGENT });
    const res = await post(
      app,
      `/apps/${PUBLIC_ID}/connect`,
      ask("entity.person.read")
    );
    expect(res.status).toBe(201);
    expect(state.proposalInput).toMatchObject({
      userId: OWNER,
      agentUserId: AGENT,
      createdBy: AGENT,
      proposedByUserId: null,
    });
  });

  it("an agent asking for MORE than its grant is refused — no proposal", async () => {
    state.ambientGrant = READ_OPS;
    const app = makeApp_({ scopes: WRITE, userId: OWNER, agentUserId: AGENT });
    const res = await post(
      app,
      `/apps/${PUBLIC_ID}/connect`,
      ask("entity.person.create")
    );
    expect(res.status).toBe(403);
    expect(state.proposalInput).toBeNull();
    expect(state.events).toHaveLength(0);
  });

  it("an agent with NO live grant (deny-all) can ask for nothing", async () => {
    state.ambientGrant = { scopes: [{ permissions: [] }], clientId: null };
    const app = makeApp_({ scopes: WRITE, userId: OWNER, agentUserId: AGENT });
    const res = await post(
      app,
      `/apps/${PUBLIC_ID}/connect`,
      ask("entity.person.read")
    );
    expect(res.status).toBe(403);
    expect(state.proposalInput).toBeNull();
  });

  it("an app's own key cannot re-ask its app for more than it holds", async () => {
    state.ambientGrant = { ...READ_OPS, clientId: PUBLIC_ID };
    const app = makeApp_({
      scopes: WRITE,
      userId: OWNER,
      agentUserId: APP_AGENT,
    });
    const res = await post(app, `/apps/${PUBLIC_ID}/connect`, ask("*"));
    expect(res.status).toBe(403);
    expect(state.proposalInput).toBeNull();
  });

  it("a scoped (non-agent) key is bounded the same way", async () => {
    state.ambientGrant = READ_OPS;
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(
      app,
      `/apps/${PUBLIC_ID}/connect`,
      ask("entity.person.create")
    );
    expect(res.status).toBe(403);
    expect(state.proposalInput).toBeNull();
  });

  it("CONTROL: the owner's unbounded key files as the owner, unbounded", async () => {
    state.ambientGrant = { scopes: [{ permissions: ["*"] }], clientId: null };
    const app = makeApp_({ scopes: WRITE, userId: OWNER });
    const res = await post(app, `/apps/${PUBLIC_ID}/connect`, ask("*"));
    expect(res.status).toBe(201);
    expect(state.proposalInput).toMatchObject({
      userId: OWNER,
      createdBy: OWNER,
      proposedByUserId: OWNER,
    });
    expect(state.proposalInput!.agentUserId ?? null).toBeNull();
  });
});

/**
 * The owner's own `*` key passes `assertOwnerCredential` (P5), so the check
 * must still tell an AGENT holding `*` apart. Two agent shapes reach these
 * doors with an unbounded `*`: an agent key (`agentUserId`), and the
 * Intelligence Service's internal key — its D4 delegation is remapped to the
 * operator with NO acting agent and the explicit full access `*`
 * (`IS_DELEGATION_GRANT`). "An agent credential" is `isAgentCaller`: either.
 * Without the keyType half, the IS could mint (and receive the plaintext of)
 * an app key as the operator. (tRPC `apps.*` is session-only — no key, no
 * keyType — so these are Hub REST rows.)
 */
describe("app lifecycle writes — an agent holding `*` is still an agent", () => {
  const FULL = { scopes: [{ permissions: ["*"] }], clientId: null };
  const approved = () =>
    makeApp({
      approvedRequests: [
        { permission: "entity.person.read", workspaceId: WORKSPACE_ID },
      ],
    });
  const shapes: Array<[string, Record<string, unknown>]> = [
    ["an agent key", { agentUserId: AGENT }],
    ["the IS internal key", { keyType: "is_internal" }],
  ];

  for (const [who, vars] of shapes) {
    it(`REST POST /apps/:id/key refuses ${who} with \`*\` — no key minted`, async () => {
      state.ambientGrant = FULL;
      state.app = approved();
      const app = makeApp_({ scopes: WRITE, userId: OWNER, ...vars });
      const res = await post(app, `/apps/${PUBLIC_ID}/key`, {});
      expect(res.status).toBe(403);
      expect(state.keyInput).toBeNull();
      expect(state.events).toHaveLength(0);
    });

    it(`REST POST /apps refuses ${who} with \`*\``, async () => {
      state.ambientGrant = FULL;
      const app = makeApp_({ scopes: WRITE, userId: OWNER, ...vars });
      const res = await post(app, "/apps", { name: "synap.live" });
      expect(res.status).toBe(403);
      expect(state.registered).toBeNull();
    });

    it(`REST DELETE /apps/:id refuses ${who} with \`*\``, async () => {
      state.ambientGrant = FULL;
      state.existingKeyIds = ["old-key-1"];
      const app = makeApp_({ scopes: WRITE, userId: OWNER, ...vars });
      const res = await app.request(`/apps/${PUBLIC_ID}`, { method: "DELETE" });
      expect(res.status).toBe(403);
      expect(state.revokedKeyCalls).toHaveLength(0);
      expect(state.revokedGrantKeyIdCalls).toHaveLength(0);
    });
  }
});
