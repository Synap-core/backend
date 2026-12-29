/**
 * Connecting is the PERSON's act (permission wave, founder decision 2 of 19
 * Dec 2026): an agent or a limited key that asks `POST /connectors/connect`
 * or `POST /connectors/session` is answered `needs_person` with a pod-admin
 * link and the provide-a-connection ask, and no OAuth session is minted for
 * it. Through the REAL hub auth door (the owner-wide fence) and the REAL
 * connector routes; only the connection broker is a fake that records what
 * it was asked.
 *
 * Rows, each ruling out a wrong implementation:
 *  - the AI preset's key (limited, held by an agent) gets `needs_person` at
 *    BOTH doors, with an ask the pod's ask contract accepts, and the broker
 *    is never asked (rules out the old 403 "nothing to ask for", and a door
 *    that still mints a session or lists connections for an agent);
 *  - an agent's UNBOUNDED key asks too (rules out keying on the grant alone:
 *    an agent never starts a connection);
 *  - a limited key held by a person asks too (rules out keying on the agent
 *    alone: a limited key cannot bind an account usable in every space);
 *  - an agent that names no service gets a 400 that says how to find one;
 *  - CONTROL: the person's own unbounded key still gets a session
 *    (`setup_required`, the broker asked once).
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { AskSchema } from "@synap-core/types/ask";

const h = vi.hoisted(() => ({
  getApiKeyStatus: vi.fn(),
  grantRows: [] as Array<Record<string, unknown>>,
  /** Who holds the calling key: an agent or a person. */
  userType: "agent" as "agent" | "human",
  resolveBroker: vi.fn(),
  createSession: vi.fn(),
  listConnections: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        users: {
          findFirst: async () => ({ id: "u", userType: h.userType }),
        },
      },
      // GrantRepository.resolveForKey — the key's live grant rows.
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: async () => h.grantRows }),
        }),
      }),
    },
  };
});
// Its own SQL is proven in reconcile-live-connections.pglite.test.ts.
vi.mock("../../../services/capabilities/connection-replacement.js", () => ({
  cancelConnectionReplacements: vi.fn(async () => undefined),
  requestConnectionReplacement: vi.fn(async () => true),
  readPendingReplacements: vi.fn(async () => []),
  REPLACEMENT_WINDOW_MINUTES: 30,
}));
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));
// The team's choice of tools reads the pod's settings (proven in
// connectors/team-tools.pglite.test.ts): a pod that never chose.
vi.mock("../../../connectors/team-tools.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  teamToolRefusal: async () => null,
  readTeamTools: async () => ({
    restricted: false,
    offered: [],
    changedBy: null,
    changedAt: null,
  }),
}));
vi.mock("../../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: (...a: unknown[]) => h.resolveBroker(...a),
}));

const { hubAuthMiddleware } = await import("../_middleware/auth.js");
const { registerConnectorsRoutes } = await import("./connectors.js");
import type { HubHono, HubVariables } from "./_shared.js";

