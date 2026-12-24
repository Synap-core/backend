/**
 * Hub Protocol REST — CP-MCP redeem + revoke endpoint tests.
 *
 * Covers the security-critical contract Wave B consumes:
 *   (b) redeem rejects an expired / consumed / unknown code (all collapse to an
 *       empty atomic-claim → generic 400).
 *   (c) redeem on a valid code marks it consumed AND mints the claude-web key with
 *       linkedUserId = createdByUserId = podUserId, returning the contract shape.
 *   (d) scope-grammar mapping moved with its helper to routers/oauth/config.test.ts.
 *   (e) revoke shares the SAME CP-trusted-issuer auth block as redeem, but scoped
 *       to its own `mcp_revoke` purpose claim — a `mcp_redeem`-scoped assertion
 *       must NOT work here (cross-purpose replay), and vice-versa.
 *   (f) revoke is idempotent + side-channel-safe: unknown / already-revoked /
 *       non-claude-web keyIds all collapse to 200 `{ revoked: false }`, never a
 *       4xx that would let a caller distinguish the reason.
 *
 * Strategy: mock `@synap/database` (the update→set→where→returning chain used by
 * redeem's atomic claim, PLUS `db.query.apiKeys`/`db.query.users` used by revoke's
 * security floor) + `provisionSurfaceAgentKey` + `ApiKeyRepository` + the module
 * logger, mount ONLY these routes on an isolated Hono app. No live Postgres.
 * `@synap/database/schema` is left REAL so the scope mapping exercises the actual
 * `isValidScope`, and `apiKeys`/`users` are real column objects (their identity
 * doesn't matter since `eq`/`db.query.*.findFirst` are mocked below).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";
import { Hono } from "hono";
import { CONTROL_PLANE_ISSUER_SCOPES } from "@synap/database/schema";

// ─── Mocks ──────────────────────────────────────────────────────────────────

// Control what the atomic claim (update…returning) resolves to, and capture the
// `.set(...)` payload so we can assert the row is marked consumed.
const claim: { rows: unknown[] } = { rows: [] };
const setSpy = vi.fn();

// revoke's security-floor lookups: the api_keys row being revoked, and its
// owner's `users` row (userType/agentType), controlled per-test.
const revokeDb: {
  apiKeyRow: Record<string, unknown> | null;
  userRow: Record<string, unknown> | null;
} = { apiKeyRow: null, userRow: null };
const apiKeyRepoRevokeSpy = vi.fn((..._args: unknown[]) => Promise.resolve());

vi.mock("@synap/database", async (importOriginal) =>
  databaseMock(
    importOriginal,
    await (async () => {
      // The real CP scope set, read by the real `controlPlaneIssuerScopes()`.
      const { CONTROL_PLANE_ISSUER_SCOPES } =
        await import("@synap/database/schema");
      const update = vi.fn(() => ({
        set: (payload: unknown) => {
          setSpy(payload);
          return {
            where: () => ({
              returning: () => Promise.resolve(claim.rows),
            }),
          };
        },
      }));
      return {
        db: {
          update,
          query: {
            apiKeys: {
              findFirst: vi.fn(() => Promise.resolve(revokeDb.apiKeyRow)),
            },
            users: {
              findFirst: vi.fn(() => Promise.resolve(revokeDb.userRow)),
            },
          },
        },
        mcpConnectCodes: {
          codeHash: "code_hash",
          podUserId: "pod_user_id",
          scopes: "scopes",
          agentType: "agent_type",
          consumedAt: "consumed_at",
          expiresAt: "expires_at",
        },
        users: { id: "users.id" },
        and: (...args: unknown[]) => ({ _and: args }),
        eq: (a: unknown, b: unknown) => ({ _eq: [a, b] }),
        isNull: (a: unknown) => ({ _isNull: a }),
        gt: (a: unknown, b: unknown) => ({ _gt: [a, b] }),
        // Revoke's repository door — spy on `.revoke(id, userId, reason)` without
        // touching a real DB/bcrypt.
        ApiKeyRepository: class {
          revoke(...args: unknown[]) {
            return apiKeyRepoRevokeSpy(...args);
          }
        },
        EventRepository: class {},
        sql: {},
        CONTROL_PLANE_ISSUER_SCOPES,
      };
    })()
  )
);

const provisionSpy = vi.fn();
// The pod's installed agent templates: none, so the harness floor decides.
vi.mock("../../../services/agent-templates/installed.js", () => ({
  loadInstalledAgentTemplates: async () => [],
}));
vi.mock("../../../services/agent-identity-service.js", () => ({
  provisionSurfaceAgentKey: (opts: unknown) => provisionSpy(opts),
}));

vi.mock("./_shared.js", () => ({
  // Considered fallback (total-mock-missing-export ratchet): `importOriginal`
  // cannot load the real `_shared.js` here — this file's TOTAL
  // `@synap/database` mock lacks exports its module graph reads. The route's
  // catch imports the status mapper; these tests never exercise a mapped
  // error, so it answers the old blanket 500.
  httpStatusForTrpcError: () => 500,
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Redeem now authenticates via a CP trusted-issuer JWT (not a hub key). Mock the
// verifier: default = a valid CP assertion; a test can override to null to assert
// the 401 auth path.
const verifyCpSpy = vi.fn(
  async (_token?: string, _opts?: unknown) => ({ mcp_redeem: true }) as unknown
);
vi.mock("../../../utils/jwks-client.js", async (importOriginal) => ({
  // The real `podAudience` — the ONE audience spelling the route must use.
  ...(await importOriginal<typeof import("../../../utils/jwks-client.js")>()),
  verifyTrustedIssuerJwt: (token: string, opts: unknown) =>
    verifyCpSpy(token, opts),
}));

// Import AFTER mocks are registered.
import { registerMcpRedeemRoutes } from "./mcp-redeem.js";

function buildApp() {
  const app = new Hono();
  registerMcpRedeemRoutes(app as never);
  return app;
}

async function postRedeem(app: Hono, body: unknown) {
  return app.request("/mcp/redeem", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      // A CP trusted-issuer assertion (mock verifier accepts it by default).
      authorization: "Bearer test-cp-assertion",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  claim.rows = [];
  setSpy.mockClear();
  provisionSpy.mockReset();
  revokeDb.apiKeyRow = null;
  revokeDb.userRow = null;
  apiKeyRepoRevokeSpy.mockClear();
  // The redeem/revoke handlers read PUBLIC_URL as the assertion audience.
  process.env.PUBLIC_URL = "https://pod.test.synap.live";
  verifyCpSpy.mockReset();
  verifyCpSpy.mockResolvedValue({ mcp_redeem: true });
});

async function postRevoke(app: Hono, body: unknown) {
  return app.request("/mcp/revoke", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      // A CP trusted-issuer assertion (mock verifier accepts it by default).
      authorization: "Bearer test-cp-assertion",
    },
    body: JSON.stringify(body),
  });
}

// ─── (b) reject invalid codes ─────────────────────────────────────────────────

describe("POST /mcp/redeem — rejection", () => {
  it("401 when the CP trusted-issuer assertion is invalid (auth gate)", async () => {
    verifyCpSpy.mockResolvedValueOnce(null); // assertion fails verification
    const res = await postRedeem(buildApp(), { code: "whatever" });
    expect(res.status).toBe(401);
    expect(provisionSpy).not.toHaveBeenCalled();
  });

  it("401 when the assertion is a valid CP JWT but not minted for redeem", async () => {
    verifyCpSpy.mockResolvedValueOnce({}); // trusted issuer, but no mcp_redeem
    const res = await postRedeem(buildApp(), { code: "whatever" });
    expect(res.status).toBe(401);
    expect(provisionSpy).not.toHaveBeenCalled();
  });

  it("401 when the Authorization header is missing", async () => {
    const res = await buildApp().request("/mcp/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "whatever" }),
    });
    expect(res.status).toBe(401);
    expect(provisionSpy).not.toHaveBeenCalled();
  });

  it("400 when code is missing", async () => {
    const res = await postRedeem(buildApp(), {});
    expect(res.status).toBe(400);
    expect(provisionSpy).not.toHaveBeenCalled();
  });

  it("400 when the atomic claim finds no unconsumed, unexpired row (unknown/expired/consumed)", async () => {
    claim.rows = []; // the WHERE (isNull consumed AND expires > now) filtered everything
    const res = await postRedeem(buildApp(), { code: "whatever" });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/invalid, expired, or already-redeemed/i);
    // never mints on a failed claim
    expect(provisionSpy).not.toHaveBeenCalled();
  });
});

// ─── (c) valid redeem ─────────────────────────────────────────────────────────

describe("POST /mcp/redeem — success", () => {
  it("marks consumed, mints with linkedUserId=podUserId, returns the contract shape", async () => {
    claim.rows = [
      {
        podUserId: "user-123",
        scopes: ["mcp:read", "mcp:write"],
        agentType: "claude-web",
      },
    ];
    provisionSpy.mockResolvedValue({
      agentUserId: "agent-web-1",
      registration: { outcome: "CONNECTED_VERIFIED" },
      apiKey: { id: "key-1" },
      plainKey: "synap_hub_live_deadbeef",
      keyId: "key-1",
    });

    const res = await postRedeem(buildApp(), {
      code: "the-raw-code",
      instanceId: "inst-a",
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;

    // Contract Wave B consumes:
    expect(json).toEqual({
      apiKey: "synap_hub_live_deadbeef",
      keyId: "key-1",
      podUserId: "user-123",
      scopes: expect.arrayContaining(["mcp.read", "mcp.write"]),
      agentUserId: "agent-web-1",
      // No client named (a Control Plane before W5): claude.ai's agent.
      agentType: "claude-web",
    });

    // The atomic claim marked the row consumed.
    expect(setSpy).toHaveBeenCalledWith(
      expect.objectContaining({ consumedAt: expect.any(Date) })
    );

    // Minted for THIS human: linkedUserId = createdByUserId = podUserId.
    expect(provisionSpy).toHaveBeenCalledTimes(1);
    const opts = provisionSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(opts).toMatchObject({
      agentType: "claude-web",
      createdByUserId: "user-123",
      linkedUserId: "user-123",
      instanceId: "inst-a",
      ensureRegistryRow: true,
      // Its own identity axis, and the origin only this door stamps
      // (review bf96d410, lane B).
      hostUserId: null,
      hostSeat: "synap:account",
      keyOrigin: "synap-account",
    });
    expect(opts.scopes).toEqual(
      expect.arrayContaining(["mcp.read", "mcp.write"])
    );
  });

  // ── one agent per client (W5, services/synap-account-client.ts) ──────────

  function mintOk() {
    claim.rows = [
      { podUserId: "user-123", scopes: ["mcp:read"], agentType: "claude-web" },
    ];
    provisionSpy.mockResolvedValue({
      agentUserId: "agent-x",
      registration: { outcome: "CONNECTED_VERIFIED" },
      apiKey: { id: "key-x" },
      plainKey: "synap_hub_live_x",
      keyId: "key-x",
    });
  }

  it("an account-door client gets ITS OWN host-less agent, and the answer names it", async () => {
    mintOk();
    const res = await postRedeem(buildApp(), {
      code: "c",
      instanceId: "mcp:cp-user:pod-1:chatgpt",
      client: { harness: "chatgpt", name: "ChatGPT" },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { agentType: string }).agentType).toBe(
      "chatgpt"
    );
    expect(provisionSpy.mock.calls[0][0]).toMatchObject({
      agentType: "chatgpt",
      agentLabel: "ChatGPT via Synap account",
      keyName: "ChatGPT via Synap account",
      hostUserId: null,
      hostSeat: "synap:account",
      keyOrigin: "synap-account",
      instanceId: "mcp:cp-user:pod-1:chatgpt",
    });
  });

  it("a pod-only client (grok) is minted as the generic fallback, never its own slug", async () => {
    mintOk();
    await postRedeem(buildApp(), {
      code: "c",
      client: { harness: "grok", name: "Grok" },
    });
    expect(provisionSpy.mock.calls[0][0]).toMatchObject({
      agentType: "generic",
      keyName: "Grok via Synap account",
    });
  });

  it("claude.ai keeps the claude-web agent; an unknown client gets the named fallback, never claude-web", async () => {
    mintOk();
    await postRedeem(buildApp(), {
      code: "c",
      client: { harness: "claude-ai", name: "Claude" },
    });
    expect(provisionSpy.mock.calls[0][0]).toMatchObject({
      agentType: "claude-web",
      agentLabel: "Claude (Web)",
    });

    provisionSpy.mockClear();
    mintOk();
    const res = await postRedeem(buildApp(), {
      code: "c",
      client: { harness: "my-cool-app", name: "My Cool App" },
    });
    expect(((await res.json()) as { agentType: string }).agentType).toBe(
      "generic"
    );
    expect(provisionSpy.mock.calls[0][0]).toMatchObject({
      agentType: "generic",
      keyName: "My Cool App via Synap account",
    });
  });

  it("500 when the minted key fails verification", async () => {
    claim.rows = [{ podUserId: "user-9", scopes: [], agentType: "claude-web" }];
    provisionSpy.mockResolvedValue({
      agentUserId: "agent-web-9",
      registration: {
        outcome: "KEY_MINTED_BUT_VERIFICATION_FAILED",
        verificationError: "self-verify 401",
      },
      apiKey: { id: "key-9" },
      plainKey: "synap_hub_live_x",
      keyId: "key-9",
    });

    const res = await postRedeem(buildApp(), { code: "c" });
    expect(res.status).toBe(500);
    const json = (await res.json()) as { code?: string };
    expect(json.code).toBe("KEY_MINTED_BUT_VERIFICATION_FAILED");
  });
});

// ─── POST /mcp/revoke ─────────────────────────────────────────────────────────

const CLAUDE_WEB_KEY_ROW = {
  id: "podkey-1",
  userId: "agent-user-1",
  revokedAt: null,
  origin: "synap-account" as string | null,
};
const CLAUDE_WEB_OWNER = { userType: "agent", agentType: "claude-web" };

describe("POST /mcp/revoke — auth", () => {
  it("401 when the Authorization header is missing", async () => {
    const res = await buildApp().request("/mcp/revoke", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keyId: "podkey-1" }),
    });
    expect(res.status).toBe(401);
    expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
  });

  it("401 when the CP trusted-issuer assertion fails verification", async () => {
    verifyCpSpy.mockResolvedValueOnce(null);
    const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
    expect(res.status).toBe(401);
    expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
  });

  it("401 CROSS-PURPOSE REPLAY: a valid CP JWT scoped to mcp_redeem (not mcp_revoke) is rejected here", async () => {
    verifyCpSpy.mockResolvedValueOnce({ mcp_redeem: true }); // no mcp_revoke claim
    revokeDb.apiKeyRow = CLAUDE_WEB_KEY_ROW;
    revokeDb.userRow = CLAUDE_WEB_OWNER;
    const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { reason?: string };
    expect(json.reason).toBe("wrong_purpose");
    expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
  });

  it("400 when keyId is missing", async () => {
    verifyCpSpy.mockResolvedValueOnce({ mcp_revoke: true });
    const res = await postRevoke(buildApp(), {});
    expect(res.status).toBe(400);
    expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
  });
});

describe("POST /mcp/revoke — idempotent / security floor", () => {
  beforeEach(() => {
    // Every test in this block presents a validly-scoped mcp_revoke assertion —
    // only the DB-side state under test varies.
    verifyCpSpy.mockResolvedValue({ mcp_revoke: true });
  });

  it("200 { revoked: false } for an unknown keyId — never leaks existence", async () => {
    revokeDb.apiKeyRow = null;
    const res = await postRevoke(buildApp(), { keyId: "does-not-exist" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: false });
    expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
  });

  it("200 { revoked: false } for an already-revoked key — safely retryable", async () => {
    revokeDb.apiKeyRow = { ...CLAUDE_WEB_KEY_ROW, revokedAt: new Date() };
    revokeDb.userRow = CLAUDE_WEB_OWNER;
    const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: false });
    expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
  });

  it("200 { revoked: false } — SECURITY FLOOR: refuses a key whose owner is not an agent", async () => {
    revokeDb.apiKeyRow = CLAUDE_WEB_KEY_ROW;
    revokeDb.userRow = { userType: "human", agentType: null };
    const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: false });
    expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
  });

  it("200 { revoked: true } — a client's own agent key (W5) is revoked by its Synap account origin", async () => {
    revokeDb.apiKeyRow = CLAUDE_WEB_KEY_ROW;
    revokeDb.userRow = { userType: "agent", agentType: "chatgpt" };
    const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
    expect(await res.json()).toEqual({ revoked: true });
    expect(apiKeyRepoRevokeSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another door's key", { userType: "agent", agentType: "chatgpt" }],
    // Before 0400 the agent type alone let a claude-web key through.
    ["a claude-web key no redeem minted", CLAUDE_WEB_OWNER],
  ])(
    "200 { revoked: false } — SECURITY FLOOR: %s (no Synap account origin) is refused",
    async (_label, owner) => {
      // An `mcp:` instance id is no evidence: /setup/agent used to take any.
      revokeDb.apiKeyRow = {
        ...CLAUDE_WEB_KEY_ROW,
        origin: null,
        instanceId: "mcp:cp-user:pod-1:chatgpt",
      } as typeof CLAUDE_WEB_KEY_ROW;
      revokeDb.userRow = owner;
      const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
      expect(await res.json()).toEqual({ revoked: false });
      expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
    }
  );

  it("200 { revoked: true } — happy path calls the repository revoke door with the right keyId", async () => {
    revokeDb.apiKeyRow = CLAUDE_WEB_KEY_ROW;
    revokeDb.userRow = CLAUDE_WEB_OWNER;
    const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });
    expect(apiKeyRepoRevokeSpy).toHaveBeenCalledTimes(1);
    expect(apiKeyRepoRevokeSpy).toHaveBeenCalledWith(
      "podkey-1",
      "agent-user-1", // revokedBy = the key's own owner (no human actor here)
      expect.any(String)
    );
  });
});

// ─── (g) only the Control Plane issuer (audit 2026-10-28 F4) ──────────────────

/**
 * A registry with two APPROVED issuers, applying the door's own rule
 * (`verifyTrustedIssuerJwt`: every required scope must be in the row's
 * `allowedScopes`): the pod's Control Plane, holding the CP scope set, and a
 * partner approved for `setup.agent` only. Before the fix both routes asked
 * for no scope, so the partner's validly signed assertion passed.
 */
