/**
 * REAL-POSTGRES (PGlite) test for migration 0404 — agent templates installed
 * by the catalog (founder decision D8) and the agent → template link:
 *   - on a pod at the pre-0404 shape, the migration (twice: idempotent) gives
 *     `agent_templates` every column the drizzle schema declares, and so does
 *     the baseline; `users` gains `agent_template_slug`;
 *   - the boot check (`findMissingIndexes`) sees the slug unique index, and
 *     sees it missing without the migration's index statement (the install's
 *     ON CONFLICT relies on it); the coherence list carries the columns;
 *   - one installed template per slug.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { agentTemplates } from "./schema/agent-templates.js";
import {
  findMissingIndexes,
  REQUIRED_COLUMNS,
} from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const FILE = "0404_agent_templates.sql";
const M0404 = read(FILE);
// The later columns of the same table (0407, 0496, 0512, 0526, 0575, 0609): the chain a pod runs.
const M0407 = read("0407_agent_template_tool_surface.sql");
const M0496 = read("0496_agent_template_run_fields.sql");
const M0512 = read("0512_agent_template_home.sql");
const M0526 = read("0526_agent_templates_official.sql");
const M0575 = read("0575_agent_templates_mark_connect.sql");
const M0609 = read("0609_agent_template_install_package.sql");
const BASELINE = read("0000_baseline_schema.sql");

const PRE_0404 = `CREATE TABLE users (id text PRIMARY KEY, agent_type text);`;

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(PRE_0404);
  await pg.exec(M0404);
  await pg.exec(M0404);
  await pg.exec(M0407);
  await pg.exec(M0496);
  await pg.exec(M0496);
  await pg.exec(M0512);
  await pg.exec(M0512);
  await pg.exec(M0526);
  await pg.exec(M0526);
  await pg.exec(M0575);
  await pg.exec(M0575);
  await pg.exec(M0609);
  await pg.exec(M0609);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

const columns = async (client: PGlite, table: string) =>
  (
    await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1`,
      [table]
    )
  ).rows.map((r) => r.column_name);

const queryOn =
  (client: PGlite) =>
  async (strings: TemplateStringsArray, ...values: unknown[]) =>
    (
      await client.query(
        strings.reduce((sql, s, i) => `${sql}$${i}${s}`),
        values
      )
    ).rows;

const missingOn = async (client: PGlite) =>
  (await findMissingIndexes(queryOn(client) as never)).find(
    (m) => m.table === "agent_templates"
  )?.missing ?? [];

describe("migration 0404 — agent templates", () => {
  it("adds every column the schema declares, and so does the baseline", async () => {
    const declared = getTableConfig(agentTemplates).columns.map((c) => c.name);
    expect((await columns(pg, "agent_templates")).sort()).toEqual(
      [...declared].sort()
    );
    expect(await columns(pg, "users")).toContain("agent_template_slug");

    const base = new PGlite();
    await base.exec(PRE_0404);
    const from = BASELINE.indexOf("-- ─── 33b. agent_templates (0404)");
    const to = BASELINE.indexOf("-- ─── 34. intelligence_services");
    expect(from).toBeGreaterThan(0);
    await base.exec(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS agent_template_slug text;`
    );
    await base.exec(BASELINE.slice(from, to));
    expect((await columns(base, "agent_templates")).sort()).toEqual(
      [...declared].sort()
    );
    expect(await missingOn(base)).toEqual([]);
    await base.close();
    expect(BASELINE).toContain(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agent_template_slug" text;`
    );
  });

  it("the boot check sees the slug index, and sees it missing without it", async () => {
    expect(await missingOn(pg)).toEqual([]);
    const bare = new PGlite();
    await bare.exec(PRE_0404);
    await bare.exec(M0404.slice(0, M0404.indexOf("CREATE UNIQUE INDEX")));
    expect(await missingOn(bare)).toContain("agent_templates_slug_unique");
    await bare.close();
    for (const [table, column] of [
      ["users", "agent_template_slug"],
      ["agent_templates", "wake"],
    ])
      expect(REQUIRED_COLUMNS).toContainEqual(
        expect.objectContaining({ table, column, addedBy: FILE })
      );
  });

  it("0526: official is nullable with no default (NULL = installed before 0526), in the chain and the baseline", async () => {
    const shape = async (client: PGlite) =>
      (
        await client.query<{ is_nullable: string; column_default: unknown }>(
          `SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'agent_templates' AND column_name = 'official'`
        )
      ).rows;
    expect(await shape(pg)).toEqual([
      { is_nullable: "YES", column_default: null },
    ]);
    const base = new PGlite();
    await base.exec(PRE_0404);
    await base.exec(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS agent_template_slug text;`
    );
    await base.exec(
      BASELINE.slice(
        BASELINE.indexOf("-- ─── 33b. agent_templates (0404)"),
        BASELINE.indexOf("-- ─── 34. intelligence_services")
      )
    );
    expect(await shape(base)).toEqual([
      { is_nullable: "YES", column_default: null },
    ]);
    await base.close();
  });

  it("0575: mark (text) and connect (jsonb) are nullable with no default, in the chain, the baseline and the boot check", async () => {
    const shape = async (client: PGlite) =>
      (
        await client.query<{
          column_name: string;
          data_type: string;
          is_nullable: string;
          column_default: unknown;
        }>(
          `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'agent_templates' AND column_name IN ('mark', 'connect') ORDER BY column_name`
        )
      ).rows;
    const expected = [
      {
        column_name: "connect",
        data_type: "jsonb",
        is_nullable: "YES",
        column_default: null,
      },
      {
        column_name: "mark",
        data_type: "text",
        is_nullable: "YES",
        column_default: null,
      },
    ];
    expect(await shape(pg)).toEqual(expected);
    const base = new PGlite();
    await base.exec(PRE_0404);
    await base.exec(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS agent_template_slug text;`
    );
    await base.exec(
      BASELINE.slice(
        BASELINE.indexOf("-- ─── 33b. agent_templates (0404)"),
        BASELINE.indexOf("-- ─── 34. intelligence_services")
      )
    );
    expect(await shape(base)).toEqual(expected);
    await base.close();
    for (const column of ["mark", "connect"])
      expect(REQUIRED_COLUMNS).toContainEqual(
        expect.objectContaining({
          table: "agent_templates",
          column,
          addedBy: "0575_agent_templates_mark_connect.sql",
        })
      );
  });

  it("one installed template per slug", async () => {
    const add = () =>
      pg.query(
        `INSERT INTO agent_templates (slug, name, harness) VALUES ('claude-code', 'Claude Code', 'claude-code')`
      );
    await add();
    await expect(add()).rejects.toThrow(/unique/i);
  });
});
