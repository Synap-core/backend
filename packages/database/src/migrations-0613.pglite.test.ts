/**
 * REAL-POSTGRES (PGlite) test for migration 0613: `resource_shares` keeps a
 * link's token, encrypted. On a table that already holds a live link: the
 * column lands NULL, twice without a change; the Drizzle schema, the baseline
 * and the boot check name it. What clears it is
 * `packages/api/.../sharing/__tests__/public-link.pglite.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "./schema/index.js";
import { resourceShares } from "./schema/sharing.js";
import { pgliteTableDdl } from "./testing/pglite-table-ddl.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../migrations/${f}`), "utf8");
const FILE = "0613_share_link_kept.sql";

describe("0613 a public link is kept", () => {
  it("adds the column, NULL on a link already made, and runs twice", async () => {
    const pg = new PGlite();
    await pg.exec(
      [
        schema.workspaces,
        schema.projects,
        schema.workspaceMembers,
        schema.views,
        schema.documentVersions,
        schema.projectMembers,
        resourceShares,
      ]
        .map((t) => pgliteTableDdl(t))
        .join("\n")
    );
    await pg.exec(`ALTER TABLE resource_shares DROP COLUMN token_encrypted`);
    await pg.exec(read("0276_exposure_substrate.sql"));
    await pg.query(
      `insert into resource_shares (id, resource_type, resource_id, audience, state, published_at, published_properties, token_hash, created_by) values ($1,'entity',$2,'public','published',now(),'{}','h','u-1')`,
      [randomUUID(), randomUUID()]
    );
    await pg.exec(read(FILE));
    await pg.exec(read(FILE));
    const r = await pg.query(
      `SELECT token_hash, token_encrypted, revoked_at FROM resource_shares`
    );
    expect(r.rows).toEqual([
      { token_hash: "h", token_encrypted: null, revoked_at: null },
    ]);
  });

  it("the drizzle schema, the baseline and the boot check agree", () => {
    expect(getTableConfig(resourceShares).columns.map((c) => c.name)).toContain(
      "token_encrypted"
    );
    expect(read("0000_baseline_schema.sql")).toContain(
      'ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "token_encrypted" text;'
    );
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "resource_shares",
      column: "token_encrypted",
      addedBy: FILE,
    });
  });
});
