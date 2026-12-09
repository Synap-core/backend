/**
 * REAL-POSTGRES (PGlite) test for migration 0492 — the property index never
 * fails an entity write (review finding ad5df5f3 on 0479):
 *   - a string longer than a btree row holds (an 8 KB+ `title`) is kept in
 *     `value_text` to its first 2000 bytes, never a broken character (a
 *     multibyte string too): before 0492 the trigger raised "index row size
 *     exceeds maximum" and the entity write itself failed;
 *   - a `number` property holding a string that looks like a number but
 *     overflows numeric ("1e999999") indexes as NULL; before 0492 the cast
 *     raised and the write failed; a plain number still indexes;
 *   - it runs twice (idempotent), and the baseline carries the same block.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0477 = read("0477_temporal_role.sql");
const M0479 = read("0479_property_index_by_database.sql");
const M0492 = read("0492_property_index_value_guards.sql");
const BASELINE = read("0000_baseline_schema.sql");

const id = (n: string) => `00000000-0000-0000-0000-0000000000${n}`;

const PRE = `
  CREATE TABLE profiles (id uuid PRIMARY KEY, slug text, parent_profile_id uuid);
  CREATE TABLE property_defs (id uuid PRIMARY KEY, slug text, value_type text, workspace_id uuid);
  CREATE TABLE profile_properties (
    profile_id uuid, property_def_id uuid, is_lifecycle boolean NOT NULL DEFAULT false,
    display_order integer NOT NULL DEFAULT 0,
    PRIMARY KEY (profile_id, property_def_id));
  CREATE TABLE entities (id uuid PRIMARY KEY, profile_id uuid, workspace_id uuid,
    properties jsonb NOT NULL DEFAULT '{}', deleted_at timestamptz);
  CREATE TABLE entity_property_index (
    entity_id uuid, property_def_id uuid, value_text text, value_num numeric,
    value_bool boolean, value_ts timestamptz, value_entity_id uuid, value_jsonb jsonb,
    PRIMARY KEY (entity_id, property_def_id));
  -- The btree a long value_text overflowed.
  CREATE INDEX entity_property_index_property_value_text_idx
    ON entity_property_index (property_def_id, value_text);
  CREATE INDEX entity_property_index_property_value_num_idx
    ON entity_property_index (property_def_id, value_num);
  INSERT INTO profiles VALUES ('${id("a1")}', 'task', NULL);
  INSERT INTO property_defs VALUES
    ('${id("d1")}', 'title', 'string', NULL),
    ('${id("d2")}', 'priority', 'number', NULL);
  INSERT INTO profile_properties (profile_id, property_def_id) VALUES
    ('${id("a1")}', '${id("d1")}'), ('${id("a1")}', '${id("d2")}');
`;

// 9,336 bytes of incompressible text: a repeated character would be
// compressed inside the index tuple and fit, hiding the overflow.
const LONG = randomBytes(7000).toString("base64");
const LONG_MULTIBYTE = "é".repeat(5000); // 10,000 bytes, 2 bytes a character

const insert = (pg: PGlite, entity: string, props: Record<string, unknown>) =>
  pg.query(
    `INSERT INTO entities (id, profile_id, properties) VALUES ($1, $2, $3::jsonb)`,
    [entity, id("a1"), JSON.stringify(props)]
  );

const indexRow = async (pg: PGlite, entity: string, def: string) =>
  (
    await pg.query<{ value_text: string | null; value_num: string | null }>(
      `SELECT value_text, value_num::text AS value_num FROM entity_property_index
        WHERE entity_id = $1 AND property_def_id = $2`,
      [entity, def]
    )
  ).rows[0];

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`SET TIME ZONE 'UTC'`);
  await pg.exec(PRE);
  await pg.exec(M0477);
  await pg.exec(M0479);
  await pg.exec(M0492);
  await pg.exec(M0492);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0492 — the property index never fails an entity write", () => {
  it("keeps a string longer than a btree row to its first 2000 bytes", async () => {
    await insert(pg, id("e1"), { title: LONG });
    const row = await indexRow(pg, id("e1"), id("d1"));
    expect(Buffer.byteLength(row.value_text!, "utf8")).toBe(2000);
    expect(LONG.startsWith(row.value_text!)).toBe(true);

    await insert(pg, id("e2"), { title: LONG_MULTIBYTE });
    const multi = await indexRow(pg, id("e2"), id("d1"));
    expect(Buffer.byteLength(multi.value_text!, "utf8")).toBeLessThanOrEqual(
      2000
    );
    expect(multi.value_text!.length).toBe(1000); // whole characters only
    expect(LONG_MULTIBYTE.startsWith(multi.value_text!)).toBe(true);

    await insert(pg, id("e3"), { title: "Short" });
    expect((await indexRow(pg, id("e3"), id("d1"))).value_text).toBe("Short");
  });

  it("indexes a number that overflows numeric as nothing, never an error", async () => {
    await insert(pg, id("e4"), { title: "Big", priority: "1e999999" });
    expect((await indexRow(pg, id("e4"), id("d2")))?.value_num ?? null).toBe(
      null
    );
    await insert(pg, id("e5"), { title: "Plain", priority: " 42 " });
    expect((await indexRow(pg, id("e5"), id("d2"))).value_num).toBe("42");
    await insert(pg, id("e6"), { title: "Word", priority: "high" });
    expect((await indexRow(pg, id("e6"), id("d2")))?.value_num ?? null).toBe(
      null
    );
  });

  it("the baseline carries the same block", async () => {
    const from = BASELINE.indexOf("-- 0492:");
    expect(from).toBeGreaterThan(0);
    const end = BASELINE.indexOf(
      "END $$;",
      BASELINE.indexOf("CREATE OR REPLACE FUNCTION synap_index_entity", from)
    );
    expect(end).toBeGreaterThan(from);
    const base = new PGlite();
    await base.exec(`SET TIME ZONE 'UTC'`);
    await base.exec(PRE);
    await base.exec(M0477);
    await base.exec(M0479);
    await base.exec(BASELINE.slice(from, end + "END $$;".length));
    await insert(base, id("e9"), { title: LONG, priority: "1e999999" });
    const row = await indexRow(base, id("e9"), id("d1"));
    expect(Buffer.byteLength(row.value_text!, "utf8")).toBe(2000);
    await base.close();
  });
});
