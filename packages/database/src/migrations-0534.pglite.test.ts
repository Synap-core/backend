/**
 * REAL-POSTGRES (PGlite) test for migration 0534 — the designated
 * orchestrator (founder decisions, 15 Dec 2026):
 *   - `user_preferences` ends with exactly the drizzle columns, from the
 *     baseline alone and from a pod that booted before 0534; the boot
 *     coherence list names the pointer;
 *   - the `orchestrator` role is a pod-wide system personality exactly as
 *     `OFFICIAL_AGENT_DUTIES` declares it, on a pod that ran 0506 and on a
 *     fresh one;
 *   - a pod that already holds a pod-wide `orchestrator` keeps its own row;
 *   - runs twice: nothing added.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { OFFICIAL_AGENT_DUTIES } from "@synap-core/types/agents";
import { userPreferences } from "./schema/user-preferences.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0469 = read("0469_agent_duties.sql");
const M0471 = read("0471_personalities.sql");
const M0506 = read("0506_personalities_one_object.sql");
const M0534 = read("0534_orchestrator_pointer.sql");
const BASELINE = read("0000_baseline_schema.sql");
const FILE = "0534_orchestrator_pointer.sql";

const USERS = `CREATE TABLE users (id text PRIMARY KEY, name text, agent_role text);`;

/** The baseline's user_preferences section, alone. */
function baselinePreferences(): string {
  const from = BASELINE.indexOf("-- ─── 40. user_preferences");
  const to = BASELINE.indexOf("-- ─── 41.");
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  return BASELINE.slice(from, to);
}

/** user_preferences as a pod had it before 0534 (the baseline without the pointer). */
function preferencesBefore0534(): string {
  return baselinePreferences()
    .split("\n")
    .filter((l) => !l.includes("orchestrator_agent_id"))
    .join("\n");
}

const columns = async (client: PGlite, table: string) =>
  (
    await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1`,
      [table]
    )
  ).rows
    .map((r) => r.column_name)
    .sort();
const declared = getTableConfig(userPreferences)
  .columns.map((c) => c.name)
  .sort();

interface Row {
  name: string;
  description: string | null;
  instructions: string;
  skills: string[];
  write_mode: string | null;
  worker: boolean;
  scope: string;
  origin: string;
  archived_at: Date | null;
}
const podRows = async (client: PGlite, slug: string) =>
  (
    await client.query<Row>(
      `SELECT name, description, instructions, skills, write_mode, worker,
              scope, origin, archived_at
         FROM personalities WHERE scope = 'pod' AND slug = $1`,
      [slug]
    )
  ).rows;

const ORCHESTRATOR = OFFICIAL_AGENT_DUTIES.find(
  (d) => d.slug === "orchestrator"
)!;

let pg: PGlite;
beforeAll(async () => {
  // A pod that booted before 0534: preferences without the pointer, and the
  // duties as 0506 left them.
  pg = new PGlite();
  await pg.exec(USERS);
  await pg.exec(preferencesBefore0534());
  await pg.exec(`INSERT INTO user_preferences (user_id) VALUES ('alice');`);
  await pg.exec(M0469);
  await pg.exec(M0471);
  await pg.exec(M0506);
  await pg.exec(M0534);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0534 — the designated orchestrator", () => {
  it("adds the pointer: a pod that booted before ends with the drizzle columns, and so does the baseline", async () => {
    expect(declared).toContain("orchestrator_agent_id");
    expect(await columns(pg, "user_preferences")).toEqual(declared);
    // NULL = Synap AI: a row that existed keeps no orchestrator named.
    const { rows } = await pg.query<{ orchestrator_agent_id: string | null }>(
      `SELECT orchestrator_agent_id FROM user_preferences WHERE user_id = 'alice'`
    );
    expect(rows).toEqual([{ orchestrator_agent_id: null }]);

    const base = new PGlite();
    await base.exec(baselinePreferences());
    expect(await columns(base, "user_preferences")).toEqual(declared);
    await base.close();
  });

  it("the boot coherence list names the pointer", () => {
    const named = REQUIRED_COLUMNS.filter((c) => c.addedBy === FILE);
    expect(named).toEqual([
      expect.objectContaining({
        table: "user_preferences",
        column: "orchestrator_agent_id",
      }),
    ]);
  });

  it("seeds the orchestrator role exactly as the catalog declares it", async () => {
    expect(ORCHESTRATOR).toBeDefined();
    const rows = await podRows(pg, "orchestrator");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: ORCHESTRATOR.label,
      description: ORCHESTRATOR.sentence,
      skills: ORCHESTRATOR.skills,
      write_mode: ORCHESTRATOR.writeMode,
      worker: ORCHESTRATOR.worker,
      scope: "pod",
      origin: "system",
      archived_at: null,
    });
    // A role carries the words its agent wears: plan, hand with a role,
    // follow, bring the results to review.
    expect(rows[0]!.instructions).toMatch(/Plan first/);
    expect(rows[0]!.instructions).toMatch(/naming the role/);
  });

  it("every official duty is a pod-wide personality afterwards", async () => {
    for (const duty of OFFICIAL_AGENT_DUTIES) {
      expect(await podRows(pg, duty.slug), duty.slug).toHaveLength(1);
    }
  });

  it("runs again without adding or changing anything", async () => {
    const before = (await pg.query(`SELECT * FROM personalities ORDER BY slug`))
      .rows;
    await pg.exec(M0534);
    expect(
      (await pg.query(`SELECT * FROM personalities ORDER BY slug`)).rows
    ).toEqual(before);
    expect(await columns(pg, "user_preferences")).toEqual(declared);
  });
});

describe("migration 0534 on a pod that already has its own orchestrator", () => {
  it("keeps the pod's own pod-wide row: its name and words, never the catalog's", async () => {
    const own = new PGlite();
    await own.exec(USERS);
    await own.exec(preferencesBefore0534());
    await own.exec(M0469);
    await own.exec(M0471);
    await own.exec(M0506);
    await own.exec(`
      INSERT INTO personalities (slug, name, instructions, scope, origin)
      VALUES ('orchestrator', 'Chief of staff', 'Our way.', 'pod', 'person');
    `);
    await own.exec(M0534);
    expect(await podRows(own, "orchestrator")).toEqual([
      expect.objectContaining({
        name: "Chief of staff",
        instructions: "Our way.",
        origin: "person",
      }),
    ]);
    await own.close();
  });
});

describe("migration 0534 on a fresh pod", () => {
  it("the baseline, then 0469, 0471, 0506 and 0534: every official duty exists, once", async () => {
    const fresh = new PGlite();
    await fresh.exec(USERS);
    await fresh.exec(baselinePreferences());
    await fresh.exec(BASELINE.slice(BASELINE.indexOf("-- 0469: agent duties")));
    await fresh.exec(M0469);
    await fresh.exec(M0471);
    await fresh.exec(M0506);
    await fresh.exec(M0534);
    await fresh.exec(M0534);
    const { rows } = await fresh.query<{ slug: string; origin: string }>(
      `SELECT slug, origin FROM personalities WHERE scope = 'pod' ORDER BY slug`
    );
    expect(rows).toEqual(
      [
        ...["brainstorm", "cofounder", "critic", "operator"],
        ...OFFICIAL_AGENT_DUTIES.map((d) => d.slug),
      ]
        .sort()
        .map((slug) => ({ slug, origin: "system" }))
    );
    await fresh.close();
  });
});
