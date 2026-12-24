/**
 * REAL-POSTGRES (PGlite) test for migration 0485 — what a connection may
 * reach (`secrets.granted_scopes`, `scopes_source`, `scopes_read_at`):
 *   - adds the three columns with the drizzle schema's types, and runs twice
 *     (idempotent) without touching an existing row;
 *   - the baseline creates them on a fresh pod;
 *   - the boot coherence list names each one with this migration.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { secrets } from "./schema/secrets-vault.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0485 = read("0485_secrets_granted_scopes.sql");
const BASELINE = read("0000_baseline_schema.sql");

const NEW_COLUMNS = {
  granted_scopes: "ARRAY",
  scopes_source: "text",
  scopes_read_at: "timestamp with time zone",
} as const;

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TABLE secrets (id uuid PRIMARY KEY, user_id text NOT NULL, account_hint text);
    INSERT INTO secrets (id, user_id, account_hint)
      VALUES ('00000000-0000-0000-0000-000000000001', 'u1', 'nango-1');
  `);
  await pg.exec(M0485);
  await pg.exec(M0485);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("0485 — secrets granted scopes", () => {
  it("adds the three columns, typed, idempotently, leaving rows alone", async () => {
    const { rows } = await pg.query<{
      column_name: string;
      data_type: string;
      udt_name: string;
    }>(
      `SELECT column_name, data_type, udt_name FROM information_schema.columns
       WHERE table_name = 'secrets' AND column_name = ANY($1)`,
      [Object.keys(NEW_COLUMNS)]
    );
    const types = Object.fromEntries(rows.map((r) => [r.column_name, r]));
    for (const [column, type] of Object.entries(NEW_COLUMNS)) {
      expect(types[column]?.data_type, column).toBe(type);
    }
    expect(types.granted_scopes!.udt_name).toBe("_text");
    const row = await pg.query<{ granted_scopes: unknown }>(
      `SELECT granted_scopes FROM secrets`
    );
    expect(row.rows).toEqual([{ granted_scopes: null }]);
  });

  it("the drizzle schema declares the same columns", () => {
    const declared = new Map(
      getTableConfig(secrets).columns.map((c) => [c.name, c.getSQLType()])
    );
    expect(declared.get("granted_scopes")).toBe("text[]");
    expect(declared.get("scopes_source")).toBe("text");
    expect(declared.get("scopes_read_at")).toBe("timestamp with time zone");
  });

  it("the baseline adds them, and the boot coherence list names them", () => {
    for (const column of Object.keys(NEW_COLUMNS)) {
      expect(BASELINE).toMatch(
        new RegExp(`ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "${column}"`)
      );
      expect(
        REQUIRED_COLUMNS.some(
          (c) =>
            c.table === "secrets" &&
            c.column === column &&
            c.addedBy === "0485_secrets_granted_scopes.sql"
        ),
        column
      ).toBe(true);
    }
  });
});
