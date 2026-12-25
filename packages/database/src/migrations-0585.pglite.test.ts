/**
 * REAL-POSTGRES (PGlite) test for migration 0585: the roles people hold by
 * their seat, with an answer per named act. A pod that already has a role for
 * keys called "Editor" keeps it; nobody's own answers are written over; and
 * the roles for keys are listed as before.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { GrantRoleRepository } from "./repositories/grant-role-repository.js";
import {
  BUILT_IN_ROLES,
  SEAT_ACTS,
  missingBuiltInRoles,
} from "./utils/role-answers.js";

const file = (name: string) =>
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../migrations", name),
    "utf8"
  );
const M0585 = file("0585_role_answers.sql");

describe("0585: the roles people hold carry their answers", () => {
  const pg = new PGlite();
  const db = drizzle(pg);
  const rows = async () =>
    (
      await pg.query<{ held_as: string; answers: Record<string, string> }>(
        `select held_as, answers from grant_roles where scope = 'people' order by held_as`
      )
    ).rows;

  beforeAll(async () => {
    // The table as 0307, 0363 and 0505 left it, with a key role in use.
    await pg.exec(`
      create table grant_roles (
        id uuid primary key default gen_random_uuid(), user_id text,
        name text not null, description text not null default '',
        permissions text[] not null default '{}'::text[], workspace_ids uuid[],
        project_ids uuid[], entity_ids uuid[], expires_in_days integer,
        never_expires boolean not null default false, uses text[],
        scope text not null default 'pod', created_by text,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(), archived_at timestamptz,
        constraint grant_roles_scope_check check (scope in ('pod', 'person')),
        constraint grant_roles_owner_check
          check ((scope = 'person') = (user_id is not null))
      );
      create unique index grant_roles_pod_name_uniq on grant_roles (lower(btrim(name)))
        where scope = 'pod' and archived_at is null;
      insert into grant_roles (name, permissions) values ('Editor', '{entity.read}');
    `);
    await pg.exec(M0585);
  });

  it("writes one row for each built-in role, complete for a space's", async () => {
    const there = await rows();
    expect(there.map((r) => r.held_as)).toEqual([...BUILT_IN_ROLES].sort());
    for (const { held_as, answers } of there)
      expect(Object.keys(answers).sort(), held_as).toEqual(
        held_as.startsWith("space:") ? [...SEAT_ACTS].sort() : []
      );
    expect(await missingBuiltInRoles(db)).toEqual([]);
  });

  it("runs again without writing over an answer somebody changed", async () => {
    await pg.exec(
      `update grant_roles set answers = '{"record.delete": "never"}' where held_as = 'pod:teammate'`
    );
    await pg.exec(M0585);
    const there = await rows();
    expect(there).toHaveLength(BUILT_IN_ROLES.length);
    expect(there.find((r) => r.held_as === "pod:teammate")!.answers).toEqual({
      "record.delete": "never",
    });
  });

  it("they are not roles for keys: not listed, not usable, not changed there", async () => {
    const keys = new GrantRoleRepository(db as never);
    expect((await keys.listVisible("anybody")).map((r) => r.name)).toEqual([
      "Editor",
    ]);
    const [people] = (
      await pg.query<{ id: string }>(
        `select id from grant_roles where held_as = 'space:editor'`
      )
    ).rows;
    expect(await keys.findUsable("anybody", people!.id)).toBeNull();
    expect(await keys.archive("anybody", people!.id)).toBe(false);
  });

  it("a built-in role cannot be archived; a missing one is named", async () => {
    await expect(
      pg.exec(
        `update grant_roles set archived_at = now() where held_as = 'space:viewer'`
      )
    ).rejects.toThrow(/grant_roles_built_in_check/);
    await pg.exec(`delete from grant_roles where held_as = 'space:viewer'`);
    expect(await missingBuiltInRoles(db)).toEqual(["space:viewer"]);
  });

  it("the baseline of a new pod says the same as the migration", () => {
    const statement = /INSERT INTO "grant_roles"[\s\S]*?;/;
    expect(file("0000_baseline_schema.sql").match(statement)?.[0]).toBe(
      M0585.match(statement)![0]
    );
  });
});
