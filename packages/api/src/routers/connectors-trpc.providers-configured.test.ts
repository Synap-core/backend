/**
 * `connectors.providers` says whether this pod HAS a connection broker
 * (`configured`), through the real procedure.
 *
 * Before it, "no broker" and "a broker that offers no integration" were the
 * same `providers: []`, so a page could not say plainly "No connection broker
 * is configured on this pod" (decision 31365424: customers bring their own).
 * Pinned: `false` ONLY on `not-configured`; a broker that faulted is still a
 * configured one (`true`, with `nangoStatus: "error"`), never "no broker".
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  resolved: null as unknown,
}));

vi.mock("../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isControlPlaneBrokered: () => false,
  resolveBroker: vi.fn(async () => h.resolved),
}));

// The team's choice of tools is read from the pod's settings (proven in
// connectors/team-tools.pglite.test.ts): a pod that never chose.
vi.mock("../connectors/team-tools.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readTeamTools: async () => ({
    restricted: false,
    offered: [],
    changedBy: null,
    changedAt: null,
  }),
}));

vi.mock("../connectors/sync-kinds.js", () => ({
  loadProviderSyncKinds: vi.fn(async () => new Map()),
}));

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { connectorsRouter } from "./connectors-trpc.js";
import type { Context } from "../types/context.js";

const caller = () =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
  } as unknown as Context);

beforeEach(() => {
  h.resolved = null;
});

describe("connectors.providers reports whether a broker is configured", () => {
  it("no broker at all → configured: false, an empty list, no fault", async () => {
    h.resolved = {
      ok: false,
      reason: "not-configured",
      error: "No Nango key",
    };
    const out = await caller().providers();
    expect(out.configured).toBe(false);
    expect(out.providers).toEqual([]);
    expect(out.nangoStatus).toBe("ok");
  });

  it("a broker that faulted is a configured one → configured: true + error", async () => {
    h.resolved = {
      ok: false,
      reason: "vault-unreadable",
      error: "vault down",
    };
    const out = await caller().providers();
    expect(out.configured).toBe(true);
    expect(out.nangoStatus).toBe("error");
  });

  it("a broker whose lists failed → configured: true + error", async () => {
    h.resolved = {
      ok: true,
      source: "vault",
      broker: {
        listIntegrationsResult: async () => ({
          ok: false,
          reason: "unreachable",
          error: "ECONNREFUSED",
        }),
        listConnectionsResult: async () => ({ ok: true, connections: [] }),
      },
    };
    const out = await caller().providers();
    expect(out.configured).toBe(true);
    expect(out.nangoStatus).toBe("error");
  });

  it("a broker that answered → configured: true with its integrations", async () => {
    h.resolved = {
      ok: true,
      source: "vault",
      broker: {
        listIntegrationsResult: async () => ({
          ok: true,
          integrations: [
            { uniqueKey: "google", provider: "google", displayName: "Google" },
          ],
        }),
        listConnectionsResult: async () => ({ ok: true, connections: [] }),
      },
    };
    const out = await caller().providers();
    expect(out.configured).toBe(true);
    expect(out.nangoStatus).toBe("ok");
    expect(out.providers.map((p) => p.id)).toEqual(["google"]);
    expect(out.providers[0]).toMatchObject({ connected: false });
  });

  it("a broker that answered with no integration is still configured (not 'no broker')", async () => {
    h.resolved = {
      ok: true,
      source: "vault",
      broker: {
        listIntegrationsResult: async () => ({ ok: true, integrations: [] }),
        listConnectionsResult: async () => ({ ok: true, connections: [] }),
      },
    };
    const out = await caller().providers();
    expect(out.providers).toEqual([]);
    expect(out.configured).toBe(true);
  });
});
