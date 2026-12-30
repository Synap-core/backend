/**
 * The event a stored secret leaves says which secret, never its sealed value.
 * The database is a stand-in that answers every statement with the one row.
 */
import { describe, expect, it, vi } from "vitest";
import { SecretsVaultRepository } from "../secrets-vault-repository.js";

const row = {
  id: "s1",
  userId: "u1",
  name: "Mail",
  type: "password",
  description: "sealed-words",
  aLaterColumn: "sealed-later",
  encryptedData: "sealed-value",
  iv: "sealed-iv",
  authTag: "sealed-tag",
  passwordFingerprint: "sealed-print",
};

function standInDb(): unknown {
  const db: unknown = new Proxy(() => undefined, {
    get: (_t, key) =>
      key === "then" ? (done: (rows: unknown[]) => void) => done([row]) : db,
    apply: () => db,
  });
  return new Proxy(
    {},
    {
      get: (_t, key) =>
        key === "query"
          ? {
              secrets: {
                findFirst: async () => row,
                findMany: async () => [row],
              },
            }
          : (db as Record<string | symbol, unknown>)[key],
    }
  );
}

describe("the event of a stored secret", () => {
  it("names it, on create and on update, without the sealed value", async () => {
    const append = vi.fn(async (_event: { data: unknown }) => undefined);
    const repo = new SecretsVaultRepository(standInDb(), {
      append,
    } as unknown as ConstructorParameters<typeof SecretsVaultRepository>[1]);
    const saved = await repo.create(row as never, "u1");
    await repo.update("s1", { name: "Mail" } as never, "u1");

    expect(append).toHaveBeenCalledTimes(2);
    for (const [event] of append.mock.calls) {
      expect(event.data).toMatchObject({ id: "s1", name: "Mail" });
      expect(JSON.stringify(event)).not.toContain("sealed-");
    }
    // The caller still gets the row it stored.
    expect(saved).toMatchObject({ encryptedData: "sealed-value" });
  });
});
