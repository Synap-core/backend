/**
 * The team's choice of tools, enforced at the connect doors (founder, 29 Dec
 * 2026). The rule itself (`teamToolRefusal`: member vs owner/admin, offered vs
 * not, never set) is proven on a real database in
 * connectors/team-tools.pglite.test.ts; here the REAL hub auth door and the
 * REAL connector routes show what each door does with its answer.
 *
 * Rows, each ruling out a wrong implementation:
 *  - the person's own key, tool not offered: 403 `TOOL_NOT_OFFERED` with a
 *    plain sentence at BOTH start-a-connection doors, and the broker is never
 *    asked for a session (rules out a check only on the screen);
 *  - a limited key held by a person (an app's token) asking the person to
 *    connect: the same 403, with no pod-admin link handed out (rules out a
 *    link to a page that would refuse);
 *  - an agent only asks: never refused here (the person's own door is);
 *  - an account already connected still answers `connected`, whatever the
 *    setting (rules out cutting existing connections off);
 *  - a replaced account (forced reconnect) is not refused;
 *  - the provider picker a member is shown lists the offered tools and the
 *    accounts they already hold.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";

const h = vi.hoisted(() => ({
  getApiKeyStatus: vi.fn(),
  grantRows: [] as Array<Record<string, unknown>>,
  userType: "human" as "agent" | "human",
  resolveBroker: vi.fn(),
  createSession: vi.fn(),
  listConnections: vi.fn(),
  refusal: vi.fn(),
  readTeamTools: vi.fn(),
  isPodAdmin: vi.fn(),
  appReturnFor: vi.fn(),
  awaiting: vi.fn(),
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
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: async () => h.grantRows }),
        }),
      }),
    },
  };
});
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
vi.mock("../../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: (...a: unknown[]) => h.resolveBroker(...a),
}));
vi.mock("../../../connectors/materialize-tools.js", () => ({
  materializeConnectorTools: async () => ({ unlocked: [], synced: 0 }),
  providersAwaitingInstall: (...a: unknown[]) => h.awaiting(...a),
}));
vi.mock("../../../services/capabilities/capability-nango-sync.js", () => ({
  disconnectOwnedConnection: vi.fn(),
  reconcileLiveConnections: vi.fn(async () => undefined),
}));
vi.mock("../../../connectors/team-tools.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  teamToolRefusal: (...a: unknown[]) => h.refusal(...a),
  readTeamTools: () => h.readTeamTools(),
}));
// A key naming an app is classified against the apps table; here it is a
// plain limited key held by a person (adopted by the auth door).
vi.mock("../../../services/app-person-token.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  classifyAppPersonKey: async (a: { grant: unknown }) => ({
    kind: "person",
    grant: a.grant,
  }),
}));
vi.mock("../../../connectors/app-return.js", () => ({
  appReturnFor: (...a: unknown[]) => h.appReturnFor(...a),
}));
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: (...a: unknown[]) => h.isPodAdmin(...a),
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
const APP_TOKEN = grantRow({ workspaceIds: ["ws-1"], clientId: "app_1" });

const NOT_OFFERED = {
  code: "TOOL_NOT_OFFERED",
  error:
    "Your team has not offered google-mail yet. Ask a pod admin to switch it on in Sources.",
};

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

async function get(path: string) {
  const res = await app().request(`/api/hub${path}`, {
    headers: { authorization: "Bearer synap_test" },
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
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

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PUBLIC_URL = "https://pod.example.test";
  h.refusal.mockResolvedValue(null);
  h.isPodAdmin.mockResolvedValue(false);
  h.appReturnFor.mockResolvedValue(null);
  h.awaiting.mockResolvedValue(new Set<string>());
  h.readTeamTools.mockResolvedValue({
    restricted: false,
    offered: [],
    changedBy: null,
    changedAt: null,
  });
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
          { uniqueKey: "slack", provider: "slack", displayName: "Slack" },
          { uniqueKey: "notion", provider: "notion", displayName: "Notion" },
        ],
      }),
      listConnectionsResult: (...a: unknown[]) => h.listConnections(...a),
      createSession: (...a: unknown[]) => h.createSession(...a),
    },
  });
});

describe("a tool the team has not offered", () => {
  it.each(DOORS)(
    "%s: the person's own key is refused, nothing is started",
    async (path, body) => {
      h.refusal.mockResolvedValue(NOT_OFFERED);
      asKey(FULL, "human");
      const r = await post(path, body);
      expect(r.status).toBe(403);
      expect(r.body).toEqual(NOT_OFFERED);
      expect(h.refusal).toHaveBeenCalledWith("the-person", "google-mail");
      expect(h.createSession).not.toHaveBeenCalled();
    }
  );

  it.each(DOORS)(
    "%s: a limited key held by a person (an app) is refused before any link is handed out",
    async (path, body) => {
      h.refusal.mockResolvedValue(NOT_OFFERED);
      asKey(APP_TOKEN, "human");
      const r = await post(path, body);
      expect(r.status).toBe(403);
      expect(r.body).toEqual(NOT_OFFERED);
      expect(r.body.connectUrl).toBeUndefined();
      expect(h.createSession).not.toHaveBeenCalled();
    }
  );

  it.each(DOORS)(
    "%s: an agent only asks the person: not refused here",
    async (path, body) => {
      h.refusal.mockResolvedValue(NOT_OFFERED);
      asKey(AI_PRESET, "agent");
      const r = await post(path, body);
      expect(r.status).toBe(200);
      expect(r.body.status).toBe("needs_person");
      expect(h.refusal).not.toHaveBeenCalled();
    }
  );
});

describe("a tool the team offers, or a pod that never chose", () => {
  it.each(DOORS)(
    "%s: the person gets the broker's session",
    async (path, body) => {
      asKey(FULL, "human");
      const r = await post(path, body);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.redirectUrl).toBe("https://connect.example.test/session");
      expect(h.createSession).toHaveBeenCalledTimes(1);
    }
  );

  it.each(DOORS)(
    "%s: an app's token is handed the pod-admin link",
    async (path, body) => {
      asKey(APP_TOKEN, "human");
      const r = await post(path, body);
      expect(r.status).toBe(200);
      expect(r.body.status).toBe("needs_person");
      expect(String(r.body.connectUrl)).toContain("/sources/add");
    }
  );
});

describe("accounts already connected keep working", () => {
  it("/connectors/connect still says connected, whatever the setting", async () => {
    h.refusal.mockResolvedValue(NOT_OFFERED);
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [
        {
          connectionId: "c1",
          provider: "google-mail",
          userId: "the-person",
          createdAt: null,
        },
      ],
    });
    asKey(FULL, "human");
    const r = await post("/connectors/connect", { provider: "google-mail" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe("connected");
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it("a forced reconnect of the one account they hold is not refused", async () => {
    h.refusal.mockResolvedValue(NOT_OFFERED);
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [
        {
          connectionId: "c1",
          provider: "google-mail",
          userId: "the-person",
          createdAt: null,
          hasError: true,
        },
      ],
    });
    asKey(FULL, "human");
    const r = await post("/connectors/connect", {
      provider: "google-mail",
      forceReauth: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe("setup_required");
    expect(h.createSession).toHaveBeenCalledTimes(1);
  });
});

describe("the picker a member is shown", () => {
  it("lists the offered tools and the accounts already held, not the rest", async () => {
    h.readTeamTools.mockResolvedValue({
      restricted: true,
      offered: ["google-mail"],
      changedBy: "admin",
      changedAt: "2026-12-29T00:00:00.000Z",
    });
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [
        {
          connectionId: "c2",
          provider: "slack",
          userId: "the-person",
          createdAt: null,
        },
      ],
    });
    asKey(FULL, "human");
    const r = await post("/connectors/connect", {});
    expect(r.body.status).toBe("provider_required");
    expect(
      (r.body.providers as Array<{ id: string }>).map((p) => p.id)
    ).toEqual(["google-mail", "slack"]);
    h.readTeamTools.mockResolvedValue({
      restricted: true,
      offered: [],
      changedBy: "admin",
      changedAt: "2026-12-29T00:00:00.000Z",
    });
    const none = await post("/connectors/connect", {});
    expect(
      (none.body.providers as Array<{ id: string }>).map((p) => p.id)
    ).toEqual(["slack"]);
  });
});

describe("GET /connectors/providers for an app's token", () => {
  const RESTRICTED = {
    restricted: true,
    offered: ["google-mail"],
    changedBy: "admin",
    changedAt: "2026-12-29T00:00:00.000Z",
  };
  const conn = (provider: string, over: Record<string, unknown> = {}) => ({
    connectionId: `conn-${provider}`,
    provider,
    userId: "the-person",
    createdAt: null,
    ...over,
  });
  type Tool = { id: string; name: string; state: string; connectUrl: string };
  const toolsOf = (r: { body: Record<string, unknown> }) =>
    r.body.providers as Tool[];

  it("lists only the offered tools, and the accounts the person holds, with exactly four fields", async () => {
    h.readTeamTools.mockResolvedValue(RESTRICTED);
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [conn("slack")],
    });
    asKey(APP_TOKEN, "human");
    const r = await get("/connectors/providers");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.nangoStatus).toBe("ok");
    const tools = toolsOf(r);
    expect(tools.map((t) => [t.id, t.state])).toEqual([
      ["google-mail", "not_connected"],
      ["slack", "connected"],
    ]);
    for (const t of tools) {
      expect(Object.keys(t).sort()).toEqual([
        "connectUrl",
        "id",
        "name",
        "state",
      ]);
      expect(t.name.length).toBeGreaterThan(0);
      const url = new URL(t.connectUrl);
      expect(url.pathname).toBe("/sources/add");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        step: "service",
        service: t.id,
      });
    }
    // Nothing of any account: no connection id, no user, no provider key.
    expect(JSON.stringify(r.body)).not.toMatch(
      /conn-slack|the-person|connectionId|userId/
    );
  });

  it("says expired for an account whose credential died, and connected while any account works", async () => {
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [
        conn("slack", { hasError: true }),
        conn("google-mail", { hasError: true }),
        conn("google-mail", { connectionId: "conn-2" }),
      ],
    });
    asKey(APP_TOKEN, "human");
    const r = await get("/connectors/providers");
    const byId = Object.fromEntries(toolsOf(r).map((t) => [t.id, t.state]));
    expect(byId).toEqual({
      "google-mail": "connected",
      slack: "expired",
      notion: "not_connected",
    });
  });

  it("says a connected account waits for an admin with an extra optional field, state stays connected", async () => {
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [conn("google-mail"), conn("slack")],
    });
    h.awaiting.mockResolvedValue(new Set(["google-mail"]));
    asKey(APP_TOKEN, "human");
    const r = await get("/connectors/providers");
    const rows = r.body.providers as Array<Record<string, unknown>>;
    const gmail = rows.find((t) => t.id === "google-mail")!;
    const slack = rows.find((t) => t.id === "slack")!;
    // Same three-valued state an older app already reads.
    expect(gmail.state).toBe("connected");
    expect(gmail.awaitingAdmin).toBe(true);
    expect("awaitingAdmin" in slack).toBe(false);
    // Only the account is named: nothing of the proposal leaks.
    expect(JSON.stringify(gmail)).not.toMatch(/proposal/i);
  });

  it("never says waiting for a tool that is not connected, and a failed read adds nothing", async () => {
    h.awaiting.mockResolvedValueOnce(new Set(["notion"]));
    asKey(APP_TOKEN, "human");
    let rows = (await get("/connectors/providers")).body.providers as Array<
      Record<string, unknown>
    >;
    expect("awaitingAdmin" in rows.find((t) => t.id === "notion")!).toBe(false);
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [conn("slack")],
    });
    h.awaiting.mockRejectedValueOnce(new Error("catalog down"));
    const r = await get("/connectors/providers");
    expect(r.status).toBe(200);
    rows = r.body.providers as Array<Record<string, unknown>>;
    expect(rows.find((t) => t.id === "slack")!.state).toBe("connected");
    expect("awaitingAdmin" in rows.find((t) => t.id === "slack")!).toBe(false);
  });

  it("a pod that never chose lists every tool", async () => {
    asKey(APP_TOKEN, "human");
    const r = await get("/connectors/providers");
    expect(toolsOf(r).map((t) => t.id)).toEqual([
      "google-mail",
      "slack",
      "notion",
    ]);
  });

  it("a pod admin's app sees the team's list too, not every tool", async () => {
    h.readTeamTools.mockResolvedValue(RESTRICTED);
    h.isPodAdmin.mockResolvedValue(true);
    asKey(APP_TOKEN, "human");
    expect(
      toolsOf(await get("/connectors/providers")).map((t) => t.id)
    ).toEqual(["google-mail"]);
  });

  it("sends the person back to the app that asked, when its address is registered", async () => {
    h.appReturnFor.mockResolvedValue("https://menteo.example/after");
    asKey(APP_TOKEN, "human");
    const r = await get(
      `/connectors/providers?return=${encodeURIComponent("https://menteo.example/after")}`
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(h.appReturnFor).toHaveBeenCalledWith(
      "app_1",
      "https://menteo.example/after"
    );
    const url = new URL(toolsOf(r)[0]!.connectUrl);
    expect(url.searchParams.get("return")).toBe("https://menteo.example/after");
    expect(url.searchParams.get("app")).toBe("app_1");
  });

  it("refuses a return address the app did not register, and lists nothing", async () => {
    h.appReturnFor.mockResolvedValue(null);
    asKey(APP_TOKEN, "human");
    const r = await get(
      `/connectors/providers?return=${encodeURIComponent("https://evil.example/")}`
    );
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("RETURN_NOT_REGISTERED");
    expect(r.body.providers).toBeUndefined();
  });

  it("CONTROL: a person's own key, an agent's key keep the connection-level answer", async () => {
    h.readTeamTools.mockResolvedValue(RESTRICTED);
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [conn("slack")],
    });
    for (const [row, who] of [
      [FULL, "human"],
      [AI_PRESET, "agent"],
    ] as const) {
      asKey(row, who);
      const r = await get("/connectors/providers");
      const slack = (r.body.providers as Array<Record<string, unknown>>).find(
        (p) => p.id === "slack"
      );
      expect(slack).toMatchObject({
        connected: true,
        connectionId: "conn-slack",
      });
      expect(slack?.state).toBeUndefined();
    }
  });
});
