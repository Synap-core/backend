/**
 * GitHub (`code-host://github`) reads "connected" from the Control Plane's
 * verified code-host connection, never from the broker (which does not list
 * it): the catalog's `loadProviderConnections` joins that read to the same map
 * every reader uses, and the card (`deriveConnection`) answers from it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  read: vi.fn(),
  notConfigured: false,
}));

vi.mock("../../connectors/index.js", () => ({
  resolveBroker: vi.fn(async () => ({ ok: false, reason: "not-configured" })),
}));
vi.mock("../github/code-host.js", () => ({
  readCodeHostConnections: h.read,
  isCodeHostNotConfigured: () => h.notConfigured,
}));

import {
  deriveConnection,
  loadProviderConnections,
  readCodeHostProviderState,
} from "./capability-catalog.js";
import { providerIdForTool } from "./capability-registry.js";

beforeEach(() => {
  h.read.mockReset();
  h.notConfigured = false;
});

describe("code-host provider state", () => {
  it("a listed installation is connected under `github`", async () => {
    h.read.mockResolvedValue({
      connected: true,
      connections: [{ installationId: "42" }],
    });
    const r = await loadProviderConnections("u", false, true);
    expect(r.providerConn.get("github")).toBe("42");
    expect(r.providerConnFault).toBeNull();
    const card = deriveConnection(["code-host://github"], false, {
      ...r,
      vaultExists: new Set(),
      vaultMeta: new Map(),
      reauthConnIds: new Set(),
    });
    expect(card).toMatchObject({
      kind: "provider",
      provider: "github",
      state: "connected",
    });
  });

  it("none listed is not connected (and no fault)", async () => {
    h.read.mockResolvedValue({ connected: false, connections: [] });
    const r = await loadProviderConnections("u", false, true);
    expect(r.providerConn.has("github")).toBe(false);
    expect(r.providerConnFault).toBeNull();
  });

  it("a failed read is a fault, never 'not connected'", async () => {
    h.read.mockRejectedValue(new Error("cp down"));
    const r = await loadProviderConnections("u", false, true);
    expect(r.providerConn.has("github")).toBe(false);
    expect(r.providerConnFault).toMatchObject({
      reason: "code_host_read_failed",
      message: "cp down",
    });
  });

  it("no code host on the pod: nothing to read, not a fault", async () => {
    h.read.mockRejectedValue(new Error("no cp"));
    h.notConfigured = true;
    expect(await readCodeHostProviderState("u")).toEqual({
      configured: false,
      connectionId: null,
      fault: null,
    });
  });

  it("is not read unless asked (the broker doors never pay for it)", async () => {
    await loadProviderConnections("u", false, false);
    expect(h.read).not.toHaveBeenCalled();
  });

  it("the agents' tool list names the provider `github`, not the ref", () => {
    expect(
      providerIdForTool({ credentialRef: "code-host://github", name: "gh" })
    ).toBe("github");
  });
});
