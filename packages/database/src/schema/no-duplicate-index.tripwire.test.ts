/**
 * Tripwire — no table carries two indexes on the same columns (finding
 * bf230412: nine tables did, each paying a second write per insert for
 * nothing; migration 0524 dropped the copies).
 *
 * DERIVED: every table exported by the schema barrel is read with
 * `getTableConfig`; its indexes, unique indexes, unique constraints and
 * primary key are each reduced to `columns + predicate + method`; two entries
 * with the same key fail. A new table or index joins the scan by existing.
 * Unnamed column-level `.unique()` shows up as a unique constraint, so a
 * `uniqueIndex` declared over a `.unique()` column is caught too.
 *
 * DOES NOT SEE: expression indexes (compared by their SQL text only when both
 * are declared the same way), an index created by a migration and never
 * declared in the schema, and two indexes whose column lists differ only by
 * a trailing column (a prefix is not a duplicate of its longer sibling here).
 */
import { describe, it, expect } from "vitest";
import {
  getTableConfig,
  index,
  PgTable,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { is, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import * as schema from "./index.js";

const dialect = new PgDialect();

type Entry = { name: string; key: string };

const colName = (c: unknown): string => {
  const col = c as { name?: string; queryChunks?: unknown[] };
  const order = (c as { indexConfig?: { order?: string } }).indexConfig?.order;
  if (typeof col.name === "string")
    return order === "desc" ? `${col.name} desc` : col.name;
  // An expression index key: compare by its SQL text.
  return dialect.sqlToQuery(c as never).sql;
};

/** The duplicate groups of one table's config, as `[table, names...]`. */
export function duplicateGroups(table: PgTable): string[][] {
  const cfg = getTableConfig(table);
  const entries: Entry[] = [];
  for (const ix of cfg.indexes) {
    const c = ix.config;
    const where = c.where ? dialect.sqlToQuery(c.where).sql : "";
    entries.push({
      name: String(c.name),
      key: [c.columns.map(colName).join(","), where, c.method ?? "btree"].join(
        "|"
      ),
    });
  }
  for (const u of cfg.uniqueConstraints) {
    entries.push({
      name: String(u.name ?? `unique(${u.columns.map(colName).join(",")})`),
      key: [u.columns.map(colName).join(","), "", "btree"].join("|"),
    });
  }
  // Column-level `.unique()` / `.primaryKey()` are not in `uniqueConstraints`.
  for (const col of cfg.columns) {
    if (col.isUnique) {
      entries.push({
        name: String(col.uniqueName ?? `unique(${col.name})`),
        key: [col.name, "", "btree"].join("|"),
      });
    }
    if (col.primary) {
      entries.push({
        name: `pk(${col.name})`,
        key: [col.name, "", "btree"].join("|"),
      });
    }
  }
  for (const pk of cfg.primaryKeys) {
    entries.push({
      name: `pk(${pk.columns.map(colName).join(",")})`,
      key: [pk.columns.map(colName).join(","), "", "btree"].join("|"),
    });
  }
  const byKey = new Map<string, string[]>();
  for (const e of entries)
    byKey.set(e.key, [...(byKey.get(e.key) ?? []), e.name]);
  return [...byKey.values()]
    .filter((names) => names.length > 1)
    .map((names) => [cfg.name, ...names]);
}

const tables = Object.values(schema).filter((v): v is PgTable =>
  is(v, PgTable)
);

describe("no table indexes the same columns twice", () => {
  it("non-vacuous: the scan sees the schema, and sees a planted pair", () => {
    expect(tables.length).toBeGreaterThan(150);
    const withIndexes = tables.filter(
      (t) => getTableConfig(t).indexes.length > 0
    );
    expect(withIndexes.length).toBeGreaterThan(100);

    // The detector itself: a column `.unique()` plus an index over it, and a
    // unique index plus a plain one, are both reported.
    const planted = pgTable(
      "planted",
      { a: text("a").unique(), b: text("b") },
      (t) => ({
        aIdx: index("planted_a_idx").on(t.a),
        bU: uniqueIndex("planted_b_unique").on(t.b),
        bIdx: index("planted_b_idx").on(t.b),
      })
    );
    // Same columns but a different predicate or sort order are NOT duplicates.
    const distinct = pgTable(
      "planted_distinct",
      { a: text("a"), b: text("b") },
      (t) => ({
        plain: index("planted_d_plain").on(t.a, t.b),
        partial: index("planted_d_partial")
          .on(t.a, t.b)
          .where(sql`${t.b} IS NOT NULL`),
        desc: index("planted_d_desc").on(t.a, t.b.desc()),
      })
    );
    expect(duplicateGroups(distinct)).toEqual([]);

    const groups = duplicateGroups(planted);
    expect(groups).toHaveLength(2);
    expect(groups.flat()).toEqual(
      expect.arrayContaining([
        "planted_a_idx",
        "planted_b_unique",
        "planted_b_idx",
      ])
    );
  });

  it("no table declares the same index key twice", () => {
    const offenders = tables.flatMap(duplicateGroups);
    expect(offenders).toEqual([]);
  });
});
