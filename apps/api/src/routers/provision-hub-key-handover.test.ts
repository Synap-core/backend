/**
 * The pod hands the IS the Hub key it minted for it (lane L9).
 *
 * Before: `register-intelligence` returned the fresh key ONLY to its caller.
 * On the install path that caller is the installer, which kept nothing, so the
 * IS held no key for the pod and never synced its agents: a fresh pod
 * (menteo-test) had no orchestrator.
 *
 * Two halves:
 *   - the REAL `register-intelligence` handler hands the key it returned to
 *     the IS it registered (the hand-over helper is stubbed at its module edge,
 *     the database handle and JWT verification at theirs: `databaseMock`);
 *   - the REAL hand-over helper: the right door, the right credential, retried
 *     on a transient failure, final on a refusal (fetch and sleep injected).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@synap-core/core", async (importOriginal) => {
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  return {
    ...(await importOriginal<typeof import("@synap-core/core")>()),
    createLogger: () => log,
  };
});
vi.mock("bcrypt", () => ({ default: { hash: async () => "bcrypt-hash" } }));
vi.mock("./pod-updates-deps.js", () => ({
  readPodUpdateSettingsRaw: async () => undefined,
}));
vi.mock("./provision-intelligence-probe.js", () => ({
  probeIntelligenceService: vi.fn(async () => ({ reachable: false })),
}));
// provision.ts imports the account-recovery deps; the real module pulls
// @synap/jobs in, which this test's @synap/database stub cannot satisfy.
vi.mock("./account-recovery-deps.js", () => ({
  findAccountByIdentity: vi.fn(),
  isPodAdmin: vi.fn(),
}));
const SERVICE_KEY = "shub_service_key_0123456789";
vi.mock("@synap/api", () => ({
  podAudience: () => "https://pod.test.invalid",
  attachFullAccessGrant: vi.fn(async () => undefined),
  encryptServiceKey: () => "encrypted-blob",
  // The handler round-trips the encryption before writing.
  resolveServiceKey: () => "shub_service_key_0123456789",
  describeServingIntelligence: vi.fn(),
  envIntelligenceEndpoint: vi.fn(),
  getSyncGenerationState: vi.fn(),
  podResourcesStatus: vi.fn(),
  verifyTrustedIssuerJwt: vi.fn(),
}));

/** A drizzle stand-in: every chain resolves to one row. */
function chain(): unknown {
  const rows = [{ id: "row-1", settings: {} }];
  const p: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") {
        return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve(rows).then(res, rej);
      }
      return p;
    },
    apply: () => p,
  });
  return p;
}
/**
 * The db handle itself must not be thenable: `await getDb()` would adopt the
 * chain's rows as the handle. Every property is a fresh chain.
 */
function dbHandle(): unknown {
  const handler: ProxyHandler<object> = {
    get: (_t, prop) => (prop === "then" ? undefined : chain()),
  };
  return new Proxy({}, handler);
}
vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  return databaseMock(importOriginal, {
    getDb: async () => dbHandle(),
    readControlPlaneLink: async () => ({ issuer: "https://cp.test.invalid" }),
  });
});
vi.mock("@synap/database/api-key-revocation", () => ({
  revokeApiKeys: vi.fn(async () => undefined),
}));
const { mintIsHubKey, isHubKeyLive } = vi.hoisted(() => ({
  mintIsHubKey: vi.fn(),
  isHubKeyLive: vi.fn(),
}));
vi.mock("./provision-hub-key-mint.js", () => ({ mintIsHubKey, isHubKeyLive }));
let mintCount = 0;
function mintOk() {
  mintCount += 1;
  return {
    plaintext: `synap_hub_test_${String(mintCount).padStart(64, "0")}`,
    keyPrefix: "synap_hub_test_",
    apiKeyId: `key-${mintCount}`,
  };
}
const { handHubKeyToIntelligence } = vi.hoisted(() => ({
  handHubKeyToIntelligence: vi.fn(async () => ({
    delivered: true,
    attempts: 1,
  })),
}));
vi.mock("./provision-hub-key-handover.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  handHubKeyToIntelligence,
}));

const { provisionRouter } = await import("./provision.js");
type Handover = typeof import("./provision-hub-key-handover.js");
const real = await vi.importActual<Handover>("./provision-hub-key-handover.js");

const IS_URL = "https://intelligence.test.invalid";

async function register(claims: Record<string, unknown> | null) {
  const { verifyTrustedIssuerJwt } = await import("@synap/api");
  vi.mocked(verifyTrustedIssuerJwt).mockResolvedValue(claims as never);
  return provisionRouter.request("/register-intelligence", {
    method: "POST",
    headers: {
      Authorization: "Bearer cp-provision-jwt",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ serviceApiKey: SERVICE_KEY, serviceUrl: IS_URL }),
  });
}

const CLAIMS = {
  type: "provision",
  podId: "pod-1",
  controlPlaneUrl: "https://cp.test.invalid",
  intelligenceHubUrl: IS_URL,
};

beforeEach(async () => {
  handHubKeyToIntelligence.mockClear();
  mintCount = 0;
  mintIsHubKey.mockReset().mockImplementation(async () => mintOk());
  isHubKeyLive.mockReset().mockResolvedValue(true);
  const { attachFullAccessGrant } = await import("@synap/api");
  vi.mocked(attachFullAccessGrant).mockReset().mockResolvedValue(undefined);
});

