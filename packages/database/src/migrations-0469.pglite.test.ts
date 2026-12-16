/**
 * REAL-POSTGRES (PGlite) test for migration 0469 — agent duties:
 *   - creates `agent_duties` with exactly the drizzle schema's columns, and
 *     the baseline carries it; the boot coherence list names it and sees its
 *     slug unique index;
 *   - seeds the official starter duties EXACTLY as `OFFICIAL_AGENT_DUTIES`
 *     declares them (the SQL seed cannot drift from the catalog);
 *   - KEEPS every value agents already hold: an official slug ("crm-worker")
 *     is that duty, any other value ("dev-worker") becomes a pod-local duty
 *     with the same slug, named after its agent, with no sentence yet; no
 *     agent row is touched (nothing is re-keyed or renamed);
 *   - runs twice (idempotent): a second run adds nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { OFFICIAL_AGENT_DUTIES as CATALOG } from "@synap-core/types/agents";

// The catalog as 0469 knew it: the orchestrator's duty came later (0534).
const OFFICIAL_AGENT_DUTIES = CATALOG.filter((d) => d.slug !== "orchestrator");
import { agentDuties } from "./schema/agent-duties.js";
import {
  findMissingIndexes,
  REQUIRED_COLUMNS,
} from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0469 = read("0469_agent_duties.sql");
const BASELINE = read("0000_baseline_schema.sql");

const PRE_0469 = `
  CREATE TABLE users (id text PRIMARY KEY, name text, agent_role text);
  INSERT INTO users (id, name, agent_role) VALUES
    ('crm', 'CRM worker', 'crm-worker'),
    ('dev', 'Dev worker', 'dev-worker'),
    ('dev2', 'Dev worker', 'dev-worker'),
    ('plain', 'Claude Code', NULL),
    ('blank', 'Codex', '');
`;

let pg: PGlite;
let usersBefore: unknown[];
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(PRE_0469);
  usersBefore = (await pg.query(`SELECT * FROM users ORDER BY id`)).rows;
  await pg.exec(M0469);
  await pg.exec(M0469);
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
  ).rows
    .map((r) => r.column_name)
    .sort();

const queryOn =
  (client: PGlite) =>
  async (strings: TemplateStringsArray, ...values: unknown[]) =>
    (
      await client.query(
        strings.reduce((sql, s, i) => `${sql}$${i}${s}`),
        values
      )
    ).rows;

interface DutyRow {
  slug: string;
  label: string;
  sentence: string | null;
  skills: string[];
  write_mode: string | null;
  worker: boolean;
  source: string;
  metadata: Record<string, unknown>;
}
const duties = async () =>
  (
    await pg.query<DutyRow>(
      `SELECT slug, label, sentence, skills, write_mode, worker, source, metadata
         FROM agent_duties ORDER BY source, slug`
    )
  ).rows;

describe("migration 0469 — agent duties", () => {
  it("creates the table with the drizzle columns, and so does the baseline", async () => {
    const declared = getTableConfig(agentDuties)
      .columns.map((c) => c.name)
      .sort();
    expect(await columns(pg, "agent_duties")).toEqual(declared);

    const from = BASELINE.indexOf("-- 0469: agent duties");
    expect(from).toBeGreaterThan(0);
    const base = new PGlite();
    await base.exec(BASELINE.slice(from));
    expect(await columns(base, "agent_duties")).toEqual(declared);
    await base.close();
  });

  it("the boot coherence list names it and sees its slug unique index", async () => {
    const named = REQUIRED_COLUMNS.filter(
      (c) => c.addedBy === "0469_agent_duties.sql"
    ).map((c) => c.table);
    expect([...new Set(named)]).toEqual(["agent_duties"]);
    const missing =
      (await findMissingIndexes(queryOn(pg) as never)).find(
        (m) => m.table === "agent_duties"
      )?.missing ?? [];
    expect(missing).toEqual([]);

    const bare = new PGlite();
    // The table alone: no index, and no seed (whose ON CONFLICT needs it).
    await bare.exec(
      M0469.replace(/CREATE UNIQUE INDEX[^;]+;/, "").replace(
        /INSERT INTO[\s\S]+$/,
        ""
      )
    );
    const bareMissing =
      (await findMissingIndexes(queryOn(bare) as never)).find(
        (m) => m.table === "agent_duties"
      )?.missing ?? [];
    expect(bareMissing).toContain("agent_duties_slug_unique");
    await bare.close();
  });

  it("seeds the official duties exactly as the catalog declares them", async () => {
    const official = (await duties()).filter((d) => d.source === "official");
    expect(
      official
        .map((d) => ({
          slug: d.slug,
          label: d.label,
          sentence: d.sentence,
          skills: d.skills,
          writeMode: d.write_mode,
          worker: d.worker,
          source: d.source,
        }))
        .sort((a, b) => a.slug.localeCompare(b.slug))
    ).toEqual(
      [...OFFICIAL_AGENT_DUTIES].sort((a, b) => a.slug.localeCompare(b.slug))
    );
  });

  it("keeps every value agents already hold, and touches no agent", async () => {
    const all = await duties();
    // An official slug is that duty: no pod-local twin.
    expect(all.filter((d) => d.slug === "crm-worker")).toHaveLength(1);
    expect(all.find((d) => d.slug === "crm-worker")!.source).toBe("official");
    // Any other value is a pod-local duty, same slug, named after its agent.
    const local = all.filter((d) => d.source === "pod");
    expect(local).toEqual([
      {
        slug: "dev-worker",
        label: "Dev worker",
        sentence: null,
        skills: [],
        write_mode: null,
        worker: false,
        source: "pod",
        metadata: { backfilledBy: "0469_agent_duties.sql" },
      },
    ]);
    // Nothing re-keyed, nothing renamed.
    expect((await pg.query(`SELECT * FROM users ORDER BY id`)).rows).toEqual(
      usersBefore
    );
  });

  it("runs again without adding anything", async () => {
    const before = (await duties()).length;
    await pg.exec(M0469);
    expect((await duties()).length).toBe(before);
    expect(before).toBe(OFFICIAL_AGENT_DUTIES.length + 1);
  });
});
