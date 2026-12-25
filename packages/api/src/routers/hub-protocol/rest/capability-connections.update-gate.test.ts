/**
 * `POST` and `PATCH /capabilities/:id/credentials` (Hub REST) go through the
 * governance gate like DELETE: an agent's call files ONE proposal
 * (`capability/add_credential`, `capability/update_credential`) that holds NO key, and the stored secret is
 * unchanged; a person's own call changes it at once.
 *
 * Mocked: the service, and the gate, which stands in for its human-gate floor
 * (an agent's add or update always files). Approval on real tables:
 * `proposals/__tests__/proposal-credential-update.pglite.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => ({
  updateCredential: vi.fn(),
  addCredentialWithKeyUse: vi.fn(),
  listCredentials: vi.fn(),
  checkPermissionOrPropose: vi.fn(),
}));

vi.mock("../../../services/capabilities/capability-connections.js", () => ({
  addCredential: vi.fn(),
  addCredentialWithKeyUse: h.addCredentialWithKeyUse,
  listCredentials: h.listCredentials,
  removeCredential: vi.fn(),
  updateCredential: h.updateCredential,
}));
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: h.checkPermissionOrPropose,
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
const KEY = "sk_live_SENT-BY-THE-AGENT-0123456789";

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

const patch = (app: HubHono, body: unknown) =>
  app.request(`/capabilities/${CAP}/credentials/${CRED}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const asAgent = () => appAs({ agentUserId: "agent-1", keyType: "hub_inbound" });

beforeEach(() => {
  for (const m of Object.values(h)) m.mockReset();
  h.listCredentials.mockResolvedValue([{ id: CRED, label: "Work key" }]);
  h.updateCredential.mockResolvedValue({ id: CRED, label: "Work key" });
  h.checkPermissionOrPropose.mockImplementation(
    async (input: { agentUserId?: string }) =>
      input.agentUserId
        ? {
            proposalId: PROPOSAL,
            reviewUrl: `https://pod.example/open/${PROPOSAL}`,
            proposalType: "capability.update_credential",
          }
        : {}
  );
});

describe("Hub REST credentials.update is governed", () => {
  it("an agent key files ONE proposal and the secret is not changed", async () => {
    const res = await patch(asAgent(), { value: KEY, isDefault: true });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: PROPOSAL,
    });
    expect(h.checkPermissionOrPropose).toHaveBeenCalledTimes(1);
    expect(h.checkPermissionOrPropose).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "capability",
        action: "update_credential",
        agentUserId: "agent-1",
        data: {
          id: CRED,
          credentialId: CRED,
          capabilityId: CAP,
          needsKey: true,
          changes: { isDefault: true },
          name: "Work key",
        },
      })
    );
    expect(h.updateCredential).not.toHaveBeenCalled();
  });

  it("nothing handed to the gate carries the key", async () => {
    await patch(asAgent(), { value: KEY });
    expect(JSON.stringify(h.checkPermissionOrPropose.mock.calls)).not.toContain(
      KEY
    );
  });

  it("a person's own call still replaces the key at once (control)", async () => {
    const res = await patch(appAs({}), { value: KEY });
    expect(res.status).toBe(200);
    expect(h.updateCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        capabilityId: CAP,
        credentialId: CRED,
        actorUserId: "owner",
        value: KEY,
      })
    );
  });
});

const post = (app: HubHono, body: unknown) =>
  app.request(`/capabilities/${CAP}/credentials`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("Hub REST credentials.add is governed", () => {
  const body = {
    label: "Work key",
    value: KEY,
    isDefault: true,
    isPodWide: true,
  };

  it("an agent key files ONE proposal and nothing is stored", async () => {
    h.checkPermissionOrPropose.mockResolvedValue({
      proposalId: PROPOSAL,
      proposalType: "capability.add_credential",
    });
    const res = await post(asAgent(), body);
    expect(res.status).toBe(202);
    expect(h.checkPermissionOrPropose).toHaveBeenCalledTimes(1);
    expect(h.checkPermissionOrPropose).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "capability",
        action: "add_credential",
        agentUserId: "agent-1",
        data: {
          capabilityId: CAP,
          adds: true,
          needsKey: true,
          changes: { label: "Work key", isDefault: true, isPodWide: true },
          name: "Work key",
        },
      })
    );
    expect(JSON.stringify(h.checkPermissionOrPropose.mock.calls)).not.toContain(
      KEY
    );
    expect(h.addCredentialWithKeyUse).not.toHaveBeenCalled();
  });

  it("a person's own call adds at once (control)", async () => {
    h.addCredentialWithKeyUse.mockResolvedValue({ id: CRED });
    const res = await post(appAs({}), body);
    expect(res.status).toBe(200);
    expect(h.addCredentialWithKeyUse).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: "owner", value: KEY }),
      expect.any(Function)
    );
  });
});
