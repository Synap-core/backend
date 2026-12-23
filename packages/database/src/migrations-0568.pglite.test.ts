/**
 * REAL-POSTGRES (PGlite) test for migration 0568 — `needs_you_items`.
 *
 * A booted pod (0568, twice) and a fresh install (the baseline's own block,
 * then 0568) get the same table, and it is the Drizzle one.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { needsYouItems } from "./schema/needs-you-items.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) =>
  readFileSync(resolve(HERE, "../migrations", file), "utf8");
const M0568 = read("0568_needs_you_items.sql");
const M0569 = read("0569_needs_you_items_cause_key.sql");
const BASELINE = read("0000_baseline_schema.sql");
const AT = BASELINE.indexOf("-- 0568: needs-you as one table");
/** The baseline's own block for this table. */
const BASELINE_BLOCK = BASELINE.slice(
  AT,
  BASELINE.indexOf(
    'WHERE "settled_at" IS NULL;',
    BASELINE.indexOf("idx_needs_you_items_open_group", AT)
  ) + 'WHERE "settled_at" IS NULL;'.length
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
      WHERE table_name = 'needs_you_items' ORDER BY column_name`
  );
  const indexes = await pg.query<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes
      WHERE tablename = 'needs_you_items' ORDER BY indexname`
  );
  return { columns: columns.rows, indexes: indexes.rows };
}

describe("migration 0568 — needs_you_items", { timeout: 60_000 }, () => {
  it("a booted pod (twice) and a fresh install get the Drizzle table", async () => {
    expect(AT).toBeGreaterThan(-1);
    const booted = await shape([M0568, M0568, M0569]);
    const fresh = await shape([BASELINE_BLOCK, M0568, M0569]);
    // The later column (0569) is added on top: its own test covers its block.
    const baselineOnly = await shape([BASELINE_BLOCK, M0569]);
    expect(fresh).toEqual(booted);
    expect(baselineOnly).toEqual(booted);

    const declared = getTableConfig(needsYouItems)
      .columns.map((c) => ({
        column_name: c.name,
        data_type: c.getSQLType(),
        is_nullable: c.notNull || c.primary ? "NO" : "YES",
      }))
      .sort((a, b) => a.column_name.localeCompare(b.column_name));
    expect(booted.columns).toEqual(declared);
    // The primary key and the four indexes (the fourth is 0569's).
    expect(booted.indexes).toHaveLength(5);
  });
});
