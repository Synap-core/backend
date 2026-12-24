/**
 * REAL-POSTGRES (PGlite) test for migration 0505 — custom grant roles become
 * POD-WIDE (`scope`, `created_by`), on a pre-0505 schema (0307 + 0363) with
 * real rows:
 *  - every role becomes `pod`, keeps who made it in `created_by`, and loses
 *    its owner (`user_id` NULL);
 *  - two active roles that now share a name (case and outer spaces ignored)
 *    stay two roles: the oldest keeps the name, the others get " (2)", " (3)"…
 *    skipping a suffix another active role already uses; archived roles keep
 *    their name;
 *  - idempotent (applied twice: nothing renamed again);
 *  - the checks refuse an unknown scope and an owner that does not fit it;
 *    the unique index refuses a second active pod role of the same name;
 *  - the Drizzle schema declares the columns, the fresh-DB baseline block
 *    builds the same table, and the boot coherence list names both columns.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { grantRoles } from "./schema/grant-roles.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../migrations/${f}`), "utf8");
const FILE = "0505_grant_roles_pod_wide.sql";
const MIGRATION = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");

let pg: PGlite;

const sqlState = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (err) {
    return (err as { code?: string }).code ?? "unknown";
  }
};

type Row = {
  id: string;
  name: string;
  scope: string;
  user_id: string | null;
  created_by: string | null;
};
const byId = async () =>
  new Map(
    (
      await pg.query<Row>(
        `SELECT id, name, scope, user_id, created_by FROM grant_roles`
      )
    ).rows.map((r) => [r.id, r])
  );

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(
    `CREATE TABLE grants (id uuid PRIMARY KEY DEFAULT gen_random_uuid());`
  );
  await pg.exec(read("0307_grant_roles.sql"));
  await pg.exec(
    `ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "uses" text[];`
  );
  await pg.exec(`
    INSERT INTO grant_roles (id, user_id, name, created_at, archived_at) VALUES
      ('${id(1)}', 'dave',  'Portfolio site (2)', '2026-01-01', NULL),
      ('${id(2)}', 'alice', 'Portfolio site',     '2026-02-01', NULL),
      ('${id(3)}', 'bob',   'portfolio site ',    '2026-03-01', NULL),
      ('${id(4)}', 'carol', 'Portfolio Site',     '2026-04-01', NULL),
      ('${id(5)}', 'erin',  'Reader',             '2026-01-01', NULL),
      ('${id(6)}', 'frank', 'Reader',             '2026-02-01', '2026-05-01'),
      ('${id(7)}', 'alice', 'Only one',           '2026-02-01', NULL);
  `);
  await pg.exec(MIGRATION);
}, 60_000);

describe("0505 grant roles are pod-wide", () => {
  it("every role is pod, keeps its maker, and has no owner", async () => {
    const rows = [...(await byId()).values()];
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.scope === "pod" && r.user_id === null)).toBe(
      true
    );
    const rowsMap = await byId();
    expect(rowsMap.get(id(2))!.created_by).toBe("alice");
    expect(rowsMap.get(id(3))!.created_by).toBe("bob");
    expect(rowsMap.get(id(6))!.created_by).toBe("frank");
  });

  it("same-name active roles stay distinct: the oldest keeps the name, the rest are suffixed", async () => {
    const rows = await byId();
    expect(rows.get(id(1))!.name).toBe("Portfolio site (2)"); // untouched
    expect(rows.get(id(2))!.name).toBe("Portfolio site"); // oldest of its name
    // " (2)" is taken by dave's role → " (3)".
    expect(rows.get(id(3))!.name).toBe("portfolio site (3)");
    // " (2)" and " (3)" are taken → " (4)".
    expect(rows.get(id(4))!.name).toBe("Portfolio Site (4)");
    expect(rows.get(id(5))!.name).toBe("Reader");
    // An archived role keeps its name (no clash among active roles).
    expect(rows.get(id(6))!.name).toBe("Reader");
    expect(rows.get(id(7))!.name).toBe("Only one");
  });

  it("is idempotent: a second run renames nothing", async () => {
    const before = await byId();
    await pg.exec(MIGRATION);
    expect(await byId()).toEqual(before);
  });

  it("a second active pod role of the same name is refused; an archived one is not", async () => {
    // 23505 = unique_violation.
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (scope, created_by, name) VALUES ('pod', 'x', ' READER')`
        )
      )
    ).toBe("23505");
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (scope, created_by, name, archived_at) VALUES ('pod', 'x', 'Reader', now())`
        )
      )
    ).toBeNull();
  });

  it("the checks refuse an unknown scope and an owner that does not fit the scope", async () => {
    // 23514 = check_violation.
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (scope, created_by, name) VALUES ('team', 'x', 'a')`
        )
      )
    ).toBe("23514");
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (scope, user_id, created_by, name) VALUES ('pod', 'x', 'x', 'b')`
        )
      )
    ).toBe("23514");
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (scope, created_by, name) VALUES ('person', 'x', 'c')`
        )
      )
    ).toBe("23514");
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (scope, user_id, created_by, name) VALUES ('person', 'x', 'x', 'Reader')`
        )
      )
    ).toBeNull(); // a person role may share a pod role's name
  });

  it("the drizzle schema declares exactly the live columns", async () => {
    const live = await pg.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'grant_roles'`
    );
    expect(live.rows.map((r) => r.column_name).sort()).toEqual(
      getTableConfig(grantRoles)
        .columns.map((c) => c.name)
        .sort()
    );
  });

  it("the fresh-DB baseline block builds the same table, constraints and index", async () => {
    const start = BASELINE.indexOf(`CREATE TABLE IF NOT EXISTS "grant_roles"`);
    const end = BASELINE.indexOf(
      `ALTER TABLE "grants" ADD COLUMN IF NOT EXISTS "role_id"`
    );
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const fresh = new PGlite();
    await fresh.exec(BASELINE.slice(start, end));
    await fresh.exec(BASELINE.slice(start, end)); // the baseline is re-runnable
    await fresh.exec(MIGRATION); // and 0505 runs clean over it
    const shape = async (db: PGlite) => ({
      columns: (
        await db.query<{ c: string }>(
          `SELECT column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') AS c
             FROM information_schema.columns WHERE table_name = 'grant_roles' ORDER BY column_name`
        )
      ).rows.map((r) => r.c),
      constraints: (
        await db.query<{ c: string }>(
          `SELECT conname || ':' || pg_get_constraintdef(oid) AS c FROM pg_constraint
            WHERE conrelid = 'grant_roles'::regclass AND contype = 'c' ORDER BY conname`
        )
      ).rows.map((r) => r.c),
      indexes: (
        await db.query<{ c: string }>(
          `SELECT indexname || ':' || indexdef AS c FROM pg_indexes
            WHERE tablename = 'grant_roles' ORDER BY indexname`
        )
      ).rows.map((r) => r.c),
    });
    const migrated = await shape(pg);
    expect(migrated.constraints).toHaveLength(2);
    expect(
      migrated.indexes.some((i) => i.startsWith("grant_roles_pod_name_uniq:"))
    ).toBe(true);
    expect(await shape(fresh)).toEqual(migrated);
  });

  it("the boot coherence check names both columns, attributed to 0505", () => {
    const mine = REQUIRED_COLUMNS.filter((c) => c.addedBy === FILE);
    expect(mine.map((c) => `${c.table}.${c.column}`).sort()).toEqual([
      "grant_roles.created_by",
      "grant_roles.scope",
    ]);
  });
});
