/**
 * A capability tool DECLARES how it authenticates, and a declaration that
 * cannot work is refused at INSTALL (capability auth audit ac781d9c, founder
 * 30 Nov 2026; lane A1).
 *
 * ── THE GAP ─────────────────────────────────────────────────────────────────
 * The control plane's publish checked a tool's `credentialRef`; the pod's own
 * install did not. A typo'd ref (`apiKeySecrt` for the `apiKeySecret` vault
 * entry) was stored as is (the remap only rewrites a ref it recognises), so
 * the capability installed and every call then failed with "Unsupported
 * provider scheme". And `authBinding` could only be set after install.
 *
 * The db is stubbed at the DATABASE boundary (the vault-placeholder pattern):
 * the REAL `toolsRouter` caller runs between the applier and the write, so the
 * assertions read what the `tools` row would actually hold, and "nothing was
 * written" is a count of inserts, not a helper that was not called.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  inserted: [] as Array<{
    table: unknown;
    values: Record<string, unknown>;
    id: string;
  }>,
  mockCheckPermissionOrPropose: vi.fn(),
}));

vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: h.mockCheckPermissionOrPropose,
  createPendingProposal: vi.fn(),
}));
vi.mock("../../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: vi.fn(async () => undefined),
}));
// Who is a pod admin is read on real tables in
// connectors/shared-key-target.pglite.test.ts; this file stubs the db.
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => false,
}));
vi.mock("./cp-template-client.js", () => ({
  fetchCPCapabilityTemplate: vi.fn(async () => null),
}));
vi.mock("../links/links-service.js", () => ({
  createLinks: vi.fn(async () => []),
  getLinksFor: vi.fn(async () => []),
  deleteLink: vi.fn(async () => undefined),
}));
vi.mock("../../routers/capability-containers.js", () => ({
  capabilityContainersRouter: {
    createCaller: () => ({
      create: vi.fn(async () => ({ capability: { id: "cap-1" } })),
      addPart: vi.fn(async () => ({ ok: true })),
    }),
  },
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
  getSyncGenerationState: async () => ({ generation: 1, isPrimary: true }),
  invalidateSyncGenerationCache: vi.fn(),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  oweEvent: async () => ({
    id: "owed-1",
    at: new Date(),
    type: "x",
    duplicate: false,
  }),
  dispatchOwed: async () => 1,
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const { secrets } = await import("@synap/database/schema");
  // A read of the vault finds the secrets written so far; any other, nothing.
  const select = () => {
    let rows: unknown[] = [];
    const chain = {
      from: (table: unknown) => {
        if (table === secrets)
          rows = h.inserted
            .filter((r) => r.table === secrets)
            .map(({ values, id }) => ({ ...values, id }));
        return chain;
      },
      where: () => chain,
      orderBy: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      limit: async () => rows,
      then: (resolve: (found: unknown[]) => unknown) => resolve(rows),
    };
    return chain;
  };
  const updateChain = { set: () => updateChain, where: async () => undefined };
  let n = 0;
  return {
    ...actual,
    encryptServerSide: vi.fn(() => ({
      encryptedData: "enc",
      iv: "iv",
      authTag: "tag",
    })),
    db: {
      // A write and its owed fact share one transaction (durable events).
      async transaction(fn: (tx: unknown) => unknown) {
        return fn(this);
      },
      select,
      update: () => updateChain,
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          const id = `9c4d5e6f-7081-4c93-9da4-${String(++n).padStart(12, "0")}`;
          h.inserted.push({ table, values, id });
          const returned = {
            returning: async () => [{ ...values, id }],
            onConflictDoNothing: () => returned,
            onConflictDoUpdate: () => returned,
            then: (resolve: (v: unknown) => unknown) => resolve(undefined),
          };
          return returned;
        },
      }),
      query: { skills: { findFirst: async () => null } },
    },
  };
});

import { createCapabilityFromDefinition } from "./create-from-definition.js";
import { tools } from "@synap/database/schema";

const WS = "6f1c2a3b-4d5e-4f60-8a71-b2c3d4e5f601";
const UID = "7a2b3c4d-5e6f-4a71-9b82-c3d4e5f60712";

/** The catalog's `generic-apikey` shape: one vault entry, one tool naming it. */
function manifest(tool: Record<string, unknown>) {
  return {
    key: "acme",
    name: "Acme",
    params: [{ name: "apiKey", required: true }],
    vault: [
      {
        ref: "apiKeySecret",
        name: "Acme API key",
        value: "{{apiKey}}",
        type: "api_key",
      },
    ],
    tools: [
      {
        name: "acme_api",
        kind: "api",
        executor: "is-agent",
        config: { baseUrl: "https://api.acme.test" },
        ...tool,
      },
    ],
    skills: [],
    playbooks: [],
  };
}

const apply = (def: Record<string, unknown>) =>
  createCapabilityFromDefinition(def as never, { apiKey: "sk_live_x" }, {
    userId: UID,
    workspaceId: WS,
    authenticated: true,
  } as never);

const toolRows = () =>
  h.inserted.filter((r) => r.table === tools).map((r) => r.values);

beforeEach(() => {
  h.inserted.length = 0;
  h.mockCheckPermissionOrPropose.mockReset();
  h.mockCheckPermissionOrPropose.mockResolvedValue({ granted: true });
});

describe("install refuses a credentialRef the runtime cannot call", () => {
  it("a typo'd vault ref is refused before ANYTHING is written, with the fix in the message", async () => {
    const err = await apply(manifest({ credentialRef: "apiKeySecrt" })).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    // Which tool, which ref, what is allowed, how to fix.
    expect(message).toContain('Tool "acme_api"');
    expect(message).toContain('"apiKeySecrt"');
    expect(message).toContain('"apiKeySecret"');
    expect(message).toMatch(/nango:\/\/.*vault:\/\/.*mcp:\/\//);
    expect(message).toContain("tools[0].credentialRef");
    // A caller's bad manifest is a 400, never a retryable 500.
    expect((err as { code?: string }).code).toBe("BAD_REQUEST");
    // Not even the vault secret: the refusal leaves nothing half-installed.
    expect(h.inserted).toEqual([]);
  });

  it("a scheme no runtime handler takes is refused", async () => {
    await expect(
      apply(manifest({ credentialRef: "oauth2://github" }))
    ).rejects.toThrow(/"oauth2:\/\/", which this pod cannot call/);
    expect(h.inserted).toEqual([]);
  });

  it("a per-principal binding on an OAuth (nango://) tool is refused: it resolves a vault key", async () => {
    await expect(
      apply(
        manifest({ credentialRef: "nango://github", authBinding: "per_user" })
      )
    ).rejects.toThrow(/authBinding "per_user".*not a vault key/);
    expect(h.inserted).toEqual([]);
  });

  it("the same manifest with the right ref installs, the ref swapped for the created secret", async () => {
    await apply(manifest({ credentialRef: "apiKeySecret" }));
    const [row] = toolRows();
    expect(row?.credentialRef).toMatch(/^vault:\/\/.+/);
  });
});

describe("a tool's declared authBinding lands on its row", () => {
  it("per_user is persisted at install", async () => {
    await apply(
      manifest({
        credentialRef: "apiKeySecret",
        authBinding: "per_user",
        scopes: ["read:records"],
      })
    );
    const rows = toolRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "acme_api",
      authBinding: "per_user",
    });
  });

  it("no declaration writes no binding: the column default (static) applies", async () => {
    await apply(manifest({ credentialRef: "apiKeySecret" }));
    const rows = toolRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty("authBinding");
  });
});
