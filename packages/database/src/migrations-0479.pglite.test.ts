/**
 * REAL-POSTGRES (PGlite) test for migration 0479 — the database keeps
 * `entity_property_index` (finding d3cd0451):
 *   - on a pod whose index DRIFTED (a reschedule written past the old
 *     application writer, a value_ts left on the old date), the migration
 *     re-derives every entity: the stale date is replaced, `value_day` is
 *     filled for an all-day date, a deleted record keeps no row;
 *   - from then on the trigger keeps it: a later raw-SQL write moves it;
 *   - it runs twice (idempotent), and the baseline carries the same block
 *     (column, functions, triggers); the boot coherence list names value_day.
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
const M0477 = read("0477_temporal_role.sql");
const M0479 = read("0479_property_index_by_database.sql");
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
  INSERT INTO profiles VALUES ('${id("a1")}', 'event', NULL), ('${id("a2")}', 'task', NULL);
  INSERT INTO property_defs VALUES
    ('${id("d1")}', 'startDate', 'date', NULL),
    ('${id("d2")}', 'dueDate', 'date', NULL),
    ('${id("d3")}', 'title', 'string', NULL);
  INSERT INTO profile_properties (profile_id, property_def_id) VALUES
    ('${id("a1")}', '${id("d1")}'), ('${id("a1")}', '${id("d3")}'),
    ('${id("a2")}', '${id("d2")}');
`;

let pg: PGlite;
const rows = async () =>
  (
    await pg.query<{
      entity_id: string;
      property_def_id: string;
      value_text: string | null;
      value_ts: Date | null;
      value_day: string | null;
    }>(
      `SELECT entity_id, property_def_id, value_text, value_ts, value_day::text AS value_day
         FROM entity_property_index ORDER BY entity_id, property_def_id`
    )
  ).rows.map(
    (r) =>
      `${r.entity_id.slice(-2)}:${r.property_def_id.slice(-2)}:${
        r.value_ts ? new Date(r.value_ts).toISOString() : r.value_text
      }:${r.value_day ?? "-"}`
  );

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`SET TIME ZONE 'UTC'`);
  await pg.exec(PRE);
  await pg.exec(M0477); // seeds event.startDate start, task.dueDate due
  await pg.exec(`
    INSERT INTO entities (id, profile_id, properties, deleted_at) VALUES
      ('${id("e1")}', '${id("a1")}', '{"startDate":"2027-01-05T09:00:00Z","title":"Sync"}', NULL),
      ('${id("e2")}', '${id("a2")}', '{"dueDate":"2026-12-12"}', NULL),
      ('${id("e3")}', '${id("a2")}', '{"dueDate":"2026-12-13"}', now());
    -- The drift the old writers left: e1 was rescheduled past the index.
    INSERT INTO entity_property_index (entity_id, property_def_id, value_ts) VALUES
      ('${id("e1")}', '${id("d1")}', '2026-12-20T09:00:00Z'),
      ('${id("e3")}', '${id("d2")}', '2026-12-13T00:00:00Z');
  `);
  await pg.exec(M0479);
  await pg.exec(M0479);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0479 — the database keeps the property index", () => {
  it("repairs the drift: every entity re-derived from its own properties", async () => {
    expect(await rows()).toEqual([
      `e1:d1:2027-01-05T09:00:00.000Z:-`, // the rescheduled date, not the stale one
      `e1:d3:Sync:-`, // title, indexed by name
      `e2:d2:2026-12-12T00:00:00.000Z:2026-12-12`, // all-day: its day
      // e3 is deleted: no row
    ]);
  });

  it("from then on, a raw-SQL write keeps it", async () => {
    await pg.query(
      `UPDATE entities SET properties = properties || '{"startDate":"2027-02-01T10:00:00Z"}'::jsonb WHERE id = $1`,
      [id("e1")]
    );
    await pg.query(`UPDATE entities SET deleted_at = now() WHERE id = $1`, [
      id("e2"),
    ]);
    expect(await rows()).toEqual([
      `e1:d1:2027-02-01T10:00:00.000Z:-`,
      `e1:d3:Sync:-`,
    ]);
  });

  it("the baseline carries the block; the boot coherence list names value_day", async () => {
    const from = BASELINE.indexOf("-- 0479:");
    expect(from).toBeGreaterThan(0);
    const end = BASELINE.indexOf(
      "EXECUTE FUNCTION synap_entities_keep_property_index();",
      BASELINE.indexOf("entities_property_index_update", from)
    );
    expect(end).toBeGreaterThan(from);
    const base = new PGlite();
    await base.exec(`SET TIME ZONE 'UTC'`);
    await base.exec(PRE);
    await base.exec(M0477);
    await base.exec(
      BASELINE.slice(
        from,
        end + "EXECUTE FUNCTION synap_entities_keep_property_index();".length
      )
    );
    await base.exec(
      `INSERT INTO entities (id, profile_id, properties) VALUES ('${id("e9")}', '${id("a2")}', '{"dueDate":"2026-12-14"}')`
    );
    const r = await base.query<{ value_day: string }>(
      `SELECT value_day::text AS value_day FROM entity_property_index WHERE entity_id = $1`,
      [id("e9")]
    );
    expect(r.rows).toEqual([{ value_day: "2026-12-14" }]);
    await base.close();
    expect(
      REQUIRED_COLUMNS.some(
        (c) =>
          c.table === "entity_property_index" &&
          c.column === "value_day" &&
          c.addedBy === "0479_property_index_by_database.sql"
      )
    ).toBe(true);
  });
});