describe("POST /register-intelligence hands the minted Hub key to the IS", () => {
  it("the key it returns goes to the IS it registered, under the IS service key", async () => {
    const res = await register({
      type: "provision",
      podId: "pod-1",
      controlPlaneUrl: "https://cp.test.invalid",
      intelligenceHubUrl: IS_URL,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { hubProtocolApiKey: string };
    expect(body.hubProtocolApiKey).toMatch(/^synap_hub_[a-z]+_[0-9a-f]{64}$/);
    expect(handHubKeyToIntelligence).toHaveBeenCalledTimes(1);
    expect(handHubKeyToIntelligence).toHaveBeenCalledWith(
      {
        serviceUrl: IS_URL,
        serviceApiKey: SERVICE_KEY,
        hubProtocolApiKey: body.hubProtocolApiKey,
      },
      { stillLive: expect.any(Function) }
    );
  });

  it("a failed mint hands out nothing: an error to retry, no key, no hand-over", async () => {
    mintIsHubKey.mockRejectedValueOnce(new Error("insert failed"));
    const res = await register(CLAIMS);
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.hubProtocolApiKey).toBeUndefined();
    expect(body.success).toBeUndefined();
    expect(handHubKeyToIntelligence).not.toHaveBeenCalled();
  });

  it("a failed grant hands out nothing either", async () => {
    const { attachFullAccessGrant } = await import("@synap/api");
    vi.mocked(attachFullAccessGrant).mockRejectedValueOnce(new Error("grant"));
    const res = await register(CLAIMS);
    expect(res.status).toBe(503);
    expect(handHubKeyToIntelligence).not.toHaveBeenCalled();
  });

  it("two registrations at once: the one replaced gets an error, the last one gets the live key", async () => {
    // key-N is live only while it is the newest minted.
    isHubKeyLive.mockImplementation(
      async (_db: unknown, id: string) => id === `key-${mintCount}`
    );
    const [first, second] = await Promise.all([
      register(CLAIMS),
      register(CLAIMS),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const ok = first.status === 200 ? first : second;
    const body = (await ok.json()) as { hubProtocolApiKey: string };
    expect(body.hubProtocolApiKey).toBe(
      `synap_hub_test_${String(mintCount).padStart(64, "0")}`
    );
    expect(handHubKeyToIntelligence).toHaveBeenCalledTimes(1);
  });

  it("a refused registration (bad token) hands nothing over", async () => {
    const res = await register(null);
    expect(res.status).toBe(401);
    expect(handHubKeyToIntelligence).not.toHaveBeenCalled();
  });

  it("a serviceUrl the token does not authorize hands nothing over", async () => {
    const res = await register({
      type: "provision",
      podId: "pod-1",
      controlPlaneUrl: "https://cp.test.invalid",
      intelligenceHubUrl: "https://another-is.test.invalid",
    });
    expect(res.status).toBe(403);
    expect(handHubKeyToIntelligence).not.toHaveBeenCalled();
  });
});

describe("handHubKeyToIntelligence", () => {
  const params = {
    serviceUrl: `${IS_URL}/`,
    serviceApiKey: SERVICE_KEY,
    hubProtocolApiKey: "synap_hub_live_abc",
  };
  const answer = (status: number) =>
    ({ ok: status < 400, status }) as unknown as Response;

  it("POSTs the key to the IS's pod-link door with the service key", async () => {
    const fetchImpl = vi.fn(async () => answer(200));
    const out = await real.handHubKeyToIntelligence(params, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
    });
    expect(out).toEqual({ delivered: true, attempts: 1 });
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const [url, init] = call;
    expect(url).toBe(`${IS_URL}/api/pod-link/hub-key`);
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${SERVICE_KEY}`
    );
    expect(JSON.parse(init.body as string)).toEqual({
      hubProtocolApiKey: "synap_hub_live_abc",
    });
  });

  it("a transient failure (network, 5xx, 429) is retried until it lands", async () => {
    const answers: Array<() => Response> = [
      () => {
        throw new Error("ECONNREFUSED");
      },
      () => answer(503),
      () => answer(429),
      () => answer(200),
    ];
    const fetchImpl = vi.fn(async () => answers.shift()!());
    const slept: number[] = [];
    const out = await real.handHubKeyToIntelligence(params, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async (ms) => void slept.push(ms),
      delaysMs: [1, 2, 3, 4],
    });
    expect(out).toEqual({ delivered: true, attempts: 4 });
    expect(slept).toEqual([1, 2, 3]);
  });

  it("gives up after its last retry, without throwing", async () => {
    const fetchImpl = vi.fn(async () => answer(502));
    const out = await real.handHubKeyToIntelligence(params, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      delaysMs: [1, 2],
    });
    expect(out).toEqual({ delivered: false, attempts: 3, reason: "HTTP 502" });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("a key replaced by a later registration is not handed over", async () => {
    const fetchImpl = vi.fn(async () => answer(200));
    const out = await real.handHubKeyToIntelligence(params, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      stillLive: async () => false,
    });
    expect(out).toEqual({
      delivered: false,
      attempts: 0,
      reason: "superseded",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a key replaced while a retry waits is dropped on the next attempt", async () => {
    const fetchImpl = vi.fn(async () => answer(503));
    const live = [true, false];
    const out = await real.handHubKeyToIntelligence(params, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      delaysMs: [1, 2],
      stillLive: async () => live.shift() ?? false,
    });
    expect(out).toEqual({
      delivered: false,
      attempts: 1,
      reason: "superseded",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("a refusal (4xx) is final: not retried", async () => {
    const fetchImpl = vi.fn(async () => answer(404));
    const out = await real.handHubKeyToIntelligence(params, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => undefined,
      delaysMs: [1, 2],
    });
    expect(out).toEqual({ delivered: false, attempts: 1, reason: "HTTP 404" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
