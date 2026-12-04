/**
 * The INDEXED filter path, executed through the read the entity list really
 * uses: drizzle's relational builder (`db.query.entities.findMany`), on a real
 * Postgres (PGlite) whose tables are built from the drizzle schema.
 *
 * The defect it pins (finding f1a19c7c, 3 Dec 2026): every comparison filter
 * on an indexed property (`task.dueDate` before / after / on) answered 500
 * "column entities.entity_id does not exist". The relational builder rewrites
 * EVERY column inside a raw `where` SQL to the root table's alias, so the raw
 * `EXISTS (SELECT 1 FROM entity_property_index WHERE entity_id = …)` rendered
 * `"entities"."entity_id"`. The sibling suites render the compiled SQL with a
 * bare `PgDialect` (no alias rewrite), which is why they stayed green.
 *
 * Each row asserts the matched ids on BOTH reads the list door runs (the
 * relational page and the `db.select` count), so a read that renders but
 * matches the wrong rows fails too. An empty window answers [] and a read that
 * fails rejects: the two never look alike (rules/read-performance).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { asc } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { entities } from "../schema/index.js";
import { ddlFor } from "./lifecycle/__tests__/lifecycle-pglite.js";
import {
  ViewFilterCompiler,
  type EntityFilter,
  type PropertyFilterMeta,
} from "./view-filter-compiler.js";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const D = "00000000-0000-4000-8000-00000000000d";
const NAMES: Record<string, string> = {
  [A]: "a",
  [B]: "b",
  [C]: "c",
  [D]: "d",
};

const DEFS: Record<string, { id: string; valueType: string }> = {
  dueDate: { id: "00000000-0000-4000-8000-0000000000f1", valueType: "date" },
  points: { id: "00000000-0000-4000-8000-0000000000f2", valueType: "number" },
};

let pg: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec("SET TIME ZONE 'UTC';");
  for (const t of [schema.entities, schema.entityPropertyIndex]) {
    await pg.exec(ddlFor(t as unknown as PgTable));
  }
  const due = DEFS.dueDate!.id;
  const pts = DEFS.points!.id;
  await pg.exec(`
    INSERT INTO entities (id, user_id, type, properties) VALUES
      ('${A}', 'u', 'task', '{"dueDate":"2026-10-04T15:30:00Z","points":3}'),
      ('${B}', 'u', 'task', '{"dueDate":"2026-10-03","points":8}'),
      ('${C}', 'u', 'task', '{"dueDate":"2026-10-05T00:00:00Z"}'),
      ('${D}', 'u', 'task', '{}');
    INSERT INTO entity_property_index (entity_id, property_def_id, value_ts) VALUES
      ('${A}', '${due}', '2026-10-04T15:30:00Z'),
      ('${B}', '${due}', '2026-10-03'),
      ('${C}', '${due}', '2026-10-05T00:00:00Z');
    INSERT INTO entity_property_index (entity_id, property_def_id, value_num) VALUES
      ('${A}', '${pts}', 3), ('${B}', '${pts}', 8);
  `);
  db = drizzle(pg, { schema });
});

afterAll(async () => {
  await pg?.close();
});

function compiler(): ViewFilterCompiler {
  const c = new ViewFilterCompiler(db as never);
  (c as unknown as { propertyMerging: unknown }).propertyMerging = {
    mergePropertiesFromProfiles: async () =>
      new Map(
        Object.entries(DEFS).map(([slug, d]) => [
          slug,
          { valueType: d.valueType, propertyDefIds: [d.id], indexed: true },
        ])
      ),
  };
  return c;
}

async function compileIndexed(filter: EntityFilter) {
  const meta = new Map<string, PropertyFilterMeta>(
    Object.entries(DEFS).map(([slug, d]) => [
      slug,
      { propertyDefIds: [d.id], indexed: true },
    ])
  );
  const compiled = await compiler().compileFilter(
    filter,
    ["profile-task"],
    meta
  );
  if (!compiled) throw new Error("compileFilter returned null");
  expect(compiled.usesIndex, "the row must exercise the indexed path").toBe(
    true
  );
  return compiled.sql;
}

/** The list door's two reads: the relational page and the plain-select count. */
async function readBoth(filter: EntityFilter) {
  const where = await compileIndexed(filter);
  const page = await db.query.entities.findMany({
    where,
    columns: { id: true },
    orderBy: asc(entities.id),
  });
  const counted = await db
    .select({ id: entities.id })
    .from(entities)
    .where(where)
    .orderBy(asc(entities.id));
  return {
    page: page.map((r) => NAMES[r.id]),
    counted: counted.map((r) => NAMES[r.id]),
  };
}

