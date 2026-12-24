/**
 * REAL-POSTGRES (PGlite) test for migration 0465 — Access P3's refusal
 * record and requests:
 *   - creates `access_refusals` and `access_requests` with exactly the
 *     drizzle schema's columns;
 *   - one refusal row per (key, permission set): a second insert of the same
 *     set conflicts, another set does not;
 *   - at most ONE open request per key, while decided ones pile up;
 *   - a key's rows go with the key (ON DELETE CASCADE);
 *   - runs twice (idempotent); the baseline carries both tables and the boot
 *     coherence list names them.
 * Later migrations that alter these tables run after it, so the drizzle
 * schema (which carries their columns) is compared with the whole chain:
 *   - 0484 adds `access_refusals.last_session_id` (a run reads the refusals
 *     made in its own session).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { accessRefusals, accessRequests } from "./schema/access-requests.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0465 = read("0465_access_requests.sql");
const M0484 = read("0484_access_refusal_session.sql");
const BASELINE = read("0000_baseline_schema.sql");

const KEY = "00000000-0000-4000-8000-000000000001";
const OTHER_KEY = "00000000-0000-4000-8000-000000000002";

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TABLE api_keys (id uuid PRIMARY KEY, user_id text NOT NULL);
    INSERT INTO api_keys (id, user_id) VALUES
      ('${KEY}', 'mac'), ('${OTHER_KEY}', 'agent');
  `);
  await pg.exec(M0465);
  await pg.exec(M0465);
  await pg.exec(M0484);
  await pg.exec(M0484);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

const columns = async (table: string) =>
  (
    await pg.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1`,
      [table]
    )
  ).rows
    .map((r) => r.column_name)
    .sort();

describe("migration 0465 — access refusals and requests", () => {
  it("creates both tables with the drizzle columns", async () => {
    expect(await columns("access_refusals")).toEqual(
      getTableConfig(accessRefusals)
        .columns.map((c) => c.name)
        .sort()
    );
    expect(await columns("access_requests")).toEqual(
      getTableConfig(accessRequests)
        .columns.map((c) => c.name)
        .sort()
    );
  });

  it("keeps one refusal row per key and permission set", async () => {
    const insert = (key: string, set: string) =>
      pg.query(
        `INSERT INTO access_refusals (api_key_id, user_id, permissions, permissions_key, door)
         VALUES ($1, 'mac', string_to_array($2, ','), $2, 'synap_list_agents')`,
        [key, set]
      );
    await insert(KEY, "agent.read,tool.read");
    await expect(insert(KEY, "agent.read,tool.read")).rejects.toThrow();
    await insert(KEY, "agent.read");
    await insert(OTHER_KEY, "agent.read,tool.read");
    const { rows } = await pg.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM access_refusals`
    );
    expect(rows[0]!.count).toBe(3);
  });

  it("holds at most one OPEN request per key; decided ones pile up", async () => {
    const insert = (key: string, status: string) =>
      pg.query(
        `INSERT INTO access_requests (api_key_id, user_id, permissions, status)
         VALUES ($1, 'mac', '{agent.read}', $2)`,
        [key, status]
      );
    await insert(KEY, "open");
    await expect(insert(KEY, "open")).rejects.toThrow();
    await insert(KEY, "allowed");
    await insert(KEY, "dismissed");
    await insert(OTHER_KEY, "open");
    const { rows } = await pg.query<{ filed_by: string; status: string }>(
      `SELECT filed_by, status FROM access_requests WHERE api_key_id = $1 ORDER BY status`,
      [KEY]
    );
    expect(rows.map((r) => r.status)).toEqual(["allowed", "dismissed", "open"]);
    expect(rows.every((r) => r.filed_by === "refusal")).toBe(true);
  });

  it("a key's refusals and requests go with the key", async () => {
    await pg.query(`DELETE FROM api_keys WHERE id = $1`, [OTHER_KEY]);
    for (const table of ["access_refusals", "access_requests"]) {
      const { rows } = await pg.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${table} WHERE api_key_id = $1`,
        [OTHER_KEY]
      );
      expect(rows[0]!.count).toBe(0);
    }
  });

  it("the baseline carries both tables and the boot coherence list names them", () => {
    expect(BASELINE).toContain('CREATE TABLE IF NOT EXISTS "access_refusals"');
    expect(BASELINE).toContain('CREATE TABLE IF NOT EXISTS "access_requests"');
    expect(BASELINE).toContain('"access_requests_open_key_uidx"');
    const named = REQUIRED_COLUMNS.filter(
      (c) => c.addedBy === "0465_access_requests.sql"
    ).map((c) => c.table);
    expect(named.sort()).toEqual(["access_refusals", "access_requests"]);
  });

  it("0484: the baseline carries the refusal's session and the boot coherence list names it", () => {
    expect(BASELINE).toContain(
      'ALTER TABLE "access_refusals" ADD COLUMN IF NOT EXISTS "last_session_id" uuid;'
    );
    expect(BASELINE).toContain('"access_refusals_session_idx"');
    expect(
      REQUIRED_COLUMNS.filter(
        (c) => c.addedBy === "0484_access_refusal_session.sql"
      ).map((c) => `${c.table}.${c.column}`)
    ).toEqual(["access_refusals.last_session_id"]);
  });
});
