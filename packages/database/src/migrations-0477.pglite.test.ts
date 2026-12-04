/**
 * REAL-POSTGRES (PGlite) test for migration 0477 — the temporal role:
 *   - adds `profile_properties.temporal_role` with its CHECK and one property
 *     per role per profile; the baseline carries the same, and the boot
 *     coherence list names the column;
 *   - SEEDS the role the names already meant, for exactly the dates the
 *     hard-coded index list and the system `event` kind used (dueDate → due,
 *     startDate / startTime → start, endDate / endTime → end), fill-only:
 *     `startDate` wins over `startTime`, a profile that already holds a role
 *     keeps it, a history date (decidedAt) and a non-date `dueDate` get none;
 *   - BACKFILLS `entity_property_index.value_ts` from the records' own
 *     properties, for the declaring profile and its descendants; a value that
 *     is not a date and a deleted record are left out; an overlay def covers
 *     only records in its own workspace;
 *   - runs twice (idempotent).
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
const BASELINE = read("0000_baseline_schema.sql");

const PRE = `
  CREATE TABLE profiles (id uuid PRIMARY KEY, slug text, parent_profile_id uuid);
  CREATE TABLE property_defs (id uuid PRIMARY KEY, slug text, value_type text, workspace_id uuid);
  CREATE TABLE profile_properties (
    profile_id uuid, property_def_id uuid, is_lifecycle boolean NOT NULL DEFAULT false,
    PRIMARY KEY (profile_id, property_def_id));
  CREATE TABLE entities (id uuid PRIMARY KEY, profile_id uuid, workspace_id uuid,
    properties jsonb NOT NULL DEFAULT '{}', deleted_at timestamptz);
  CREATE TABLE entity_property_index (
    entity_id uuid, property_def_id uuid, value_text text, value_num numeric,
    value_bool boolean, value_ts timestamptz, value_entity_id uuid, value_jsonb jsonb,
    PRIMARY KEY (entity_id, property_def_id));

  INSERT INTO profiles VALUES
    ('00000000-0000-0000-0000-0000000000a1', 'task', NULL),
    ('00000000-0000-0000-0000-0000000000a2', 'subtask', '00000000-0000-0000-0000-0000000000a1'),
    ('00000000-0000-0000-0000-0000000000a3', 'event', NULL),
    ('00000000-0000-0000-0000-0000000000a4', 'meeting', NULL),
    ('00000000-0000-0000-0000-0000000000a5', 'decision', NULL),
    ('00000000-0000-0000-0000-0000000000a6', 'chore', NULL),
    ('00000000-0000-0000-0000-0000000000a7', 'oddity', NULL);
  INSERT INTO property_defs VALUES
    ('00000000-0000-0000-0000-0000000000d1', 'dueDate',   'date',   NULL),
    ('00000000-0000-0000-0000-0000000000d2', 'startDate', 'date',   NULL),
    ('00000000-0000-0000-0000-0000000000d3', 'endDate',   'date',   NULL),
    ('00000000-0000-0000-0000-0000000000d4', 'startTime', 'date',   NULL),
    ('00000000-0000-0000-0000-0000000000d5', 'decidedAt', 'date',   NULL),
    ('00000000-0000-0000-0000-0000000000d6', 'deadline',  'date',   NULL),
    ('00000000-0000-0000-0000-0000000000d7', 'dueDate',   'string', NULL),
    ('00000000-0000-0000-0000-0000000000d8', 'endTime',   'date',   '00000000-0000-0000-0000-00000000ee01');
  INSERT INTO profile_properties (profile_id, property_def_id) VALUES
    ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1'),
    ('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000d2'),
    ('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000d3'),
    ('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000d2'),
    ('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000d4'),
    ('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000d8'),
    ('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000d5'),
    ('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000d1'),
    ('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000d6'),
    ('00000000-0000-0000-0000-0000000000a7', '00000000-0000-0000-0000-0000000000d7');
`;

// The column exists before the seed only for the "already holds a role" row.
const PRE_ROLE = `
  ALTER TABLE profile_properties ADD COLUMN temporal_role text;
  UPDATE profile_properties SET temporal_role = 'due'
   WHERE profile_id = '00000000-0000-0000-0000-0000000000a6'
     AND property_def_id = '00000000-0000-0000-0000-0000000000d6';
`;

const ENTITIES = `
  INSERT INTO entities (id, profile_id, workspace_id, properties, deleted_at) VALUES
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000a1', NULL, '{"dueDate":"2026-12-12"}', NULL),
    ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000a2', NULL, '{"dueDate":"2026-12-13T09:30:00Z"}', NULL),
    ('00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000a1', NULL, '{"dueDate":"soon"}', NULL),
    ('00000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000000a1', NULL, '{"dueDate":"2026-12-14"}', now()),
    ('00000000-0000-0000-0000-0000000000e5', '00000000-0000-0000-0000-0000000000a3', NULL, '{"startDate":"2026-12-20T09:00:00Z","endDate":"2026-12-20T10:00:00Z"}', NULL),
    ('00000000-0000-0000-0000-0000000000e6', '00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-00000000ee01', '{"endTime":"2026-12-21T11:00:00Z"}', NULL),
    ('00000000-0000-0000-0000-0000000000e7', '00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-00000000ee02', '{"endTime":"2026-12-22T11:00:00Z"}', NULL),
    ('00000000-0000-0000-0000-0000000000e8', '00000000-0000-0000-0000-0000000000a5', NULL, '{"decidedAt":"2026-12-12"}', NULL),
    ('00000000-0000-0000-0000-0000000000e9', '00000000-0000-0000-0000-0000000000a2', NULL, '{"dueDate":"2026-02-30"}', NULL);
`;

const id = (n: string) => `00000000-0000-0000-0000-0000000000${n}`;

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`SET TIME ZONE 'UTC'`);
  await pg.exec(PRE);
  await pg.exec(PRE_ROLE);
  await pg.exec(ENTITIES);
  await pg.exec(M0477);
  await pg.exec(M0477);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

const roles = async () =>
  (
    await pg.query<{
      profile_id: string;
      property_def_id: string;
      temporal_role: string | null;
    }>(
      `SELECT profile_id, property_def_id, temporal_role FROM profile_properties
        WHERE temporal_role IS NOT NULL ORDER BY profile_id, property_def_id`
    )
  ).rows.map(
    (r) =>
      `${r.profile_id.slice(-2)}:${r.property_def_id.slice(-2)}:${r.temporal_role}`
  );

const indexed = async () =>
  (
    await pg.query<{
      entity_id: string;
      property_def_id: string;
      value_ts: Date;
    }>(
      `SELECT entity_id, property_def_id, value_ts FROM entity_property_index ORDER BY entity_id, property_def_id`
    )
  ).rows.map(
    (r) =>
      `${r.entity_id.slice(-2)}:${r.property_def_id.slice(-2)}:${new Date(r.value_ts).toISOString()}`
  );

describe("migration 0477 — the temporal role", () => {
  it("seeds the role the old names meant, fill-only, and nothing else", async () => {
    expect(await roles()).toEqual([
      "a1:d1:due", // task.dueDate
      "a3:d2:start", // event.startDate
      "a3:d3:end", // event.endDate
      "a4:d2:start", // meeting: startDate wins over startTime
      "a4:d8:end", // meeting.endTime (an overlay def, the only end)
      "a6:d6:due", // chore already held `due` on deadline: dueDate gets none
    ]);
  });

  it("backfills the index from the records, through inheritance and the overlay lens", async () => {
    expect(await indexed()).toEqual([
      `e1:d1:2026-12-12T00:00:00.000Z`, // task
      `e2:d1:2026-12-13T09:30:00.000Z`, // subtask inherits task's due date
      // e3 "soon" and e9 "2026-02-30" are not dates; e4 is deleted
      `e5:d2:2026-12-20T09:00:00.000Z`,
      `e5:d3:2026-12-20T10:00:00.000Z`,
      `e6:d8:2026-12-21T11:00:00.000Z`, // in the overlay's own workspace
      // e7 is in another workspace: the overlay def does not cover it
      // e8 decidedAt is a history date: no role, no row
    ]);
  });

  it("the database refuses an unknown role and a second property for one role", async () => {
    await expect(
      pg.query(
        `UPDATE profile_properties SET temporal_role = 'when' WHERE profile_id = $1 AND property_def_id = $2`,
        [id("a5"), id("d5")]
      )
    ).rejects.toThrow();
    await expect(
      pg.query(
        `UPDATE profile_properties SET temporal_role = 'start' WHERE profile_id = $1 AND property_def_id = $2`,
        [id("a4"), id("d4")]
      )
    ).rejects.toThrow();
  });

  it("synap_try_timestamptz answers null for what is not a date, never an error", async () => {
    const r = await pg.query<{
      a: Date | null;
      b: Date | null;
      c: Date | null;
    }>(
      `SELECT synap_try_timestamptz('2026-12-12') AS a, synap_try_timestamptz('2026-02-30') AS b, synap_try_timestamptz('soon') AS c`
    );
    expect(new Date(r.rows[0].a!).toISOString()).toBe(
      "2026-12-12T00:00:00.000Z"
    );
    expect(r.rows[0].b).toBeNull();
    expect(r.rows[0].c).toBeNull();
  });

  it("the baseline carries the column, the index and the function; boot coherence names the column", async () => {
    const from = BASELINE.indexOf("-- 0477:");
    expect(from).toBeGreaterThan(0);
    const end = BASELINE.indexOf(
      "END $$;",
      BASELINE.indexOf("synap_try_timestamptz", from)
    );
    const base = new PGlite();
    await base.exec(`SET TIME ZONE 'UTC'`);
    await base.exec(
      `CREATE TABLE profile_properties (profile_id uuid, property_def_id uuid);` +
        BASELINE.slice(from, end + "END $$;".length)
    );
    const cols = (
      await base.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'profile_properties'`
      )
    ).rows.map((r) => r.column_name);
    expect(cols).toContain("temporal_role");
    const fn = await base.query<{ v: Date | null }>(
      `SELECT synap_try_timestamptz('nope') AS v`
    );
    expect(fn.rows[0].v).toBeNull();
    await base.close();
    expect(
      REQUIRED_COLUMNS.some(
        (c) =>
          c.table === "profile_properties" &&
          c.column === "temporal_role" &&
          c.addedBy === "0477_temporal_role.sql"
      )
    ).toBe(true);
  });
});
