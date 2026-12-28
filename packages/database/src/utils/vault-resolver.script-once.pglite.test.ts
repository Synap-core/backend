/**
 * The key made for ONE script run (`script_once`, category `script-once`) is a
 * row of `secrets` that no part of the vault serves to anything but the
 * computer's collection door:
 *
 *   - `resolveVaultSecret` (webhooks, devplane, external dispatch, skills, hub
 *     REST all call it) refuses it for EVERY caller, with and without the
 *     grant path, while an ordinary secret still resolves;
 *   - no list shows it, and nothing hands it over (`notAScriptOnceKey`);
 *   - its category is immutable both ways: nothing becomes one, and one never
 *     becomes anything else (it would join the person's vault);
 *   - an ordinary row is still created, updated and listed as before.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../schema/index.js";
import { ddlFor } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import { SECRET_TYPES } from "@synap-core/types/vault";

const h = vi.hoisted(() => {
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  return { db: null as unknown };
});
vi.mock("../client-pg.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDb: async () => h.db };
});

import { encryptServerSide } from "./server-vault.js";
import { resolveVaultSecret } from "./vault-resolver.js";
import {
  SecretsVaultRepository,
  ScriptOnceCategoryError,
} from "../repositories/secrets-vault-repository.js";

const PERSON = "person-a";
const KEY = "cf-token_ABCdef0123456789";
const ORDINARY = "an-ordinary-password";

let pg: PGlite;
let repo: SecretsVaultRepository;

async function insert(category: string | null, value: string): Promise<string> {
  const id = randomUUID();
  const blob = encryptServerSide(value, {
    column: "secrets.encrypted_data",
    rowId: id,
  });
  await pg.query(
    `INSERT INTO secrets (id, user_id, name, type, category, encrypted_data, iv, auth_tag, encryption_mode)
     VALUES ($1, $2, $3, 'api_key', $4, $5, $6, $7, 'server')`,
    [
      id,
      PERSON,
      `row ${id.slice(0, 4)}`,
      category,
      blob.encryptedData,
      blob.iv,
      blob.authTag,
    ]
  );
  return id;
}
const categoryOf = async (id: string) =>
  (
    await pg.query<{ category: string | null }>(
      `SELECT category FROM secrets WHERE id = $1`,
      [id]
    )
  ).rows[0]!.category;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(
    `CREATE TYPE secret_type AS ENUM (${SECRET_TYPES.map((t) => `'${t}'`).join(", ")});`
  );
  for (const t of [schema.secrets, schema.secretTags, schema.secretAuditLog])
    await pg.exec(ddlFor(t));
  h.db = drizzle(pg, { schema });
  repo = new SecretsVaultRepository(h.db, {
    append: async () => undefined,
  } as never);
}, 120_000);
afterAll(async () => pg?.close());

describe("resolveVaultSecret refuses the key of a script run, for every caller", () => {
  it("an ordinary secret still resolves", async () => {
    const id = await insert("web", ORDINARY);
    expect(await resolveVaultSecret(id, PERSON)).toBe(ORDINARY);
  });

  it("the script-once row resolves to nothing: no field name, no owner path", async () => {
    const id = await insert("script-once", KEY);
    expect(await resolveVaultSecret(id, PERSON)).toBeNull();
    expect(await resolveVaultSecret(id, PERSON, "value")).toBeNull();
  });
});

describe("the vault does not show it, and its category cannot move", () => {
  it("list and categories never show it, whatever the filter", async () => {
    const own = await insert("script-once", KEY);
    const ordinary = await insert("web", ORDINARY);
    const ids = (await repo.list(PERSON, {})).map((s: { id: string }) => s.id);
    expect(ids).toContain(ordinary);
    expect(ids).not.toContain(own);
    expect(
      (await repo.list(PERSON, { category: "script-once" })).map(
        (s: { id: string }) => s.id
      )
    ).not.toContain(own);
    expect(await repo.getCategories(PERSON)).not.toContain("script-once");
  });

  it("nothing becomes one: create and update refuse the category", async () => {
    const ordinary = await insert("web", ORDINARY);
    await expect(
      repo.update(ordinary, { category: "script-once" }, PERSON)
    ).rejects.toBeInstanceOf(ScriptOnceCategoryError);
    expect(await categoryOf(ordinary)).toBe("web");
    await expect(
      repo.create(
        {
          name: "x",
          type: "api_key",
          category: "script-once",
          encryptedData: "a",
          iv: "b",
          authTag: "c",
        },
        PERSON
      )
    ).rejects.toBeInstanceOf(ScriptOnceCategoryError);
  });

  it("one never becomes anything else: it cannot join the person's vault", async () => {
    const own = await insert("script-once", KEY);
    for (const category of ["web", null as unknown as string])
      await expect(
        repo.update(own, { category }, PERSON)
      ).rejects.toBeInstanceOf(ScriptOnceCategoryError);
    await expect(
      repo.update(own, { name: "renamed" }, PERSON)
    ).rejects.toBeInstanceOf(ScriptOnceCategoryError);
    expect(await categoryOf(own)).toBe("script-once");
  });

  it("an ordinary row is updated as before", async () => {
    const ordinary = await insert("web", ORDINARY);
    const updated = await repo.update(ordinary, { name: "renamed" }, PERSON);
    expect(updated.name).toBe("renamed");
  });
});
