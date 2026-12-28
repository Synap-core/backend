/**
 * The IS Hub key swap is one locked transaction (lane: key hand-over race).
 *
 * Before: revoke, delete and insert were three separate statements, and a
 * failed insert was swallowed, so a second registration could revoke the key
 * the first one had just returned, and a failed mint still answered success
 * with an empty key. The database handle is a recorder; the real helper runs.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("bcrypt", () => ({ default: { hash: async () => "bcrypt-hash" } }));
vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  return databaseMock(importOriginal, {});
});
const { revokeApiKeys } = vi.hoisted(() => ({
  revokeApiKeys: vi.fn(async (_tx: unknown, _p: unknown) => []),
}));
vi.mock("@synap/database/api-key-revocation", () => ({ revokeApiKeys }));

const { mintIsHubKey, isHubKeyLive } =
  await import("./provision-hub-key-mint.js");

/** A transaction recorder: `ops` is the order the statements ran in. */
function fakeDb(opts: { insertFails?: boolean } = {}) {
  const ops: string[] = [];
  const tx = {
    execute: async () => void ops.push("lock"),
    delete: () => ({ where: async () => void ops.push("delete") }),
    insert: () => ({
      values: () => ({
        returning: async () => {
          ops.push("insert");
          if (opts.insertFails) throw new Error("insert failed");
          return [{ id: "key-1" }];
        },
      }),
    }),
    update: () => ({}),
  };
  revokeApiKeys.mockImplementation(async () => {
    ops.push("revoke");
    return [];
  });
  return {
    ops,
    db: {
      transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    },
  };
}

describe("mintIsHubKey", () => {
  it("takes the per-IS lock first, then swaps the key inside the same transaction", async () => {
    const { db, ops } = fakeDb();
    const out = await mintIsHubKey(db, "svc-1");
    expect(ops).toEqual(["lock", "revoke", "delete", "insert"]);
    expect(out.apiKeyId).toBe("key-1");
    expect(out.plaintext).toMatch(/^synap_hub_[a-z]+_[0-9a-f]{64}$/);
  });

  it("a failed insert rejects: no key is returned", async () => {
    const { db } = fakeDb({ insertFails: true });
    await expect(mintIsHubKey(db, "svc-1")).rejects.toThrow("insert failed");
  });
});

describe("isHubKeyLive", () => {
  const dbWith = (rows: unknown[]) => ({
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => rows }) }),
    }),
  });
  it("is true while the key row is active, false once it was replaced", async () => {
    expect(await isHubKeyLive(dbWith([{ id: "k" }]), "k")).toBe(true);
    expect(await isHubKeyLive(dbWith([]), "k")).toBe(false);
  });
});
