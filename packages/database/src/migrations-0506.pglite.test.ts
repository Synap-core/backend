/**
 * REAL-POSTGRES (PGlite) test for migration 0506 — personalities, one object
 * (agent duties merge in; an agent holds a default and several):
 *   - `personalities` ends with exactly the drizzle columns, and so does the
 *     baseline; `agent_personalities` likewise; the boot coherence list
 *     names what 0506 adds;
 *   - every duty becomes a pod-wide personality with the SAME slug: the
 *     official ones exactly as `OFFICIAL_AGENT_DUTIES` declares them, a
 *     pod-local one with its author's words and provenance;
 *   - a pod-wide personality that already holds a duty's slug is MERGED, not
 *     replaced (its name and instructions kept, the duty's write mode,
 *     worker flag, skills and sentence taken, back from the archive because
 *     an agent holds it, the whole duty kept in metadata);
 *   - EVERY `users.agent_role` names a pod-wide personality afterwards (one
 *     written after 0469 too); a value outside the slug grammar is left on
 *     its agent; no agent row changes (nothing re-keyed);
 *   - on a fresh pod (baseline, then 0471 and 0506) the official ones exist;
 *   - runs twice: nothing added, an edited row left alone, no double merge;
 *   - `agent_personalities` goes with its agent and its personality.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { OFFICIAL_AGENT_DUTIES as CATALOG } from "@synap-core/types/agents";

// The catalog as 0506 knew it: the orchestrator's duty came later (0529,
// `migrations-0529.pglite.test.ts`).
const OFFICIAL_AGENT_DUTIES = CATALOG.filter((d) => d.slug !== "orchestrator");
import { agentPersonalities, personalities } from "./schema/personalities.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0469 = read("0469_agent_duties.sql");
const M0471 = read("0471_personalities.sql");
const M0506 = read("0506_personalities_one_object.sql");
const BASELINE = read("0000_baseline_schema.sql");
const FILE = "0506_personalities_one_object.sql";

const USERS = `CREATE TABLE users (id text PRIMARY KEY, name text, agent_role text);`;

let pg: PGlite;
let usersBefore: unknown[];
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(USERS);
  // Values held before 0469: an official slug, a pod-local job, a value
  // outside the slug grammar (0469 copied it verbatim), and the reviewer an
  // agent holds (so the archived pod-wide "reviewer" below comes back).
  await pg.exec(`
    INSERT INTO users (id, name, agent_role) VALUES
      ('crm', 'CRM worker', 'crm-worker'),
      ('dev', 'Dev worker', 'dev-worker'),
      ('weird', 'Weird one', 'Weird Role'),
      ('rev', 'Reviewer bot', 'reviewer'),
      ('plain', 'Claude Code', NULL);
  `);
  await pg.exec(M0469);
  await pg.exec(M0471);
  // A pod admin had already made a pod-wide "reviewer" personality, then
  // archived it: it has instructions and a skill, no description.
  await pg.exec(`
    INSERT INTO personalities (slug, name, instructions, skills, scope, origin, archived_at)
    VALUES ('reviewer', 'Strict reviewer', 'Read every line.', ARRAY['house/style'], 'pod', 'person', now());
  `);
  // Written after 0469: a role no duty row names, and a bad one.
  await pg.exec(`
    INSERT INTO users (id, name, agent_role) VALUES
      ('late', 'Late worker', 'late-role'),
      ('bad', 'Bad one', 'Bad Value');
  `);
  usersBefore = (await pg.query(`SELECT * FROM users ORDER BY id`)).rows;
  await pg.exec(M0506);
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
const declared = (t: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(t)
    .columns.map((c) => c.name)
    .sort();

interface Row {
  slug: string;
  name: string;
  description: string | null;
  instructions: string;
  skills: string[];
  write_mode: string | null;
  worker: boolean;
  scope: string;
  origin: string;
  archived_at: Date | null;
  metadata: Record<string, unknown>;
}
const podRow = async (slug: string) =>
  (
    await pg.query<Row>(
      `SELECT slug, name, description, instructions, skills, write_mode, worker,
              scope, origin, archived_at, metadata
         FROM personalities WHERE scope = 'pod' AND slug = $1`,
      [slug]
    )
  ).rows[0];
const count = async () =>
  Number(
    (
      await pg.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM personalities`
      )
    ).rows[0]!.n
  );

describe("migration 0506 — personalities, one object", () => {
  it("ends with the drizzle columns, and so does the baseline; coherence names 0506's", async () => {
    expect(await columns(pg, "personalities")).toEqual(declared(personalities));
    expect(await columns(pg, "agent_personalities")).toEqual(
      declared(agentPersonalities)
    );

    const from = BASELINE.indexOf("-- 0471: personalities");
    expect(from).toBeGreaterThan(0);
    const base = new PGlite();
    await base.exec(BASELINE.slice(from));
    expect(await columns(base, "personalities")).toEqual(
      declared(personalities)
    );
    expect(await columns(base, "agent_personalities")).toEqual(
      declared(agentPersonalities)
    );
    await base.close();

    const named = REQUIRED_COLUMNS.filter((c) => c.addedBy === FILE);
    expect(named.length).toBeGreaterThanOrEqual(4);
    for (const c of named)
      expect(await columns(pg, c.table), `${c.table}.${c.column}`).toContain(
        c.column
      );
  });

  it("every official duty is a pod-wide personality, exactly as the catalog declares it", async () => {
    for (const duty of OFFICIAL_AGENT_DUTIES) {
      if (duty.slug === "reviewer") continue; // merged: asserted below
      const row = await podRow(duty.slug);
      expect(row, duty.slug).toMatchObject({
        name: duty.label,
        description: duty.sentence,
        skills: duty.skills,
        write_mode: duty.writeMode,
        worker: duty.worker,
        scope: "pod",
        origin: "system",
        archived_at: null,
      });
    }
  });

  it("a pod-local duty keeps its words and says where it came from", async () => {
    expect(await podRow("dev-worker")).toMatchObject({
      name: "Dev worker",
      description: null,
      skills: [],
      write_mode: null,
      worker: false,
      origin: "person",
      metadata: {
        backfilledBy: "0469_agent_duties.sql",
        fromDuty: FILE,
        dutySource: "pod",
      },
    });
  });

  it("a pod-wide personality already holding a duty's slug is merged, never replaced", async () => {
    const row = (await podRow("reviewer"))!;
    expect(row).toMatchObject({
      name: "Strict reviewer",
      instructions: "Read every line.",
      description: "Reads others’ work and says what must change; never ships.",
      write_mode: "ask-first",
      worker: true,
      origin: "person",
      // An agent holds "reviewer": it comes back from the archive.
      archived_at: null,
    });
    expect(row.skills).toEqual(
      ["house/style", "system/synap/asks", "system/synap/reading"].sort()
    );
    expect(row.metadata.mergedBy).toBe(FILE);
    expect(row.metadata.mergedDuty).toMatchObject({
      slug: "reviewer",
      label: "Reviewer",
      source: "official",
    });
    const all = await pg.query(
      `SELECT 1 FROM personalities WHERE slug = 'reviewer'`
    );
    expect(all.rows).toHaveLength(1);
  });

  it("every role an agent holds names a pod-wide personality; no agent changes", async () => {
    const orphans = await pg.query<{ agent_role: string }>(
      `SELECT u.agent_role FROM users u
        WHERE u.agent_role ~ '^[a-z0-9][a-z0-9-]{0,62}$'
          AND NOT EXISTS (SELECT 1 FROM personalities p
                           WHERE p.scope = 'pod' AND p.slug = u.agent_role
                             AND p.archived_at IS NULL)`
    );
    expect(orphans.rows).toEqual([]);
    // Written after 0469: named after its agent.
    expect(await podRow("late-role")).toMatchObject({
      name: "Late worker",
      origin: "person",
      metadata: { backfilledBy: FILE },
    });
    // Outside the slug grammar: no personality, the agent keeps its value.
    expect(
      (
        await pg.query(
          `SELECT 1 FROM personalities WHERE slug IN ('Weird Role', 'Bad Value')`
        )
      ).rows
    ).toEqual([]);
    expect((await pg.query(`SELECT * FROM users ORDER BY id`)).rows).toEqual(
      usersBefore
    );
  });

  it("refuses a write mode it does not know", async () => {
    await expect(
      pg.query(
        `INSERT INTO personalities (slug, name, scope, write_mode) VALUES ('x-mode', 'X', 'pod', 'yolo')`
      )
    ).rejects.toThrow(/personalities_write_mode_check/);
  });

  it("runs again: nothing added, an edited row left alone, no second merge", async () => {
    await pg.query(
      `UPDATE personalities SET name = 'Dev crew' WHERE scope = 'pod' AND slug = 'dev-worker'`
    );
    const before = await count();
    const reviewerBefore = await podRow("reviewer");
    await pg.exec(M0506);
    expect(await count()).toBe(before);
    expect((await podRow("dev-worker"))!.name).toBe("Dev crew");
    expect(await podRow("reviewer")).toEqual(reviewerBefore);
  });

  it("what an agent can also be goes with its agent and with its personality", async () => {
    const editor = (await podRow("editor"))!;
    const { rows } = await pg.query<{ id: string }>(
      `SELECT id FROM personalities WHERE scope = 'pod' AND slug IN ('editor', 'researcher') ORDER BY slug`
    );
    await pg.query(
      `INSERT INTO agent_personalities (agent_user_id, personality_id) VALUES
         ('dev', $1), ('dev', $2), ('crm', $1)`,
      [rows[0]!.id, rows[1]!.id]
    );
    // One row per agent and personality.
    await expect(
      pg.query(
        `INSERT INTO agent_personalities (agent_user_id, personality_id) VALUES ('dev', $1)`,
        [rows[0]!.id]
      )
    ).rejects.toThrow();
    await pg.query(`DELETE FROM users WHERE id = 'dev'`);
    await pg.query(`DELETE FROM personalities WHERE slug = 'researcher'`);
    const left = await pg.query<{ agent_user_id: string; slug: string }>(
      `SELECT ap.agent_user_id, p.slug FROM agent_personalities ap
         JOIN personalities p ON p.id = ap.personality_id`
    );
    expect(left.rows).toEqual([{ agent_user_id: "crm", slug: editor.slug }]);
  });
});

describe("migration 0506 on a fresh pod", () => {
  it("the baseline, then 0469, 0471 and 0506: the official personalities exist, once", async () => {
    const fresh = new PGlite();
    await fresh.exec(USERS);
    await fresh.exec(BASELINE.slice(BASELINE.indexOf("-- 0469: agent duties")));
    await fresh.exec(M0469);
    await fresh.exec(M0471);
    await fresh.exec(M0506);
    await fresh.exec(M0506);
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
    // The foreign keys 0506 adds to the baseline's table.
    const fks = await fresh.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'agent_personalities'::regclass AND contype = 'f' ORDER BY conname`
    );
    expect(fks.rows.map((r) => r.conname)).toEqual([
      "agent_personalities_agent_fk",
      "agent_personalities_personality_fk",
    ]);
    await fresh.close();
  });
});
