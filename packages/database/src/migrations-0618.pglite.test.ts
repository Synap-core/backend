/**
 * REAL-POSTGRES (PGlite) test for migration 0618: what a made page remembers
 * it shows. It adds one nullable column to documents and one to their
 * versions, runs twice, fills nothing; the baseline and the boot coherence
 * list carry the same two.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { documents, documentVersions } from "./schema/documents.js";
import { pgliteTableDdl } from "./testing/pglite-table-ddl.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) =>
  readFileSync(resolve(HERE, "../migrations", file), "utf8");

describe("migration 0618: documents.follows", () => {
  it("runs twice, adds two empty columns and nothing else", async () => {
    const pg = new PGlite();
    // Built from the schema, then taken back to before 0618: no `follows`.
    await pg.exec(pgliteTableDdl(documents));
    await pg.exec(pgliteTableDdl(documentVersions));
    await pg.exec(`alter table documents drop column follows;
      alter table document_versions drop column follows;
      insert into documents (id) values ('00000000-0000-4000-8000-000000000001');
      insert into document_versions (id) values ('00000000-0000-4000-8000-000000000002')`);
    const before = await pg.query(
      `select 1 from information_schema.columns where column_name = 'follows'`
    );
    expect(before.rows).toEqual([]);
    await pg.exec(read("0618_page_follows.sql"));
    await pg.exec(read("0618_page_follows.sql"));
    const { rows } = await pg.query<{ table_name: string; data_type: string }>(
      `select table_name, data_type from information_schema.columns
       where column_name = 'follows' order by table_name`
    );
    expect(rows).toEqual([
      { table_name: "document_versions", data_type: "jsonb" },
      { table_name: "documents", data_type: "jsonb" },
    ]);
    for (const table of ["documents", "document_versions"]) {
      const { rows: values } = await pg.query(`select follows from ${table}`);
      expect(values).toEqual([{ follows: null }]);
    }
    await pg.close();
  }, 120_000);

  it("the baseline and the coherence list carry both columns", () => {
    const baseline = read("0000_baseline_schema.sql");
    for (const table of ["documents", "document_versions"]) {
      expect(baseline).toContain(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "follows" jsonb;`
      );
      expect(REQUIRED_COLUMNS).toContainEqual({
        table,
        column: "follows",
        addedBy: "0618_page_follows.sql",
      });
    }
    // And in the two CREATE statements, as `structure` is.
    expect(baseline.match(/^ {2}"follows" {2,}jsonb,$/gm)).toHaveLength(2);
  });
});
