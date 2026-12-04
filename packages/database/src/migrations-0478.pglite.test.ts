/**
 * REAL-POSTGRES (PGlite) test for migration 0478 — an installation's settings
 * (founder decision 8023c577, design a634cc30 §2):
 *   - adds `installations.settings` jsonb NOT NULL DEFAULT '{}', and a row
 *     from before reads `{}`;
 *   - runs twice to the same table (idempotent);
 *   - the drizzle schema, the baseline (an ALTER after the CREATE) and the
 *     boot coherence list all name it.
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
const M0478 = read("0478_installation_settings.sql");
const BASELINE = read("0000_baseline_schema.sql");

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  // The table as 0409 left it, as far as this migration reads it.
  await pg.exec(`
    CREATE TABLE installations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      capability_key text NOT NULL,
      manifest jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    INSERT INTO installations (capability_key) VALUES ('media-ffmpeg');
  `);
  await pg.exec(M0478);
  await pg.exec(M0478);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0478 — installations.settings", () => {
  it("adds a NOT NULL jsonb column defaulting to {}; a row from before reads {}", async () => {
    const col = await pg.query<{
      data_type: string;
      is_nullable: string;
      column_default: string;
    }>(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
       WHERE table_name = 'installations' AND column_name = 'settings'`
    );
    expect(col.rows).toHaveLength(1);
    expect(col.rows[0]).toMatchObject({
      data_type: "jsonb",
      is_nullable: "NO",
    });
    expect(col.rows[0]!.column_default).toMatch(/'\{\}'::jsonb/);
    const row = await pg.query<{ settings: unknown }>(
      `SELECT settings FROM installations`
    );
    expect(row.rows).toEqual([{ settings: {} }]);
  });

  it("the drizzle schema, the baseline's installations table and the boot check name it", () => {
    expect(getTableConfig(installations).columns.map((c) => c.name)).toContain(
      "settings"
    );
    // As every later column of a table the baseline creates: an ALTER after
    // the CREATE, which keeps 0409's CREATE verbatim in it.
    expect(BASELINE).toContain(
      `ALTER TABLE "installations" ADD COLUMN IF NOT EXISTS "settings" jsonb NOT NULL DEFAULT '{}'::jsonb;`
    );
    expect(
      REQUIRED_COLUMNS.filter(
        (c) => c.table === "installations" && c.column === "settings"
      )
    ).toEqual([
      expect.objectContaining({ addedBy: "0478_installation_settings.sql" }),
    ]);
  });
});
