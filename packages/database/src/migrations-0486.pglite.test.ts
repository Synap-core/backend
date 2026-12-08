/**
 * REAL-POSTGRES (PGlite) test for migration 0486 — where a tool's data lives
 * (wave d7da2a59):
 *   - adds `installations.locations` jsonb NOT NULL DEFAULT '{}', and a row
 *     from before reads `{}`;
 *   - adds the two partial host-job indexes (relay files, folder checks);
 *   - runs twice to the same tables (idempotent);
 *   - the drizzle schema, the baseline and the boot coherence list name the
 *     column, and the baseline creates both indexes.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { installations } from "./schema/installations.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0486 = read("0486_installation_locations.sql");
const BASELINE = read("0000_baseline_schema.sql");

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  // The tables as 0409 / 0478 left them, as far as this migration reads them.
  await pg.exec(`
    CREATE TABLE installations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      capability_key text NOT NULL,
      settings jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE host_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL,
      machine_user_id text NOT NULL,
      spec jsonb NOT NULL,
      queued_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz
    );
    INSERT INTO installations (capability_key) VALUES ('screen-recorder');
  `);
  await pg.exec(M0486);
  await pg.exec(M0486);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0486 — installations.locations and the host-job indexes", () => {
  it("adds a NOT NULL jsonb column defaulting to {}; a row from before reads {}", async () => {
    const col = await pg.query<{
      data_type: string;
      is_nullable: string;
      column_default: string;
    }>(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
       WHERE table_name = 'installations' AND column_name = 'locations'`
    );
    expect(col.rows).toHaveLength(1);
    expect(col.rows[0]).toMatchObject({
      data_type: "jsonb",
      is_nullable: "NO",
    });
    expect(col.rows[0]!.column_default).toMatch(/'\{\}'::jsonb/);
    const row = await pg.query<{ locations: unknown }>(
      `SELECT locations FROM installations`
    );
    expect(row.rows).toEqual([{ locations: {} }]);
  });

  it("adds the two partial indexes, each with its predicate", async () => {
    const idx = await pg.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'host_jobs' ORDER BY indexname`
    );
    const by = Object.fromEntries(
      idx.rows.map((r) => [r.indexname, r.indexdef])
    );
    expect(by.idx_host_jobs_relay_file).toMatch(/relayFile/);
    expect(by.idx_host_jobs_builtin).toMatch(/builtin/);
  });

  it("the drizzle schema, the baseline and the boot check name them", () => {
    expect(getTableConfig(installations).columns.map((c) => c.name)).toContain(
      "locations"
    );
    expect(BASELINE).toContain(
      `ALTER TABLE "installations" ADD COLUMN IF NOT EXISTS "locations" jsonb NOT NULL DEFAULT '{}'::jsonb;`
    );
    expect(BASELINE).toContain(`"idx_host_jobs_relay_file"`);
    expect(BASELINE).toContain(`"idx_host_jobs_builtin"`);
    expect(
      REQUIRED_COLUMNS.filter(
        (c) => c.table === "installations" && c.column === "locations"
      )
    ).toEqual([
      expect.objectContaining({ addedBy: "0486_installation_locations.sql" }),
    ]);
  });
});
