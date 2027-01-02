/**
 * `POST /api/provision/pod-apps-status` and `/pod-app-renew`: what the route
 * itself owns. The issuer door is REAL (`verifyTrustedIssuerJwt`, ES256), with
 * the network, the trusted-issuer registry and the receipt store stubbed; the
 * renewal service is stubbed (its refusals run on PGlite in
 * `packages/api/src/services/pod-app.connections.pglite.test.ts`). Catches: a
 * token of another purpose or for another pod, a token used twice, a refusal
 * without its code, a renewal with no audit row.
 */
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const CP = "https://cp.example.test";
const POD = "https://pod.example.com";
const APP = "https://studio.example.com/.well-known/synap-client.json";

const h = vi.hoisted(() => ({
  jwks: [] as unknown[],
  receipts: new Set<string>(),
  renewals: [] as unknown[],
  audits: [] as unknown[],
  result: undefined as unknown,
  status: {
    managed: true,
    managerMayRenew: true,
    apps: [] as unknown[],
  },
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
  readPodUpdateSettingsRaw: async () => undefined,
  podUpdatesDeps: {},
}));
vi.mock("./provision-intelligence-probe.js", () => ({
  probeIntelligenceService: async () => ({ reachable: false }),
}));
vi.mock("@synap/auth", () => ({
  courierStatus: () => ({}),
  getSession: async () => null,
}));
vi.mock("./account-recovery-deps.js", () => ({
  audit: async (entry: unknown) => {
    h.audits.push(entry);
  },
  findAccountByIdentity: async () => null,
  isPodAdmin: async () => false,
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
  request: (_options: unknown, callback: (res: unknown) => void) => {
    const body = Buffer.from(JSON.stringify({ keys: h.jwks }));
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
    getDb: async () => ({}),
    readControlPlaneLink: async () => ({
      podId: "pod-1",
      url: CP,
      issuer: CP,
      since: null,
      source: "enrollment",
    }),
    TrustedIssuerService: class {
      async getByUrl() {
        return { id: "row-cp", status: "approved", allowedScopes: [] };
      }
    },
    consumeFederatedAssertionReceipt: async ({ jti }: { jti: string }) => {
      if (h.receipts.has(jti)) return "replayed";
      h.receipts.add(jti);
      return "consumed";
    },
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
    podAppsStatusForManager: async () => h.status,
    renewPodAppForManager: async (input: unknown) => {
      h.renewals.push(input);
      return h.result;
    },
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
const { provisionRouter } = await import("./provision.js");

const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
h.jwks = [
  {
    ...pair.publicKey.export({ format: "jwk" }),
    kid: CP,
    alg: "ES256",
    use: "sig",
  },
];

const sign = (claims: Record<string, unknown>) =>
  jwt.sign(
    { iss: CP, aud: POD, jti: crypto.randomUUID(), podId: "pod-1", ...claims },
    pair.privateKey,
    { algorithm: "ES256", keyid: CP, expiresIn: "5m" }
  );

const post = (path: string, token: string) =>
  provisionRouter.request(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });

const renewToken = (claims: Record<string, unknown> = {}) =>
  sign({
    type: "pod-app-renew",
    clientId: APP,
    documentSha256: "sha-2",
    ...claims,
  });

beforeEach(() => {
  h.receipts.clear();
  h.renewals = [];
  h.audits = [];
  h.result = { ok: true, managerUserId: "manager-1", fromSha256: "sha-1" };
});

describe("POST /api/provision/pod-app-renew", () => {
  it("renews, writes the audit row, and takes the token once", async () => {
    const token = renewToken();
    const res = await post("/pod-app-renew", token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      clientId: APP,
      documentSha256: "sha-2",
    });
    expect(h.renewals).toEqual([{ clientId: APP, documentSha256: "sha-2" }]);
    expect(h.audits).toEqual([
      {
        userId: "control-plane",
        change: "pod_app.renewed",
        data: {
          actor: "control-plane",
          issuer: CP,
          onBehalfOf: "manager-1",
          clientId: APP,
          from: "sha-1",
          to: "sha-2",
        },
      },
    ]);

    expect((await post("/pod-app-renew", token)).status).toBe(401);
    expect(h.renewals).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
  });

  it.each([
    ["pod_not_managed", 403],
    ["renewal_turned_off", 403],
    ["manager_not_admin", 403],
    ["app_not_approved", 404],
    ["app_has_no_document", 409],
    ["document_unreadable", 409],
    ["document_changed", 409],
    ["nothing_to_renew", 409],
  ])("refusal %s answers %i with its code", async (code, status) => {
    h.result = { ok: false, code };
    const res = await post("/pod-app-renew", renewToken());
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code });
    expect(h.audits).toEqual([]);
  });

  it("another purpose, another pod or missing claims renew nothing", async () => {
    const other = sign({ type: "update-settings" });
    expect((await post("/pod-app-renew", other)).status).toBe(401);
    const elsewhere = renewToken({ podId: "pod-2" });
    expect((await post("/pod-app-renew", elsewhere)).status).toBe(403);
    const bare = sign({ type: "pod-app-renew" });
    expect((await post("/pod-app-renew", bare)).status).toBe(400);
    expect(h.renewals).toEqual([]);
  });
});

describe("POST /api/provision/pod-apps-status", () => {
  it("answers the status to its own purpose only", async () => {
    const res = await post(
      "/pod-apps-status",
      sign({ type: "pod-apps-status" })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(h.status);
    expect((await post("/pod-apps-status", renewToken())).status).toBe(401);
  });
});