type Row = [
  slug: string,
  operator: EntityFilter["operator"],
  value: unknown,
  expected: string[],
];

describe("indexed filters through db.query.entities.findMany (finding f1a19c7c)", () => {
  // a = Oct 4 15:30, b = Oct 3 (date-only), c = Oct 5 00:00, d = no due date.
  const rows: Row[] = [
    ["dueDate", "less_than", "2026-10-04", ["b"]],
    ["dueDate", "less_than_or_equal", "2026-10-04", ["a", "b"]],
    ["dueDate", "greater_than", "2026-10-04", ["c"]],
    ["dueDate", "greater_than_or_equal", "2026-10-04", ["a", "c"]],
    ["dueDate", "equals", "2026-10-04", ["a"]],
    ["dueDate", "not_equals", "2026-10-04", ["b", "c", "d"]],
    ["dueDate", "less_than_or_equal", "2026-10-04T00:00:00Z", ["b"]],
    [
      "dueDate",
      "greater_than_or_equal",
      "2026-10-04T12:00:00.000Z",
      ["a", "c"],
    ],
    ["dueDate", "in", ["2026-10-05T00:00:00Z"], ["c"]],
    ["points", "greater_than", 5, ["b"]],
    ["points", "equals", 3, ["a"]],
  ];

  it.each(rows)(
    "properties.%s %s %o → %o on the relational page and the count",
    async (slug, operator, value, expected) => {
      const out = await readBoth({
        field: `properties.${slug}`,
        operator,
        value,
      });
      expect(out.page).toEqual(expected);
      expect(out.counted).toEqual(expected);
    }
  );

  it("an overdue + due-this-week window composes (two date filters ANDed)", async () => {
    const c = compiler();
    const meta = new Map<string, PropertyFilterMeta>([
      ["dueDate", { propertyDefIds: [DEFS.dueDate!.id], indexed: true }],
    ]);
    const where = await c.compileFilters(
      [
        {
          field: "properties.dueDate",
          operator: "greater_than_or_equal",
          value: "2026-10-04",
        },
        {
          field: "properties.dueDate",
          operator: "less_than",
          value: "2026-10-05",
        },
      ],
      ["profile-task"],
      meta
    );
    const page = await db.query.entities.findMany({
      where: where ?? undefined,
      columns: { id: true },
    });
    expect(page.map((r) => NAMES[r.id])).toEqual(["a"]);
  });

  it("an empty window answers [] — a result, not an error", async () => {
    const out = await readBoth({
      field: "properties.dueDate",
      operator: "greater_than",
      value: "2030-01-01",
    });
    expect(out.page).toEqual([]);
    expect(out.counted).toEqual([]);
  });

  it("a read that fails rejects — it never comes back as an empty list", async () => {
    const where = await compileIndexed({
      field: "properties.dueDate",
      operator: "less_than",
      value: "2026-10-04",
    });
    await pg.exec("ALTER TABLE entity_property_index RENAME TO epi_away;");
    try {
      await expect(
        db.query.entities.findMany({ where, columns: { id: true } })
      ).rejects.toThrow(/entity_property_index/);
    } finally {
      await pg.exec("ALTER TABLE epi_away RENAME TO entity_property_index;");
    }
  });
});
