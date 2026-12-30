/**
 * REAL-POSTGRES (PGlite) test for migration 0597 — team roles, on a pre-0597
 * schema (0307 + 0363 + 0505, and the three seat tables) with real rows:
 *  - the five default rows (Owner, Admin, Editor, Viewer, Member) exist, for
 *    people, with permissions = `systemRolePermissions(key)` TODAY (a change
 *    of the access areas fails here until a migration refreshes them), their
 *    base, their acts (`systemRoleActs`: Editor "asks first" before deleting,
 *    so a role copied from Editor asks too; Member goes ahead for the four
 *    interaction acts), `came_from` system;
 *  - an existing active role already named like one of them keeps its
 *    content under " (2)" (or the next free suffix); an archived one and a
 *    person role keep their name;
 *  - idempotent: applied twice, still five rows and nothing renamed again;
 *  - the checks refuse a sixth system key, a team role with no base, a key
 *    role with one; a seat's pointer is a real role (FK) and falls back to
 *    NULL when the row goes;
 *  - the WHOLE table (this is its latest migration, so this test owns what
 *    0505's test pinned before): the Drizzle schema declares exactly the live
 *    columns; the fresh-DB baseline block, then 0505 and 0597 over it, builds
 *    the same columns, constraints and indexes as 0307 → 0505 → 0597; the
 *    boot coherence list names the new columns.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  INTERACTION_ROLE_ACTS,
  systemRoleActs,
  systemRolePermissions,
  TEAM_ROLE_SYSTEM_KEYS,
} from "@synap-core/types/grants";
import { grantRoles } from "./schema/grant-roles.js";
import { projectMembers } from "./schema/project-members.js";
import { podMembers, workspaceMembers } from "./schema/workspaces.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";
import { heldPermissions } from "./utils/team-roles.js";
import * as schema from "./schema/index.js";
import { pgliteTableDdl } from "./testing/pglite-table-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../migrations/${f}`), "utf8");
const FILE = "0597_team_roles.sql";
const EDITS = "0601_default_role_edits.sql";
const MIGRATION = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");

const NEW_ROLE_COLUMNS = [
  "for_people",
  "system_key",
  "base",
  "acts",
  "cannot_see",
  "template_slug",
  "template_key",
  "came_from",
];
const SEAT_TABLES = ["workspace_members", "project_members", "pod_members"];

let pg: PGlite;

const sqlState = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (err) {
    return (err as { code?: string }).code ?? "unknown";
  }
};

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Row = {
  id: string;
  name: string;
  permissions: string[];
  for_people: boolean;
  system_key: string | null;
  base: string | null;
  acts: Record<string, string>;
  came_from: string | null;
  archived_at: string | null;
};
const rows = async () =>
  (
    await pg.query<Row>(
      `SELECT id, name, permissions, for_people, system_key, base, acts, came_from, archived_at
         FROM grant_roles ORDER BY created_at, id`
    )
  ).rows;

/**
 * The tables 0597 touches besides grant_roles, as they stand before it: from
 * the schema (the shared helper), with the pointer 0597 adds taken off again.
 */
async function seatTables(db: PGlite): Promise<void> {
  for (const table of [
    schema.grants,
    schema.workspaceMembers,
    schema.projectMembers,
    schema.podMembers,
  ])
    await db.exec(pgliteTableDdl(table));
  for (const table of SEAT_TABLES)
    await db.exec(`alter table ${table} drop column team_role_id`);
}

beforeAll(async () => {
  pg = new PGlite();
  await seatTables(pg);
  await pg.exec(read("0307_grant_roles.sql"));
  await pg.exec(
    `ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "uses" text[];`
  );
  await pg.exec(read("0505_grant_roles_pod_wide.sql"));
  await pg.exec(`
    INSERT INTO grant_roles (id, scope, user_id, name, created_at, archived_at) VALUES
      ('${id(1)}', 'pod',    NULL,    'Editor ',     '2026-01-01', NULL),
      ('${id(2)}', 'pod',    NULL,    'Editor (2)',  '2026-01-02', NULL),
      ('${id(3)}', 'pod',    NULL,    'viewer',      '2026-01-03', '2026-02-01'),
      ('${id(4)}', 'person', 'alice', 'Admin',       '2026-01-04', NULL),
      ('${id(5)}', 'pod',    NULL,    'Field crew',  '2026-01-05', NULL);
  `);
  await pg.exec(MIGRATION);
  // The later migration of this table: a default row's explicit edit.
  await pg.exec(read(EDITS));
}, 60_000);

