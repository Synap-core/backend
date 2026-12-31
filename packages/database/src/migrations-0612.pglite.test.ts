/**
 * REAL-POSTGRES (PGlite) test for migration 0612: `skills.url_patterns_source` lands on a
 * pod that already booted, NULL on every existing skill, twice without a
 * change; and the Drizzle schema, the fresh-install baseline and the boot
 * check name the same column.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { skills } from "./schema/skills.js";
import { pgliteTableDdl } from "./testing/pglite-table-ddl.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../migrations/${f}`), "utf8");
const FILE = "0612_reader_publisher.sql";

describe("0612 the catalog a reader came from", () => {
  it("adds the column, NULL on what is there, and runs twice", async () => {
    const pg = new PGlite();
    await pg.exec(
      `${pgliteTableDdl(skills)}
       ALTER TABLE skills DROP COLUMN url_patterns_source;
       INSERT INTO skills (name) VALUES ('news_read');`
    );
    await pg.exec(read(FILE));
    await pg.exec(read(FILE));
    const r = await pg.query(`SELECT name, url_patterns_source FROM skills`);
    expect(r.rows).toEqual([{ name: "news_read", url_patterns_source: null }]);
  });

  it("the drizzle schema, the baseline and the boot check agree", () => {
    expect(getTableConfig(skills).columns.map((c) => c.name)).toContain(
      "url_patterns_source"
    );
    expect(read("0000_baseline_schema.sql")).toContain(
      'ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "url_patterns_source" text;'
    );
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "skills",
      column: "url_patterns_source",
      addedBy: FILE,
    });
  });
});
