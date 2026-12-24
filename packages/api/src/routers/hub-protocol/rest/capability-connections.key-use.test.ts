/**
 * `POST /capabilities/:id/credentials` (Hub REST) adds a key through the SAME
 * service door as tRPC `capabilities.credentials.add` (`addCredentialWithKeyUse`),
 * so the stale-key re-point runs here too, governed as the key's agent, and the
 * answer carries `keyUse`.
 *
 * THE DEFECT: this door called `addCredential` bare: a tool whose fixed key was
 * gone kept the dead ref, and the caller was never told.
 *
 * Mocked: the service (its behaviour is `capability-connections.key-use`),
 * the tools router (its `update` is the governed write), the context builder.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => ({
  addCredential: vi.fn(),
  addCredentialWithKeyUse: vi.fn(),
  toolUpdate: vi.fn(),
  ctxOf: vi.fn(),
}));

vi.mock("../../../services/capabilities/capability-connections.js", () => ({
  addCredential: h.addCredential,
  addCredentialWithKeyUse: h.addCredentialWithKeyUse,
  listCredentials: vi.fn(),
  removeCredential: vi.fn(),
  updateCredential: vi.fn(),
}));
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(),
  // The door words its proposed answer through this; the held-writes wording
  // is permission-check's own test.
  proposedMessageFor: (_type: unknown, message: string) => message,
}));
vi.mock("../utils.js", () => ({
  createHubProtocolCallerContext: h.ctxOf,
}));
vi.mock("../../tools.js", () => ({
  toolsRouter: { createCaller: () => ({ update: h.toolUpdate }) },
}));

import { registerCapabilityConnectionsRoutes } from "./capability-connections.js";
import type { HubHono, HubVariables } from "./_shared.js";

const CAP = "11111111-1111-4111-8111-111111111111";
const TOOL = "22222222-2222-4222-8222-222222222222";
const KEY_ID = "33333333-3333-4333-8333-333333333333";
const view = {
  id: KEY_ID,
  label: "New key",
  contextType: null,
  contextId: null,
  isDefault: false,
  accountHint: null,
  kind: "vault",
  isPodWide: false,
  provider: null,
  health: "connected",
  persisted: true,
};

function appAs(vars: Partial<HubVariables>): HubHono {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", "owner");
    c.set("scopes", ["hub-protocol.write"]);
    for (const [k, v] of Object.entries(vars))
      c.set(k as keyof HubVariables, v as never);
    await next();
  });
  registerCapabilityConnectionsRoutes(app);
  return app;
}

const post = (app: HubHono) =>
  app.request(`/capabilities/${CAP}/credentials`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label: "New key", value: "sk-new" }),
  });

beforeEach(() => {
  for (const m of Object.values(h)) m.mockReset();
  h.ctxOf.mockImplementation(async (...a: unknown[]) => ({
    userId: a[0],
    agentUserId: a[5] ?? null,
  }));
  h.toolUpdate.mockResolvedValue({ status: "updated", proposalId: null });
  // The real service: add, then hand each stale tool to the door it was given.
  h.addCredentialWithKeyUse.mockImplementation(
    async (_input: unknown, updateTool: (p: unknown) => Promise<unknown>) => {
      await updateTool({ id: TOOL, credentialRef: `vault://${KEY_ID}` });
      return {
        ...view,
        keyUse: {
          repointed: [TOOL],
          proposed: [],
          keptFixedKey: [],
          failed: [],
        },
      };
    }
  );
});

describe("Hub REST credentials.add runs the stale-key re-point", () => {
  it("adds through the shared door, answers keyUse, and re-points as the key's agent", async () => {
    const res = await post(
      appAs({ agentUserId: "agent-1", keyType: "hub_inbound" })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: KEY_ID,
      keyUse: { repointed: [TOOL] },
    });
    expect(h.addCredential).not.toHaveBeenCalled();
    expect(h.addCredentialWithKeyUse).toHaveBeenCalledWith(
      expect.objectContaining({ capabilityId: CAP, actorUserId: "owner" }),
      expect.any(Function)
    );
    expect(h.toolUpdate).toHaveBeenCalledWith({
      id: TOOL,
      credentialRef: `vault://${KEY_ID}`,
    });
    // Governed as the key's agent: its tool write files a proposal.
    expect(h.ctxOf.mock.calls[0]![5]).toBe("agent-1");
  });

  it("a person's own session has no acting agent (control)", async () => {
    await post(appAs({}));
    expect(h.ctxOf.mock.calls[0]![5]).toBeUndefined();
  });
});
