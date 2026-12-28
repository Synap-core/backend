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
const { revokeApiKeys, attachFullAccessGrant } = vi.hoisted(() => ({
  revokeApiKeys: vi.fn(async (_tx: unknown, _p: unknown) => []),
  attachFullAccessGrant: vi.fn(async (_a: unknown) => undefined),
}));
vi.mock("@synap/database/api-key-revocation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  revokeApiKeys,
}));
vi.mock("@synap/api", () => ({ attachFullAccessGrant }));

const { mintIsHubKey, isHubKeyLive } =
  await import("./provision-hub-key-mint.js");

/** A transaction recorder: `ops` is the order the statements ran in. */
function fakeDb(opts: { insertFails?: boolean } = {}) {
  const ops: string[] = [];
  // The advisory lock: held until its transaction ends, like pg_advisory_xact_lock.
  let held: Promise<void> = Promise.resolve();
  const makeTx = () => {
    let release: () => void = () => undefined;
    const tx = {
      execute: async () => {
        // Take the lock's place in line synchronously, then wait for the holder.
        const before = held;
        held = new Promise<void>((r) => (release = r));
        await before;
        ops.push("lock");
      },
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
    return { tx, release: () => release() };
  };
  revokeApiKeys.mockImplementation(async () => {
    ops.push("revoke");
    return [];
  });
  return {
    ops,
    db: {
      transaction: async <T>(
        fn: (t: ReturnType<typeof makeTx>["tx"]) => Promise<T>
      ) => {
        const { tx, release } = makeTx();
        try {
          return await fn(tx);
        } finally {
          release();
        }
      },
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

  it("attaches the full-access grant to the committed key", async () => {
    const { db } = fakeDb();
    await mintIsHubKey(db, "svc-1");
    expect(attachFullAccessGrant).toHaveBeenCalledWith(
      expect.objectContaining({ apiKeyId: "key-1", principalUserId: "system" })
    );
  });

  it("a failed grant rejects: no key is returned", async () => {
    const { db } = fakeDb();
    attachFullAccessGrant.mockRejectedValueOnce(new Error("grant"));
    await expect(mintIsHubKey(db, "svc-1")).rejects.toThrow("grant");
  });

  it("two overlapping mints run one after the other, never interleaved", async () => {
    const { db, ops } = fakeDb();
    await Promise.all([mintIsHubKey(db, "svc-1"), mintIsHubKey(db, "svc-1")]);
    expect(ops).toEqual([
      "lock",
      "revoke",
      "delete",
      "insert",
      "lock",
      "revoke",
      "delete",
      "insert",
    ]);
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
