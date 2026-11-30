/**
 * REAL-POSTGRES (PGlite) test for migration 0467 — read-only recipes
 * (founder, 30 Nov 2026, on backend#1442: "mine too, but make it a setting
 * we can update (along with the default to have)"; "Make it a real setting"):
 *   - the `read_recipe_open_runs` ceiling axis, added inside a transaction,
 *     idempotently, and the drizzle enum declares it (the boot coherence
 *     check derives from that enum);
 *   - the `governance.read_recipe_trust` choice seeded `official_and_mine` on
 *     a pod that already has a person, ONCE (a pod whose admin chose is never
 *     reset), and NOT seeded on a new pod (no person yet: the code default,
 *     `official`, answers);
 *   - the setting's read and versioned write (`pod-settings.ts`) over that row;
 *   - the baseline carries the axis.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { GOVERNANCE_CEILING_AXES } from "./schema/governance-ceilings.js";
import { configSettings } from "./schema/config-settings.js";
import {
  POD_CHOICE_SETTINGS,
  readPodChoiceSetting,
  writePodChoiceSetting,
} from "./utils/pod-settings.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0467 = read("0467_read_recipe_settings.sql");
const BASELINE = read("0000_baseline_schema.sql");
const KEY = "governance.read_recipe_trust";

let pg: PGlite;
beforeEach(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TYPE governance_ceiling_axis AS ENUM ('daily_write_count');
    CREATE TABLE users (
      id text PRIMARY KEY,
      user_type text NOT NULL DEFAULT 'human'
    );
    CREATE TABLE config_settings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      capability_id uuid,
      scope_kind text NOT NULL,
      scope_ref text,
      key text NOT NULL,
      value jsonb NOT NULL,
      shape jsonb,
      workspace_id uuid,
      source text NOT NULL DEFAULT 'user',
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz,
      version integer NOT NULL DEFAULT 1,
      supersedes_id uuid
    );
  `);
}, 30_000);
afterEach(async () => {
  await pg.close();
});

const migrate = () => pg.exec(`BEGIN; ${M0467} COMMIT;`);
const trustRows = () =>
  pg
    .query<{
      value: { value: string };
      created_by: string;
    }>(`SELECT value, created_by FROM config_settings WHERE key = $1`, [KEY])
    .then((r) => r.rows);
const handle = () => drizzle(pg, { schema: { configSettings } }) as never;

describe("migration 0467 — read-only recipe settings", () => {
  it("adds the read_recipe_open_runs axis the drizzle enum declares, twice over", async () => {
    await migrate();
    await migrate();
    const { rows } = await pg.query<{ v: string }>(
      `SELECT unnest(enum_range(NULL::governance_ceiling_axis))::text AS v`
    );
    expect(rows.map((r) => r.v)).toContain("read_recipe_open_runs");
    expect(GOVERNANCE_CEILING_AXES).toContain("read_recipe_open_runs");
  });

  it("seeds `official_and_mine` ONCE on a pod that already has a person", async () => {
    await pg.exec(
      `INSERT INTO users (id, user_type) VALUES ('person', 'human'), ('agent', 'agent')`
    );
    await migrate();
    await migrate();
    expect(await trustRows()).toEqual([
      {
        value: { value: "official_and_mine" },
        created_by: "system:pod-setting-default",
      },
    ]);
    expect(await readPodChoiceSetting(handle(), KEY)).toBe("official_and_mine");
  });

  it("does not seed a new pod (no person yet): the code default `official` answers", async () => {
    await pg.exec(
      `INSERT INTO users (id, user_type) VALUES ('agent', 'agent')`
    );
    await migrate();
    expect(await trustRows()).toEqual([]);
    expect(POD_CHOICE_SETTINGS[KEY].default).toBe("official");
    expect(await readPodChoiceSetting(handle(), KEY)).toBe("official");
  });

  it("never resets a pod whose admin chose, even a choice taken back", async () => {
    await pg.exec(
      `INSERT INTO users (id, user_type) VALUES ('person', 'human')`
    );
    await pg.exec(
      `INSERT INTO config_settings (scope_kind, key, value, created_by, revoked_at)
       VALUES ('default', '${KEY}', '{"value": "official"}', 'person', now())`
    );
    await migrate();
    const rows = await trustRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.value).toEqual({ value: "official" });
    // Taken back and nothing since: the default.
    expect(await readPodChoiceSetting(handle(), KEY)).toBe("official");
  });

  it("the setting's write is versioned and refuses a value that is not an option", async () => {
    await pg.exec(
      `INSERT INTO users (id, user_type) VALUES ('person', 'human')`
    );
    await migrate();
    await writePodChoiceSetting(handle(), {
      key: KEY,
      value: "official",
      createdBy: "person",
    });
    expect(await readPodChoiceSetting(handle(), KEY)).toBe("official");
    const { rows } = await pg.query<{ version: number; active: boolean }>(
      `SELECT version, revoked_at IS NULL AS active FROM config_settings
        WHERE key = $1 ORDER BY version`,
      [KEY]
    );
    expect(rows).toEqual([
      { version: 1, active: false },
      { version: 2, active: true },
    ]);
    await expect(
      writePodChoiceSetting(handle(), {
        key: KEY,
        value: "everything",
        createdBy: "person",
      })
    ).rejects.toThrow(RangeError);
    // A stored value that is not an option reads as the default, never as itself.
    await pg.exec(
      `UPDATE config_settings SET value = '{"value": "all"}' WHERE revoked_at IS NULL`
    );
    expect(await readPodChoiceSetting(handle(), KEY)).toBe("official");
  });

  it("the baseline carries the axis (a new pod boots with it)", () => {
    expect(BASELINE).toContain(
      "ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'read_recipe_open_runs';"
    );
  });
});
