/**
 * REAL-POSTGRES (PGlite) test for migration 0586 — `api_keys.oauth_family_id`:
 * the pod app sign-in (refresh family) a key belongs to. Nullable, no
 * backfill (a key from before lives at most one hour). The migration is
 * idempotent, the baseline carries the column so both match the drizzle
 * schema, and the boot coherence list names it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { apiKeys } from "./schema/api-keys.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0586 = read("0586_api_keys_oauth_family.sql");
const BASELINE = read("0000_baseline_schema.sql");

/** The baseline's api_keys section, plus the one column it adds further down. */
const KEYS_BLOCK =
  BASELINE.slice(
    BASELINE.indexOf("-- ─── 37. api_keys"),
    BASELINE.indexOf("-- ─── 38. provisioning_tokens")
  ) +
  `\nALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "parent_key_id" uuid;\n`;

const NEW_COLUMNS = ["oauth_family_id"];

const columns = async (client: PGlite) =>
  (
    await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'api_keys'`
    )
  ).rows.map((r) => r.column_name);

describe("migration 0586 — api_keys.oauth_family_id", () => {
  it("adds the nullable column, twice without error, keeping existing rows", async () => {
    const pg = new PGlite();
    // A pod before 0586: the baseline section WITHOUT the new column.
    await pg.exec(
      KEYS_BLOCK.split("\n")
        .filter((l) => !NEW_COLUMNS.some((c) => l.includes(c)))
        .join("\n")
    );
    for (const c of NEW_COLUMNS) expect(await columns(pg)).not.toContain(c);
    await pg.exec(
      `INSERT INTO api_keys (user_id, key_name, key_prefix, key_hash)
       VALUES ('agent-a', 'a', 'synap_hub_live_', 'hash-a')`
    );

    await pg.exec(M0586);
    await pg.exec(M0586);

    const { rows } = await pg.query<Record<string, unknown>>(
      `SELECT oauth_family_id FROM api_keys`
    );
    expect(rows).toEqual([{ oauth_family_id: null }]);
    await pg.close();
  });

  it("the baseline and the migration both match every column the schema declares", async () => {
    const declared = getTableConfig(apiKeys)
      .columns.map((c) => c.name)
      .sort();
    for (const c of NEW_COLUMNS) expect(declared).toContain(c);

    const base = new PGlite();
    await base.exec(KEYS_BLOCK);
    expect((await columns(base)).sort()).toEqual(declared);
    await base.exec(M0586);
    expect((await columns(base)).sort()).toEqual(declared);
    await base.close();
  });

  it("the boot coherence list names it", () => {
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "api_keys",
      column: "oauth_family_id",
      addedBy: "0586_api_keys_oauth_family.sql",
    });
  });
});
