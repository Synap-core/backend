/**
 * Which issuer the Control Plane doors of `provision.ts` accept, read from the
 * pod's link: the issuer it records, or, when it records none, the issuer the
 * pod approved as its Control Plane (full scope set). The same with no link yet.
 *
 * The issuer door is REAL (`verifyTrustedIssuerJwt` from the api source, ES256
 * keys and signatures); the network (JWKS, DNS), the trusted-issuer registry,
 * the receipt store and the database are stubbed. Catches a door that stops
 * telling the pod's Control Plane from an issuer approved only for an app, and
 * one that refuses a Control Plane the link names.
 */
import crypto from "node:crypto";
import { Hono } from "hono";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const CP = "https://cp.example.test";
const APP = "https://app.example.test";
const POD = "https://pod.example.com";

interface RegistryRow {
  id: string;
  status: string;
  allowedScopes: readonly string[];
}

const h = vi.hoisted(() => ({
  link: null as unknown,
  registry: new Map<string, unknown>(),
  jwks: new Map<string, unknown[]>(),
  writes: [] as unknown[],
  // A pod admin's session, when set.
  admin: false,
  fetch: undefined as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("@synap-core/core", async (importOriginal) => {
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  return {
    ...(await importOriginal<typeof import("@synap-core/core")>()),
    createLogger: () => log,
  };
});
vi.mock("bcrypt", () => ({ default: {} }));
vi.mock("./pod-updates-deps.js", () => ({
  readPodUpdateSettingsRaw: async () => ({ auto: false, channel: "stable" }),
  podUpdatesDeps: {
    readSettingsRaw: async () => ({ auto: false, channel: "stable" }),
    writeSettings: async (next: unknown) => {
      h.writes.push(next);
    },
    writeHostSetting: async () => {},
    warn() {},
    audit: async () => {},
  },
}));
vi.mock("./provision-intelligence-probe.js", () => ({
  probeIntelligenceService: async () => ({ reachable: false }),
}));
vi.mock("@synap/auth", () => ({
  courierStatus: () => ({}),
  getSession: async () =>
    h.admin ? { identity: { id: "admin-identity" } } : null,
}));
vi.mock("./account-recovery-deps.js", () => ({
  findAccountByIdentity: async () => (h.admin ? { userId: "admin" } : null),
  isPodAdmin: async () => h.admin,
}));
vi.mock(
  "../../../../packages/api/src/utils/issuer-url-safety.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolvePublicIssuerEndpoint: async (issuerUrl: string) => {
      const { hostname } = new URL(issuerUrl);
      return {
        issuerUrl,
        hostname,
        hostHeader: hostname,
        address: "93.184.216.34",
        family: 4,
        port: 443,
        jwksPath: "/.well-known/jwks.json",
      };
    },
  })
);
vi.mock("node:https", () => ({
  request: (
    options: { headers?: Record<string, string> },
    callback: (res: unknown) => void
  ) => {
    const host = options.headers?.Host ?? options.headers?.host ?? "";
    const body = Buffer.from(JSON.stringify({ keys: h.jwks.get(host) ?? [] }));
    let onData: ((chunk: Buffer) => void) | undefined;
    const res = {
      statusCode: 200,
      headers: {},
      destroy() {},
      resume() {},
      on(event: string, listener: (chunk: Buffer) => void) {
        if (event === "data") onData = listener;
        return res;
      },
      once(event: string, listener: () => void) {
        if (event === "end")
          queueMicrotask(() => {
            onData?.(body);
            listener();
          });
        return res;
      },
    };
    callback(res);
    return { destroy() {}, end() {}, once() {}, on() {}, setTimeout() {} };
  },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  return databaseMock(importOriginal, {
    getDb: async () => ({
      query: { workspaces: { findFirst: async () => undefined } },
    }),
    readControlPlaneLink: async () => h.link,
    TrustedIssuerService: class {
      async getByUrl(url: string) {
        return h.registry.get(url) ?? null;
      }
      async list() {
        return [];
      }
    },
    consumeFederatedAssertionReceipt: async () => "consumed",
  });
});
vi.mock("@synap/database/api-key-revocation", () => ({
  revokeApiKeys: vi.fn(),
}));
vi.mock("@synap/api", async () => {
  const door =
    await import("../../../../packages/api/src/utils/jwks-client.js");
  return {
    podAudience: door.podAudience,
    verifyTrustedIssuerJwt: door.verifyTrustedIssuerJwt,
    attachFullAccessGrant: vi.fn(),
    encryptServiceKey: vi.fn(),
    describeServingIntelligence: vi.fn(),
    envIntelligenceEndpoint: vi.fn(),
    getSyncGenerationState: vi.fn(),
    resolveServiceKey: vi.fn(),
    podResourcesStatus: vi.fn(),
  };
});

process.env.PUBLIC_URL = POD;
const { CONTROL_PLANE_ISSUER_SCOPES } = await import("@synap/database");
const { clearJwksCache } =
  await import("../../../../packages/api/src/utils/jwks-client.js");
const { podDiagnosticsReader, provisionRouter } =
  await import("./provision.js");

const app = new Hono().route("/", provisionRouter).get("/reader", async (c) => {
  const reader = await podDiagnosticsReader(c);
  return c.json({ reader }, reader === "details" ? 200 : 401);
});

const keys = new Map(
  [CP, APP].map((issuer) => [
    issuer,
    crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }),
  ])
);

