/**
 * `DELETE /capabilities/:id/credentials/:credentialId` (Hub REST) goes through
 * the governance gate like `DELETE /messaging/accounts/:id`: an agent's call
 * files ONE proposal (`capability/delete_credential`) and the credential stays
 * put until a person approves it; a person's own call removes it at once.
 *
 * Mocked: the service (its behaviour is `capability-connections.*`), and the
 * gate, which stands in for its destructive-verb floor (`delete` is a
 * DESTRUCTIVE_ACTIONS token, so an agent's `delete_credential` always files).
 * The gate's own floor is covered by the governance-policy tripwires.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => ({
  removeCredential: vi.fn(),
  listCredentials: vi.fn(),
  checkPermissionOrPropose: vi.fn(),
}));

vi.mock("../../../services/capabilities/capability-connections.js", () => ({
  addCredential: vi.fn(),
  addCredentialWithKeyUse: vi.fn(),
  listCredentials: h.listCredentials,
  removeCredential: h.removeCredential,
  updateCredential: vi.fn(),
}));
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: h.checkPermissionOrPropose,
  // The door words its proposed answer through this; the held-writes wording
  // is permission-check's own test.
  proposedMessageFor: (_type: unknown, message: string) => message,
}));
vi.mock("../utils.js", () => ({
  createHubProtocolCallerContext: vi.fn(),
}));

import { registerCapabilityConnectionsRoutes } from "./capability-connections.js";
import type { HubHono, HubVariables } from "./_shared.js";

const CAP = "11111111-1111-4111-8111-111111111111";
const CRED = "44444444-4444-4444-8444-444444444444";
const PROPOSAL = "55555555-5555-4555-8555-555555555555";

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

const del = (app: HubHono) =>
  app.request(`/capabilities/${CAP}/credentials/${CRED}`, { method: "DELETE" });

beforeEach(() => {
  for (const m of Object.values(h)) m.mockReset();
  h.listCredentials.mockResolvedValue([{ id: CRED, label: "Work key" }]);
  h.removeCredential.mockResolvedValue({ ok: true, promotedDefaultId: null });
  // The gate's destructive floor: an agent's delete files a proposal, a person's runs.
  h.checkPermissionOrPropose.mockImplementation(
    async (input: { agentUserId?: string }) =>
      input.agentUserId
        ? {
            proposalId: PROPOSAL,
            reviewUrl: `https://pod.example/open/${PROPOSAL}`,
            proposalType: "capability.delete_credential",
          }
        : {}
  );
});

describe("Hub REST credentials.remove is governed", () => {
  it("an agent key files ONE proposal and the credential is not removed", async () => {
    const res = await del(
      appAs({ agentUserId: "agent-1", keyType: "hub_inbound" })
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: PROPOSAL,
    });
    expect(h.checkPermissionOrPropose).toHaveBeenCalledTimes(1);
    expect(h.checkPermissionOrPropose).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "capability",
        action: "delete_credential",
        agentUserId: "agent-1",
        data: expect.objectContaining({
          id: CRED,
          capabilityId: CAP,
          label: "Work key",
        }),
      })
    );
    expect(h.removeCredential).not.toHaveBeenCalled();
  });

  it("a person's own call still removes at once (control)", async () => {
    const res = await del(appAs({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, promotedDefaultId: null });
    expect(h.removeCredential).toHaveBeenCalledWith({
      capabilityId: CAP,
      credentialId: CRED,
      actorUserId: "owner",
    });
  });
});
