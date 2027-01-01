import { describe, it, expect } from "vitest";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  personalRequestVisibleWhere,
  userVisibleWhere,
} from "@synap/database";
import { proposals } from "@synap/database/schema";
import { recordOwnerDecidesWhere } from "../services/proposals/record-gate.js";
import {
  allSchemaTables,
  REQUEST_READER_TABLES,
} from "../__tests__/pglite-ddl.js";

/**
 * TRIPWIRE: the set of tables a test database gets with `proposals`
 * (`REQUEST_READER_TABLES`, `__tests__/pglite-ddl.ts`) holds every table the
 * rules on who may read or decide a request read.
 *
 * The rules are compiled, not read as text: every table name after a `from` or
 * a `join` that is a table of the schema must be in the set. A rule that starts
 * reading one more table turns this red here, once, instead of every suite that
 * holds `proposals` failing its queries.
 *
 * Negative control: take `documents` out of the set and this fails
 * (`recordOwnerDecidesWhere` reads a person's own documents).
 *
 * What it does NOT see: the readers that are async functions, not one SQL
 * predicate (`recordGate`, `readByAll`, the by-id checks in
 * `utils/proposal-visibility.ts`). Their tables are in the set by reading, and
 * a new table one of them reads is not caught here.
 */

const U = "00000000-0000-4000-8000-000000000001";

const RULES: ReadonlyArray<[string, SQL]> = [
  ["userVisibleWhere(proposals)", userVisibleWhere(proposals.workspaceId, U)],
  ["personalRequestVisibleWhere", personalRequestVisibleWhere(U)],
  ["recordOwnerDecidesWhere", recordOwnerDecidesWhere(U)],
];

function tablesRead(rule: SQL, known: ReadonlySet<string>): Set<string> {
  const text = new PgDialect().sqlToQuery(rule).sql;
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(?:from|join)\s+"?([a-z_][a-z0-9_]*)"?/gi)) {
    const name = m[1]!.toLowerCase();
    if (known.has(name)) out.add(name);
  }
  return out;
}

describe("tripwire: what a request's readers are read from", () => {
  const known = new Set(allSchemaTables().map((t) => getTableConfig(t).name));
  const inSet = new Set(
    REQUEST_READER_TABLES.map((t) => getTableConfig(t).name)
  );

  it("every table a request rule reads is in the set a suite gets with proposals", () => {
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const [name, rule] of RULES) {
      for (const table of tablesRead(rule, known)) {
        seen.add(table);
        if (table !== "proposals" && !inSet.has(table))
          missing.push(`${name} reads ${table}`);
      }
    }
    // Non-vacuity: the compiled rules do name tables of the schema.
    expect([...seen]).toEqual(
      expect.arrayContaining(["users", "workspace_members", "documents"])
    );
    expect(missing).toEqual([]);
  });
});