function call(
  door: { method: string; path: string; type: string },
  issuer: string
) {
  const token = jwt.sign(
    {
      iss: issuer,
      aud: POD,
      jti: crypto.randomUUID(),
      type: door.type,
      podId: "pod-1",
      channel: "fast",
    },
    keys.get(issuer)!.privateKey,
    { algorithm: "ES256", keyid: issuer, expiresIn: "5m" }
  );
  return app.request(door.path, {
    method: door.method,
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** `accepted`: the door's answer once the issuer passed, with nothing stored. */
const DOORS = [
  {
    method: "POST",
    path: "/update-settings",
    type: "update-settings",
    accepted: 200,
  },
  // Past the issuer: the token names no intelligence URL.
  {
    method: "POST",
    path: "/register-intelligence",
    type: "provision",
    accepted: 400,
  },
  // Past the issuer: no workspace to reset.
  {
    method: "POST",
    path: "/reset-intelligence",
    type: "provision",
    accepted: 404,
  },
  {
    method: "POST",
    path: "/validate-credentials",
    type: "provision",
    accepted: 200,
  },
  { method: "GET", path: "/debug", type: "pod-status", accepted: 200 },
  // The reader shared by `/status` and `/diagnose-intelligence`.
  { method: "GET", path: "/reader", type: "pod-status", accepted: 200 },
];

/** The same answer on a pod with no link: some doors then say it has none. */
const PAST_WITH_NO_LINK: Record<string, number> = {
  "/update-settings": 403,
  "/register-intelligence": 400,
  "/reset-intelligence": 409,
  "/validate-credentials": 409,
  "/debug": 200,
  "/reader": 200,
};

const approve = (issuer: string, allowedScopes: readonly string[]) =>
  h.registry.set(issuer, {
    id: `row-${issuer}`,
    status: "approved",
    allowedScopes,
  } satisfies RegistryRow);

const linkWith = (issuer: string | null) => {
  h.link = {
    podId: "pod-1",
    url: CP,
    issuer,
    since: null,
    source: "enrollment",
  };
};

beforeEach(() => {
  clearJwksCache();
  h.writes = [];
  h.admin = false;
  h.fetch = vi.fn(async () => Response.json({ version: "v1" }));
  vi.stubGlobal("fetch", h.fetch);
  h.registry.clear();
  approve(CP, CONTROL_PLANE_ISSUER_SCOPES);
  // An issuer approved for an app connection holds no issuer-wide scope.
  approve(APP, []);
  for (const [issuer, pair] of keys) {
    h.jwks.set(new URL(issuer).hostname, [
      {
        ...pair.publicKey.export({ format: "jwk" }),
        kid: issuer,
        alg: "ES256",
        use: "sig",
      },
    ]);
  }
});

describe.each(DOORS)("$method $path", (door) => {
  it("a link with no issuer: accepts the approved Control Plane", async () => {
    linkWith(null);
    expect((await call(door, CP)).status).toBe(door.accepted);
  });

  it("a link with no issuer: refuses an issuer approved for an app", async () => {
    linkWith(null);
    expect((await call(door, APP)).status).toBe(401);
    expect(h.writes).toEqual([]);
  });

  it("a link that names its issuer: accepts it whatever its scopes, and no other", async () => {
    linkWith(CP);
    approve(CP, ["auth:exchange-user", "identity:link-user"]);
    expect((await call(door, CP)).status).toBe(door.accepted);
    approve(APP, CONTROL_PLANE_ISSUER_SCOPES);
    expect((await call(door, APP)).status).toBe(401);
  });

  it("no link yet: accepts the approved Control Plane", async () => {
    h.link = null;
    expect((await call(door, CP)).status).toBe(PAST_WITH_NO_LINK[door.path]);
  });

  it("no link yet: refuses an issuer approved with fewer scopes", async () => {
    h.link = null;
    approve(CP, ["auth:exchange-user", "identity:link-user"]);
    expect((await call(door, CP)).status).toBe(401);
    expect((await call(door, APP)).status).toBe(401);
    expect(h.writes).toEqual([]);
  });
});

it("a refused key delivery to a pod with no link says what to approve", async () => {
  h.link = null;
  const res = await call(DOORS[1]!, APP);
  expect(await res.json()).toMatchObject({
    error: expect.stringContaining("every permission in pod admin"),
  });
});

describe("GET /debug", () => {
  const door = { method: "GET", path: "/debug", type: "pod-status" };

  it("refuses an approved issuer that is not the pod's Control Plane, with nothing probed", async () => {
    linkWith(CP);
    approve(APP, CONTROL_PLANE_ISSUER_SCOPES);
    const res = await call(door, APP);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("refuses a call with no credential, with nothing probed", async () => {
    linkWith(CP);
    const res = await app.request("/debug");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("gives the pod's Control Plane the details", async () => {
    linkWith(CP);
    const res = await call(door, CP);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ kratos: { healthy: true } });
  });

  it("gives a pod admin's session the details", async () => {
    linkWith(CP);
    h.admin = true;
    const res = await app.request("/debug", {
      headers: { cookie: "ory_kratos_session=test" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ kratos: { healthy: true } });
  });
});
