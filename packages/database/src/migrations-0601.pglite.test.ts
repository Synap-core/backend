/**
 * REAL-POSTGRES (PGlite) test for migration 0601: a copy of a VIEW shared with
 * one person (`resource_shares`, audience `person`, `resource_type = 'view'`).
 *
 * Pinned: 0588 alone refuses such a row (so 0601 is what allows it); it runs
 * twice; a view's row names no space and no version, and still needs an
 * address, a date and frozen data, and still can carry no token; a page's row
 * keeps 0588's rule; revoking is still permanent. NOT covered: the whole
 * migration chain (CI's `migrate`).
 */

import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema/index.js";
import { pgliteTableDdl } from "./testing/pglite-table-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../migrations/${f}`), "utf8");
const FILE = "0601_view_copy_shares.sql";
const CHECK = "23514";

let pg: PGlite;
const W = randomUUID();
const PIN = randomUUID();

const stateOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "OK";
  } catch (err) {
    return (err as { code?: string }).code ?? "unknown";
  }
};

function insert(over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: randomUUID(),
    resource_type: "view",
    resource_id: randomUUID(),
    workspace_id: null,
    audience: "person",
    state: "published",
    published_at: new Date().toISOString(),
    published_properties: "{}",
    published_document_version_id: null,
    grantee_email: "p@example.test",
    created_by: "u-1",
    ...over,
  };
  const keys = Object.keys(row);
  return stateOf(
    pg.query(
      `insert into resource_shares (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
      Object.values(row)
    )
  );
}

beforeAll(async () => {
  pg = new PGlite();
  for (const table of [
    schema.workspaces,
    schema.projects,
    schema.workspaceMembers,
    schema.documentVersions,
    schema.views,
    schema.projectMembers,
    schema.resourceShares,
  ])
    await pg.exec(pgliteTableDdl(table));
  for (const f of [
    "0276_exposure_substrate.sql",
    "0336_site_collections.sql",
    "0397_site_chart_members.sql",
    "0588_person_page_shares.sql",
  ])
    await pg.exec(read(f));
  await pg.query(`insert into workspaces (id) values ($1)`, [W]);
  await pg.query(`insert into document_versions (id) values ($1)`, [PIN]);
  // Non-vacuity: before this migration the table refuses a view's row.
  expect(await insert()).toBe(CHECK);
  await pg.exec(read(FILE));
  await pg.exec(read(FILE));
}, 60_000);

describe("migration 0601", () => {
  it("lets a copy of a view be shared with a person", async () => {
    expect(await insert()).toBe("OK");
  });

  it("holds a view's row to no space and no version", async () => {
    expect(await insert({ workspace_id: W })).toBe(CHECK);
    expect(await insert({ published_document_version_id: PIN })).toBe(CHECK);
  });

  it("still needs an address, a date and frozen data, and carries no token", async () => {
    expect(await insert({ grantee_email: null })).toBe(CHECK);
    expect(await insert({ grantee_email: "P@example.test" })).toBe(CHECK);
    expect(await insert({ published_at: null })).toBe(CHECK);
    expect(await insert({ published_properties: null })).toBe(CHECK);
    expect(await insert({ token_hash: "h" })).toBe(CHECK);
  });

  it("keeps a page's rule: a space and a version", async () => {
    const page = {
      resource_type: "document",
      workspace_id: W,
      published_document_version_id: PIN,
    };
    expect(await insert(page)).toBe("OK");
    expect(await insert({ ...page, workspace_id: null })).toBe(CHECK);
    expect(await insert({ ...page, published_document_version_id: null })).toBe(
      CHECK
    );
    expect(await insert({ resource_type: "entity" })).toBe(CHECK);
  });

  it("a stopped copy stays stopped", async () => {
    const id = randomUUID();
    expect(await insert({ id })).toBe("OK");
    const set = (sql: string) =>
      stateOf(
        pg.query(`update resource_shares set ${sql} where id = $1`, [id])
      );
    expect(await set(`revoked_at = now(), state = 'draft'`)).toBe("OK");
    expect(await set(`revoked_at = null, state = 'published'`)).toBe(CHECK);
  });
});
