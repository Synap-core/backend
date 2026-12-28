/**
 * Hub Protocol REST — an agent's `PATCH` / `DELETE /ai-providers/credentials`
 * goes through the governance gate like provider CRUD.
 *
 * WHAT IS ASSERTED: an agent key (even one holding `providers.write`) gets a
 * 202 and a proposal, and the credential rows are unchanged (`dbWrites` stays
 * 0). The proposal payload holds the key only SEALED, never the plaintext. A
 * person's own call, which the gate grants, still applies at once. Approval
 * (the executors' shared writer) re-binds the sealed key to its row and writes it.
 *
 * Mocked: the db, and the gate, which stands in for its human-gate floor
 * (`aiProvider.update` / `aiProvider.delete` are in ADMIN_ACTIONS_LIVE, so an
 * agent's ask always files). The floor itself is the governance-policy's own test.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  dbWrites: 0,
  inserted: [] as Array<Record<string, unknown>>,
  gateVerdict: { proposalId: "prop-1" } as Record<string, unknown>,
  gateCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const row = { providerId: "openrouter", enabled: true, id: "p1" };
  return {
    ...actual,
    db: {
      query: {
        aiProviders: {
          findMany: vi.fn(async () => [row]),
          findFirst: vi.fn(async () => row),
        },
        aiProviderCredentials: {
          findFirst: vi.fn(async () => undefined),
          findMany: vi.fn(async () => [{ id: "c1" }]),
        },
      },
      insert: vi.fn(() => {
        h.dbWrites++;
        return {
          values: vi.fn(async (v: Record<string, unknown>) => {
            h.inserted.push(v);
            return [];
          }),
        };
      }),
      update: vi.fn(() => {
        h.dbWrites++;
        return { set: vi.fn(() => ({ where: vi.fn(async () => []) })) };
      }),
      delete: vi.fn(() => {
        h.dbWrites++;
        return { where: vi.fn(async () => []) };
      }),
    },
    // Unable to leak the input (see ai-providers.governance.test.ts).
    encryptServiceKey: (k: string) => `ENCRYPTED::${k.length}`,
    rebindField: (_ct: string, o: { rowId: string }) => `REBOUND::${o.rowId}`,
    getWorkspaceMembership: vi.fn(async () => null),
  };
});

vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async (opts: Record<string, unknown>) => {
    h.gateCalls.push(opts);
    return h.gateVerdict;
  }),
}));

vi.mock("../../ai-provider-credentials.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveProviderCredentialsBatch: vi.fn(async () => new Map()),
}));

vi.mock("../../../utils/push-providers-to-is.js", () => ({
  pushProvidersToIS: vi.fn(async () => {}),
  probeProviderOnIS: vi.fn(),
  ISProviderError: class ISProviderError extends Error {},
}));

import { registerAiProvidersRoutes } from "./ai-providers.js";
import {
  applyCredentialOverrideProposal,
  removeCredentialOverride,
} from "../../ai-provider-credential-write.js";
import type { HubHono, HubVariables } from "./_shared.js";

const KEY = "sk-new-SENT-BY-THE-AGENT-0123456789";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";

function buildApp(vars: Partial<HubVariables> = {}): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", [
      "hub-protocol.read",
      "hub-protocol.write",
      "providers.write",
    ]);
    c.set("userId", USER);
    if (vars.agentUserId) c.set("agentUserId", vars.agentUserId);
    await next();
  });
  registerAiProvidersRoutes(app);
  return app;
}

const patch = () => ({
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ providerId: "openrouter", apiKey: KEY }),
});
const del = () => ({ method: "DELETE" });

beforeEach(() => {
  h.dbWrites = 0;
  h.inserted.length = 0;
  h.gateVerdict = { proposalId: "prop-1" };
  h.gateCalls.length = 0;
});

describe("an agent's credential override is a proposal", () => {
  it("PATCH files a proposal, answers 202 and changes nothing", async () => {
    const res = await buildApp({ agentUserId: AGENT }).request(
      "/ai-providers/credentials",
      patch()
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: "prop-1",
    });
    expect(h.dbWrites).toBe(0);
    expect(h.gateCalls[0]).toMatchObject({
      subjectType: "aiProvider",
      action: "update",
      agentUserId: AGENT,
    });
  });

  it("PATCH's proposal holds the key only sealed", async () => {
    await buildApp({ agentUserId: AGENT }).request(
      "/ai-providers/credentials",
      patch()
    );
    const data = h.gateCalls[0]?.data as Record<string, unknown>;
    expect(JSON.stringify(data)).not.toContain(KEY);
    expect(data).not.toHaveProperty("apiKey");
    expect(data).toMatchObject({
      credentialOverride: "set",
      providerId: "openrouter",
      encryptedApiKey: expect.stringContaining("ENCRYPTED::"),
    });
  });

  it("DELETE files a proposal, answers 202 and removes nothing", async () => {
    const res = await buildApp({ agentUserId: AGENT }).request(
      "/ai-providers/credentials/openrouter",
      del()
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ proposalId: "prop-1" });
    expect(h.dbWrites).toBe(0);
    expect(h.gateCalls[0]).toMatchObject({
      subjectType: "aiProvider",
      action: "delete",
      agentUserId: AGENT,
    });
    expect(h.gateCalls[0]?.data).toMatchObject({
      credentialOverride: "remove",
      providerId: "openrouter",
    });
  });

  it("a denied verdict is a 403 that changes nothing", async () => {
    h.gateVerdict = { denied: true, reason: "nope" };
    const app = buildApp({ agentUserId: AGENT });
    expect(
      (await app.request("/ai-providers/credentials", patch())).status
    ).toBe(403);
    expect(
      (await app.request("/ai-providers/credentials/openrouter", del())).status
    ).toBe(403);
    expect(h.dbWrites).toBe(0);
  });
});

describe("a person's own call still applies at once (control)", () => {
  beforeEach(() => {
    // The gate lets a person through.
    h.gateVerdict = { granted: true };
  });

  it("PATCH writes the override (the gate grants a person)", async () => {
    const res = await buildApp().request("/ai-providers/credentials", patch());
    expect(res.status).toBe(200);
    expect(h.dbWrites).toBe(1);
    expect(h.gateCalls[0]).toMatchObject({ action: "update" });
    expect(h.gateCalls[0]?.agentUserId).toBeUndefined();
    expect(h.inserted[0]).toMatchObject({
      encryptedApiKey: expect.stringContaining("ENCRYPTED::"),
    });
  });

  it("DELETE removes the override (the gate grants a person)", async () => {
    const res = await buildApp().request(
      "/ai-providers/credentials/openrouter",
      del()
    );
    expect(await res.json()).toEqual({ ok: true, deleted: 1 });
    expect(h.dbWrites).toBe(1);
    expect(h.gateCalls[0]).toMatchObject({ action: "delete" });
  });
});

describe("approval applies the ask (the executors' shared writer)", () => {
  const base = {
    providerId: "openrouter",
    workspaceId: null,
    userId: USER,
  };

  it("a set re-binds the sealed key to its row and writes it", async () => {
    await applyCredentialOverrideProposal({
      ...base,
      credentialOverride: "set",
      encryptedApiKey: "ENCRYPTED::36",
      keyRowId: "tmp",
    });
    expect(h.inserted[0]).toMatchObject({
      userId: USER,
      encryptedApiKey: expect.stringMatching(/^REBOUND::/),
    });
  });

  it("a set with no sealed key writes nothing", async () => {
    await expect(
      applyCredentialOverrideProposal({
        ...base,
        credentialOverride: "set",
      })
    ).rejects.toThrow(/no key/);
    expect(h.dbWrites).toBe(0);
  });

  it("a remove deletes the scope's rows", async () => {
    expect(await removeCredentialOverride(base)).toBe(1);
    expect(h.dbWrites).toBe(1);
  });
});
