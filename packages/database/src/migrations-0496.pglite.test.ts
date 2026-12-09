/**
 * REAL-POSTGRES (PGlite) test for migration 0496 — an agent template keeps
 * every field a computer needs to run it, and where "tried" stands on the pod:
 *   - on a pod at the 0407 shape, the migration (twice: idempotent) adds the
 *     run fields and `tried_hash` / `tried_at` (all NULL); the coherence list
 *     carries each;
 *   - a template installed before it gets the eight new keys as null in its
 *     keep/drop baseline (a field missing from the baseline would read the
 *     live NULL as the person's own value, and the next catalog update that
 *     declares it would wait on a person: the 0407 case); a key the baseline
 *     already holds keeps its value, and a row with no baseline is left as it
 *     is.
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
const FILE = "0496_agent_template_run_fields.sql";
const M0496 = read(FILE);

const COLUMNS = [
  "mcp",
  "accepts",
  "run",
  "requires",
  "timeout_seconds",
  "launch",
  "reopen",
  "doors",
  "tried_hash",
  "tried_at",
];
const KEYS = [
  "mcp",
  "accepts",
  "run",
  "requires",
  "timeoutSeconds",
  "launch",
  "reopen",
  "doors",
];
const BASE = { harness: "hermes", aliases: [], worker: true, toolGroups: [] };
const MCP = {
  config: "~/.hermes/config.yaml",
  format: "yaml",
  key: "mcp_servers",
};
const market = (baseline: Record<string, unknown>) =>
  JSON.stringify({
    marketSource: { packageSlug: "hermes", packageVersion: "1.0.0", baseline },
    keep: "me",
  });

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE TABLE users (id text PRIMARY KEY, agent_type text);`);
  await pg.exec(read("0404_agent_templates.sql"));
  await pg.exec(read("0407_agent_template_tool_surface.sql"));
  await pg.query(
    `INSERT INTO agent_templates (slug, name, harness, metadata) VALUES
       ('before', 'Before', 'hermes', $1::jsonb),
       ('partial', 'Partial', 'hermes', $2::jsonb),
       ('no-source', 'No source', 'cursor', '{"keep":"me"}'::jsonb)`,
    [market(BASE), market({ ...BASE, mcp: MCP })]
  );
  await pg.exec(M0496);
  await pg.exec(M0496);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

const meta = async (slug: string) =>
  (
    await pg.query<{ metadata: Record<string, any> }>(
      `SELECT metadata FROM agent_templates WHERE slug = $1`,
      [slug]
    )
  ).rows[0]!.metadata;

describe("migration 0496 — agent template run fields", () => {
  it("adds every column, NULL on the rows already there; coherence carries each", async () => {
    const have = (
      await pg.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'agent_templates'`
      )
    ).rows.map((r) => r.column_name);
    expect(have).toEqual(expect.arrayContaining(COLUMNS));
    const rows = (
      await pg.query<Record<string, unknown>>(
        `SELECT ${COLUMNS.join(", ")} FROM agent_templates`
      )
    ).rows;
    expect(rows).toHaveLength(3);
    for (const r of rows) for (const c of COLUMNS) expect(r[c], c).toBeNull();
    for (const column of COLUMNS)
      expect(REQUIRED_COLUMNS).toContainEqual({
        table: "agent_templates",
        column,
        addedBy: FILE,
      });
  });

  it("a baseline without the new fields gets them as null, the rest kept", async () => {
    const m = await meta("before");
    expect(m.marketSource.baseline).toEqual({
      ...BASE,
      ...Object.fromEntries(KEYS.map((k) => [k, null])),
    });
    expect(m.keep).toBe("me");
  });

  it("a key the baseline already holds keeps its value; a row with no source is untouched", async () => {
    expect((await meta("partial")).marketSource.baseline).toMatchObject({
      mcp: MCP,
      run: null,
      doors: null,
    });
    expect(await meta("no-source")).toEqual({ keep: "me" });
  });
});
