/**
 * REAL-POSTGRES (PGlite) test for migration 0572 — `session_blocks`.
 *
 * A booted pod (0572, twice) and a fresh install (the baseline's own block,
 * then 0572) get the same table, it is the Drizzle one, and it holds one OPEN
 * block per (session, key).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { sessionBlocks } from "./schema/session-blocks.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) =>
  readFileSync(resolve(HERE, "../migrations", file), "utf8");
const M0572 = read("0572_session_blocks.sql");
const BASELINE = read("0000_baseline_schema.sql");
const AT = BASELINE.indexOf("-- 0572: what stopped a session");
const LAST = 'ON "session_blocks" ("session_id");';
/** The baseline's own block for this table. */
const BASELINE_BLOCK = BASELINE.slice(
  AT,
  BASELINE.indexOf(LAST, AT) + LAST.length
);

async function shape(statements: string[]) {
  const pg = new PGlite();
  for (const s of statements) await pg.exec(s);
  const columns = await pg.query<{
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_name = 'session_blocks' ORDER BY column_name`
  );
  const indexes = await pg.query<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes
      WHERE tablename = 'session_blocks' ORDER BY indexname`
  );
  return { pg, columns: columns.rows, indexes: indexes.rows };
}

describe("migration 0572 — session_blocks", { timeout: 60_000 }, () => {
  it("a booted pod (twice) and a fresh install get the Drizzle table", async () => {
    expect(AT).toBeGreaterThan(-1);
    const booted = await shape([M0572, M0572]);
    const fresh = await shape([BASELINE_BLOCK, M0572]);
    const baselineOnly = await shape([BASELINE_BLOCK]);
    expect(fresh.columns).toEqual(booted.columns);
    expect(fresh.indexes).toEqual(booted.indexes);
    expect(baselineOnly.columns).toEqual(booted.columns);
    expect(baselineOnly.indexes).toEqual(booted.indexes);

    const declared = getTableConfig(sessionBlocks)
      .columns.map((c) => ({
        column_name: c.name,
        data_type: c.getSQLType(),
        is_nullable: c.notNull || c.primary ? "NO" : "YES",
      }))
      .sort((a, b) => a.column_name.localeCompare(b.column_name));
    expect(booted.columns).toEqual(declared);
    // The primary key and the two indexes.
    expect(booted.indexes).toHaveLength(3);
  });

  it("one OPEN block per (session, key); a lifted one does not count", async () => {
    const { pg } = await shape([M0572]);
    const open = () =>
      pg.query<{ id: string }>(
        `INSERT INTO session_blocks (session_id, block_key, what, why, lifted_by)
         VALUES ('00000000-0000-0000-0000-000000000001', 'k', 'run_refused', '{}'::jsonb, 'person')
         ON CONFLICT (session_id, block_key) WHERE lifted_at IS NULL DO NOTHING
         RETURNING id`
      );
    expect((await open()).rows).toHaveLength(1);
    expect((await open()).rows).toHaveLength(0);
    await pg.query(`UPDATE session_blocks SET lifted_at = now()`);
    expect((await open()).rows).toHaveLength(1);
  });
});
