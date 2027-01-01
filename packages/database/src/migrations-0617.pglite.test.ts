/**
 * REAL-POSTGRES (PGlite) test for migration 0617: the lasting names of a
 * document's paragraphs. It runs twice; the baseline carries the same table;
 * boot coherence names it; the row goes with its document.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { documents } from "./schema/documents.js";
import { pgliteTableDdl } from "./testing/pglite-table-ddl.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) =>
  readFileSync(resolve(HERE, "../migrations", file), "utf8");

describe("migration 0617: document_block_names", () => {
  it("runs twice, one row per document, gone with it", async () => {
    const pg = new PGlite();
    await pg.exec(pgliteTableDdl(documents));
    await pg.exec(
      `insert into documents (id) values ('00000000-0000-4000-8000-000000000001')`
    );
    await pg.exec(read("0617_document_block_names.sql"));
    await pg.exec(read("0617_document_block_names.sql"));
    const insert = `insert into document_block_names
      (document_id, content_revision, content_checksum, blocks)
      values ('00000000-0000-4000-8000-000000000001', 1, 'c', '[]')`;
    await pg.exec(insert);
    await expect(pg.exec(insert)).rejects.toThrow(/document_block_names_pkey/);
    await pg.exec(`delete from documents`);
    const { rows } = await pg.query(`select * from document_block_names`);
    expect(rows).toEqual([]);
    await pg.close();
  }, 120_000);

  it("the baseline and the coherence list carry it", () => {
    const migration = read("0617_document_block_names.sql");
    const ddl = migration
      .slice(migration.indexOf('"document_block_names" ('))
      .trim();
    expect(read("0000_baseline_schema.sql")).toContain(ddl);
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "document_block_names",
      column: "retired",
      addedBy: "0617_document_block_names.sql",
    });
  });
});
