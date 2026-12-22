/**
 * `POST /api/provision/update-settings`: the Control Plane sets the pod's
 * update channel. Real route + the real shared writer (`applyPodUpdateSettings`,
 * the same one the owner's PUT uses); the DB, the host file and the issuer
 * door are stubbed. Catches: a token for another pod, an unsigned call, or an
 * unreadable stored setting changing the channel; a second writer that drops
 * the owner's `auto` choice.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  jwtOk: true,
  jwtOpts: [] as unknown[],
  claims: {} as Record<string, unknown>,
  link: undefined as unknown,
  stored: undefined as unknown,
  readFails: false,
  writes: [] as unknown[],
  hostWrites: [] as unknown[],
  audits: [] as unknown[],
}));

vi.mock("@synap-core/core", () => {
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  return { createLogger: () => log };
});
vi.mock("bcrypt", () => ({ default: {} }));
vi.mock("./pod-updates-deps.js", () => ({
  readPodUpdateSettingsRaw: async () => h.stored,
  podUpdatesDeps: {
    readSettingsRaw: async () => {
      if (h.readFails) throw new Error("db down");
      return h.stored;
    },
    writeSettings: async (next: unknown) => {
      h.writes.push(next);
    },
    writeHostSetting: async (setting: unknown) => {
      h.hostWrites.push(setting);
    },
    warn() {},
    audit: async (entry: unknown) => {
      h.audits.push(entry);
    },
  },
}));
vi.mock("./provision-intelligence-probe.js", () => ({
  probeIntelligenceService: async () => ({ reachable: false }),
}));
vi.mock("@synap/auth", () => ({
  courierStatus: () => ({}),
  getSession: async () => null,
}));
vi.mock("./account-recovery-deps.js", () => ({
  findAccountByIdentity: async () => null,
  isPodAdmin: async () => false,
}));
vi.mock("@synap/api", () => ({
  podAudience: () => process.env.PUBLIC_URL?.replace(/\/+$/, "") || null,
  attachFullAccessGrant: vi.fn(),
  encryptServiceKey: vi.fn(),
  describeServingIntelligence: vi.fn(),
  envIntelligenceEndpoint: vi.fn(),
  getSyncGenerationState: vi.fn(),
  resolveServiceKey: vi.fn(),
  podResourcesStatus: vi.fn(),
  verifyTrustedIssuerJwt: vi.fn(async (_t: string, opts: unknown) => {
    h.jwtOpts.push(opts);
    return h.jwtOk ? { iss: "https://api.synap.live", ...h.claims } : null;
  }),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  return databaseMock(importOriginal, {
    getDb: async () => ({}),
    readControlPlaneLink: async () => h.link,
    readControlPlaneEntitlement: async () => null,
    readControlPlaneEntitlementSync: async () => null,
    TrustedIssuerService: vi.fn(),
  });
});
vi.mock("@synap/database/api-key-revocation", () => ({
  revokeApiKeys: vi.fn(),
}));
vi.mock("@synap/database/schema", () => ({
  workspaces: {},
  intelligenceServices: {},
  apiKeys: {},
}));

const { provisionRouter } = await import("./provision.js");
process.env.PUBLIC_URL = "https://pod.example.com";

function post(auth: string | null = "Bearer cp-signed") {
  return provisionRouter.request("/update-settings", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

beforeEach(() => {
  h.jwtOk = true;
  h.jwtOpts = [];
  h.claims = { type: "update-settings", podId: "pod-1", channel: "fast" };
  h.link = {
    podId: "pod-1",
    url: "https://api.synap.live",
    issuer: "https://api.synap.live",
    since: "2026-10-01T00:00:00Z",
    source: "enrollment",
  };
  h.stored = { auto: false, channel: "stable" };
  h.readFails = false;
  h.writes = [];
  h.hostWrites = [];
  h.audits = [];
});

describe("POST /api/provision/update-settings", () => {
  it("sets the channel through the shared writer, keeping the owner's auto", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, channel: "fast" });
    expect(h.writes).toEqual([{ auto: false, channel: "fast" }]);
    expect(h.hostWrites).toEqual([
      { auto: false, channel: "fast", explicit: true },
    ]);
    // The same audit row as the owner's PUT, the Control Plane as the actor.
    expect(h.audits).toEqual([
      {
        userId: "control-plane",
        change: "pod_updates.settings_changed",
        data: {
          actor: "control-plane",
          issuer: "https://api.synap.live",
          from: { auto: false, channel: "stable" },
          to: { auto: false, channel: "fast" },
        },
      },
    ]);
    expect(h.jwtOpts[0]).toMatchObject({
      pinnedIssuer: "https://api.synap.live",
      audience: "https://pod.example.com",
      expectedType: "update-settings",
    });
  });

  it("no Bearer token: 401, nothing written", async () => {
    expect((await post(null)).status).toBe(401);
    expect(h.writes).toEqual([]);
  });

  it("a token the issuer door refuses: 401, nothing written", async () => {
    h.jwtOk = false;
    expect((await post()).status).toBe(401);
    expect(h.writes).toEqual([]);
  });

  it("a token for another pod: 403, nothing written", async () => {
    h.claims = { type: "update-settings", podId: "pod-2", channel: "fast" };
    expect((await post()).status).toBe(403);
    expect(h.writes).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it("a pod with no Control Plane link: 403, nothing written", async () => {
    h.link = null;
    expect((await post()).status).toBe(403);
    expect(h.writes).toEqual([]);
  });

  it("a channel that is not stable|fast: 400, nothing written", async () => {
    h.claims = { type: "update-settings", podId: "pod-1", channel: "source" };
    expect((await post()).status).toBe(400);
    expect(h.writes).toEqual([]);
  });

  it("an unreadable stored setting: 503, nothing written", async () => {
    h.readFails = true;
    expect((await post()).status).toBe(503);
    expect(h.writes).toEqual([]);
  });
});
