/**
 * REAL-POSTGRES (PGlite) test for migration 0610: `skills.offer` lands on a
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
const FILE = "0610_skill_offer.sql";

describe("0610 what a verb offers", () => {
  it("adds the column, NULL on what is there, and runs twice", async () => {
    const pg = new PGlite();
    await pg.exec(
      `${pgliteTableDdl(skills)}
       ALTER TABLE skills DROP COLUMN offer;
       INSERT INTO skills (name) VALUES ('gmail_send');`
    );
    await pg.exec(read(FILE));
    await pg.exec(read(FILE));
    const r = await pg.query(`SELECT name, offer FROM skills`);
    expect(r.rows).toEqual([{ name: "gmail_send", offer: null }]);
  });

  it("the drizzle schema, the baseline and the boot check agree", () => {
    expect(getTableConfig(skills).columns.map((c) => c.name)).toContain(
      "offer"
    );
    expect(read("0000_baseline_schema.sql")).toContain(
      'ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "offer" jsonb;'
    );
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "skills",
      column: "offer",
      addedBy: FILE,
    });
  });
});