const grantRow = (over: Record<string, unknown>) => ({
  id: "g1",
  permissions: ["*"],
  workspaceIds: null,
  projectIds: null,
  entityIds: null,
  expiresAt: null,
  revokedAt: null,
  clientId: null,
  ...over,
});
const FULL = grantRow({});
const AI_PRESET = grantRow({
  permissions: GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
    .grant.permissions,
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerConnectorsRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

function asKey(row: Record<string, unknown>, userType: "agent" | "human") {
  h.grantRows = [row];
  h.userType = userType;
  h.getApiKeyStatus.mockResolvedValue({
    status: "valid",
    record: {
      id: "key-1",
      userId: userType === "agent" ? "synap-ai" : "the-person",
      linkedUserId: "the-person",
      parentKeyId: null,
      scope: ["hub-protocol.read", "hub-protocol.write"],
      keyType: "hub_inbound",
      workspaceId: null,
      expiresAt: null,
    },
  });
}

async function post(path: string, body: Record<string, unknown>) {
  const json = JSON.stringify(body);
  const res = await app().request(`/api/hub${path}`, {
    method: "POST",
    headers: {
      authorization: "Bearer synap_test",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(json)),
    },
    body: json,
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const DOORS = [
  ["/connectors/connect", { provider: "google-mail" }],
  ["/connectors/session", { providerId: "google-mail" }],
] as const;

const PUBLIC_URL = process.env.PUBLIC_URL;
beforeAll(() => {
  process.env.PUBLIC_URL = "https://pod.example.test";
});
afterAll(() => {
  if (PUBLIC_URL === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = PUBLIC_URL;
});

beforeEach(() => {
  vi.clearAllMocks();
  h.createSession.mockResolvedValue({
    redirectUrl: "https://connect.example.test/session",
    sessionToken: "tok",
  });
  h.listConnections.mockResolvedValue({ ok: true, connections: [] });
  h.resolveBroker.mockResolvedValue({
    ok: true,
    broker: {
      mode: "nango",
      listIntegrationsResult: async () => ({
        ok: true,
        integrations: [
          {
            uniqueKey: "google-mail",
            provider: "google-mail",
            displayName: "Gmail",
          },
        ],
      }),
      listConnectionsResult: (...a: unknown[]) => h.listConnections(...a),
      createSession: (...a: unknown[]) => h.createSession(...a),
    },
  });
});

function expectNeedsPerson(r: {
  status: number;
  body: Record<string, unknown>;
}) {
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.status).toBe("needs_person");
  expect(r.body.provider).toBe("google-mail");
  // The pod-admin Add-a-source service step for that service
  // (`sourcesConnectUrl`): never `/accounts/connect` and never `/connect`
  // (which mints keys).
  const url = new URL(String(r.body.connectUrl));
  expect(url.pathname).toBe("/sources/add");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    step: "service",
    service: "google-mail",
  });
  expect(String(r.body.message)).toContain(String(r.body.connectUrl));
  expect(r.body.ask).toEqual({
    mode: "provide",
    provide: { kind: "connection", service: "google-mail" },
  });
  // The pod's one ask contract accepts it as posted (room post, slot ask).
  expect(AskSchema.safeParse(r.body.ask).success).toBe(true);
  expect(String(r.body.message)).not.toMatch(/nothing to ask for/);
  // Nothing was minted, listed or reconciled for the caller.
  expect(h.resolveBroker).not.toHaveBeenCalled();
  expect(h.createSession).not.toHaveBeenCalled();
  expect(h.listConnections).not.toHaveBeenCalled();
}

describe("an agent or a limited key asks the person to connect", () => {
  it.each(DOORS)(
    "%s: the AI preset's key gets needs_person, never a session",
    async (path, body) => {
      asKey(AI_PRESET, "agent");
      expectNeedsPerson(await post(path, body));
    }
  );

  it.each(DOORS)(
    "%s: an agent's unbounded key asks too",
    async (path, body) => {
      asKey(FULL, "agent");
      expectNeedsPerson(await post(path, body));
    }
  );

  it.each(DOORS)(
    "%s: a limited key held by a person asks too",
    async (path, body) => {
      asKey(grantRow({ workspaceIds: ["ws-1"] }), "human");
      expectNeedsPerson(await post(path, body));
    }
  );

  it("an agent naming no service is told how to find one", async () => {
    asKey(AI_PRESET, "agent");
    const r = await post("/connectors/connect", {});
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("PROVIDER_REQUIRED");
    expect(h.createSession).not.toHaveBeenCalled();
  });
});

describe("CONTROL: the person's own unbounded key starts the connection", () => {
  it("/connectors/connect answers setup_required with the broker's session", async () => {
    asKey(FULL, "human");
    const r = await post("/connectors/connect", { provider: "google-mail" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe("setup_required");
    expect(r.body.redirectUrl).toBe("https://connect.example.test/session");
    expect(h.createSession).toHaveBeenCalledTimes(1);
  });

  it("/connectors/session answers the broker's session", async () => {
    asKey(FULL, "human");
    const r = await post("/connectors/session", { providerId: "google-mail" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.redirectUrl).toBe("https://connect.example.test/session");
    expect(h.createSession).toHaveBeenCalledTimes(1);
  });
});
