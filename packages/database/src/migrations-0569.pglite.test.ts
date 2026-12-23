/**
 * REAL-POSTGRES (PGlite) test for migration 0569 — `needs_you_items.cause_key`.
 *
 * A booted pod (0568 then 0569 twice) and a fresh install (the baseline's two
 * blocks, then the migrations replayed) get the same column and index.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) =>
  readFileSync(resolve(HERE, "../migrations", file), "utf8");
const M0568 = read("0568_needs_you_items.sql");
const M0569 = read("0569_needs_you_items_cause_key.sql");
const BASELINE = read("0000_baseline_schema.sql");
const AT = BASELINE.indexOf("-- 0568: needs-you as one table");
const END = 'WHERE "settled_at" IS NULL AND "cause_key" IS NOT NULL;';
/** The baseline's own blocks for this table (0568, then 0569). */
const BASELINE_BLOCK = BASELINE.slice(AT, BASELINE.indexOf(END) + END.length);

async function shape(statements: string[]) {
  const pg = new PGlite();
  for (const s of statements) await pg.exec(s);
  const column = await pg.query<{ data_type: string; is_nullable: string }>(
    `SELECT data_type, is_nullable FROM information_schema.columns
      WHERE table_name = 'needs_you_items' AND column_name = 'cause_key'`
  );
  const index = await pg.query<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes
      WHERE indexname = 'idx_needs_you_items_open_cause'`
  );
  return { column: column.rows, index: index.rows };
}

describe(
  "migration 0569 — needs_you_items.cause_key",
  { timeout: 60_000 },
  () => {
    it("a booted pod and a fresh install get the column and its index", async () => {
      expect(AT).toBeGreaterThan(-1);
      expect(BASELINE.indexOf(END)).toBeGreaterThan(AT);
      const booted = await shape([M0568, M0569, M0569]);
      const fresh = await shape([BASELINE_BLOCK, M0568, M0569]);
      const baselineOnly = await shape([BASELINE_BLOCK]);
      expect(booted.column).toEqual([
        { data_type: "text", is_nullable: "YES" },
      ]);
      expect(booted.index).toHaveLength(1);
      expect(booted.index[0]!.indexdef).toContain("(user_id, cause_key)");
      expect(fresh).toEqual(booted);
      expect(baselineOnly).toEqual(booted);
    });
  }
);
