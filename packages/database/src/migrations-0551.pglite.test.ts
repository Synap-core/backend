/**
 * REAL-POSTGRES (PGlite) test for migration 0551 — the property role's
 * semantic half (founder decision D1):
 *   - adds `profile_properties.semantic_role` with its CHECK (amount,
 *     reference, title, identifier only: a date role or `status` is refused,
 *     they have their own stores) and one property per role per profile;
 *   - existing rows keep their meaning: no backfill, a temporal role and a
 *     lifecycle are untouched;
 *   - runs twice (idempotent), over a table that already has the column;
 *   - the baseline carries the same block; boot coherence names the column.
 *
 * Rows rule out: a CHECK that admits a temporal role or `status` (two stores
 * for one meaning), a missing or non-partial unique index (two `amount`s on one
 * kind, or every NULL colliding), a backfill that rewrites old rows.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";
import { profileProperties } from "./schema/profile-properties.js";
import { pgliteTableDdl } from "./testing/pglite-table-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0551 = read("0551_property_semantic_role.sql");
const BASELINE = read("0000_baseline_schema.sql");

const id = (n: string) => `00000000-0000-0000-0000-0000000000${n}`;

/**
 * `profile_properties` as a pod had it BEFORE 0551: the table derived from the
 * Drizzle schema (never hand-typed), minus the column this migration adds.
 */
const preTable = (): string =>
  `${pgliteTableDdl(profileProperties)}
   ALTER TABLE profile_properties DROP COLUMN IF EXISTS semantic_role;`;

const PRE_ROWS = `
  INSERT INTO profile_properties (profile_id, property_def_id, is_lifecycle, temporal_role) VALUES
    ('${id("a1")}', '${id("d1")}', true,  NULL),
    ('${id("a1")}', '${id("d2")}', false, 'due'),
    ('${id("a1")}', '${id("d3")}', false, NULL),
    ('${id("a1")}', '${id("d4")}', false, NULL),
    ('${id("a2")}', '${id("d3")}', false, NULL);
`;

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(preTable());
  await pg.exec(PRE_ROWS);
  await pg.exec(M0551);
  await pg.exec(M0551);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

const setRole = (profile: string, def: string, role: string | null) =>
  pg.query(
    `UPDATE profile_properties SET semantic_role = $3 WHERE profile_id = $1 AND property_def_id = $2`,
    [id(profile), id(def), role]
  );

describe("migration 0551 — the property role's semantic half", () => {
  it("adds the column empty: existing rows keep their meaning", async () => {
    const rows = (
      await pg.query<{
        is_lifecycle: boolean;
        temporal_role: string | null;
        semantic_role: string | null;
      }>(
        `SELECT is_lifecycle, temporal_role, semantic_role FROM profile_properties ORDER BY profile_id, property_def_id`
      )
    ).rows;
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.semantic_role === null)).toBe(true);
    expect(rows.filter((r) => r.is_lifecycle)).toHaveLength(1);
    expect(rows.filter((r) => r.temporal_role === "due")).toHaveLength(1);
  });

  it("accepts the four semantic roles", async () => {
    for (const role of ["amount", "reference", "title", "identifier"]) {
      await setRole("a2", "d3", role);
    }
    await setRole("a2", "d3", null);
  });

  it("refuses a date role, `status` and an unknown value: they are not this store's", async () => {
    for (const role of ["due", "start", "status", "price"]) {
      await expect(setRole("a1", "d3", role)).rejects.toThrow();
    }
  });

  it("one property per role per kind; another kind may use the same role", async () => {
    await setRole("a1", "d3", "amount");
    await expect(setRole("a1", "d4", "amount")).rejects.toThrow();
    await setRole("a1", "d4", "reference");
    await setRole("a2", "d3", "amount");
    const held = (
      await pg.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM profile_properties WHERE semantic_role IS NOT NULL`
      )
    ).rows[0].n;
    expect(held).toBe(3);
  });

  it("the baseline carries the column, the CHECK and the index; boot coherence names the column", () => {
    const from = BASELINE.indexOf("-- 0551:");
    expect(from).toBeGreaterThan(0);
    const block = BASELINE.slice(from);
    expect(block).toContain(
      `ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "semantic_role" text;`
    );
    expect(block).toContain(
      `CHECK ("semantic_role" IS NULL OR "semantic_role" IN ('amount','reference','title','identifier'))`
    );
    expect(block).toContain(`"profile_properties_one_semantic_role_uniq"`);
    expect(
      REQUIRED_COLUMNS.some(
        (c) =>
          c.table === "profile_properties" &&
          c.column === "semantic_role" &&
          c.addedBy === "0551_property_semantic_role.sql"
      )
    ).toBe(true);
  });

  it("the baseline block alone builds the same constraints (a fresh pod)", async () => {
    const fresh = new PGlite();
    try {
      await fresh.exec(preTable());
      await fresh.exec(BASELINE.slice(BASELINE.indexOf("-- 0551:")));
      await fresh.exec(`INSERT INTO profile_properties (profile_id, property_def_id) VALUES
        ('${id("a1")}', '${id("d1")}'), ('${id("a1")}', '${id("d2")}')`);
      await fresh.query(
        `UPDATE profile_properties SET semantic_role = 'title' WHERE property_def_id = $1`,
        [id("d1")]
      );
      await expect(
        fresh.query(
          `UPDATE profile_properties SET semantic_role = 'title' WHERE property_def_id = $1`,
          [id("d2")]
        )
      ).rejects.toThrow();
      await expect(
        fresh.query(
          `UPDATE profile_properties SET semantic_role = 'due' WHERE property_def_id = $1`,
          [id("d2")]
        )
      ).rejects.toThrow();
    } finally {
      await fresh.close();
    }
  });
});
