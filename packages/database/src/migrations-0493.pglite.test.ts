/**
 * REAL-POSTGRES (PGlite) test for migration 0493 — the newest renderer bundle
 * version's release notes, as the control plane's metadata read sends them:
 *   - it applies twice on top of 0436 + 0449 + 0481 (idempotent), and keeps
 *     an update row written before it, with no notes;
 *   - the column holds a JSON list;
 *   - the baseline carries the same line; the boot coherence list names it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const FILE = "0493_renderer_bundle_latest_changes.sql";
const M0493 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");
const LINE =
  'ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "latest_changes" jsonb;';

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(read("0436_renderer_bundles.sql"));
  await pg.exec(read("0449_renderer_bundle_updates.sql"));
  await pg.exec(read("0481_renderer_bundle_waiting_since.sql"));
  // An update row written before 0493.
  await pg.exec(
    `INSERT INTO renderer_bundle_updates (slug, latest_version, wait_reason)
     VALUES ('synap-renderers', 'h-0123456789ab', 'soak')`
  );
  await pg.exec(M0493);
  await pg.exec(M0493);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0493 — renderer bundle latest changes", () => {
  it("keeps an update row written before it, with no notes", async () => {
    const { rows } = await pg.query(
      `SELECT latest_version, latest_changes FROM renderer_bundle_updates`
    );
    expect(rows).toEqual([
      { latest_version: "h-0123456789ab", latest_changes: null },
    ]);
  });

  it("holds the notes as a JSON list", async () => {
    const notes = [{ date: "2026-12-08", summary: "Tables are rebuilt." }];
    await pg.query(
      `UPDATE renderer_bundle_updates SET latest_changes = $1::jsonb`,
      [JSON.stringify(notes)]
    );
    const { rows } = await pg.query<{ latest_changes: unknown }>(
      `SELECT latest_changes FROM renderer_bundle_updates`
    );
    expect(rows[0]!.latest_changes).toEqual(notes);
  });

  it("the baseline carries the same line and the boot check names the column", () => {
    expect(M0493).toContain(LINE);
    expect(BASELINE).toContain(LINE);
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "renderer_bundle_updates",
      column: "latest_changes",
      addedBy: FILE,
    });
  });
});