function issuerRegistryVerifier(
  allowedScopes: readonly string[],
  claims: Record<string, unknown>
) {
  verifyCpSpy.mockImplementation(async (_token, opts) => {
    const required = (opts as { requiredScope?: string | readonly string[] })
      .requiredScope;
    const scopes =
      required === undefined
        ? []
        : typeof required === "string"
          ? [required]
          : [...required];
    return scopes.every((s) => allowedScopes.includes(s)) ? claims : null;
  });
}

describe("POST /mcp/redeem + /mcp/revoke — only the Control Plane issuer", () => {
  const PARTNER_SCOPES = ["setup.agent"];

  it("revoke: a partner issuer's assertion is refused 401 and revokes nothing", async () => {
    issuerRegistryVerifier(PARTNER_SCOPES, { mcp_revoke: true });
    revokeDb.apiKeyRow = CLAUDE_WEB_KEY_ROW;
    revokeDb.userRow = CLAUDE_WEB_OWNER;
    const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
    expect(res.status).toBe(401);
    expect(apiKeyRepoRevokeSpy).not.toHaveBeenCalled();
  });

  it("redeem: a partner issuer's assertion is refused 401 and claims no code", async () => {
    issuerRegistryVerifier(PARTNER_SCOPES, { mcp_redeem: true });
    const res = await postRedeem(buildApp(), { code: "consent-code" });
    expect(res.status).toBe(401);
    expect(setSpy).not.toHaveBeenCalled();
    expect(provisionSpy).not.toHaveBeenCalled();
  });

  it("revoke: the Control Plane issuer still gets through (positive control)", async () => {
    issuerRegistryVerifier(CONTROL_PLANE_ISSUER_SCOPES, { mcp_revoke: true });
    revokeDb.apiKeyRow = CLAUDE_WEB_KEY_ROW;
    revokeDb.userRow = CLAUDE_WEB_OWNER;
    const res = await postRevoke(buildApp(), { keyId: "podkey-1" });
    expect(res.status).toBe(200);
    expect(apiKeyRepoRevokeSpy).toHaveBeenCalledTimes(1);
  });
});
