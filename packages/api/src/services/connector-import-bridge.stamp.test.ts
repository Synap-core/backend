/**
 * A pull from a person's own connection (`syncConnectionToImport`) hands its
 * connection to the import: the registry row's id when the connection has one
 * (so its own choice applies), else the broker's id, never keeping it syncing
 * (that stamp is read by the approval, `private-landing.ts`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  analyze: vi.fn(async (_input: Record<string, unknown>) => ({
    proposalId: "p-1",
    stats: { itemCount: 1 },
  })),
  registryRow: null as { id: string } | null,
}));

vi.mock("./import-orchestrator.js", () => ({
  ImportOrchestrator: class {
    analyze = h.analyze;
  },
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (h.registryRow ? [h.registryRow] : []),
        }),
      }),
    }),
  },
}));

const { syncConnectionToImport } = await import("./connector-import-bridge.js");

const connector = {
  type: "nango",
  kind: "sync",
  read: async () => ({
    kind: "sync",
    records: [{ model: "Contact", data: { name: "Ada" } }],
  }),
};
const pull = () =>
  syncConnectionToImport({
    ctx: { workspaceId: "ws-1", userId: "u-1", trpcCtx: {} },
    connectionId: "u-1:pod-1:acme",
    model: "Contact",
    connector: connector as never,
  });

describe("syncConnectionToImport — the connection rides on the import", () => {
  beforeEach(() => {
    h.analyze.mockClear();
    h.registryRow = null;
  });

  it("names the registry row when the connection has one", async () => {
    h.registryRow = { id: "11111111-1111-4111-8111-111111111111" };
    await pull();
    expect(h.analyze.mock.calls[0]![0].connectionSync).toEqual({
      connectionId: "11111111-1111-4111-8111-111111111111",
      provider: "acme",
      kinds: ["Contact"],
    });
  });

  it("names the broker's connection when the registry has no row for it", async () => {
    await pull();
    expect(h.analyze.mock.calls[0]![0].connectionSync).toEqual({
      connectionId: "u-1:pod-1:acme",
      provider: "acme",
      kinds: ["Contact"],
    });
  });
});