describe("0597 — team roles", () => {
  it("seeds the five default rows, unedited: each holds its member role's permissions from the code", async () => {
    const seeded = (await rows()).filter((r) => r.system_key);
    expect(seeded.map((r) => r.system_key).sort()).toEqual(
      [...TEAM_ROLE_SYSTEM_KEYS].sort()
    );
    const marks = new Map(
      (
        await pg.query<{ system_key: string; edited_at: Date | null }>(
          `SELECT system_key, edited_at FROM grant_roles WHERE system_key IS NOT NULL`
        )
      ).rows.map((r) => [r.system_key, r.edited_at])
    );
    for (const r of seeded) {
      // Its stored copy is history (0597's); what it holds is the code's,
      // which grows with no migration (0601, `heldPermissions`).
      expect(marks.get(r.system_key!)).toBeNull();
      expect(
        heldPermissions({
          systemKey: r.system_key,
          editedAt: marks.get(r.system_key!) ?? null,
          permissions: r.permissions,
        })
      ).toEqual(systemRolePermissions(r.system_key!));
      expect(r.for_people).toBe(true);
      expect(r.acts).toEqual(systemRoleActs(r.system_key!));
      expect(r.came_from).toBe("system");
      expect(r.base).toBe(r.system_key === "member" ? "viewer" : r.system_key);
    }
    expect(seeded.map((r) => r.name).sort()).toEqual([
      "Admin",
      "Editor",
      "Member",
      "Owner",
      "Viewer",
    ]);
  });

  it("the Member row goes ahead for the four interaction acts; no other row does (a viewer only views)", async () => {
    const seeded = (await rows()).filter((r) => r.system_key);
    const member = seeded.find((r) => r.system_key === "member")!;
    expect(Object.keys(member.acts).sort()).toEqual(
      [...INTERACTION_ROLE_ACTS].sort()
    );
    for (const act of INTERACTION_ROLE_ACTS)
      expect(member.acts[act]).toBe("goes_ahead");
    for (const r of seeded.filter((r) => r.system_key !== "member"))
      for (const act of INTERACTION_ROLE_ACTS)
        expect(r.acts[act]).toBeUndefined();
  });

  it("an active pod role named like a default keeps its content under a free name", async () => {
    const byId = new Map((await rows()).map((r) => [r.id, r]));
    expect(byId.get(id(1))!.name).toBe("Editor (3)");
    expect(byId.get(id(2))!.name).toBe("Editor (2)");
    // Archived, and a person's own role: not in the pod's list of names.
    expect(byId.get(id(3))!.name).toBe("viewer");
    expect(byId.get(id(4))!.name).toBe("Admin");
    expect(byId.get(id(5))!.name).toBe("Field crew");
    // Every role made before stays a key role.
    for (const n of [1, 2, 3, 4, 5]) {
      expect(byId.get(id(n))!.for_people).toBe(false);
      expect(byId.get(id(n))!.base).toBeNull();
    }
  });

  it("is idempotent", async () => {
    const before = await rows();
    await pg.exec(MIGRATION);
    expect(await rows()).toEqual(before);
  });

  it("the checks hold the shape of a team role", async () => {
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (name, for_people, base, system_key) VALUES ('X', true, 'viewer', 'boss')`
        )
      )
    ).toBe("23514");
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (name, for_people) VALUES ('No base', true)`
        )
      )
    ).toBe("23514");
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (name, base) VALUES ('Key with base', 'editor')`
        )
      )
    ).toBe("23514");
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO grant_roles (name, for_people, base) VALUES ('Owner', true, 'viewer')`
        )
      )
    ).toBe("23505");
  });

  it("a seat points to a real role, and back to its system row when it goes", async () => {
    expect(
      await sqlState(
        pg.query(
          `INSERT INTO workspace_members (workspace_id, user_id, role, team_role_id) VALUES ($1, 'u', 'editor', $2)`,
          [id(90), id(91)]
        )
      )
    ).toBe("23503");
    const { rows: made } = await pg.query<{ id: string }>(
      `INSERT INTO grant_roles (name, for_people, base) VALUES ('Crew', true, 'editor') RETURNING id`
    );
    for (const table of SEAT_TABLES) {
      const cols =
        table === "workspace_members"
          ? `(workspace_id, user_id, role, team_role_id) VALUES ('${id(90)}', 'u', 'editor', $1)`
          : table === "project_members"
            ? `(project_id, user_id, role, team_role_id) VALUES ('${id(90)}', 'u', 'editor', $1)`
            : `(user_id, pod_role, team_role_id) VALUES ('u', 'member', $1)`;
      await pg.query(`INSERT INTO ${table} ${cols}`, [made[0]!.id]);
    }
    await pg.query(`DELETE FROM grant_roles WHERE id = $1`, [made[0]!.id]);
    for (const table of SEAT_TABLES) {
      const { rows: seats } = await pg.query<{ team_role_id: string | null }>(
        `SELECT team_role_id FROM ${table}`
      );
      expect(seats.map((s) => s.team_role_id)).toEqual([null]);
    }
  });

  it("0601 marks as edited only a default row whose permissions differ from 0597's seed, once", async () => {
    const marked = async () =>
      (
        await pg.query<{ system_key: string }>(
          `SELECT system_key FROM grant_roles WHERE edited_at IS NOT NULL ORDER BY system_key`
        )
      ).rows.map((r) => r.system_key);
    // Editor as 0597 first seeded it (before it carried library.create).
    await pg.exec(
      `UPDATE grant_roles SET edited_at = NULL WHERE system_key IS NOT NULL;
       UPDATE grant_roles SET permissions = ARRAY['entity.*.read']::text[] WHERE system_key = 'viewer';
       UPDATE grant_roles SET permissions = array_remove(permissions, 'library.create') WHERE system_key = 'editor';`
    );
    await pg.exec(read(EDITS));
    await pg.exec(read(EDITS)); // re-runnable
    // CONTROL: the untouched rows (Admin, Editor, Member) and Owner are not.
    expect(await marked()).toEqual(["viewer"]);
    // Editor as 0597 seeds it now: untouched too.
    await pg.exec(
      `UPDATE grant_roles SET permissions = array_append(permissions, 'library.create') WHERE system_key = 'editor';`
    );
    await pg.exec(read(EDITS));
    expect(await marked()).toEqual(["viewer"]);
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

  it("the fresh-DB baseline block builds the same table, constraints and indexes", async () => {
    // The baseline's grant_roles block: from the line that opens the table.
    const start =
      BASELINE.lastIndexOf("\n", BASELINE.indexOf(`EXISTS "grant_roles" (`)) +
      1;
    const end = BASELINE.indexOf(
      `ALTER TABLE "grants" ADD COLUMN IF NOT EXISTS "role_id"`
    );
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const fresh = new PGlite();
    await seatTables(fresh);
    await fresh.exec(BASELINE.slice(start, end));
    await fresh.exec(BASELINE.slice(start, end)); // the baseline is re-runnable
    await fresh.exec(read("0505_grant_roles_pod_wide.sql")); // 0505 runs clean over it
    await fresh.exec(MIGRATION); // and so does 0597
    await fresh.exec(read(EDITS)); // and 0601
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
    expect(migrated.constraints).toHaveLength(5);
    expect(
      migrated.indexes.some((i) => i.startsWith("grant_roles_system_key_uniq:"))
    ).toBe(true);
    expect(await shape(fresh)).toEqual(migrated);
  });

  it("the schema, the baseline and the boot check all name the columns", () => {
    const roleCols = getTableConfig(grantRoles).columns.map((c) => c.name);
    for (const c of NEW_ROLE_COLUMNS) expect(roleCols).toContain(c);
    for (const table of [workspaceMembers, projectMembers, podMembers])
      expect(getTableConfig(table).columns.map((c) => c.name)).toContain(
        "team_role_id"
      );
    for (const c of NEW_ROLE_COLUMNS)
      expect(BASELINE).toContain(
        `ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "${c}"`
      );
    for (const table of SEAT_TABLES)
      expect(BASELINE).toContain(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "team_role_id" uuid`
      );
    const required = REQUIRED_COLUMNS.filter((c) => c.addedBy === FILE).map(
      (c) => `${c.table}.${c.column}`
    );
    expect(required.sort()).toEqual(
      [
        ...NEW_ROLE_COLUMNS.map((c) => `grant_roles.${c}`),
        ...SEAT_TABLES.map((t) => `${t}.team_role_id`),
      ].sort()
    );
  });
});
