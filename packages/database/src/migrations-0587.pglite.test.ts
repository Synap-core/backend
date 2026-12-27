/**
 * REAL-POSTGRES (PGlite) test for migration 0587: the bare `nango://github*`
 * provider tool the materializer used to make is removed (with its container
 * membership and sync state); the catalog GitHub tool, a verb-carrying row, a
 * workspace-scoped row and other providers' tools stay.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema/index.js";
import { pgliteSchemaDdl } from "../../api/src/__tests__/pglite-ddl.js";

const M0587 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../migrations/0587_retire_brokered_github_tool.sql"
  ),
  "utf8"
);

describe("0587: no brokered GitHub tool row", () => {
  it("removes the bare materialized stub only, twice without harm", async () => {
    const pg = new PGlite();
    await pg.exec(
      pgliteSchemaDdl([schema.tools, schema.links, schema.connectionSyncState])
    );
    const ws = randomUUID();
    const insertTool = async (
      name: string,
      ref: string | null,
      opts: { ws?: string; verbs?: boolean } = {}
    ) => {
      const id = randomUUID();
      await pg.query(
        `INSERT INTO tools (id, name, kind, credential_ref, workspace_id, capabilities, created_by)
         VALUES ($1, $2, 'provider', $3, $4, $5::jsonb, 'u')`,
        [
          id,
          name,
          ref,
          opts.ws ?? null,
          JSON.stringify(opts.verbs ? [{ id: "x", kind: "read" }] : []),
        ]
      );
      return id;
    };
    const stub = await insertTool("github", "nango://github");
    const catalog = await insertTool("github", null);
    const notion = await insertTool("Notion", "nango://notion");
    const withVerbs = await insertTool("github", "nango://github-app", {
      verbs: true,
    });
    const scoped = await insertTool("github", "nango://github", { ws });
    await pg.query(
      `INSERT INTO links (from_type, from_id, to_type, to_id, link_type)
       VALUES ('tool', $1, 'capability', $2, 'member_of'), ('tool', $3, 'capability', $2, 'member_of')`,
      [stub, randomUUID(), notion]
    );
    await pg.query(
      `INSERT INTO connection_sync_state (tool_id, kind, connection_id) VALUES ($1, 'k', $3), ($2, 'k', $3)`,
      [stub, notion, randomUUID()]
    );

    await pg.exec(M0587);
    await pg.exec(M0587);

    const left = await pg.query<{ id: string }>(`SELECT id FROM tools`);
    expect(left.rows.map((r) => r.id).sort()).toEqual(
      [catalog, notion, withVerbs, scoped].sort()
    );
    const lk = await pg.query<{ from_id: string }>(`SELECT from_id FROM links`);
    expect(lk.rows.map((r) => r.from_id)).toEqual([notion]);
    const ss = await pg.query<{ tool_id: string }>(
      `SELECT tool_id FROM connection_sync_state`
    );
    expect(ss.rows.map((r) => r.tool_id)).toEqual([notion]);
  });
});
