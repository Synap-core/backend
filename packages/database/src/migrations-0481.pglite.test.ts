/**
 * REAL-POSTGRES (PGlite) test for migration 0481 — the renderer bundle soak
 * counts from the oldest version the pod waited on (finding edeb8ba4):
 *   - it applies twice on top of 0436 + 0449 (idempotent), and keeps an
 *     update row written before it, with nothing waiting since;
 *   - the baseline carries the same lines; the boot coherence list names
 *     each new column.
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
const FILE = "0481_renderer_bundle_waiting_since.sql";
const M0481 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(read("0436_renderer_bundles.sql"));
  await pg.exec(read("0449_renderer_bundle_updates.sql"));
  // An update row written before 0481.
  await pg.exec(
    `INSERT INTO renderer_bundle_updates (slug, latest_version, wait_reason)
     VALUES ('synap-renderers', 'h-0123456789ab', 'soak')`
  );
  await pg.exec(M0481);
  await pg.exec(M0481);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0481 — renderer bundle waiting since", () => {
  it("keeps an update row written before it, with nothing waiting since", async () => {
    const { rows } = await pg.query(
      `SELECT latest_version, waiting_since_version, waiting_since_published_at
         FROM renderer_bundle_updates`
    );
    expect(rows).toEqual([
      {
        latest_version: "h-0123456789ab",
        waiting_since_version: null,
        waiting_since_published_at: null,
      },
    ]);
  });

  it("the baseline carries the same lines and the boot check names the columns", () => {
    for (const line of [
      'ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "waiting_since_version" text;',
      'ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "waiting_since_published_at" timestamptz;',
    ]) {
      expect(M0481).toContain(line);
      expect(BASELINE).toContain(line);
    }
    for (const column of [
      "waiting_since_version",
      "waiting_since_published_at",
    ]) {
      expect(REQUIRED_COLUMNS).toContainEqual({
        table: "renderer_bundle_updates",
        column,
        addedBy: FILE,
      });
    }
  });
});
