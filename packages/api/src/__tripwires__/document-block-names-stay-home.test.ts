/**
 * TRIPWIRE: the names of a document's paragraphs (`document_block_names`)
 * never leave with its text. An export, a shared copy, a peer's copy or a read
 * answer that carried them would put a mark in a document meant to be clean.
 *
 * WHAT IT SCANS: every non-test `.ts` file under every `packages/<pkg>/src`
 * and `apps/<app>` (derived from the directories, so a new package joins by
 * existing). A file that names the table, by its Drizzle object or in SQL,
 * must be listed below with its reason. So whoever reads the names next says
 * here why, and keeps them out of what leaves.
 *
 * WHAT IT CANNOT SEE: a dump of every table that names none (the pod's own
 * backup holds the names, as it should).
 *
 * The access half: a read through the access layer follows the document's own
 * rule, compiled and compared below.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { documentBlockNames, documents } from "@synap/database/schema";
import { AccessContext, scopedDb } from "../access/index.js";

const BACKEND = fileURLToPath(new URL("../../../..", import.meta.url));

const HOME: Record<string, string> = {
  "packages/database/src/schema/document-block-names.ts": "the table",
  "packages/database/src/utils/keep-block-names.ts": "the one writer",
  "packages/database/src/utils/schema-coherence.ts": "the boot check",
  "packages/api/src/access/registry.ts": "who may read them",
  "packages/api/src/access/grant-read.ts": "which grant may read them",
  "packages/api/src/services/make-page/follows.ts":
    "keeps a page's paragraph names in its own home-only record (comments only)",
};

const NAMES_TABLE = /\bdocumentBlockNames\b|\bdocument_block_names\b/;

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", ".next"].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(full);
    else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test."))
      yield full;
  }
}

describe("document_block_names stays home", () => {
  it("is named only where it is written, checked and floored", () => {
    const roots = [
      ...readdirSync(join(BACKEND, "packages")).map((p) =>
        join(BACKEND, "packages", p, "src")
      ),
      ...readdirSync(join(BACKEND, "apps")).map((a) =>
        join(BACKEND, "apps", a)
      ),
    ].filter((dir) => existsSync(dir));
    let scanned = 0;
    const found: string[] = [];
    for (const root of roots)
      for (const file of sources(root)) {
        scanned++;
        if (NAMES_TABLE.test(readFileSync(file, "utf8")))
          found.push(relative(BACKEND, file));
      }
    expect(scanned).toBeGreaterThan(2_000);
    expect(found.sort()).toEqual(Object.keys(HOME).sort());
  });

  it("is as visible as its document, for the same person", () => {
    const sql = (table: typeof documents | typeof documentBlockNames) =>
      new PgDialect().sqlToQuery(
        scopedDb(AccessContext.operator({ userId: "person" })).predicate(table)!
      );
    const own = sql(documents);
    const names = sql(documentBlockNames);
    expect(own.sql).toContain('"documents"."deleted_at" is null');
    expect(names.sql).toContain('"document_block_names"."document_id" in');
    expect(names.params).toEqual(own.params);
    const unnumbered = (s: string) => s.replace(/\$\d+/g, "$");
    expect(unnumbered(names.sql)).toContain(unnumbered(own.sql));
  });
});
