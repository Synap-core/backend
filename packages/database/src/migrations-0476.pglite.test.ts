/**
 * REAL-POSTGRES (PGlite) test for migration 0476 — pod health snapshots:
 *   - creates `health_snapshots` with exactly the drizzle schema's columns,
 *     and the baseline carries the same table;
 *   - the boot coherence list names it, and both declared indexes exist (the
 *     reads' `(metric_key, at DESC)` and the prune's `(at)`);
 *   - the mark is one of ok / attention / degraded / neutral (a typo is
 *     refused by the database, never stored);
 *   - an unmeasured reading stores value NULL (never 0) and the defaults
 *     (exact true, detail {}, at now);
 *   - runs twice (idempotent).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { healthSnapshots } from "./schema/health-snapshots.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0476 = read("0476_health_snapshots.sql");
const BASELINE = read("0000_baseline_schema.sql");

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(M0476);
  await pg.exec(M0476);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

const columns = async (client: PGlite, table: string) =>
  (
    await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1`,
      [table]
    )
  ).rows
    .map((r) => r.column_name)
    .sort();

const indexes = async (client: PGlite) =>
  (
    await client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'health_snapshots'`
    )
  ).rows;

describe("migration 0476 — health snapshots", () => {
  it("creates the table with the drizzle columns, and so does the baseline", async () => {
    const declared = getTableConfig(healthSnapshots)
      .columns.map((c) => c.name)
      .sort();
    expect(await columns(pg, "health_snapshots")).toEqual(declared);

    const from = BASELINE.indexOf("-- 0476: pod health snapshots");
    expect(from).toBeGreaterThan(0);
    const base = new PGlite();
    await base.exec(BASELINE.slice(from));
    expect(await columns(base, "health_snapshots")).toEqual(declared);
    expect((await indexes(base)).map((i) => i.indexname).sort()).toEqual(
      (await indexes(pg)).map((i) => i.indexname).sort()
    );
    await base.close();
  });

  it("the boot coherence list names it; every declared index exists, the read one newest first", async () => {
    const named = REQUIRED_COLUMNS.filter(
      (c) => c.addedBy === "0476_health_snapshots.sql"
    ).map((c) => c.table);
    expect([...new Set(named)]).toEqual(["health_snapshots"]);
    const declared = getTableConfig(healthSnapshots)
      .indexes.map((i) => i.config.name)
      .sort();
    const present = await indexes(pg);
    expect(
      present
        .map((i) => i.indexname)
        .filter((n) => n !== "health_snapshots_pkey")
        .sort()
    ).toEqual(declared);
    const keyAt = present.find(
      (i) => i.indexname === "health_snapshots_key_at_idx"
    );
    expect(keyAt?.indexdef).toMatch(/\(metric_key, at DESC\)/);
  });

  it("refuses a mark that is not one of the four", async () => {
    await expect(
      pg.query(
        `INSERT INTO health_snapshots (metric_key, section, mark, reason) VALUES ('work.x', 'work', 'great', 'r')`
      )
    ).rejects.toThrow(/health_snapshots_mark_check/);
    for (const mark of ["ok", "attention", "degraded", "neutral"])
      await pg.query(
        `INSERT INTO health_snapshots (metric_key, section, mark, reason) VALUES ('work.x', 'work', $1, 'r')`,
        [mark]
      );
  });

  it("an unmeasured reading stores NULL, never 0, with the defaults", async () => {
    const { rows } = await pg.query<{
      value: number | null;
      exact: boolean;
      detail: Record<string, unknown>;
      at: Date;
    }>(
      `INSERT INTO health_snapshots (metric_key, section, mark, reason)
       VALUES ('work.y', 'work', 'attention', 'Nothing to measure yet.')
       RETURNING value, exact, detail, at`
    );
    expect(rows[0]).toMatchObject({ value: null, exact: true, detail: {} });
    expect(rows[0]!.at).toBeInstanceOf(Date);
  });
});
