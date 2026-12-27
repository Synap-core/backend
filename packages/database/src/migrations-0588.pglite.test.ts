/**
 * REAL-POSTGRES (PGlite) test for migration 0588: a page shared with one
 * person (`resource_shares.audience = 'person'`).
 *
 * The pre-0588 table is the baseline's own CREATE TABLE block with 0276, 0336
 * and 0397 run on it. Pinned: it runs twice; existing public and link rows keep
 * their rules; a person row can carry no token, no site and no missing address;
 * it is published only with a pin; one live row per page and address and per
 * page and account; the address never changes, the account is set once, and a
 * revoke freezes both; the columns are named by Drizzle, the baseline and the
 * boot coherence list. NOT covered: the whole migration chain (CI's `migrate`).
 */

import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { resourceShares } from "./schema/sharing.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../migrations/${f}`), "utf8");
const FILE = "0588_person_page_shares.sql";
const BASELINE = read("0000_baseline_schema.sql");
const COLUMNS = ["grantee_email", "grantee_user_id"];
const CHECK = "23514";
const UNIQUE = "23505";

let pg: PGlite;
const W = randomUUID();
const PIN = randomUUID();
const LEGACY = randomUUID();

const stateOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "OK";
  } catch (err) {
    return (err as { code?: string }).code ?? "unknown";
  }
};

async function insert(over: Record<string, unknown> = {}): Promise<string> {
  const row: Record<string, unknown> = {
    id: randomUUID(),
    resource_type: "document",
    resource_id: randomUUID(),
    workspace_id: W,
    audience: "person",
    state: "published",
    published_at: new Date().toISOString(),
    published_properties: "{}",
    published_document_version_id: PIN,
    grantee_email: "p@example.test",
    created_by: "u-1",
    ...over,
  };
  const keys = Object.keys(row);
  await pg.query(
    `insert into resource_shares (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row)
  );
  return row.id as string;
}
const set = (id: string, sql: string) =>
  stateOf(pg.query(`update resource_shares set ${sql} where id = $1`, [id]));

beforeAll(async () => {
  pg = new PGlite();
  const create = BASELINE.match(
    /CREATE TABLE IF NOT EXISTS "resource_shares" \([\s\S]*?\n\);/
  );
  if (!create) throw new Error("baseline has no resource_shares");
  await pg.exec(`
    create table "workspaces" (id uuid primary key);
    create table "projects" (id uuid primary key);
    create table "workspace_members" (id uuid primary key, workspace_id uuid, user_id text);
    create table "document_versions" (id uuid primary key);
    create table "views" (id uuid primary key, project_id uuid);
    create table "project_members" (id uuid primary key);
    ${create[0]}
  `);
  for (const f of [
    "0276_exposure_substrate.sql",
    "0336_site_collections.sql",
    "0397_site_chart_members.sql",
  ])
    await pg.exec(read(f));
  await pg.query(`insert into workspaces values ($1)`, [W]);
  await pg.query(`insert into document_versions values ($1)`, [PIN]);
  await pg.query(
    `insert into resource_shares (id, resource_type, resource_id, audience, state, published_at, published_properties, created_by) values ($1,'entity',$2,'public','published',now(),'{}','u-1')`,
    [LEGACY, randomUUID()]
  );
  // Non-vacuity: the table refused a person row before this migration.
  expect(
    await stateOf(
      pg.query(
        `insert into resource_shares (resource_type, resource_id, audience, created_by) values ('document',$1,'person','u-1')`,
        [randomUUID()]
      )
    )
  ).toBe(CHECK);
  await pg.exec(read(FILE));
  await pg.exec(read(FILE));
}, 60_000);

describe("migration 0588", () => {
  it("adds the two columns everywhere they are declared", async () => {
    const live = await pg.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name='resource_shares'`
    );
    const names = live.rows.map((r) => r.column_name);
    const drizzle = getTableConfig(resourceShares).columns.map((c) => c.name);
    for (const column of COLUMNS) {
      expect(names).toContain(column);
      expect(drizzle).toContain(column);
      expect(BASELINE).toContain(
        `ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "${column}"`
      );
      expect(REQUIRED_COLUMNS).toContainEqual({
        table: "resource_shares",
        column,
        addedBy: FILE,
      });
    }
  });

  it("leaves a publication as it was, and its rules", async () => {
    const { rows } = await pg.query(
      `select state, revoked_at from resource_shares where id=$1`,
      [LEGACY]
    );
    expect(rows).toEqual([{ state: "published", revoked_at: null }]);
    expect(await set(LEGACY, `grantee_email='p@example.test'`)).toBe(CHECK);
    expect(await stateOf(insert({ audience: "everyone" }))).toBe(CHECK);
  });

  it("refuses a person row that could be reached another way, or shows nothing", async () => {
    expect(await stateOf(insert())).toBe("OK");
    for (const over of [
      { token_hash: "h" },
      { grantee_email: null },
      { grantee_email: "Upper@example.test" },
      { workspace_id: null },
      { resource_type: "entity" },
      { published_document_version_id: null },
      { published_properties: null },
    ])
      expect(await stateOf(insert(over)), JSON.stringify(over)).toBe(CHECK);
  });

  it("keeps one live row per page and address, and per page and account", async () => {
    const resource_id = randomUUID();
    const first = await insert({ resource_id, grantee_user_id: "u-9" });
    expect(await stateOf(insert({ resource_id }))).toBe(UNIQUE);
    expect(
      await stateOf(
        insert({
          resource_id,
          grantee_email: "b@example.test",
          grantee_user_id: "u-9",
        })
      )
    ).toBe(UNIQUE);
    expect(await set(first, `revoked_at=now(), state='draft'`)).toBe("OK");
    expect(await stateOf(insert({ resource_id }))).toBe("OK");
  });

  it("never re-points a share: the address is fixed, the account set once, a revoke freezes", async () => {
    const id = await insert({ grantee_email: "one@example.test" });
    expect(await set(id, `grantee_email='two@example.test'`)).toBe(CHECK);
    expect(await set(id, `grantee_user_id='u-1'`)).toBe("OK");
    expect(await set(id, `grantee_user_id='u-2'`)).toBe(CHECK);
    expect(await set(id, `grantee_user_id=null`)).toBe(CHECK);
    expect(await set(id, `published_document_version_id=null`)).toBe(CHECK);

    const pending = await insert({ grantee_email: "late@example.test" });
    expect(await set(pending, `revoked_at=now(), state='draft'`)).toBe("OK");
    expect(await set(pending, `grantee_user_id='u-3'`)).toBe(CHECK);
    expect(await set(pending, `revoked_at=null`)).toBe(CHECK);
  });
});
