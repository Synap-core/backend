/**
 * A capability install says whether the tool can reach its service (founder
 * dogfood, 13 Dec 2026: "it just said it is installed, but there was no flow
 * to really connect, so it says it works but it will not").
 *
 * The install's `connection` is the installed card's own (`buildCapabilityCatalog`
 * → `deriveConnection`, what the Tools page draws). Here the catalog read is
 * stubbed to build its card with the REAL `deriveConnection` over a given
 * connection state, so the assertion is on what the install result carries
 * for each state of the person's account: never "connected" for an account
 * not connected, expired, or unread.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as Catalog from "./capability-catalog.js";

const h = vi.hoisted(() => ({
  build: vi.fn(),
}));

vi.mock("./create-from-definition.js", () => ({
  assertPackageKeysAllowed: async () => undefined,
  createCapabilityFromDefinition: vi.fn(async (def: { key?: string }) => ({
    capabilityKey: def.key ?? "(none)",
    created: {
      container: {
        id: "cap-1",
        name: "GitHub",
        status: "created",
        partsNotAttached: 0,
      },
      tools: [],
    },
  })),
  loadCapabilityTemplate: vi.fn(),
}));
vi.mock("./cp-template-client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./cp-template-client.js")>()),
  fetchCPCapabilityTemplate: vi.fn(async () => null),
}));
vi.mock("./capability-catalog.js", async (orig) => ({
  ...(await orig<typeof Catalog>()),
  buildCapabilityCatalog: (...a: unknown[]) => h.build(...a),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    getWorkspaceMembership: vi.fn(async () => ({ role: "owner" })),
  };
});

import { applyMarketInstall } from "./marketplace-install.js";
// The mocked module spreads the real one: this is the real derivation.
import { deriveConnection } from "./capability-catalog.js";

const GITHUB = {
  key: "github",
  name: "GitHub",
  tools: [{ name: "github", kind: "http", credentialRef: "nango://github" }],
  skills: [{ name: "github_pr_list", body: "List pull requests." }],
};

function connState(over: Partial<Catalog.ConnState> = {}): Catalog.ConnState {
  return {
    providerConn: new Map(),
    providerAvailable: null,
    providerConnFault: null,
    vaultExists: new Set(),
    vaultMeta: new Map(),
    reauthConnIds: new Set(),
    broker: true,
    ...over,
  };
}

/** The installed card, its connection derived by the real `deriveConnection`. */
function cardFor(conn: Catalog.ConnState) {
  return {
    id: "cap-1",
    key: "github",
    name: "GitHub",
    source: "installed",
    connection: deriveConnection(["nango://github"], false, conn),
  };
}

async function install(definition: Record<string, unknown> = GITHUB) {
  return (await applyMarketInstall({
    kind: "capability",
    slug: "github",
    definition,
    userId: "user-1",
    workspaceId: null,
  })) as { connection?: unknown };
}

describe("applyMarketInstall — a capability says its connection", () => {
  beforeEach(() => {
    h.build.mockReset();
  });

  it("a tool whose account is not connected is `missing`, never connected", async () => {
    h.build.mockResolvedValue([cardFor(connState())]);
    const result = await install();
    expect(result.connection).toEqual({ required: true, state: "missing" });
    // The installed card, by its container id: the Tools page's own read.
    expect(h.build).toHaveBeenCalledWith({ userId: "user-1", key: "cap-1" });
  });

  it("a connected account reads connected", async () => {
    h.build.mockResolvedValue([
      cardFor(connState({ providerConn: new Map([["github", "conn-1"]]) })),
    ]);
    expect((await install()).connection).toEqual({
      required: true,
      state: "connected",
    });
  });

  it("a listed connection whose access died reads expired", async () => {
    h.build.mockResolvedValue([
      cardFor(
        connState({
          providerConn: new Map([["github", "conn-1"]]),
          reauthConnIds: new Set(["conn-1"]),
        })
      ),
    ]);
    expect((await install()).connection).toEqual({
      required: true,
      state: "expired",
    });
  });

  it("a connection list the broker could not read is unverified", async () => {
    h.build.mockResolvedValue([
      cardFor(
        connState({
          providerConnFault: { reason: "broker-error", message: "down" },
        })
      ),
    ]);
    expect((await install()).connection).toEqual({
      required: true,
      state: "unverified",
    });
  });

  it("a card that cannot be read, or is not found, is unverified", async () => {
    h.build.mockRejectedValue(new Error("catalog read failed"));
    expect((await install()).connection).toEqual({
      required: true,
      state: "unverified",
    });
    h.build.mockReset();
    h.build.mockResolvedValue([]);
    expect((await install()).connection).toEqual({
      required: true,
      state: "unverified",
    });
  });

  it("a tool that needs no connection says so, with no read", async () => {
    const result = await install({
      key: "notes",
      name: "Notes",
      tools: [{ name: "notes", kind: "builtin" }],
      skills: [],
    });
    expect(result.connection).toEqual({ required: false, state: null });
    expect(h.build).not.toHaveBeenCalled();
  });
});
